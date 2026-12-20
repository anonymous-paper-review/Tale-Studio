// 캐릭터 단일 뷰 생성 (crop 폐기 / front 통합, 2026-06-05)
//
// main = 정면 풀바디 대표 포트레이트(T2I, 이전 front 역할 겸함). back/sideLeft/sideRight = main 을
// reference 로 한 image-to-image(openai/gpt-image-2/edit). 한 번에 한 뷰만 생성한다 — 호출자(artist-store)가
// concurrency 를 제어하며 캐릭터/뷰 단위로 병렬 호출한다.
//
// DB 디자인 토큰(characters.appearance/costume + projects.design_tokens)으로 프롬프트 조립.
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { demoWriteBlock } from '@/lib/demo/guard-server'
import { requireProjectAccess } from '@/lib/api/guard'
import { falImageSubmit, type FalImageOptions } from '@/lib/writer/llm/fal'
import {
  confirmGenerationJobReceipt,
  countFailedJobsForTarget,
  hasQueuedCharacterViewJob,
  AUTO_GENERATION_GIVE_UP_THRESHOLD,
  listFailedCharacterViewJobs,
  rejectGenerationJobReservation,
  reserveGenerationJob,
  type GenerationJob,
  type GenerationJobActor,
} from '@/lib/generation-jobs'
import { checkGenerationCapacity } from '@/lib/generation-quota'
import { capacityReservationRejection, quotaRejectionResponse } from '@/lib/api/quota'
import { assertUserTextAllowed, moderatedSubmitInput } from '@/lib/moderation/creem'
import { moderationRejectionResponse, recordModerationPass } from '@/lib/api/moderation'
import { isDefiniteSubmitRejection } from '@/lib/fal/submit-rejection'
import { resolveWebhookUrl } from '@/lib/fal/webhook-url'
import {
  buildCharacterMainPrompt,
  buildCharacterTurnaroundPrompt,
  buildCharacterViewPrompt,
  type CharacterPromptInput,
  type DirectionalView,
} from '@/lib/artist/turnaround'
import {
  CHARACTER_VIEW_COLUMNS,
  CHARACTER_VIEW_KEYS,
  type CharacterViewKey,
} from '@/types/asset'
import { computeImageSourceHash, computeLookFingerprint } from '@/lib/image-provenance'
import { SAFE_RETRY_CAP } from '@/lib/artist/safe-retry'
import { applyStyleAnchor, resolveStyleAnchor } from '@/lib/style-anchor'
import { resolvePhotoLook } from '@/lib/style-facets/photo-look'
import { styleAnalysisPending } from '@/lib/style-facets/analysis-wait'
import { sheetIdentityReferences } from '@/lib/artist/source-image'
import { parseSeries, styleIdOf } from '@/lib/series/snapshot'
import { seriesCharacterReference, seriesStyleSample, seriesWorldLine } from '@/lib/series/redraw-reference'
import { resolveCharacterPromptInput, styleFromUserAnalysis } from '@/lib/artist/sheet-prompt-input'
import { templateAssetUrl } from '@/lib/storage/template-asset'
import { normalizeImageModelKey, resolveImageEndpoint } from '@/lib/image-models'
import { isChatTraceId } from '@/lib/chat-trace'
import { chatTraceBelongsToProject } from '@/lib/chat-trace-server'
import { firstDrawComicRef } from '@/lib/artist/comic-refs'
import { readComicRefs } from '@/lib/artist/comic-refs-server'

export const runtime = 'nodejs'
// submit만 하고 끝 — 실제 생성은 fal 큐에서 진행, 완료는 webhook(/poll reconcile)이 처리.
export const maxDuration = 60

// projects.design_tokens JSONB shape (008_svc_design_tokens.sql 주석 기준, 부분)
interface DesignTokens {
  l1?: {
    art_style?: string
    shape_language?: string
    line_quality?: string
    texture_philosophy?: string
    character_proportion?: string
  }
  palette?: { primary?: string; secondary?: string; accent?: string }
}

