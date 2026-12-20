// writer v2Design 직후 artist 초안(인물 main 시트 + 로케이션 wide_shot) 서버사이드 트리거(C1).
//
// 원칙(#57 amend / architecture §5): 빈칸 채우기는 자율(멱등) — 차 있으면 skip. 차 있는 것 교체(재생성)는 사람만.
//   projects.design_tokens 존재가 하드 게이트다. 새 트리거 경로는 lookFingerprint=null / look_present=false 잡을 만들지 않는다.
//   대표 main 1장 + wide_shot 1장만 생성한다(4방향/추가 뷰는 사람 선별 이후 — 비용 튜닝).
// #ref-gate(2026-09-02, 실측 겨울_4): 옛 트리거는 프로듀서 출신 인물만 그렸고 writer 출신(오픈캐스트)은 Artist
//   탭에 들어가야 클라가 채웠다 — 그래서 writer 완료 직후 Director 로 가면 시트 0장인 채 실사가 돌았다.
//   시트는 writer 완료의 일부로 서버가 전 인물에 대해 시작한다(생성 순서의 근본 수리). 클라 자동 채움은
//   실패 회복용 폴백으로 남는다(queued 는 서버 dedupe, 완료분은 main 있음으로 skip).
//   모델은 Artist 와 같은 레지스트리 기본(#owner-default) — 예전 하드코딩 gpt-image-2 는 08-31 결정과 어긋났다.
//   프롬프트 입력도 라우트와 같은 조립(의상·디자인 토큰·팔레트 포함, sheet-prompt-input.ts).
import { supabaseAdmin } from '@/lib/supabase/admin'
import { falImageSubmit, type FalImageOptions } from '@/lib/writer/llm/fal'
import {
  confirmGenerationJobReceipt,
  hasQueuedCharacterViewJob,
  hasQueuedWorldShotJob,
  rejectGenerationJobReservation,
  reserveGenerationJob,
  type GenerationCapacityError,
  type GenerationJob,
} from '@/lib/generation-jobs'
import { isDefiniteSubmitRejection } from '@/lib/fal/submit-rejection'
import { resolveWebhookUrl } from '@/lib/fal/webhook-url'
import { buildCharacterTurnaroundPrompt } from '@/lib/artist/turnaround'
import { sheetIdentityReferences } from '@/lib/artist/source-image'
import { parseSeries, styleIdOf } from '@/lib/series/snapshot'
import {
  seriesCharacterReference,
  seriesLocationReference,
  seriesStyleSample,
  seriesWorldLine,
  withSeriesLocationReference,
  withSeriesLocationStyleSample,
  withSeriesWorld,
} from '@/lib/series/redraw-reference'
import { resolveCharacterPromptInput, styleFromUserAnalysis, type SheetDesignTokens } from '@/lib/artist/sheet-prompt-input'
import { DEFAULT_IMAGE_MODEL, resolveImageEndpoint } from '@/lib/image-models'
import { CHARACTER_VIEW_COLUMNS } from '@/types/asset'
import {
  computeImageSourceHash,
  computeLookFingerprint,
  computeWorldDescriptionHash,
  computeWorldImageSourceHash,
  type LookTokens,
} from '@/lib/image-provenance'
import { applyStyleAnchor, resolveStyleAnchor } from '@/lib/style-anchor'
import { resolvePhotoLook } from '@/lib/style-facets/photo-look'
import { styleDrawsWithoutReference } from '@/lib/style-facets/reference-image'
import { templateAssetUrl } from '@/lib/storage/template-asset'
import {
  buildWorldShotPromptForLocation,
  mapLocationRowToManifestLocation,
  type LocationRowForWorldPrompt,
} from '@/lib/artist/world-prompt'
import { submitWorldShotJob } from '@/lib/artist/world-submit'
import { recordWriterObservabilityEvent } from '@/lib/writer/debug-events'
import { checkGenerationCapacity } from '@/lib/generation-quota'
import { styleAnalysisPending } from '@/lib/style-facets/analysis-wait'
import { assertUserTextAllowed, moderatedSubmitInput } from '@/lib/moderation/creem'
import { recordModerationPass } from '@/lib/api/moderation'
import { triggerPropDrafts } from '@/lib/artist/prop-drafts'
import { characterSourceImage, locationComicReference } from '@/lib/artist/comic-refs'
import { comicRefOf, ensureComicRefs, type ComicRefs } from '@/lib/artist/comic-refs-server'

interface DraftCharacterRow {
  character_id: string
  name: string
  role: string | null
  costume: string | string[] | null
  entity_type: string | null
}

