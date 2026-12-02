// 러프 스토리보드(pre-concept previz) 비동기 생성 — fal submit + generation_jobs.
//
// writer 탭 진입/버튼에서 호출. 서버가 대상 샷을 결정해 멱등으로 submit:
//   - rough_storyboard 가 이미 있는 샷 skip (force 제외)
//   - 같은 kind 의 queued 잡이 있는 샷 skip (재진입/더블클릭 중복 방지)
// 완료는 webhook(/poll reconcile)이 storage 업로드 + shots.rough_storyboard(JSONB) 갱신.
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { demoWriteBlock } from '@/lib/demo/guard-server'
import { requireProjectAccess } from '@/lib/api/guard'
import { DEFAULT_EDIT_IMAGE_MODEL, DEFAULT_IMAGE_MODEL } from '@/lib/writer/llm/fal'
import { submitRoughStoryboardGrid } from '@/lib/writer/rough-submit'
import {
  AUTO_GENERATION_GIVE_UP_THRESHOLD,
  STALE_QUEUED_MS,
  getGenerationJobById,
} from '@/lib/generation-jobs'
import { checkGenerationCapacity } from '@/lib/generation-quota'
import { capacityReservationRejection, quotaRejectionResponse } from '@/lib/api/quota'
import { RoughReservationError } from '@/lib/writer/rough-reservation-error'
import { assertUserTextAllowed } from '@/lib/moderation/creem'
import { moderationRejectionResponse } from '@/lib/api/moderation'
import { reconcileJobFromFal } from '@/lib/fal/reconcile'
import { isRichStaticSpec, type RoughStoryboardSpec } from '@/lib/writer/rough-storyboard'
// L4(shotDesign) state 로더 — 공용 lib(#motion-contract): 비디오 라우트와 공유.
import { loadShotDesignByMainId, resolveShotDesign } from '@/lib/writer/shot-design-state'
import {
  buildBlockoutClause,
  buildRoughGridCell,
  buildRoughGridPrompt,
  buildCellContinuityLine,
  GRID_MAX_SHOTS,
  sheetGeometry,
  type RoughGridVariant,
} from '@/lib/writer/rough-storyboard-grid'
import { parseProjectFormat } from '@/types/project'
import { templateAssetUrl } from '@/lib/storage/template-asset'
import { buildBlockoutSheetSvg, columnFromLayout, renderBlockoutPng } from '@/lib/writer/pipeline/stage/blockout'
import { aspectRatioOf } from '@/lib/writer/pipeline/stage/geometry'
import { mediaUpload } from '@/lib/storage/media'
import { mediaPublicUrl } from '@/lib/storage/media-url'
import { storageKeySegment } from '@/lib/storage/key-segment'
import { parseCheckConstraints } from '@/lib/writer/check-notes'
import { deriveEnBatch } from '@/lib/writer/i18n/derive-en'
import { ensureEntityNamesEn, ensureStageLandmarkLabelsEn, sceneLocationLabelsEn } from '@/lib/writer/i18n/entity-names'
import { recordWriterObservabilityEvent } from '@/lib/writer/debug-events'
import { refillAddedShots } from '@/lib/writer/pipeline/util/added_shot_persist'
import { addedDesignRoughSpec } from '@/lib/writer/pipeline/stage/added_fill_mark'
import { addedShotDesignTimeoutMs } from '@/lib/writer/pipeline/stage/added_shot_design'
import type { AddedShotRow } from '@/lib/writer/pipeline/stage/added_shot'


export const runtime = 'nodejs'
export const maxDuration = 60

// 최근 queued 조회는 빠른 화면 안내용이다. 실제 중복 접수는 시간 제한 없이 예약 RPC가 막는다.

// force 재생성 1회가 fal 에 물어볼 잡 수 상한 — 회수는 잡당 조회+finalize 라 무겁다(maxDuration 60s).
const RECONCILE_ON_FORCE_CAP = 4

const BodySchema = z.object({
  projectId: z.string().uuid(),
  /** 지정 시 해당 샷만 (per-shot 재생성). 미지정 시 누락분 전체. */
  shotIds: z.array(z.string()).optional(),
  /** true 면 기존 rough_storyboard 가 있어도 재생성 (단, queued 잡 중복은 여전히 skip) */
  force: z.boolean().optional(),
  /** 방향 칩 — 상대적 연출 방향(영문 수식어). force 재생성과 함께 프롬프트 Emphasis 로 주입. */
  styleHints: z.array(z.string()).max(8).optional(),
})

/** 비-rich(writer-v2) static_spec 의 샷별 previz 연출 추출 (#v2-cell-dedup) — EN 파생 맵 우선. */
function v2PrevizDirectionOf(
  staticSpec: unknown,
  shotId: string,
  enByKey: Map<string, string>,
): { composition: string | null; camera: string | null; blocking: string | null } | null {
  const st = staticSpec as {
    engine?: unknown
    composition?: unknown
    camera?: unknown
    blocking?: unknown
  } | null
  if (st?.engine !== 'writer-v2') return null
  const pick = (k: 'composition' | 'camera' | 'blocking'): string | null =>
    enByKey.get(`${shotId}|${k}`) ??
    (typeof st[k] === 'string' && (st[k] as string).trim() ? (st[k] as string) : null)
  const direction = { composition: pick('composition'), camera: pick('camera'), blocking: pick('blocking') }
  return direction.composition || direction.camera || direction.blocking ? direction : null
}

/**
 * rich 경로 shotDesign(state)의 자유서술(framing layers·focal·blocking 포즈·motion verb)을 영어 base 로 정규화.
 *   shotDesign 은 표시되지 않는 파이프라인 내부 상태라 native 보존 불요 — 생성용 EN 만 필요(language boundary S3c).
 *   deriveEnBatch 가 이미 영어면 LLM skip(파이프라인 한국어 산출만 번역). 캐싱 없이 호출당 1배치(추후 최적화 여지).
 */