export async function POST(req: Request) {
  const demoBlocked = demoWriteBlock(req)
  if (demoBlocked) return demoBlocked
  try {
    const { projectId, characterId, appearanceKey, view, actor, instruction, safeMode, traceId, model: modelInput } =
      (await req.json()) as {
        projectId?: string
        characterId?: string
        appearanceKey?: string
        view?: CharacterViewKey
        actor?: string
        instruction?: string // 재생성 시 유저 델타(merge) — 룩 토대 위에 덮음(AC13).
        safeMode?: boolean // 모더레이션 우회 재시도(#A) — 직전 실패가 moderation-class 인 슬롯에만 적용.
        traceId?: string
        model?: string // 이미지 생성 모델 선택(image-models 레지스트리 키). 미지정/미상은 기본 모델.
      }
    // 선택 모델 정규화 — 유효하지 않으면 기본(DEFAULT_IMAGE_MODEL, #owner-default 2026-10-09: gpt-image-2).
    //   reference 유무에 따라 아래에서 t2i/edit 갈래를 고른다.
    const modelKey = normalizeImageModelKey(modelInput)
    if (!projectId || !characterId || !appearanceKey || !view) {
      return NextResponse.json(
        { error: 'Invalid request: projectId, characterId, appearanceKey, view required' },
        { status: 400 },
      )
    }
    if (traceId !== undefined && !isChatTraceId(traceId)) {
      return NextResponse.json({ error: 'Invalid request: traceId must be a UUID' }, { status: 400 })
    }
    // 소유자만 — 로그인만으로 남의 프로젝트 조작 가능하던 구멍 (#access-audit 2026-08-15)
    const access = await requireProjectAccess(req, projectId)
    if (!access.ok) return access.response
    if (!CHARACTER_VIEW_KEYS.includes(view)) {
      return NextResponse.json({ error: `Invalid view: ${view}` }, { status: 400 })
    }
    if (traceId && !(await chatTraceBelongsToProject(projectId, traceId))) {
      return NextResponse.json({ error: 'Invalid request: traceId does not belong to project' }, { status: 409 })
    }

    // 클라이언트 진입점 귀속 — 'chat'(글로벌 채팅 updates)만 구분, 그 외는 전부 'ui'.
    const jobActor: GenerationJobActor = actor === 'chat' ? 'chat' : 'ui'

    // 존재 및 소유권은 비용·중복 게이트보다 먼저 확인한다. 잘못된 모습 키가 다른 슬롯 응답으로 숨으면 안 된다.
    const { data: requestedAppearance, error: requestedAppearanceError } = await supabaseAdmin
      .from('character_appearances')
      .select('appearance_key, sheet_url')
      .eq('project_id', projectId)
      .eq('character_id', characterId)
      .eq('appearance_key', appearanceKey)
      .maybeSingle()
    if (requestedAppearanceError) throw requestedAppearanceError
    if (!requestedAppearance) {
      return NextResponse.json({ error: 'Appearance not found' }, { status: 404 })
    }

    // 빈칸만 채운다(architecture §5, #artist-main-authority 2026-09-03): 자율 생성(actor='auto')은 이 모습의 시트가
    //   이미 있으면 제출하지 않는다. 사람의 재생성(ui/chat)만 기존 시트를 참조로 다시 만든다.
    //   실측 겨울_5: 클라이언트가 구 컬럼(view_main)만 보고 Artist 진입마다 전 인물을 재제출 — 서버가 최종 방어선.
    if (actor === 'auto' && view === 'main' && typeof requestedAppearance.sheet_url === 'string' && requestedAppearance.sheet_url) {
      return NextResponse.json({ ok: true, skipped: true, reason: 'exists' })
    }

    // give-up 게이트: 자율 first-fill(actor='auto')은 같은 슬롯(캐릭터×뷰) 실패가 임계값 이상이면
    //   멈춘다(무한 재시도·fal 과금 차단). 사람의 명시적 재생성(ui/chat)은 통과 → 회복(architecture §5).
    if (actor === 'auto') {
      const failed = await countFailedJobsForTarget(projectId, 'character_view', {
        characterId,
        appearanceKey,
        column: CHARACTER_VIEW_COLUMNS[view],
      })
      if (failed >= AUTO_GENERATION_GIVE_UP_THRESHOLD) {
        console.warn(
          `[artist/generate-sheet] give-up: ${characterId}/${view} 실패 ${failed}회 누적 → 자동 생성 skip`,
        )
        return NextResponse.json({ ok: true, skipped: true, reason: 'gave_up', failed })
      }
    }

    // 중복 제출 가드(DB-authoritative): 같은 슬롯(캐릭터×뷰)에 이미 queued 잡이 있으면 새 fal 제출 생략.
    //   in-memory generatingViews 는 remount 에 소실되므로 서버 DB 가 진실. 온보딩 "진행" 재클릭/
    //   탭 복귀 시 in-flight 슬롯의 이중 과금을 막는다. 정당한 재생성(비-queued 슬롯)은 그대로 통과.
    if (await hasQueuedCharacterViewJob(projectId, characterId, appearanceKey, view)) {
      return NextResponse.json({ ok: true, status: 'queued', deduped: true, appearanceKey, view })
    }

    // safe-mode 자격/상한(#A): 요청 시 슬롯의 최근 실패를 본다 — moderation-class 실패에만 safe transform 적용,
    //   일반 실패는 원본 프롬프트로 재시도(충실도 보존). ui/chat 은 SAFE_RETRY_CAP 으로 비용 ceiling(give-up 미적용).
    let effectiveSafeMode = false
    if (safeMode === true) {
      const failures = await listFailedCharacterViewJobs(projectId)
      const slot = failures.find(
        (f) => f.characterId === characterId && f.appearanceKey === appearanceKey && f.view === view,
      )
      if (slot) {
        if ((jobActor === 'ui' || jobActor === 'chat') && slot.safeFailCount >= SAFE_RETRY_CAP) {
          return NextResponse.json({ ok: true, skipped: true, reason: 'capped', safeFailCount: slot.safeFailCount })
        }
        effectiveSafeMode = slot.moderation
      }
    }

    // 멀티유저 동시성 게이트: 유저 상한 + 전역 fal 슬롯(#global-semaphore). 둘 중 하나라도 차면 429.
    //   이미 있는 시트 · 포기 · 겹친 요청(그리는 중) · 순화 상한을 먼저 건너뛴 뒤에 본다(2026-10-27 오너 재확인) — 배경 라우트와 같은 까닭.
    const quota = await checkGenerationCapacity(access.userId!, 'image')
    if (!quota.ok) return quotaRejectionResponse(quota, { projectId, kind: 'character_view', userId: access.userId })

    // 1. 프로젝트, 캐릭터, 요청한 모습과 명시적 기본 모습을 로드한다.
    const [{ data: project }, { data: character }, { data: appearance }, { data: defaultAppearance }] =
      await Promise.all([
        supabaseAdmin
          .from('projects')
          .select('workspace_id, design_tokens, style_anchor_key, custom_style_anchor, series')
          .eq('id', projectId)
          .single(),
        supabaseAdmin
          .from('characters')
          .select('character_id, name, role, entity_type')
          .eq('project_id', projectId)
          .eq('character_id', characterId)
          .single(),
        supabaseAdmin
          .from('character_appearances')
          .select('appearance_key, is_default, appearance, costume, sheet_url, portrait_url, derived_from_url')
          .eq('project_id', projectId)
          .eq('character_id', characterId)
          .eq('appearance_key', appearanceKey)
          .maybeSingle(),
        supabaseAdmin
          .from('character_appearances')
          .select('appearance_key, is_default, appearance, costume, sheet_url, portrait_url')
          .eq('project_id', projectId)
          .eq('character_id', characterId)
          .eq('is_default', true)
          .maybeSingle(),
      ])
    if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    // 그림체 분석이 도는 동안은 그리지 않는다(2026-10-10 오너) — 분석이 끝나면 서버가 빈칸을 그린다. 화면은 대기 중인 요청처럼 조용히 끝낸다.
    if (styleAnalysisPending(project.custom_style_anchor)) {
      return NextResponse.json({ ok: true, status: 'queued', deduped: true, waitingForStyle: true, appearanceKey, view })
    }
    if (!character) return NextResponse.json({ error: 'Character not found' }, { status: 404 })
    if (!appearance) return NextResponse.json({ error: 'Appearance not found' }, { status: 404 })
    if (!defaultAppearance) {
      return NextResponse.json({ error: 'Default appearance not found' }, { status: 404 })
    }
    if (!appearance.is_default && !defaultAppearance.portrait_url) {
      return NextResponse.json(
        { error: 'Default appearance portrait is required for non-default appearance generation' },
        { status: 409 },
      )
    }
    const anchor = await resolveStyleAnchor(project)
    // 실사 계열의 사진 글(2026-11-23 오너) — 기준 그림 없이 그리는 실사 계열만.
    const photoLook = anchor ? null : await resolvePhotoLook(project)

    const dt = (project.design_tokens ?? {}) as DesignTokens
    // 입력 조립은 서버 초안(draft-trigger)과 공용 — 의상·디자인 토큰(앵커 시 매체어 정밀 드롭)·팔레트.
    const input: CharacterPromptInput = {
      ...resolveCharacterPromptInput({
        character: { name: character.name, role: character.role },
        appearance: { appearance: appearance.appearance, costume: appearance.costume },
        designTokens: dt,
        hasAnchor: !!anchor,
        styleFromAnalysis: styleFromUserAnalysis(project.custom_style_anchor),
      }),
      delta: typeof instruction === 'string' ? instruction : undefined,
      safeMode: effectiveSafeMode,
    }

    // 2. 프롬프트 + 모델 결정. 비기본 모습은 같은 캐릭터의 기본 모습 portrait만 정체성 기준으로 쓴다.
    const baseFaceUrl = appearance.is_default ? null : (defaultAppearance.portrait_url as string)
    const refMain = appearance.sheet_url as string | null
    // #image-to-artist: 사용자가 올린 원본(derived_from_url)이 있으면 시트의 정체성 참조 첫 자리다.
    //   만화 원고로 만든 작품은 사람이 붙인 사진이 없으면 그 인물이 나온 원작 칸을 같은 자리에 넣는다 — 기본 모습의 첫 시트만
    //   (자동 초안 첫 묶음 뒤를 이 화면이 이어 그린다, 2026-12-21 First Woman 시험). 다시 그리기는 직전 시트가 기준이다.
    const firstSheet = view === 'main' && appearance.is_default && !refMain
    const sourceImageUrl = typeof appearance.derived_from_url === 'string' && appearance.derived_from_url
      ? (appearance.derived_from_url as string)
      : firstSheet
        ? firstDrawComicRef(await readComicRefs(projectId), 'character', characterId, false)
        : null
    // 시리즈 다음 화(2026-10-26): 이어받았는데 이 화 시트가 아직 비어 있는 기본 모습만 앞 화 시트를 정체성 참조로 받는다 —
    //   그림체는 이 화 것이다(turnaround.ts hasSeriesSheet). 이 화 시트가 생긴 뒤의 재생성은 그 시트(refMain)가 정체성 기준이라
    //   앞 화 그림을 다시 싣지 않고, 기준 얼굴(비기본 모습) 경로도 이 화 기본 모습이 기준이다 — 그래서 앞 화 시트는 늘 참조의 마지막 장이다.
    const series = parseSeries((project as { series?: unknown }).series)
    const seriesSheetUrl = appearance.is_default && !refMain ? seriesCharacterReference(series, characterId) : null
    // 같은 그림체로 새로 나온 인물의 첫 시트(2026-10-27): 앞 화 다른 인물 시트를 그림체 견본으로 마지막 장에 붙인다(자동 초안과 같은 규칙).
    //   이 화 시트(refMain)가 생긴 뒤에는 그 시트가 기준이고, 그림체 기준 그림이 없는 그림체(실사)에는 붙이지 않는다.
    const styleSampleUrl =
      anchor && appearance.is_default && !refMain && !seriesSheetUrl
        ? seriesStyleSample(series, 'character', characterId, styleIdOf(project))
        : null
    // 새로 나온 인물(2026-10-27 오너 "가로 하자"): 앞 화 세계 한 줄을 그림 지시에 넣는다(그림체 · 참고 그림과 상관없이).
    const seriesWorld = seriesWorldLine(series, 'character', characterId)
    let submitOpts: FalImageOptions
    let styleAnchorMode: 'turnaround' | 'single' | null = null
    if (view === 'main') {
      const isPerson = character.entity_type !== 'object'
      if (isPerson) {
        // 사람 = 턴어라운드 시트: 캐릭터 모델시트 템플릿을 reference 로 넣어 그 레이아웃에
        //   캐릭터를 채우는 I2I(edit). 템플릿은 스토리지에서 온다 — 앱 public URL(터널)에 걸면
        //   터널이 죽을 때 fal 이 못 받아 전량 실패한다(template-asset.ts). 업로드 실패 시만 T2I 폴백.
        const templateUrl = await templateAssetUrl('character-template.png')
        // 선택 모델의 edit 갈래 — reference(템플릿·기준얼굴)를 실을 수 있는가. 미지원 모델은 isEdit=false.
        const { endpoint, isEdit } = resolveImageEndpoint(modelKey, !!templateUrl)
        if (templateUrl && isEdit) {
          styleAnchorMode = 'turnaround'
          // 정체성 참조: 템플릿(레이아웃) 다음으로 얼굴을 빌려주는 이미지들을 붙인다.
          //   - baseFaceUrl: 비기본 모습(젊은 시절 등)이 기본 모습 얼굴을 계승(#g4 연속성).
          //   - refMain(#reref 2026-08-31): 재생성 시 이 모습의 직전 시트 — 얼굴이 매번 바뀌는 것을 막는다.
          //     첫 생성(refMain 없음)은 템플릿만 — 기존 동작 그대로. 델타(instruction)가 우선이라 요청 변경은 반영된다.
          //   - sourceImageUrl(#image-to-artist 2026-09-17): 사용자가 올린 원본 — 있으면 정체성 참조 첫 자리(순서는 sheetIdentityReferences 와 같다).
          const identityRefs = [
            ...sheetIdentityReferences({ sourceImageUrl }),
            ...(baseFaceUrl ? [baseFaceUrl] : []),
            ...(refMain ? [refMain] : []),
            ...(seriesSheetUrl ? [seriesSheetUrl] : []),
            ...(styleSampleUrl ? [styleSampleUrl] : []),
          ]
          submitOpts = {
            model: endpoint,
            prompt: buildCharacterTurnaroundPrompt(input, {
              hasBaseFace: !!baseFaceUrl,
              hasPriorRender: !!refMain,
              hasSourceImage: !!sourceImageUrl,
              hasSeriesSheet: !!seriesSheetUrl,
              hasSeriesStyleSample: !!styleSampleUrl,
              seriesWorld,
              photoLook,
            }),
            // 템플릿이 첫 장(레이아웃 기준), 그 뒤가 정체성 이미지(기준얼굴·직전 시트).
            //   순서가 뒤바뀌면 모델이 얼굴 이미지를 레이아웃으로 오인한다.
            reference_image_urls: [templateUrl, ...identityRefs],
            // aspect_ratio 생략 → edit 모델이 템플릿 비율(≈16:9)을 따름
          }
        } else {
          // 비기본 모습은 기준 얼굴 참조가 필수 — reference 미지원 모델을 골랐거나 템플릿이 없으면 막는다.
          if (baseFaceUrl && !isEdit) {
            return NextResponse.json(
              { error: 'Selected image model does not support the identity reference required for a non-default appearance' },
              { status: 409 },
            )
          }
          if (baseFaceUrl) {
            throw new Error('character template is required for non-default appearance identity reference')
          }
          styleAnchorMode = 'single'
          submitOpts = {
            model: endpoint,
            prompt: buildCharacterTurnaroundPrompt(input, {
              seriesWorld,
              photoLook,
            }),
            aspect_ratio: '3:2',
          }
        }
      } else {
        styleAnchorMode = 'single'
        // 사물 = 단일 대표 포트레이트(1:1). reference 없음 → 선택 모델의 T2I 갈래.
        const { endpoint } = resolveImageEndpoint(modelKey, false)
        submitOpts = {
          model: endpoint,
          prompt: buildCharacterMainPrompt(input),
          aspect_ratio: '1:1',
        }
      }
    } else {
      const prompt = buildCharacterViewPrompt(input, view as DirectionalView)
      const references = [refMain, baseFaceUrl].filter((url): url is string => !!url)
      const { endpoint, isEdit } = resolveImageEndpoint(modelKey, references.length > 0)
      submitOpts = isEdit
        ? {
            model: endpoint,
            prompt,
            reference_image_urls: references,
          } // aspect_ratio 생략 → edit 모델이 reference 비율을 따른다.
        : { model: endpoint, prompt, aspect_ratio: '1:1' }
    }
    if (anchor && styleAnchorMode) {
      // facet 인물 조각(Figure rules · Priority)은 사람 시트에만 — 사물(소품) 시트는 인물이 없다(2026-10-08).
      const people = character.entity_type !== 'object'
      const anchored =
        styleAnchorMode === 'turnaround'
          ? applyStyleAnchor(anchor, submitOpts, 'turnaround', { pinAspectRatio: '16:9', people })
          : applyStyleAnchor(anchor, submitOpts, 'single', { people })
      submitOpts = anchored
    }

    // provenance(#57): 생성 입력(외모) 지문을 예약 시점에 함께 계산해 input_snapshot 에 동봉.
    //   착지 시 finalize 가 이 지문으로 character_image_candidates 행을 남긴다(분리 금지 — architecture §5).
    // 룩(전역 토큰 + 의상) 지문 — 룩 부재 시 null(레거시 동일). 룩 도착 후 룩 미반영 초안이 stale로 판정(AC6/7).
    const lookFingerprint = computeLookFingerprint(dt, appearance.costume, project.style_anchor_key)
    const inputSnapshot: Record<string, unknown> = {
      ...submitOpts,
      appearance_key: appearanceKey,
      source_hash: computeImageSourceHash(appearance.appearance, lookFingerprint),
      // 외형만의 지문(룩 무관) — look-pending vs edited 구분용(027). finalize 가 후보에 영속.
      appearance_hash: computeImageSourceHash(appearance.appearance, null),
      look_present: lookFingerprint != null,
      safe_mode: effectiveSafeMode,
      style_anchor_key: anchor?.key ?? null,
    }

    // #creem-moderation(2026-10-11): 프롬프트 확정 뒤·자리 예약 전에 사용자가 쓴 칸만 검사한다 — 막히면
    //   작업 행도 모델 제출도 없다. 시트 지시문·스타일 앵커 절은 보내지 않는다(우리 문구가 오탐을 만든다).
    let moderation
    try {
      moderation = await assertUserTextAllowed(
        [input.name, input.appearance, input.age, input.role, ...(input.costumes ?? []), input.delta],
        { projectId, kind: 'character_view', userId: access.userId },
      )
    } catch (e) {
      // 걸린 그림의 인물 이름을 거절 응답에 싣는다(2026-11-25 오너) — 거절은 작업 행을 남기지 않아
      //   카드에 배지가 없다. 이름은 위에서 이미 읽은 character 행에 있어 조회가 늘지 않는다.
      const name = typeof character.name === 'string' ? character.name : ''
      const rejected = moderationRejectionResponse(e, {
        projectId,
        kind: 'character_view',
        userId: access.userId,
        ...(name.trim() ? { target: { kind: 'character' as const, name } } : {}),
      })
      if (rejected) return rejected
      throw e
    }

    // 3. 자리 예약 — 완료 시 무엇을 갱신할지(target) 기록하고, 그 insert 로 자리를 확보한다.
    //   순서가 뒤집힌 이유(#generation-capacity-trigger 2026-09-14): 자리 판정은 DB 트리거가 네 축을
    //   원자적으로 한다. 제출이 먼저면 트리거가 거절하는 순간 이미 유료 요청이 나간 뒤다(감사 2026-09-11).
    const column = CHARACTER_VIEW_COLUMNS[view]
    let job: GenerationJob
    try {
      job = await reserveGenerationJob({
        projectId,
        // 확정 모델은 예약 시점에 이미 정해져 있다(submitOpts). confirm 이 receipt.model 로 덮는다.
        model: submitOpts.model ?? 'pending',
        kind: 'character_view',
        actor: jobActor,
        userId: access.userId!,
        workspaceId: project.workspace_id,
        provider: 'fal',
        inputSnapshot,
        chatTraceId: traceId ?? null,
        target: {
          workspaceId: project.workspace_id,
          characterId,
          appearanceKey,
          view,
          column,
        },
      })
    } catch (e) {
      // 트리거 자리 거절 → 사전 검사와 같은 429 + 축 관측. 그 외 오류는 기존 500 경로로 계속.
      const rejected = capacityReservationRejection(e, { projectId, kind: 'character_view', userId: access.userId })
      if (rejected) return rejected
      throw e
    }
    // #creem-moderation(2026-10-11): 통과한 검사는 작업 기록(관측 이벤트)에만 남긴다 — 생성 입력 스냅샷은
    //   같은 요구면 같은 내용이어야 해서 시각·검사 id 를 넣지 않는다.
    recordModerationPass(moderation, {
      projectId, kind: 'character_view', userId: access.userId, jobId: job.id,
    })

    // 4. fal 큐에 submit (비동기). 완료는 webhook(/poll reconcile)이 storage 업로드 + DB 갱신.
    try {
      // 외부 접수는 한 번뿐이다 — 응답을 잃은 호출을 SDK 재시도로 복제하면 같은 그림을 두 번 결제한다.
      // falKeyId: 트리거가 여유 있는 계정으로 바꿔 넣었을 수 있어 반드시 예약 행의 값으로 제출한다.
      const receipt = await falImageSubmit(
        // 완료 알림 주소에 예약한 작업 번호를 심는다(웹훅이 요청 번호 없이도 이 작업을 찾는다).
        moderatedSubmitInput({ ...submitOpts, webhookUrl: resolveWebhookUrl(job.id) }, moderation),
        { retry: false, falKeyId: job.fal_key_id },
      )
      try {
        await confirmGenerationJobReceipt(job.id, projectId, receipt)
      } catch (e) {
        // 이미 접수됐다 — 연결 저장 실패는 새 번호로 다시 발주할 근거가 아니다.
        console.error(
          '[artist/generate-sheet] accepted receipt could not be saved:',
          job.id,
          e instanceof Error ? e.message : String(e),
        )
      }
    } catch (e) {
      // 확정 거절(4xx)만 예약을 닫는다. 통신 오류·5xx 는 이미 접수됐을 수 있어 queued 예약을 남긴다.
      if (isDefiniteSubmitRejection(e)) {
        await rejectGenerationJobReservation(job.id, projectId, e instanceof Error ? e.message : String(e))
      }
      throw e
    }

    return NextResponse.json({ ok: true, jobId: job.id, status: 'queued', appearanceKey, view })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('[artist/generate-sheet]', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