interface DraftAppearanceRow {
  character_id: string
  appearance_key: string
  appearance: string | null
  costume?: string[] | string | null
  sheet_url: string | null
  /** #image-to-artist: 사용자가 올린 원본(시트의 출처). 있으면 정체성 참조로 넣는다. */
  derived_from_url?: string | null
}

interface DraftLocationRow extends LocationRowForWorldPrompt {
  location_id: string
  name: string
  visual_description: string | null
  style_description: string | null
  lighting_direction: string | null
  lighting_sources: string[] | null
  time_of_day: string | null
  purpose: string | null
  props: string[] | null
  wide_shot: string | null
}

export interface DraftTriggerResult {
  submitted: number
  skipped: number
  failed: number
}

/**
 * 트리거 자리 거절(#generation-capacity-trigger 2026-09-14)인지 — 예약 선행이라 초안마다 개별 판정을
 *   받는다. 거절된 초안은 실패가 아니라 "혼잡으로 건너뜀"이다(다음 자율 경로가 같은 빈칸을 다시 채운다).
 *   instanceof 대신 name 으로 보는 이유: 예약을 목으로 바꾼 테스트 경계를 넘어도 같은 판정이어야 한다
 *   (api/quota.ts 가 트리거 예외를 message 로 읽는 것과 같은 이유).
 */
function capacityRejectionOf(error: unknown): GenerationCapacityError | null {
  return error instanceof Error && error.name === 'GenerationCapacityError'
    ? (error as GenerationCapacityError)
    : null
}

export interface AssetDraftTriggerResult {
  skipped_no_look?: true
  /** 그림체 분석이 도는 중이라 미뤘다(2026-10-10) — 분석 창구가 끝날 때 다시 부른다. */
  deferred_style_analysis?: true
  characters: DraftTriggerResult
  worlds: DraftTriggerResult
  /** 소품 그림 첫 그림(D7 2026-11-22) — 인물 · 배경 다음. 앞에서 멈춘 경우(그림체 없음 · 분석 중 · 자리 없음)에는 없다. */
  props?: DraftTriggerResult
}

/**
 * 프로젝트 인물(사람) 전원의 대표 main 초안을 서버에서 생성(빈칸만, 멱등). v2Design 직후 1회.
 *   (#ref-gate 2026-09-02: 프로듀서 출신만 → 전 인물. writer 출신도 Director 진입 전에 시트가 있어야 한다.)
 *   멱등 3조건 — 하나라도 참이면 skip:
 *     (a) 기본 모습의 sheet_url 이미 존재(차 있음 — 교체는 사람만),
 *     (b) 기본 모습 main 슬롯 character_image_candidates 이미 존재,
 *     (c) 기본 모습 main 슬롯에 status=queued character_view 잡 존재(submit~finalize 윈도우 재핸드오프 중복 차단).
 *   각 캐릭터 submit 실패는 흡수(throw 금지) — 자동 재시도 루프 없음, 클라가 generation_jobs 에러를 배지로 표시(AC4).
 */