type StageLandmarkRow = { id: string; label: string; x: number; y: number }
/** scenes.stage.landmarks 를 안전하게 읽는다(무대 없음·모양 다름 → 빈 배열). */
function stageLandmarksOf(stage: unknown): StageLandmarkRow[] {
  const lm = (stage as { landmarks?: unknown } | null | undefined)?.landmarks
  return Array.isArray(lm) ? (lm as StageLandmarkRow[]) : []
}

async function translateRoughSpecsEn(
  specByShotId: Map<string, RoughStoryboardSpec>,
  shotIds: string[],
): Promise<Map<string, RoughStoryboardSpec>> {
  const items: Array<{ id: string; native: string }> = []
  for (const sid of shotIds) {
    const spec = specByShotId.get(sid)
    if (!spec) continue
    const s = spec.staticSpec
    const layers = s.framing.layers
    if (layers.foreground) items.push({ id: `${sid}|fg`, native: layers.foreground })
    if (layers.midground) items.push({ id: `${sid}|mg`, native: layers.midground })
    if (layers.background) items.push({ id: `${sid}|bg`, native: layers.background })
    if (s.framing.focal_point) items.push({ id: `${sid}|focal`, native: s.framing.focal_point })
    if (spec.intent?.audience_focus) items.push({ id: `${sid}|aud`, native: spec.intent.audience_focus })
    s.character_blocking.forEach((b, i) => {
      if (b.pose) items.push({ id: `${sid}|pose.${i}`, native: b.pose })
    })
    ;(spec.dynamicSpec?.character_motion ?? []).forEach((m, i) => {
      if (m.verb) items.push({ id: `${sid}|verb.${i}`, native: m.verb })
    })
  }
  if (!items.length) return specByShotId
  const en = await deriveEnBatch(items, 'rough storyboard shot-design facets')
  const out = new Map(specByShotId)
  for (const sid of shotIds) {
    const spec = specByShotId.get(sid)
    if (!spec) continue
    const s = spec.staticSpec
    const layers = s.framing.layers
    out.set(sid, {
      ...spec,
      staticSpec: {
        ...s,
        framing: {
          ...s.framing,
          layers: {
            foreground: en.get(`${sid}|fg`) ?? layers.foreground,
            midground: en.get(`${sid}|mg`) ?? layers.midground,
            background: en.get(`${sid}|bg`) ?? layers.background,
          },
          focal_point: en.get(`${sid}|focal`) ?? s.framing.focal_point,
        },
        character_blocking: s.character_blocking.map((b, i) => ({
          ...b,
          pose: en.get(`${sid}|pose.${i}`) ?? b.pose,
        })),
      },
      intent: spec.intent
        ? { ...spec.intent, audience_focus: en.get(`${sid}|aud`) ?? spec.intent.audience_focus }
        : spec.intent,
      dynamicSpec: spec.dynamicSpec
        ? {
            ...spec.dynamicSpec,
            character_motion: spec.dynamicSpec.character_motion.map((m, i) => ({
              ...m,
              verb: en.get(`${sid}|verb.${i}`) ?? m.verb,
            })),
          }
        : spec.dynamicSpec,
    })
  }
  return out
}