export async function triggerCharacterDrafts(
  projectId: string,
  /** 만화 원작 칸(2026-12-20 오너) — 만화 원고로 만든 작품만 있다. 없으면 지금 그대로. */
  comicRefs: ComicRefs | null = null,
): Promise<DraftTriggerResult> {
  const result: DraftTriggerResult = { submitted: 0, skipped: 0, failed: 0 }
  try {
    const [{ data: chars }, { data: appearances, error: appearancesError }, { data: project }] = await Promise.all([
      supabaseAdmin
        .from('characters')
        .select('character_id, name, role, costume, entity_type')
        .eq('project_id', projectId),
      supabaseAdmin
        .from('character_appearances')
        .select('character_id, appearance_key, appearance, costume, sheet_url, derived_from_url')
        .eq('project_id', projectId)
        .eq('is_default', true),
      supabaseAdmin
        .from('projects')
        .select('design_tokens, workspace_id, style_anchor_key, custom_style_anchor, series')
        .eq('id', projectId)
        .maybeSingle(),
    ])
    if (appearancesError) throw appearancesError
    if (!chars?.length) return result

    // v2Design trigger path is gated by triggerAssetDrafts, so design_tokens should be present here.
    const designTokens = (project?.design_tokens ?? null) as LookTokens | null

    if (designTokens == null) {
      // 방어(R1): 룩 부재 시 look_present=false 잡 생성 금지. 정상 경로는 triggerAssetDrafts 가 이미 게이트하지만,
      //   직접 호출/오용도 안전하게 skip 처리한다.
      console.warn(`[draft-trigger] ${projectId} — design_tokens absent, skipping character drafts (defense gate)`)
      return { submitted: 0, skipped: chars.length, failed: 0 }
    }
    const anchor = await resolveStyleAnchor(project)
    // 실사 계열의 사진 글(2026-11-23 오너) — 단추로 그리는 시트(generate-sheet)와 같은 규칙.
    const photoLook = anchor ? null : await resolvePhotoLook(project)
    // 시리즈 다음 화(2026-10-26): 이어받았는데 이 화 시트가 비어 있는 인물은 앞 화 시트를 정체성 참고로 넣어 이 화 그림체로 다시 그린다.
    const series = parseSeries((project as { series?: unknown } | null)?.series)
    const defaultAppearances = new Map<string, DraftAppearanceRow>()
    for (const appearance of appearances ?? []) {
      const row = appearance as DraftAppearanceRow
      if (defaultAppearances.has(row.character_id)) {
        throw new Error(`Character ${row.character_id} has multiple default appearances`)
      }
      defaultAppearances.set(row.character_id, row)
    }

    for (const c of chars as DraftCharacterRow[]) {
      if (c.entity_type === 'object') {
        result.skipped++
        continue
      }
      const defaultAppearance = defaultAppearances.get(c.character_id)
      if (!defaultAppearance) {
        result.failed++
        console.error(`[draft-trigger] ${projectId}/${c.character_id}: default appearance missing`)
        continue
      }
      // (a) 대표 이미지 이미 있음
      if (defaultAppearance.sheet_url) {
        result.skipped++
        continue
      }
      // (b) main 후보 이미 존재
      const { data: existingCandidate } = await supabaseAdmin
        .from('character_image_candidates')
        .select('id')
        .eq('project_id', projectId)
        .eq('character_id', c.character_id)
        .eq('appearance_key', defaultAppearance.appearance_key)
        .eq('view', 'main')
        .limit(1)
      if (existingCandidate && existingCandidate.length > 0) {
        result.skipped++
        continue
      }
      // (c) main 슬롯 queued 잡 존재
      if (await hasQueuedCharacterViewJob(projectId, c.character_id, defaultAppearance.appearance_key, 'main')) {
        result.skipped++
        continue
      }

      try {
        const lookFingerprint = computeLookFingerprint(designTokens, c.costume, project?.style_anchor_key ?? null)
        // 턴어라운드 시트: 캐릭터 템플릿(public asset)을 reference 로 넣은 I2I(edit) — 버튼 경로(generate-sheet)와 정합.
        // base URL 없으면 동일 프롬프트 T2I(3:2) 폴백.
        // 라우트(generate-sheet)와 같은 입력 조립 — 의상·디자인 토큰·팔레트까지(sheet-prompt-input.ts).
        const promptInput = resolveCharacterPromptInput({
          character: { name: c.name, role: c.role },
          appearance: {
            appearance: defaultAppearance.appearance,
            costume: defaultAppearance.costume ?? c.costume,
          },
          designTokens: designTokens as unknown as SheetDesignTokens,
          hasAnchor: !!anchor,
          styleFromAnalysis: styleFromUserAnalysis(project?.custom_style_anchor),
        })
        // #image-to-artist: 사용자가 올린 원본(derived_from_url)이 있으면 시트의 정체성 참조로 넣는다(버튼 경로와 같은 규칙).
        //   만화 원고로 만든 작품은 사람이 붙인 사진이 없으면 그 인물이 나온 원작 칸을 같은 자리에 넣는다(2026-12-20 오너).
        const sourceImageUrl = characterSourceImage(
          typeof defaultAppearance.derived_from_url === 'string' && defaultAppearance.derived_from_url ? defaultAppearance.derived_from_url : null,
          comicRefOf(comicRefs, 'character', c.character_id),
        )
        // 앞 화 시트는 정체성 참고의 마지막 장이다(turnaround.ts 의 'the LAST reference image' 계약) — 사용자 원본이 있으면 그 뒤에 온다.
        const seriesSheetUrl = seriesCharacterReference(series, c.character_id)
        // 템플릿은 스토리지에서 (template-asset.ts 주석 참고).
        const templateUrl = await templateAssetUrl('character-template.png')
        // 같은 그림체로 새로 나온 인물(2026-10-27): 앞 화 다른 인물의 시트를 그림체 견본으로 마지막 장에 붙인다.
        //   그림체 기준 그림이 있고(실사 제외) 템플릿이 있는 참고 그림 경로에서만 — T2I 폴백은 참고 그림이 없어 견본을 말하지 않는다.
        const styleSampleUrl =
          anchor && templateUrl && !seriesSheetUrl ? seriesStyleSample(series, 'character', c.character_id, styleIdOf(project ?? {})) : null
        const prompt = buildCharacterTurnaroundPrompt(promptInput, {
          hasSourceImage: !!sourceImageUrl,
          hasSeriesSheet: !!seriesSheetUrl,
          hasSeriesStyleSample: !!styleSampleUrl,
          seriesWorld: seriesWorldLine(series, 'character', c.character_id),
          photoLook,
        })
        // 모델 = Artist 기본(레지스트리) — 템플릿이 있으면 edit 갈래, 없으면 T2I 폴백.
        //   템플릿이 첫 장(레이아웃 기준), 그 뒤가 정체성 이미지(출처 원본). 순서가 뒤바뀌면 모델이 원본을 레이아웃으로 오인한다.
        let submitOpts: FalImageOptions = templateUrl
          ? {
              model: resolveImageEndpoint(DEFAULT_IMAGE_MODEL, true).endpoint,
              prompt,
              reference_image_urls: [
                templateUrl,
                ...sheetIdentityReferences({ sourceImageUrl }),
                ...(seriesSheetUrl ? [seriesSheetUrl] : []),
                ...(styleSampleUrl ? [styleSampleUrl] : []),
              ],
            }
          : { model: resolveImageEndpoint(DEFAULT_IMAGE_MODEL, false).endpoint, prompt, aspect_ratio: '3:2' }
        if (anchor) {
          // 사람 시트(사물은 위에서 건너뛴다) — facet 인물 조각을 싣는다(2026-10-08).
          const anchored = templateUrl
            ? applyStyleAnchor(anchor, submitOpts, 'turnaround', { pinAspectRatio: '16:9', people: true })
            : applyStyleAnchor(anchor, submitOpts, 'single', { people: true })
          submitOpts = anchored
        }
        // #creem-moderation(2026-10-11): 자동 초안도 사람이 누른 것과 같은 검사를 거친다 — 사용자가 쓴 칸만
        //   보내고, 막히면 이 초안은 자리 예약 없이 실패로 닫는다(자동 재시도 없음).
        const moderation = await assertUserTextAllowed(
          [promptInput.name, promptInput.appearance, promptInput.age, promptInput.role, ...(promptInput.costumes ?? [])],
          { projectId, kind: 'character_view', userId: null },
        )
        // 자리 예약이 먼저다(#generation-capacity-trigger 2026-09-14) — 제출을 먼저 하면 트리거가 기록을
        //   거절하는 순간 이미 유료 요청이 나간 뒤다. 묶음 전에 한 번 보는 사전 검사만으로는
        //   초안 4장이 한 칸에 들어가는 것을 막지 못했다(감사 2026-09-11) — 이제 초안마다 개별 판정이다.
        let job: GenerationJob
        try {
          job = await reserveGenerationJob({
            projectId,
            // 확정 모델은 예약 시점에 이미 정해져 있다. confirm 이 receipt.model 로 덮는다.
            model: submitOpts.model ?? 'pending',
            kind: 'character_view',
            actor: 'writer',
            provider: 'fal',
            inputSnapshot: {
              model: submitOpts.model ?? 'pending',
              prompt: submitOpts.prompt,
              ...(submitOpts.reference_image_urls
                ? { reference_image_urls: submitOpts.reference_image_urls }
                : {}),
              ...(submitOpts.aspect_ratio ? { aspect_ratio: submitOpts.aspect_ratio } : {}),
              source_hash: computeImageSourceHash(defaultAppearance.appearance, lookFingerprint),
              // 외형만의 지문(룩 무관) — look-pending vs edited 구분용(027).
              appearance_hash: computeImageSourceHash(defaultAppearance.appearance, null),
              look_present: lookFingerprint != null,
              style_anchor_key: anchor?.key ?? null,
            },
            target: {
              workspaceId: project?.workspace_id ?? undefined,
              characterId: c.character_id,
              appearanceKey: defaultAppearance.appearance_key,
              view: 'main',
              column: CHARACTER_VIEW_COLUMNS.main,
            },
          })
          // #creem-moderation(2026-10-11): 통과한 검사는 작업 기록(관측 이벤트)에만 남긴다 — 스냅샷은
          //   같은 요구면 같은 내용이어야 해서(채팅·화면 동일성) 시각·검사 id 를 넣지 않는다.
          recordModerationPass(moderation, {
            projectId, kind: 'character_view', userId: null, jobId: job.id,
          })
        } catch (error) {
          const capacity = capacityRejectionOf(error)
          if (!capacity) throw error
          // 혼잡으로 건너뜀 — 자동 재시도는 없다. 다른 초안은 그대로 진행한다.
          result.skipped++
          await recordWriterObservabilityEvent(projectId, 'asset_trigger_blocked', {
            source: 'writer_v2_design',
            reason: 'capacity',
            axis: capacity.axis,
            queued: capacity.queued,
            limit: capacity.limit,
            kind: 'character_view',
            characterId: c.character_id,
            view: 'main',
          })
          continue
        }
        await recordWriterObservabilityEvent(projectId, 'fal_submit_started', {
          source: 'writer_v2_design',
          kind: 'character_view',
          characterId: c.character_id,
          view: 'main',
        })
        let falResult: { request_id: string; model: string; fal_key_id: string }
        try {
          // 외부 접수는 한 번뿐 — 예약이 자리를 잡고 있으니 재시도는 같은 그림의 이중 발주다.
          //   falKeyId 는 반드시 예약 행의 값 — 트리거가 여유 있는 계정으로 바꿔 넣었을 수 있다.
          falResult = await falImageSubmit(
            // 완료 알림 주소에 예약한 작업 번호를 심는다.
            moderatedSubmitInput({ ...submitOpts, webhookUrl: resolveWebhookUrl(job.id) }, moderation),
            { retry: false, falKeyId: job.fal_key_id },
          )
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          const rejected = isDefiniteSubmitRejection(error)
          await recordWriterObservabilityEvent(projectId, 'fal_submit_failed', {
            source: 'writer_v2_design',
            kind: 'character_view',
            characterId: c.character_id,
            view: 'main',
            error: message,
            confirmationPending: !rejected,
          })
          // 확정 거절(4xx)만 예약을 닫는다. 통신 오류·5xx 는 이미 접수됐을 수 있어 queued 로 남긴다.
          if (rejected) await rejectGenerationJobReservation(job.id, projectId, message)
          throw error
        }
        const { request_id, model, fal_key_id } = falResult
        try {
          await confirmGenerationJobReceipt(job.id, projectId, { request_id, model, fal_key_id })
        } catch (error) {
          // 이미 접수됐다 — 연결 저장 실패는 새 번호로 다시 발주할 근거가 아니다.
          console.error(
            `[draft-trigger] ${projectId}/${c.character_id}:main accepted receipt could not be saved:`,
            error instanceof Error ? error.message : String(error),
          )
        }
        await recordWriterObservabilityEvent(
          projectId,
          'fal_submit_accepted',
          {
            source: 'writer_v2_design',
            kind: 'character_view',
            characterId: c.character_id,
            view: 'main',
            model,
            requestId: request_id,
          },
          { generationJobId: job.id },
        )
        result.submitted++
      } catch (e) {
        // 실패 흡수(AC4) — 자동 재시도 루프 금지. 클라가 generation_jobs 에러를 카드 배지로 표시.
        result.failed++
        await recordWriterObservabilityEvent(projectId, 'route_failed', {
          source: 'writer_v2_design',
          kind: 'character_view',
          characterId: c.character_id,
          view: 'main',
          error: e instanceof Error ? e.message : String(e),
        })
        console.error(
          `[draft-trigger] ${projectId}/${c.character_id}:main submit failed:`,
          e instanceof Error ? e.message : e,
        )
      }
    }
  } catch (e) {
    // 전체 흡수 — 핸드오프/파이프라인을 막지 않는다(best-effort).
    console.error(
      `[draft-trigger] ${projectId} failed:`,
      e instanceof Error ? e.message : e,
    )
  }
  console.log(
    `[draft-trigger] ${projectId} — submitted ${result.submitted}, skipped ${result.skipped}, failed ${result.failed}`,
  )
  return result
}

/**
 * 프로젝트 로케이션 wide_shot 초안을 서버에서 생성(빈칸만, 멱등). v2Design 직후 1회.
 *   멱등 2조건 — wide_shot 이 비어있는 행만 select 하고, 같은 슬롯 queued world_shot 잡이 있으면 skip.
 *   각 로케이션 submit 실패는 흡수(throw 금지) — status.assets stalled/retry path 가 회복한다.
 */
export async function triggerWorldDrafts(
  projectId: string,
  /** 만화 원작 칸(2026-12-20 오너) — 만화 원고로 만든 작품만 있다. 없으면 지금 그대로. */
  comicRefs: ComicRefs | null = null,
): Promise<DraftTriggerResult> {
  const result: DraftTriggerResult = { submitted: 0, skipped: 0, failed: 0 }
  try {
    const [{ data: locations }, { data: project }] = await Promise.all([
      supabaseAdmin
        .from('locations')
        .select(
          'location_id, name, visual_description, style_description, lighting_direction, lighting_sources, time_of_day, purpose, props, wide_shot',
        )
        .eq('project_id', projectId)
        .is('wide_shot', null),
      supabaseAdmin
        .from('projects')
        .select('workspace_id, style_anchor_key, custom_style_anchor, series')
        .eq('id', projectId)
        .maybeSingle(),
    ])
    if (!locations?.length) return result

    const anchor = await resolveStyleAnchor(project)
    // 시리즈 다음 화(2026-10-26): 이어받았는데 이 화 와이드샷이 비어 있는 배경은(위 조회가 빈 것만 가지고 온다)
    //   앞 화 와이드샷을 참고 그림으로 넣어 이 화 그림체로 다시 그린다.
    const series = parseSeries((project as { series?: unknown } | null)?.series)
    // 기준 그림 없이 그리는 그림체(실사, 2026-10-13 오너)의 배경은 글자 금지 줄과 16:9 크기로 그린다(generate-world 와 같은 규칙).
    const styleWithoutReference = !anchor && (await styleDrawsWithoutReference(project))
    const photoLook = anchor ? null : await resolvePhotoLook(project)

    for (const location of locations as DraftLocationRow[]) {
      if (location.wide_shot) {
        result.skipped++
        continue
      }
      if (await hasQueuedWorldShotJob(projectId, location.location_id, 'wide_shot')) {
        result.skipped++
        continue
      }

      try {
        const builtPrompt = buildWorldShotPromptForLocation(
          mapLocationRowToManifestLocation(location),
          null,
          null,
          'wideShot',
        )
        const seriesWideShotUrl = seriesLocationReference(series, location.location_id)
        // 같은 그림체로 새로 나온 배경(2026-10-27): 앞 화 다른 배경 한 장을 그림체 견본으로 붙인다(그림체 기준 그림이 있을 때만).
        const styleSampleUrl =
          anchor && !seriesWideShotUrl ? seriesStyleSample(series, 'location', location.location_id, styleIdOf(project ?? {})) : null
        // 새로 나온 배경(2026-10-27 오너 "가로 하자"): 앞 화 세계 한 줄을 그림 지시 끝에 더한다(그림체와 상관없이).
        const world = seriesWorldLine(series, 'location', location.location_id)
        // 만화 원고로 만든 작품(2026-12-20 오너): 그 장소가 나온 원작 칸을 마지막 참고 그림으로 넣어 장소만 따라 다시 그린다.
        //   앞 화 그림(시리즈)이 있거나 그림체 견본이 붙으면 넣지 않는다 — "마지막 참고 그림" 자리가 겹친다.
        const comicPlace = styleSampleUrl ? null : locationComicReference(seriesWideShotUrl, comicRefOf(comicRefs, 'location', location.location_id))
        const newPlacePrompt = styleSampleUrl ? withSeriesLocationStyleSample(builtPrompt) : comicPlace ? comicPlace.prompt(builtPrompt) : builtPrompt
        // #creem-moderation(2026-10-11): 검사는 이야기에서 나온 배경 설명만 본다 — 사람 금지 절·샷 종류
        //   꼬리말(wide shot, panoramic)은 우리 문구라 보내지 않는다.
        const moderation = await assertUserTextAllowed(
          [
            location.name,
            location.visual_description,
            location.style_description,
            location.purpose,
            ...(location.props ?? []),
          ],
          { projectId, kind: 'world_shot', userId: null },
        )
        await recordWriterObservabilityEvent(projectId, 'fal_submit_started', {
          source: 'writer_v2_design',
          kind: 'world_shot',
          locationId: location.location_id,
          view: 'wide_shot',
        })
        let job: Awaited<ReturnType<typeof submitWorldShotJob>>
        try {
          job = await submitWorldShotJob({
            projectId,
            locationId: location.location_id,
            column: 'wide_shot',
            prompt: seriesWideShotUrl
              ? withSeriesLocationReference(builtPrompt)
              : world
                ? withSeriesWorld(newPlacePrompt, world)
                : newPlacePrompt,
            aspectRatio: '16:9',
            sourceHash: computeWorldImageSourceHash(builtPrompt),
            // 약속 B7: 자동 초안도 설명 해시를 남겨야 뒤에 설명이 바뀌었을 때 "설명 바뀜"을 판정할 수 있다.
            descriptionHash: computeWorldDescriptionHash(location.visual_description),
            referenceImageUrls: seriesWideShotUrl ? [seriesWideShotUrl] : comicPlace ? comicPlace.urls : null,
            styleSampleUrl,
            actor: 'writer',
            workspaceId: project?.workspace_id ?? undefined,
            anchor,
            styleWithoutReference,
            photoLook,
            moderation,
          })
        } catch (error) {
          const capacity = capacityRejectionOf(error)
          if (capacity) {
            // 자리가 없어 예약이 거절됐다 — 이 배경은 혼잡으로 건너뛰고 다른 초안은 계속한다.
            result.skipped++
            await recordWriterObservabilityEvent(projectId, 'asset_trigger_blocked', {
              source: 'writer_v2_design',
              reason: 'capacity',
              axis: capacity.axis,
              queued: capacity.queued,
              limit: capacity.limit,
              kind: 'world_shot',
              locationId: location.location_id,
              view: 'wide_shot',
            })
            continue
          }
          await recordWriterObservabilityEvent(projectId, 'fal_submit_failed', {
            source: 'writer_v2_design',
            kind: 'world_shot',
            locationId: location.location_id,
            view: 'wide_shot',
            error: error instanceof Error ? error.message : String(error),
          })
          throw error
        }
        await recordWriterObservabilityEvent(
          projectId,
          'fal_submit_accepted',
          {
            source: 'writer_v2_design',
            kind: 'world_shot',
            locationId: location.location_id,
            view: 'wide_shot',
            model: job.model,
            requestId: job.request_id,
          },
          { generationJobId: job.id },
        )
        result.submitted++
      } catch (e) {
        result.failed++
        await recordWriterObservabilityEvent(projectId, 'route_failed', {
          source: 'writer_v2_design',
          kind: 'world_shot',
          locationId: location.location_id,
          view: 'wide_shot',
          error: e instanceof Error ? e.message : String(e),
        })
        console.error(
          `[draft-trigger] ${projectId}/${location.location_id}:wide_shot submit failed:`,
          e instanceof Error ? e.message : e,
        )
      }
    }
  } catch (e) {
    console.error(
      `[draft-trigger] ${projectId} world failed:`,
      e instanceof Error ? e.message : e,
    )
  }
  console.log(
    `[draft-trigger] ${projectId} worlds — submitted ${result.submitted}, skipped ${result.skipped}, failed ${result.failed}`,
  )
  return result
}