export async function POST(req: Request) {
  // 더한 샷 한 샷 설계(w1202 B)의 마감은 이 요청이 시작된 때부터 잰다 — 뒤 일(번역 · 내용 검사 · 배치도 · 제출)이 60초 한도 안에 끝나게(검토 rev-w-addshot 낮음 1).
  const requestStartedAt = Date.now()
  const demoBlocked = demoWriteBlock(req)
  if (demoBlocked) return demoBlocked
  let debugProjectId: string | null = null
  try {
    const parsed = BodySchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success)
      return NextResponse.json(
        { ok: false, error: { code: 'bad_request', message: parsed.error.message } },
        { status: 400 },
      )
    const { projectId, shotIds, force, styleHints } = parsed.data
    debugProjectId = projectId

    // 소유자만 — 로그인만으로 남의 프로젝트 조작 가능하던 구멍 (#access-audit 2026-08-15)
    const access = await requireProjectAccess(req, projectId)
    if (!access.ok) return access.response
    await recordWriterObservabilityEvent(projectId, 'route_entered', {
      shotCount: shotIds?.length ?? 0,
    })

    // #initial-rough-unblocked(2026-08-25 오너 지시 "처음에는 무조건 생성되게") 번복(2026-09-02
    //   오너 결정, 티켓 rough-storyboard-429-unreachable-2026-08-30): 러프 진입이 429 없이 무조건
    //   뚫려 있어, 다른 7개 생성 라우트와 달리 이 경로만 429 관측이 전혀 없었다(observability-audit.md).
    //   429 무흔적 구간을 없애고 다른 라우트와 동일하게 진입 1회 관문을 세운다 — 클라의 429 분기·대기
    //   펌프(rough-storyboard-view.tsx)는 이미 있었으나 죽은 코드였던 것을 이 복원으로 되살린다.
    //   청크 중간 재검사는 하지 않는다(그리드 최대 2잡/호출 — 마진이 흡수). 거절 429 는
    //   generation_submit_rejected_quota 이벤트로 자동 기록된다(quotaRejectionResponse 내부).
    const quota = await checkGenerationCapacity(access.userId!, 'image')
    if (!quota.ok) return quotaRejectionResponse(quota, { projectId, kind: 'shot_rough_storyboard', userId: access.userId })

    const { data: project } = await supabaseAdmin
      .from('projects')
      .select('workspace_id, settings')
      .eq('id', projectId)
      .maybeSingle()
    if (!project)
      return NextResponse.json(
        { ok: false, error: { code: 'not_found', message: 'project not found' } },
        { status: 404 },
      )

    const [
      { data: shots },
      { data: scenes },
      { data: locations },
      { data: chars },
      { data: queuedJobs, error: queuedError },
      { data: failedJobs, error: failedError },
      specByShotId,
    ] = await Promise.all([
        supabaseAdmin
          .from('shots')
          .select(
            'shot_id, scene_id, source, shot_type, action_description, action_description_native, characters, character_appearance_keys, camera_config, lighting_config, focal_length, aperture, duration_seconds, rough_storyboard, design_ref, check_notes, prompt, static_spec, dynamic_spec, created_at',
          )
          .eq('project_id', projectId)
          .order('sort_order'),
        supabaseAdmin
          .from('scenes')
          .select('scene_id, location, time_of_day, mood, stage')
          .eq('project_id', projectId),
        supabaseAdmin
          .from('locations')
          .select('location_id, visual_description')
          .eq('project_id', projectId),
        supabaseAdmin
          .from('characters')
          .select('character_id, name')
          .eq('project_id', projectId),
        supabaseAdmin
          .from('generation_jobs')
          .select('id, target, request_id')
          .eq('project_id', projectId)
          .eq('kind', 'shot_rough_storyboard')
          .eq('status', 'queued')
          .gte('created_at', new Date(Date.now() - STALE_QUEUED_MS).toISOString()),
        // 직전 실패 이력 → safe mode 파생 (fal 입력 모더레이션 우회 재시도).
        // 별도 상태 저장 없음 — 실패 잡의 존재가 진실 (architecture §0).
        supabaseAdmin
          .from('generation_jobs')
          .select('target, created_at')
          .eq('project_id', projectId)
          .eq('kind', 'shot_rough_storyboard')
          .eq('status', 'failed'),
        loadShotDesignByMainId(projectId),
      ])
    if (queuedError) throw queuedError
    if (failedError) throw failedError
    if (!queuedJobs || !failedJobs) throw new Error('Rough generation history could not be verified')

    const sceneById = new Map((scenes ?? []).map((s) => [s.scene_id as string, s]))
    // scene.location 은 location_id (오픈캐스트: 원문 텍스트가 곧 id). 그 로케이션의 visual_description 을
    //   db_fallback 배경으로 끌어온다 (rich 경로는 framing.layers 사용 → 미사용).
    const locationDescById = new Map(
      (locations ?? []).map((l) => [l.location_id as string, l.visual_description as string | null]),
    )
    // 약속 C10(2026-09-04): 씬의 서사 시점과 같은 배경 모습(변형)이 설명을 가지면 그 설명을 배경 한 줄로 쓴다.
    const { data: locationVariants } = await supabaseAdmin
      .from('location_appearances')
      .select('location_id, narrative_time, visual_description')
      .eq('project_id', projectId)
      .order('created_at')
    const locationDescForScene = (scene: Record<string, unknown> | undefined): string | null => {
      const locationId = scene?.location as string | undefined
      if (!locationId) return null
      const time = scene?.narrative_time as string | undefined
      const variant = time
        ? (locationVariants ?? []).find(
            (v) => v.location_id === locationId && v.narrative_time === time && typeof v.visual_description === 'string' && !!v.visual_description.trim(),
          )
        : undefined
      return (variant?.visual_description as string | undefined) ?? locationDescById.get(locationId) ?? null
    }
    const nameById = new Map(
      (chars ?? []).map((c) => [c.character_id as string, c.name as string]),
    )
    // 샷 → 그 샷을 막고 있는 queued 잡 id. force 재생성일 때 이 잡을 fal 진실로 회수한다(#a1-inflight-block).
    const inFlightJobByShot = new Map<string, string>()
    const pendingConfirmationShots = new Set<string>()
    for (const j of queuedJobs ?? []) {
      const t = j.target as { writerShotId?: string; writerShotIds?: string[] }
      // 그리드 잡(writerShotIds, #rough-grid)과 구 단일 잡(writerShotId) 모두 중복 방지 대상.
      for (const id of [...(t?.writerShotIds ?? []), ...(t?.writerShotId ? [t.writerShotId] : [])]) {
        if (!inFlightJobByShot.has(id)) inFlightJobByShot.set(id, j.id as string)
        if (j.request_id?.startsWith('reserved:')) pendingConfirmationShots.add(id)
      }
    }
    const inFlight = new Set(inFlightJobByShot.keys())

    // 사람이 명시적으로 재생성을 눌렀는데(force) queued 잡이 막고 있으면, 그 잡이 살아 있는지
    //   fal 에 물어 확정한다. 웹훅 유실로 좀비가 된 잡이면 여기서 종결돼 아래 가드를 통과한다.
    //   STALE_QUEUED_MS(10분) 자동 제외만 믿으면 그 전까지는 사람이 눌러도 조용히 막혔다
    //   (2026-08-27 A1 재현: force=true 가 ok:true·제출 0 으로 삼켜짐).
    if (force && shotIds?.length) {
      const blocking = [...new Set(shotIds.map((id) => inFlightJobByShot.get(id)).filter((v): v is string => !!v))]
      for (const jobId of blocking.slice(0, RECONCILE_ON_FORCE_CAP)) {
        try {
          const job = await getGenerationJobById(jobId)
          if (!job || job.status !== 'queued') continue
          const after = await reconcileJobFromFal(job)
          if (after.status !== 'queued') {
            for (const [shotId, id] of inFlightJobByShot) if (id === jobId) inFlight.delete(shotId)
          }
        } catch (e) {
          // 회수 실패는 무해 — 기존 가드가 그대로 막는다(중복 제출 방지 유지).
          console.error('[rough-storyboard] force reconcile failed:', jobId, e instanceof Error ? e.message : e)
        }
      }
    }
    // 실패 누적 횟수(샷별) — safeMode 파생 + give-up 게이트(임계값 이상이면 자율 재생성 멈춤).
    //   그 샷 행이 생긴 뒤의 실패만 센다 — 지운 샷 번호를 다시 받은 새 샷이 옛 샷의 실패로 한 번도 그려 보지 못하고 멈추지 않게
    //   (2026-11-02 최종 리뷰 L3). 만든 때를 모르는 기록은 지금처럼 센다.
    const shotCreatedAt = new Map((shots ?? []).map((s) => [s.shot_id as string, Date.parse((s.created_at as string | null) ?? '')]))
    const failCountByShot = new Map<string, number>()
    for (const j of failedJobs ?? []) {
      const target = j.target as { writerShotId?: string; writerShotIds?: string[] }
      const failedAt = Date.parse((j.created_at as string | null) ?? '')
      for (const id of new Set([...(target?.writerShotIds ?? []), ...(target?.writerShotId ? [target.writerShotId] : [])])) {
        const bornAt = shotCreatedAt.get(id) ?? Number.NaN
        if (!Number.isNaN(failedAt) && !Number.isNaN(bornAt) && failedAt < bornAt) continue
        failCountByShot.set(id, (failCountByShot.get(id) ?? 0) + 1)
      }
    }

    const wanted = shotIds?.length
      ? (shots ?? []).filter((s) => shotIds.includes(s.shot_id as string))
      : (shots ?? [])

    // 게이트 선별(번역·제출 전 무비용 판정) — 대상 확정을 먼저 해서 아래 무거운 작업을 캡에 맞춘다.
    const submitted: Array<{
      shotId: string
      jobId: string
      promptSource: 'shotDesign' | 'db_fallback' | 'llm_rewrite'
      safeMode: boolean
      confirmationPending?: boolean
    }> = []
    const skipped: Array<{
      shotId: string
      reason: 'exists' | 'in_flight' | 'gave_up' | 'no_info'
      confirmationPending?: boolean
    }> = []
    const eligible: NonNullable<typeof shots> = []
    for (const s of wanted) {
      const shotId = s.shot_id as string
      // #5 정보 가드(서버 = 최종 방어선): 액션(스토리)이 비면 만들 근거가 없다 — 누가 호출하든
      //   (자동/누락 일괄/상세 재생성/방향칩) 생성하지 않는다. force 도 예외 아님(빈 입력엔 재생성도 무의미).
      //   클라 게이트는 UX일 뿐, 실제 차단·과금 방어는 여기서 한다(architecture §3).
      if (!((s.action_description as string) ?? '').trim()) {
        skipped.push({ shotId, reason: 'no_info' })
        continue
      }
      if (inFlight.has(shotId)) {
        skipped.push({ shotId, reason: 'in_flight', ...(pendingConfirmationShots.has(shotId) ? { confirmationPending: true } : {}) })
        continue
      }
      if (!force && s.rough_storyboard) {
        skipped.push({ shotId, reason: 'exists' })
        continue
      }
      // give-up 게이트: force(사람의 명시적 재생성)가 아니면, 반복 실패 샷은 자율 재생성을 멈춘다
      //   (모더레이션 등 결정론적 실패의 무한 재제출·fal 과금 차단). 회복은 카드의 "다시 시도"(force).
      if (!force && (failCountByShot.get(shotId) ?? 0) >= AUTO_GENERATION_GIVE_UP_THRESHOLD) {
        skipped.push({ shotId, reason: 'gave_up' })
        continue
      }
      eligible.push(s)
    }

    // 그리드 제출 캡(#rough-grid 2026-07-22, 구 #c1·#c3 계승) — 잡 1개 = 그리드 1장 = 샷 최대 4개.
    //   호출당 그리드 2장(샷 8) = 쿼터 8 중 잡 2개만 소비(구 klein 6잡 대비 여유). 번역 배치도
    //   샷 8개 분량이라 maxDuration(60s) 내 안전. 잔여는 remaining 으로 클라 펌프가 라운드를 이어간다.
    //   단일샷 재생성(shotIds 1개)은 1열 스트립(strip1)으로 3프레임만 다시 만든다.
    const MAX_GRID_JOBS_PER_CALL = 2
    const gridVariant: RoughGridVariant =
      shotIds?.length === 1 && eligible.length === 1 ? 'strip1' : 'grid4'
    const perGrid = gridVariant === 'strip1' ? 1 : GRID_MAX_SHOTS
    const targets = eligible.slice(0, MAX_GRID_JOBS_PER_CALL * perGrid)
    // #grid-shift(2026-08-05): 그리드가 씬 경계를 가로지르지 않게 절단 — 혼재 시트(sc_01 5·6 +
    //   sc_02 7·8)에서 칸 밀림 실측. 남는 칸은 기존 empties 처리(빈 종이). 잡 수 상한은 유지.
    const chunkPlan: Array<typeof targets> = []
    for (const s of targets) {
      const last = chunkPlan[chunkPlan.length - 1]
      if (!last || last.length >= perGrid || last[0].scene_id !== s.scene_id) chunkPlan.push([s])
      else last.push(s)
    }
    const cappedChunks = chunkPlan.slice(0, MAX_GRID_JOBS_PER_CALL)
    const plannedCount = cappedChunks.reduce((n, c) => n + c.length, 0)
    let remaining = eligible.length - plannedCount
    const skippedByReason = skipped.reduce<Record<string, number>>((counts, item) => {
      counts[item.reason] = (counts[item.reason] ?? 0) + 1
      return counts
    }, {})
    await recordWriterObservabilityEvent(projectId, 'route_classified', {
      wantedCount: wanted.length,
      eligibleCount: eligible.length,
      submittedCount: plannedCount,
      skippedByReason,
    })

    // 더한 샷 채우기(오너 2026-11-27 N2): 채팅 · [+ 샷 추가]로 더한 샷은 그리기 직전에 같은 씬 앞뒤 샷 · 씬 무대로 빈 칸(자리 · 자세 · 모습 · 빛)을
    //   다시 맞춘다 — 인물 · 샷 크기 · 앵글을 고친 뒤 옛 자리가 남지 않게. 바뀐 것만 저장하고, 이 러프는 DB 에 있는 그 칸으로 그린다(실사 · 영상이 같은 칸을 본다).
    //   더한 샷이 없는 요청은 아무것도 더 읽지 않는다 — 파이프라인 샷 칸의 글은 한 글자도 안 바뀐다. 이미 읽은 샷 · 씬 무대 · 화면 비율을 넘겨 다시 읽지 않는다.
    //   실패하면 채우기 없이 지금처럼(한 샷 실패는 그 샷만). 약속: tests/writer/added-shot-fill.test.ts · added-shot-fill-rough.test.ts
    const addedTargets = targets.filter((s) => s.source === 'manual')
    if (addedTargets.length) {
      try {
        const rawFormat = (project.settings as { format?: unknown } | null)?.format
        // 한 샷 설계(w1202 B): 이야기가 있는 더한 샷은 같은 씬 앞뒤 샷 · 무대를 읽고 글 모델로 그 샷만 설계한다(답이 없으면 지금 채우기).
        //   인물 표를 넘겨 인물 칸에 섞인 소품 id 를 사람으로 세지 않는다(w1202 A2). 마감은 이 요청 시간(maxDuration) 안.
        const refilled = await refillAddedShots(projectId, addedTargets.map((s) => s.shot_id as string), {
          rows: (shots ?? []) as unknown as AddedShotRow[],
          stageByScene: new Map((scenes ?? []).map((sc) => [sc.scene_id as string, sc.stage as unknown])),
          format: typeof rawFormat === 'string' ? rawFormat : null,
          people: (chars ?? []).map((c) => c.character_id as string),
          names: new Map((chars ?? []).map((c) => [c.character_id as string, ((c.name as string | null) || (c.character_id as string))])),
        }, { design: { timeoutMs: addedShotDesignTimeoutMs(requestStartedAt, Date.now()) } })
        for (const s of addedTargets) {
          const next = refilled.get(s.shot_id as string)
          if (next) s.static_spec = next.static_spec
        }
      } catch (e) {
        console.warn('[rough-storyboard] added-shot fill skipped:', e instanceof Error ? e.message : e)
      }
    }

    // 언어 경계(S3b): 주 컬럼이 native(수동/편집 샷)일 수 있어, 프롬프트 주입 전 action·mood 를 EN 으로 정규화.
    //   deriveEnBatch 가 이미 영어인 값은 LLM 호출 없이 통과(파이프라인 EN 산출은 무비용, native 만 번역).
    //   장소 라벨·시간대·인물 이름도 정규화(2026-07-03) — s3 오픈 로케이션 계약으로 로케이션 id 가
    //   스토리 언어가 되면서 Setting 줄에 비영어가 그대로 실리게 됨(klein 은 영어 편향 텍스트 인코더).
    //   범위는 이번 호출의 targets(캡 이후)가 속한 씬/등장 인물로 한정 — 캡의 시간 예산을 지키는 본체.
    const targetSceneIds = new Set(targets.map((s) => s.scene_id as string))
    const targetScenes = (scenes ?? []).filter((sc) => targetSceneIds.has(sc.scene_id as string))
    const targetCharIds = new Set(targets.flatMap((s) => ((s.characters as string[]) ?? [])))
    const targetChars = (chars ?? []).filter((c) => targetCharIds.has(c.character_id as string))
    // #n-1: 같은 씬 직전 샷의 종료 상태 텍스트(EN prompt 우선) — 그리드 경계를 넘는 연속성 줄 재료.
    const prevTextByShotId = new Map<string, string>()
    {
      let prevRow: Record<string, unknown> | null = null
      for (const s of shots ?? []) {
        if (prevRow && prevRow.scene_id === s.scene_id) {
          const t = ((prevRow.prompt as string) || (prevRow.action_description as string) || '').trim()
          if (t) prevTextByShotId.set(s.shot_id as string, t)
        }
        prevRow = s as Record<string, unknown>
      }
    }

    // #p2-wiring: 분할·리넘버를 겪은 샷은 design_ref(부모 v4 id)로 rich spec 을 조인.
    // #split-spec(2026-08-10): ref 체계 프로젝트에서 ref 없는 샷(분할 자식)은 main-id 폴백 금지 —
    //   리넘버 뒤 옆 샷 설계를 훔쳐와 설명과 무관한 러프가 그려졌다(실측 e1a9fd08 sh_03_15:
    //   "도면을 옷에 숨긴다" 셀에 원설계 shot_15(추적자 돌격) blocking/focal 이 조인됨).
    //   그런 샷은 spec 없이 DB fallback 셀(빈약하지만 올바름)로 간다. 판정은 전 샷 기준.
    const projectUsesDesignRefs = (shots ?? []).some(
      (s) => typeof s.design_ref === 'string' && s.design_ref,
    )
    const resolvedSpecByShotId = new Map<string, RoughStoryboardSpec>()
    for (const s of targets) {
      const sid = s.shot_id as string
      const colStatic = s.static_spec as RoughStoryboardSpec['staticSpec'] | null
      // #stage(2026-09-03): 무대에서 계산된 배치(screen_layout)를 가진 컬럼은 state 원본보다 우선한다 —
      //   무대·배치의 진실은 DB(scenes.stage · shots.static_spec.screen_layout)이고, 사람이 나중에 무대를
      //   고치면 반영되는 곳도 여기다. state 는 파이프라인의 작업 사본이다(실측: 컬럼에 쓴 배치가 무시돼
      //   옛 위치 문장으로 러프가 나갔다).
      if (colStatic && isRichStaticSpec(colStatic) && colStatic.screen_layout) {
        // 한 샷 설계로 채운 더한 샷은 영상 칸 없이도 설계한 움직임을 끝 장 재료로 싣는다(w1202 B) — 그 밖의 샷은 지금 그대로.
        resolvedSpecByShotId.set(sid, addedDesignRoughSpec(colStatic, s.dynamic_spec as RoughStoryboardSpec['dynamicSpec'] | null))
        continue
      }
      const spec = resolveShotDesign(specByShotId, {
        shotId: sid,
        designRef: typeof s.design_ref === 'string' ? s.design_ref : null,
      }, projectUsesDesignRefs)
      if (spec) {
        resolvedSpecByShotId.set(sid, spec)
        continue
      }
      // state 조인 미스 → shots 컬럼 폴백 (#split-inherit 2026-08-12). 분할 둘째+ 자식은
      //   design_ref 가 의도적으로 없지만(#split-spec — 옆 설계 훔침 방지), persist 가 부분
      //   상속 스펙을 컬럼에 남긴다. 컬럼은 그 샷 자신의 값이라 훔침 위험이 없다 — 영상
      //   라우트의 "shots.dynamic_spec 우선" 선례와 같은 원칙. 레거시/수동 샷은 컬럼이
      //   없으므로 기존 db_fallback 그대로.
      // rich 모양일 때만 채택 (#v2-rough-500 2026-08-17): static_spec 컬럼은 rich 부분상속
      //   (#split-inherit) 외에 writer-v2 previz 스펙 등 다른 계약의 provenance 도 담긴다.
      //   rich 소비자(translateRoughSpecsEn·시트 셀)는 framing.layers·character_blocking 을
      //   가드 없이 역참조하므로, 모양이 다른 스펙을 채택하면 라우트가 500 으로 죽는다
      //   (실측: writer-v2 프로젝트 러프 제출 전량 실패). 모양이 아니면 db_fallback 셀로.
      if (colStatic && isRichStaticSpec(colStatic)) {
        resolvedSpecByShotId.set(sid, {
          staticSpec: colStatic,
          dynamicSpec:
            (s.dynamic_spec as RoughStoryboardSpec['dynamicSpec'] | null) ?? undefined,
        })
      }
    }
    const [actionEnByShot, moodEnByScene, translatedSpecs, timeEnByScene, locEnByScene, nameEnById, previzEnByKey, landmarkEnByKey] =
      await Promise.all([
        deriveEnBatch(
          targets.map((s) => ({ id: s.shot_id as string, native: (s.action_description as string) ?? '' })),
          'shot action description',
        ),
        deriveEnBatch(
          targetScenes.map((sc) => ({ id: sc.scene_id as string, native: (sc.mood as string) ?? '' })),
          'scene mood',
        ),
        // rich 경로 shotDesign 자유서술(blocking·layers·focal·motion) → EN (S3c)
        translateRoughSpecsEn(resolvedSpecByShotId, targets.map((s) => s.shot_id as string)),
        deriveEnBatch(
          targetScenes.map((sc) => ({ id: sc.scene_id as string, native: (sc.time_of_day as string) ?? '' })),
          'scene time of day',
        ),
        // #name-en(2026-09-08, 오너 지시): 장소·인물 이름은 한 번 정해 저장한 영어 표기를 쓴다 — 요청마다 다시 번역하면
        //   표기가 흔들린다(실측 겨울_8: "Fairy Clan Chief" ↔ "Yojeong Sujang").
        sceneLocationLabelsEn(
          projectId,
          targetScenes.map((sc) => ({ scene_id: sc.scene_id as string, location: sc.location as string | null })),
        ),
        ensureEntityNamesEn(projectId, { characterIds: targetChars.map((c) => c.character_id as string) }).then((r) => r.characters),
        // 비-rich 엔진(writer-v2) 샷별 previz 연출 → EN (#v2-cell-dedup). rich 채택 샷은 제외.
        deriveEnBatch(
          targets.flatMap((s) => {
            if (resolvedSpecByShotId.has(s.shot_id as string)) return []
            const st = s.static_spec as {
              engine?: unknown
              composition?: unknown
              camera?: unknown
              blocking?: unknown
            } | null
            if (st?.engine !== 'writer-v2') return []
            return (['composition', 'camera', 'blocking'] as const)
              .filter((k) => typeof st[k] === 'string' && (st[k] as string).trim())
              .map((k) => ({ id: `${s.shot_id as string}|${k}`, native: st[k] as string }))
          }),
          'writer-v2 previz direction',
        ),
        // 무대 표지 라벨 → EN (정지 프롬프트 위생 2026-09-06): 무대 LLM 이 콘텐츠 언어로 라벨을 적으므로
        //   영어 셀의 배경 문장에 한국어가 섞이지 않게 번역. 키 = `${scene_id}|${landmark.id}`.
        //   #name-en: 표지 라벨도 첫 파생 뒤 scenes.stage.landmarks[].label_en 에 저장해 다시 쓴다.
        ensureStageLandmarkLabelsEn(
          projectId,
          targetScenes.map((sc) => ({ scene_id: sc.scene_id as string, stage: sc.stage })),
        ),
      ])
    // 프롬프트용 EN 이름 맵 — DB 조회 키(scene.location / characters id)는 원문 유지, 라벨만 EN.
    const nameEnMap = new Map(
      targetChars.map((c) => [
        c.character_id as string,
        nameEnById.get(c.character_id as string) ?? (c.name as string),
      ]),
    )

    // 그리드 청크 제출(#rough-grid): targets 를 열 수(perGrid)씩 묶어 그리드/스트립 1장씩 submit.
    //   템플릿(public asset)을 gpt-image-2/edit reference 로 — base URL 없으면(로컬 무터널) T2I 폴백
    //   (모델이 시트째 그림 — crop 비례 좌표가 근사라 dev 전용 저품질 경로. 프로덕션은 항상 edit).
    //   klein 전용 장치(seed 톤 고정·safeMode 프롬프트 축약·llm_rewrite)는 폐기 — instruction 모델이라
    //   불필요. give-up 게이트(반복 실패 자율 재생성 중단)는 위 선별에서 그대로 작동.
    // 템플릿은 앱 public URL(터널)이 아니라 스토리지에서 제공한다 — 터널이 죽으면 fal 이
    //   422 file_download_error 로 전량 실패하던 경로(2026-08-13). 자세한 이유는 template-asset.ts.
    // #sheet-formats(2026-08-17): 프로듀서 포맷 전용 시트 — 셀이 포맷 종횡비를 갖는 템플릿 +
    //   명시 캔버스(실측 4/4 수락). 레거시(horizontal·포맷 미상)는 종전 템플릿 + 'auto'
    //   (reference 비율 유지 — crop 좌표 정합의 핵심) 그대로: 검증된 동작 불변.
    const projectFormat = parseProjectFormat(
      (project.settings as { format?: unknown } | null)?.format,
    )
    const sheetGeom = sheetGeometry(gridVariant, projectFormat)
    const templateUrl = await templateAssetUrl(sheetGeom.templatePath.replace(/^\//, ''))

    // #creem-moderation(2026-10-11): 예약 RPC(rough-submit.ts) 전에 이번 호출이 쓸 사용자 글을 한 번에 검사한다 —
    //   샷 설명(EN 파생본)·연속성 제약·방향 칩만 보낸다. 그리드 템플릿(GRID_STYLE 의 'No clothing'·'no face' 등)은
    //   우리 고정 문구라 보내지 않는다(전송하면 우리 문구가 오탐을 만들고 글자 수만큼 단가가 붙는다).
    let moderation
    try {
      moderation = await assertUserTextAllowed(
        [
          ...targets.flatMap((s) => {
            const shotId = s.shot_id as string
            return [
              actionEnByShot.get(shotId) ?? (s.action_description as string) ?? '',
              ...parseCheckConstraints(s.check_notes),
            ]
          }),
          ...(styleHints ?? []),
        ],
        { projectId, kind: 'shot_rough_storyboard', userId: access.userId },
      )
    } catch (e) {
      const rejected = moderationRejectionResponse(e, { projectId, kind: 'shot_rough_storyboard', userId: access.userId })
      if (rejected) return rejected
      throw e
    }

    for (const chunk of cappedChunks) {
      const cells = chunk.map((s, ci) => {
        const shotId = s.shot_id as string
        const scene = sceneById.get(s.scene_id as string)
        const camera = (s.camera_config ?? {}) as { pan?: number }
        const lighting = (s.lighting_config ?? {}) as { position?: string }
        const cell = buildRoughGridCell(
          {
            shotType: (s.shot_type as string) ?? 'MS',
            actionDescription:
              actionEnByShot.get(shotId) ?? (s.action_description as string) ?? '',
            // #g4(2026-08-27): 사물은 이제 props 테이블에 살고 characters 에 없다.
            //   그래서 여기 오는 id 는 전부 사람이다 — 걸러낼 것이 없다.
            characterNames: ((s.characters as string[]) ?? []).map(
              (id) => nameEnMap.get(id) ?? nameById.get(id) ?? id,
            ),
            characterNameById: nameEnMap,
            location:
              (scene ? locEnByScene.get(scene.scene_id as string) : undefined) ??
              (scene?.location as string | undefined),
            locationDescription: locationDescForScene(scene as Record<string, unknown> | undefined),
            timeOfDay:
              (scene ? timeEnByScene.get(scene.scene_id as string) : undefined) ??
              (scene?.time_of_day as string | undefined),
            mood: scene
              ? moodEnByScene.get(scene.scene_id as string) ?? (scene.mood as string)
              : undefined,
            cameraPitch: camera.pan ?? null,
            focalLength: (s.focal_length as number | null) ?? null,
            aperture: (s.aperture as number | null) ?? null,
            lightPosition: lighting.position ?? null,
            durationSeconds: (s.duration_seconds as number | null) ?? null,
            spec: translatedSpecs.get(shotId) ?? null,
            // 정지 프롬프트 위생(2026-09-05): 무대 표지 + 화면 비율 → 시야 안 표지 배경 문장.
            stageLandmarks: scene
              ? stageLandmarksOf(scene.stage).map((l) => ({
                  ...l,
                  label: landmarkEnByKey.get(`${scene.scene_id as string}|${l.id}`) ?? l.label,
                }))
              : null,
            frameAspect: aspectRatioOf(projectFormat),
            previzDirection: v2PrevizDirectionOf(
              translatedSpecs.has(shotId) ? null : s.static_spec,
              shotId,
              previzEnByKey,
            ),
            styleHints,
          },
          shotId,
        )
        // shotCheck 채널1(#p2-wiring) 제약 + 이전 샷 연속성 줄(#n-1)을 START 꼬리에 첨부.
        //   #grid-shift: 연속성 줄은 그리드의 "첫 칸"에만 — 같은 시트 안 인접 칸은 모델이 옆
        //   칸을 직접 보며 그리므로 텍스트 참조가 중복이고, 과잉 참조가 칸 밀림을 유발했다.
        const constraints = parseCheckConstraints(s.check_notes)
        const contLine = ci === 0 ? buildCellContinuityLine(prevTextByShotId.get(shotId)) : null
        const extra = [
          contLine,
          constraints.length ? `Continuity constraints: ${constraints.join('; ')}` : null,
        ].filter(Boolean)
        return extra.length ? { ...cell, start: `${cell.start}. ${extra.join('. ')}` } : cell
      })

      let prompt = buildRoughGridPrompt(cells, gridVariant, { frameAxis: sheetGeom.frameAxis })
      if (styleHints?.length) prompt += `\n\nEmphasis for every panel: ${styleHints.join(', ')}.`
      if (!templateUrl) {
        prompt = `Create the storyboard sheet yourself on clean paper (no reference image available), matching the panel layout described below, then fill it.\n\n${prompt}`
      }

      // #blockout(2026-09-03, 무대 진단서 3번): 무대 배치(screen_layout)가 있는 샷이 하나라도 있으면 열별 START/END
      //   배치도 시트를 그려 두 번째 참조로 준다. 실패는 참조 없이 진행(로그) — 러프 생성을 막지 않는다.
      let blockoutUrl: string | null = null
      if (templateUrl) {
        try {
          const columns = chunk.map((s) => {
            const st = resolvedSpecByShotId.get(s.shot_id as string)?.staticSpec
            const lay = st?.screen_layout
            if (!lay) return { start: null, end: null }
            return columnFromLayout(lay, (st?.character_blocking ?? []).map((b) => b.character_id))
          })
          if (columns.some((c) => c.start)) {
            const { svg } = buildBlockoutSheetSvg(columns, { aspect: aspectRatioOf(projectFormat) })
            const png = await renderBlockoutPng(svg)
            const path = `${project.workspace_id}/${projectId}/rough-blockouts/${Date.now()}-${storageKeySegment(chunk[0].shot_id as string)}.png`
            const { error: upErr } = await mediaUpload(path, png, { contentType: 'image/png', upsert: true })
            if (upErr) throw upErr
            blockoutUrl = mediaPublicUrl(path) // 파일명에 시각이 있어 캐시 버스팅 불요
            // #derived-end(2026-09-08): 동작 문장에서 유도한 END 가 있는 열은 추정이라고 밝힌다(점선 캡슐).
            const estimatedColumns = chunk
              .map((s, i) => {
                const lay = resolvedSpecByShotId.get(s.shot_id as string)?.staticSpec?.screen_layout
                return lay?.end_derived && (lay.end_derived.camera || lay.end_derived.characters.length) ? i + 1 : 0
              })
              .filter((c) => c > 0)
            prompt = `${prompt}\n\n${buildBlockoutClause(chunk.length, { estimatedColumns })}`
          }
        } catch (e) {
          console.warn('[rough-storyboard] blockout sheet skipped:', e instanceof Error ? e.message : e)
          blockoutUrl = null
        }
      }
      const chunkShotIds = chunk.map((s) => s.shot_id as string)
      let result: Awaited<ReturnType<typeof submitRoughStoryboardGrid>>
      try {
        result = await submitRoughStoryboardGrid({
          projectId,
          workspaceId: project.workspace_id,
          userId: access.userId!,
          shotIds: chunkShotIds,
          gridVariant,
          force,
          snapshot: {
            prompt, gridVariant, shotIds: chunkShotIds, templateUrl,
            ...(blockoutUrl ? { blockoutUrl } : {}),
            sheet_format: sheetGeom.roughImageSize ? projectFormat : null,
          },
          // 완료 알림 주소는 여기서 만들지 않는다 — 예약 번호를 심어야 해서 예약을 하는 rough-submit 이 만든다.
          options: templateUrl
            ? {
                model: DEFAULT_EDIT_IMAGE_MODEL, prompt,
                reference_image_urls: blockoutUrl ? [templateUrl, blockoutUrl] : [templateUrl],
                ...(sheetGeom.roughImageSize ? { image_size: sheetGeom.roughImageSize } : {}),
              }
            : {
                model: DEFAULT_IMAGE_MODEL, prompt,
                aspect_ratio: (() => {
                  const [w, h] = sheetGeom.repaintCanvas.split('x').map(Number)
                  return w > h ? '16:9' : w < h ? '9:16' : '1:1'
                })(),
              },
          moderation,
        })
      } catch (err) {
        // 예약에서 자리 축(내 한도 · 모두의 자리)에 막혔다 — 사전 검사를 함께 통과한 다른 요청과 엇갈린 경우다(2026-09-11 감사).
        //   다른 생성 라우트와 같이 자리 없음(429)으로 답한다. 먼저 낸 묶음이 있으면 그대로 두고 막힌 샷은 남은 몫으로 돌려준다(리뷰 R4).
        //   그 밖의 거절 · 외부 접수 오류는 지금처럼 500 이다.
        const rejected = err instanceof RoughReservationError
          ? capacityReservationRejection(err.reason, { projectId, kind: 'shot_rough_storyboard', userId: access.userId })
          : null
        if (!rejected) throw err
        if (!submitted.length) return rejected
        break
      }
      for (const receipt of result.submitted) {
        if (submitted.some((item) => item.shotId === receipt.shotId)) continue
        submitted.push({ ...receipt, promptSource: translatedSpecs.get(receipt.shotId) ? 'shotDesign' : 'db_fallback', safeMode: false })
      }
      for (const shotId of result.exists) skipped.push({ shotId, reason: 'exists' })
    }

    // 예약 단계에서 다른 요청의 완료/부분 선점이 확인되면 미접수 대상은 다음 라운드에 남긴다.
    const settledDuringReservation = new Set(skipped.filter((item) => item.reason === 'exists').map((item) => item.shotId))
    remaining = eligible.filter((shot) => !submitted.some((item) => item.shotId === shot.shot_id) && !settledDuringReservation.has(shot.shot_id as string)).length
    const confirmationPending = submitted.some((item) => item.confirmationPending) || skipped.some((item) => item.confirmationPending)
    return NextResponse.json({ ok: true, data: { submitted, skipped, remaining, ...(confirmationPending ? { confirmationPending: true } : {}) } })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (debugProjectId) {
      await recordWriterObservabilityEvent(debugProjectId, 'route_failed', {
        error: msg.slice(0, 500),
      })
    }
    console.error('[writer/rough-storyboard]', msg)
    return NextResponse.json(
      { ok: false, error: { code: 'internal', message: msg } },
      { status: 500 },
    )
  }
}