function zeroDraftResult(): DraftTriggerResult {
  return { submitted: 0, skipped: 0, failed: 0 }
}

/**
 * 서버 초안 트리거 진입 전 용량 사전 점검(#B, 2026-09-02 관문 복원 범위 확장) — 이 트리거는
 *   자율 잡이라(사람이 안 누른다) 429 관측이 없으면 다른 생성이 슬롯을 다 쓴 상태에서도
 *   조용히 실패한다. 막힌 상태면 제출 전역을 스킵하고 asset_trigger_blocked(reason:'quota')
 *   이벤트로 기록한다.
 *   회복 경로는 기존 그대로: artist 탭 진입(autoGenerateBaseImages 자동) + 재시도(retry-drafts 버튼) —
 *   이 트리거가 이번엔 채우지 못한 빈칸 생성은 그 경로가 다음 번에 다시 도달해 자율적으로 채운다(멱등).
 */
async function checkAssetDraftCapacity(
  projectId: string,
  workspaceId: string,
): Promise<boolean> {
  try {
    const { data: workspace, error } = await supabaseAdmin
      .from('workspaces')
      .select('owner_id')
      .eq('id', workspaceId)
      .maybeSingle()
    if (error) throw error
    const ownerId = workspace?.owner_id as string | undefined
    if (!ownerId) return true // 사용자를 식별할 수 없으면 fail-open(관측 없어도 생성은 허용)
    const quota = await checkGenerationCapacity(ownerId, 'image')
    if (!quota.ok) {
      await recordWriterObservabilityEvent(projectId, 'asset_trigger_blocked', {
        source: 'writer_v2_design',
        reason: 'quota',
        scope: quota.scope,
        queued: quota.queued,
        limit: quota.limit,
      })
      return false
    }
    return true
  } catch {
    return true // 조회 진단 실패는 fail-open — 진단 장애가 파이프라인을 막으면 안 된다.
  }
}

/**
 * opts.afterStyleAnalysis — 그림체 분석 창구가 끝(성공 · 실패)을 알리며 부른 것(2026-10-10 오너). 분석 대기 표시가 남아 있어도 그린다.
 *   그 밖의 부름(Writer v2Design · 재시도 버튼)은 분석이 도는 동안 미루고 기다리지 않고 돌아간다 — Writer 는 멈추지 않는다.
 */
export async function triggerAssetDrafts(
  projectId: string,
  opts: { afterStyleAnalysis?: boolean } = {},
): Promise<AssetDraftTriggerResult> {
  const zero = () => zeroDraftResult()
  const source = opts.afterStyleAnalysis ? 'style_analysis_done' : 'writer_v2_design'
  await recordWriterObservabilityEvent(projectId, 'asset_trigger_started', { source })
  let workspaceId: string | null = null
  let customStyleAnchor: unknown = null
  let storedStage: string | null = null
  try {
    const { data: project, error } = await supabaseAdmin
      .from('projects')
      .select('design_tokens, workspace_id, custom_style_anchor, current_stage')
      .eq('id', projectId)
      .maybeSingle()

    if (error) throw error
    if (project?.design_tokens == null) {
      console.warn('[v2design-trigger] design_tokens absent — skipping (stalled path)')
      await recordWriterObservabilityEvent(projectId, 'asset_trigger_blocked', {
        source,
        reason: 'design_tokens_absent',
      })
      return { skipped_no_look: true, characters: zero(), worlds: zero() }
    }
    workspaceId = (project.workspace_id as string | undefined) ?? null
    customStyleAnchor = (project as { custom_style_anchor?: unknown }).custom_style_anchor ?? null
    storedStage = (project as { current_stage?: string | null }).current_stage ?? null
  } catch (e) {
    console.warn(
      '[v2design-trigger] design_tokens absent — skipping (stalled path)',
      e instanceof Error ? e.message : e,
    )
    await recordWriterObservabilityEvent(projectId, 'asset_trigger_blocked', {
      source,
      reason: 'design_tokens_lookup_failed',
    })
    return { skipped_no_look: true, characters: zero(), worlds: zero() }
  }

  // 콘티(O1 오너 2026-11-26 "콘티를 Artist 앞에"): 산문을 확정하면 디자인 · 씬 · 샷 나누기가 바로 돌지만 인물 · 배경 그림은
  //   Artist [만들기]가 그린다("Artist [만들기]는 그림만"). 저장 단계가 아직 콘티면 그리지 않는다 — Artist 가 열린 뒤 [만들기] · 다시 그리기가 부른다.
  //   저장 단계 conti 는 O1 흐름에만 있다 — 예전 흐름(Artist [만들기]로 나누기를 이어 간 프로젝트)은 지금처럼 그린다.
  if (storedStage === 'conti') {
    await recordWriterObservabilityEvent(projectId, 'asset_trigger_deferred', { source, reason: 'before_artist' })
    return { characters: zero(), worlds: zero() }
  }

  // 그림체 분석이 도는 동안은 미룬다(2026-10-10 오너 "분석이 진행 중에는 artist 생성이 안 되게 막아두고 끝나면 진행") —
  //   분석보다 먼저 그리면 그림체 설명 없이 그림만 보고 그린다. 분석 창구가 끝날 때 afterStyleAnalysis 로 다시 부른다.
  if (!opts.afterStyleAnalysis && styleAnalysisPending(customStyleAnchor)) {
    await recordWriterObservabilityEvent(projectId, 'asset_trigger_deferred', { source, reason: 'style_analysis_running' })
    return { deferred_style_analysis: true, characters: zero(), worlds: zero() }
  }

  // #B(2026-09-02): design_tokens 확인 직후, 제출 전에 1회 용량 사전 체크. 막히면 제출 전체
  //   스킵하고 정상 반환(파이프라인 비차단 유지) — 중간 초과는 수용(개별 submit 단위 재검사 없음).
  if (workspaceId && !(await checkAssetDraftCapacity(projectId, workspaceId))) {
    return { characters: zero(), worlds: zero() }
  }

  // 만화 원작 칸(2026-12-20 오너 "원작 그림 기반으로 시트를"): 만화 원고로 만든 작품만 — 아직 찾지 않은 인물 · 배경 · 소품의 칸을 한 번에 찾는다.
  //   원고 기록이 없는 작품(만화가 아닌 작품)은 AI 를 부르지 않고 빈 표다. 실패해도 그림은 원작 칸 없이 지금처럼 그린다.
  const comicRefs = await ensureComicRefs(projectId)
  const [characters, worlds] = await Promise.all([
    triggerCharacterDrafts(projectId, comicRefs).catch((e) => {
      console.error(
        `[v2design-trigger] ${projectId} character drafts failed:`,
        e instanceof Error ? e.message : e,
      )
      return zero()
    }),
    triggerWorldDrafts(projectId, comicRefs).catch((e) => {
      console.error(
        `[v2design-trigger] ${projectId} world drafts failed:`,
        e instanceof Error ? e.message : e,
      )
      return zero()
    }),
  ])
  // 소품 그림(D7 · 리드 결정 2, 2026-11-22) — 인물 · 배경을 먼저 낸 뒤 빈칸만 그린다. 자리가 없으면 건너뛰고 화면이 이어 그린다.
  const props = await triggerPropDrafts(projectId).catch((e) => {
    console.error(
      `[v2design-trigger] ${projectId} prop drafts failed:`,
      e instanceof Error ? e.message : e,
    )
    return zero()
  })

  console.log(
    `[v2design-trigger] ${projectId} — chars ${characters.submitted}/${characters.skipped}/${characters.failed}, worlds ${worlds.submitted}/${worlds.skipped}/${worlds.failed}, props ${props.submitted}/${props.skipped}/${props.failed}`,
  )
  await recordWriterObservabilityEvent(projectId, 'asset_trigger_completed', {
    source,
    characters,
    worlds,
    props,
  })
  return { characters, worlds, props }
}
