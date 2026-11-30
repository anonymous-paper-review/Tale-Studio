import { inspectionImageRevision } from '@/lib/chat-tools/inspect'
import { create } from 'zustand'
import { toast } from 'sonner'
import { mainImageFromAppearances } from '@/lib/artist/main-image'
import { displayNameOf } from '@/lib/display-name'
import type { SceneManifest, CharacterAppearance, CharacterAsset, PropAsset, WorldAsset } from '@/types'
import { DEFAULT_LOCATION_APPEARANCE_KEY, type LocationAppearance } from '@/types/asset'
import { type CharacterViewKey, type NarrativeTime } from '@/types/asset'
import type { ImageModelKey } from '@/lib/image-models'
import { candidateViewToViewKey, classifyLookImageStale, computeLookFingerprint, computeWorldDescriptionHash, computeWorldImageSourceHash, type CandidateImage, type LookTokens } from '@/lib/image-provenance'
import {
  buildWorldShotPromptForLocation,
  buildWorldShotPromptForAppearance,
  WORLD_SHOT_COLUMN,
  WORLD_SHOT_LABELS,
  type WorldShotKey,
} from '@/lib/artist/world-prompt'
import { useWriterStore } from '@/stores/writer-store'
import { useProjectStore } from '@/stores/project-store'
import { createClient } from '@/lib/supabase/client'
import {
  pollGenerationJob,
  type GenerationJobObserver,
  type GenerationJobReceipt,
} from '@/lib/generation-jobs-client'
import {
  notifyGenerationComplete,
  notifyGenerationFailed,
  notifyGenerationGaveUp,
} from '@/lib/generation-notify'
import { claimAction } from '@/lib/action-guard'
import { translate } from '@/lib/i18n'
import { useLocaleStore } from '@/stores/locale-store'
import { isContentPolicyBlocked, isQuotaExceeded, notifyContentPolicyBlocked, notifyIfQuotaExceeded } from '@/lib/generation-quota-toast'
import { registerCharacterCard } from '@/stores/asset-storage-store'
import { isDemoSession } from '@/lib/demo/context'
import type { ArtistSourceSnapshot } from '@/lib/artist/source-snapshot'
import { fetchArtistGenerationLimit, runAdaptivePool } from '@/lib/artist/generation-slots'
import { characterRefusalKey } from '@/lib/artist/failure-badge'
import { DRAW_CONTINUE_MAX_ROUNDS, STYLE_WAIT_RECHECK_MS, USER_LIMIT_RECHECK_MS, missingDrawTargets, USER_LIMIT_WAIT_MAX_MS } from '@/lib/artist/draw-continue'
import type { ArtistSection } from '@/lib/artist/card-filter'
import { DEFAULT_PROP_APPEARANCE_KEY, orderPropsByUsage, propAssetsFromRows, propAppearancesByProp, propCandidatesBySlot, propSlotKey, propUsage, propsToAutoDraw, type PropAppearanceRow, type PropCandidateRow, type PropRow, type PropUsage } from '@/lib/artist/props'
// 최종 룩 요약(design_tokens 파생) — 옛 온보딩 버블 카피용으로 태어났지만(2026-08-06 제거)
//   "지금 룩이 뭔지"의 파생 상태로 남긴다. 채팅 컨텍스트·향후 UI가 소비.
export interface ArtistLookSummary {
  artStyle?: string | null
  /** design_tokens.color_meaning(top-level) — 색→의미. 1-2개만 요약 노출. */
  colorMeaning?: Record<string, string> | null
}

export type ImageProvider = 'fal' | 'gemini' | 'tailscale'

export type CharacterRole = 'protagonist' | 'antagonist' | 'supporting'

export type CharacterAppearanceSlot = {
  characterId: string
  appearanceKey: string
  view: CharacterViewKey
}

export function sameCharacterAppearanceSlot(
  slot: CharacterAppearanceSlot,
  characterId: string,
  appearanceKey: string,
  view: CharacterViewKey,
): boolean {
  return slot.characterId === characterId && slot.appearanceKey === appearanceKey && slot.view === view
}

/** per-appearance/per-view 생성 실패(reload-survivable). */
export interface ViewFailure {
  error: string | null
  moderation: boolean
  failCount: number
  /** safe-mode(우회) 실패 수 — 우회 버튼 cap 기준(auto 실패와 분리). */
  safeFailCount: number
}
export type ViewFailures = Record<string, Record<string, Record<string, ViewFailure>>>

/** [안 나온 그림 다시 그리기] 한 번의 결과 — 몇 장을 요청했고, 실제로 보냈고, 접수 전에 거절됐는지. */
export interface DrawMissingOutcome {
  requested: number
  submitted: number
  refused: boolean
  /** 자리 없음 거절의 축 — 내 한도(user)면 잠시 뒤 다시 보고, 모두의 자리(global)면 멈춘다. 그 밖의 거절은 'other'. */
  refusedScope: 'user' | 'global' | 'other' | null
  /** 그림체를 읽는 중이라 서버가 기다리게 했다 — 멈춤이 아니다(읽기가 끝나면 서버가 빈칸을 그린다). */
  waitingForStyle: boolean
}

/** 이 칸의 실패를 적는다(이미 있으면 그대로) — 서버 실패 기록을 다시 읽으면 그 값으로 바뀐다. */
function withViewFailure(failures: ViewFailures, characterId: string, appearanceKey: string, view: string): ViewFailures {
  if (failures[characterId]?.[appearanceKey]?.[view]) return failures
  return {
    ...failures,
    [characterId]: {
      ...failures[characterId],
      [appearanceKey]: { ...failures[characterId]?.[appearanceKey], [view]: { error: 'failed', moderation: false, failCount: 1, safeFailCount: 0 } },
    },
  }
}

/** 429 본문의 자리 축(api/quota.ts quotaRejectionResponse 의 scope). */
function quotaScopeOf(status: number, body: unknown): 'user' | 'global' | null {
  if (status !== 429 || !body || typeof body !== 'object') return null
  const scope = (body as { scope?: unknown }).scope
  return scope === 'user' || scope === 'global' ? scope : null
}

/** 제출 전 내용 검사 400 본문의 대상 이름 — 라우트가 이름을 알 때만 온다(target?: { kind, name }). */
function contentRefusalName(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null
  const name = (body as { target?: { name?: unknown } }).target?.name
  return typeof name === 'string' && name.trim() ? name : null
}

/** 그 칸의 거절 기억을 지운다 — 바뀐 것이 없으면 같은 객체를 돌려줘 쓸데없는 다시 그리기를 만들지 않는다. */
function withoutContentRefusal(
  refusals: Record<string, { name: string | null }>,
  key: string,
): Record<string, { name: string | null }> {
  if (!(key in refusals)) return refusals
  const { [key]: _drop, ...rest } = refusals
  void _drop
  return rest
}

export function requireDefaultAppearanceKey(character: CharacterAsset): string {
  const defaults = character.appearances.filter((appearance) => appearance.isDefault)
  if (defaults.length !== 1) {
    throw new Error(`Character ${character.characterId} requires exactly one default appearance`)
  }
  return defaults[0].appearanceKey
}

/** 새 캐릭터 생성 입력 (addCharacter). 채팅은 더 이상 새 인물을 만들지 않는다(2026-10-27 디자이너 QA 1차 #04). */
export interface NewCharacterInput {
  name: string
  role?: CharacterRole
  entityType?: 'person' | 'object'
  /** 설정/배경 메모 — 카드 hover + asset-storage description 으로 전파 */
  description?: string
  /** 외형 prose — 이미지 생성 프롬프트(fixedPrompt/appearance)로 사용 */
  appearance?: string
}

export type ArtistUpdate =
  | {
      type: 'regenerateCharacter'
      /** 약속 C6: 다시 그릴 모습(없으면 기본 모습). */
      appearanceKey?: string
      characterId: string
      views?: CharacterViewKey[]
      /** 재생성 시 유저 요청 델타(merge, AC13) — generate-sheet instruction 으로 전달. */
      instruction?: string
      /** 이미지 생성 모델 선택(image-models 키). 미지정 = 기본 모델. */
      model?: ImageModelKey
      /** 정책 거절 뒤 안전 모드 재시도(UI retryCharacterViewSafe와 같음). */
      safeMode?: boolean
    }
  | { type: 'regenerateWorldAsset'
      /** 약속 C10: 다시 그릴 배경 모습(변형). 없으면 기본 모습. */
      appearanceKey?: string; locationId: string
      /** 배경 팝업의 이미지 모델 선택과 같다. 미지정 = 서버 기본. */
      model?: ImageModelKey
      /** 정책 거절 뒤 안전 모드 재시도(UI retryWorldShotSafe와 같음). */
      safeMode?: boolean }
  | {
      type: 'createAppearance'
      characterId: string
      label: string
      appearance: string
      narrativeTime?: NarrativeTime
    }
  /** D7(2026-11-22): 소품 그림 한 장 다시 그리기 — 채팅은 승인 카드(artistRegenerateProp)를 거친다. */
  | { type: 'regenerateProp'; propId: string; instruction?: string; model?: ImageModelKey; safeMode?: boolean }

/** 소품 그리기 한 번의 결과(D7) — 그렸다 · 건너뜀(이미 그림이 있거나 그리는 중) · 자리 없음(429, 실패 아님) · 실패. */
export type PropDrawOutcome = 'drawn' | 'skipped' | 'quota' | 'failed'

/** 이어 그리기가 이번에 청한 소품(프로젝트별) — 같은 화면에서 같은 소품을 끝없이 다시 청하지 않는다. */
const propAutoTried = new Map<string, Set<string>>()

/** 생성 트리거 주체. `auto`는 Artist 자동 first-fill 내부 표식이며 서버 job actor 로는 ui 처리된다. */
export type GenerationActor = 'ui' | 'chat' | 'auto'
export type GenerationRequestOptions = {
  traceId?: string
  onJob?: GenerationJobObserver
  /** 내 한도에 막혀 기다리는 동안 다시 보는 요청 — 처음 막힐 때 이미 알렸다, 같은 한도 안내를 다시 띄우지 않는다(2026-10-27 검토). */
  quietQuota?: boolean
  /**
   * 제출 전 내용 검사(Creem)에 걸렸다 — 작업 기록이 생기기 전에 끝나므로 화면이 그 칸을 기억해야
   * 카드·상세가 어느 인물·배경인지 알릴 수 있다(2026-11-25 오너). name 은 라우트가 이름을 알 때만.
   */
  onContentRefusal?: (name: string | null) => void
}
export type AppearanceCreationOptions = GenerationRequestOptions & {
  generate?: boolean
  /** 잡 귀속. 화면 단추('ui', 기본)는 모습이 저장되면 바로 돌아오고 그림은 뒤에서 그린다(waitsForLookImage). */
  actor?: GenerationActor
  model?: ImageModelKey
  onCreated?: (appearanceKey: string) => void
}

/**
 * 새 모습의 그림이 다 될 때까지 기다리는가 — 화면 [모습 추가하고 이미지 만들기]('ui')는 기다리지 않는다(오너 2026-12-01:
 *   창이 그림을 기다리며 막히지 않게, 모습이 저장되면 창이 닫히고 그림은 큐에서 그린다). 그리는 중 · 실패 · 완료는 그림 함수가
 *   카드와 채팅에 알린다. 채팅 승인('chat')은 승인한 일의 결과를 말해야 하므로 끝까지 기다린다. 약속: tests/artist/add-appearance-popup.test.ts
 */
function waitsForLookImage(actor: GenerationActor | undefined): boolean {
  return (actor ?? 'ui') !== 'ui'
}

// fal 계정 concurrent limit을 여러 유저가 공유하므로, dispatcher 전 단계에서는 화면별 submit 풀을
// 보수적으로 유지한다. 계정 전역 공정성은 generation_jobs dispatcher 도입 시 중앙화한다.
// 1로 하향(#c1 2026-07-15): artist 턴어라운드(장당 1~2분)가 동시 2개면 유저 쿼터·fal 슬롯을
//   길게 점유해 러프 스토리보드 첫 일괄 생성이 굶는다 — artist 는 하나씩, 나머지는 러프보드 몫.
// 가변(2026-10-09 오너, 2026-11-24 3→2): 그 유저의 러프 스토리보드가 만들어지는 중일 때만 1장, 없거나 끝났으면 2장까지 —
//   runAdaptivePool + fetchArtistGenerationLimit(src/lib/artist/generation-slots.ts)가 보낼 때마다 다시 묻는다.

export { WORLD_SHOT_LABELS }
export type { WorldShotKey }

export function shouldMarkWorldGenerationUserEdited(actor: GenerationActor): boolean {
  return actor !== 'auto'
}

/** 카드 기록에서 고른 그림이 지금 작품 스타일과 달라 서버가 막았다(다른 창에서 스타일이 바뀐 화면) — 한국어 알림을 띄우고
 *  버전 기록을 다시 읽어 카드 기록의 다른 스타일 그림을 꺼 둔다(2026-10-28 검토 지적). 버전 스토어가 이 스토어를 부르므로 늦게 불러온다. */
function refusedOtherStyle(): void {
  toast.error(translate(useLocaleStore.getState().locale, 'It is in another style, so it cannot be loaded'))
  void import('@/stores/artist-version-store').then(({ useArtistVersionStore }) => useArtistVersionStore.getState().refresh()).catch(() => undefined)
}

async function markLocationUserEdited(projectId: string, locationId: string): Promise<void> {
  const { error } = await createClient()
    .from('locations')
    .update({ user_edited: true })
    .eq('project_id', projectId)
    .eq('location_id', locationId)

  if (error) throw new Error(`location user_edited update failed: ${error.message}`)
}

async function generateImage(
  prompt: string,
  projectId: string | null,
  aspectRatio: '1:1' | '16:9' = '1:1',
  provider: ImageProvider = 'fal',
): Promise<string> {
  if (provider === 'fal' && !projectId) {
    throw new Error('A project is required for FAL image generation')
  }
  const res = await fetch('/api/generate/image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt, aspectRatio, provider, projectId }),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.error ?? `HTTP ${res.status}`)
  }
  const blob = await res.blob()
  return URL.createObjectURL(blob)
}

async function persistImage(
  projectId: string,
  type: 'character' | 'location',
  entityId: string,
  field: string,
  blobUrl: string,
): Promise<string> {
  const r = await fetch(blobUrl)
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const blob = await r.blob()
  const form = new FormData()
  form.append('projectId', projectId)
  form.append('type', type)
  form.append('entityId', entityId)
  form.append('field', field)
  form.append('file', blob, `${entityId}_${field}.png`)
  const res = await fetch('/api/assets/upload-image', { method: 'POST', body: form })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.error ?? `HTTP ${res.status}`)
  }
  const { publicUrl } = (await res.json()) as { publicUrl?: unknown }
  if (typeof publicUrl !== 'string' || !publicUrl.trim()) {
    throw new Error('Image upload did not return a public URL')
  }
  return publicUrl
}

/**
 * 월드 샷 1장 생성 + 영속화 → 최종 URL.
 *   fal + projectId → webhook job 경로 (서버사이드 storage+DB, 탭 닫혀도 보존).
 *   gemini/tailscale → 기존 동기 blob + 클라 persist. FAL은 projectId 없이 동기 경로로 우회하지 않는다.
 */
async function generateAndPersistWorldShot(
  projectId: string | null,
  locationId: string,
  column: 'wide_shot',
  prompt: string,
  provider: ImageProvider,
  actor: GenerationActor = 'ui',
  options?: GenerationRequestOptions,
  extra?: { model?: ImageModelKey; safeMode?: boolean; descriptionHash?: string | null; appearanceKey?: string | null },
): Promise<string | null> {
  if (provider === 'fal' && projectId) {
    const res = await fetch('/api/artist/generate-world', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        locationId,
        column,
        prompt,
        aspectRatio: '16:9',
        actor,
        sourceHash: computeWorldImageSourceHash(prompt),
        ...(extra?.model ? { model: extra.model } : {}),
        ...(extra?.safeMode ? { safeMode: true } : {}),
        ...(extra?.descriptionHash ? { descriptionHash: extra.descriptionHash } : {}),
        ...(extra?.appearanceKey ? { appearanceKey: extra.appearanceKey } : {}),
        ...(options?.traceId ? { traceId: options.traceId } : {}),
      }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      options?.onJob?.({
        jobId: null,
        status: 'failed',
        httpStatus: res.status,
        error: body.error ?? `HTTP ${res.status}`,
        quotaScope: quotaScopeOf(res.status, body),
    })
      // 제출 전 내용 검사에 걸렸다 — 작업 기록이 없어 화면이 직접 기억해야 카드·상세가 어떤 배경인지 알릴 수 있다.
      if (isContentPolicyBlocked(res.status, body)) options?.onContentRefusal?.(contentRefusalName(body))
      // 내 한도 기다림 중에는 내 한도 안내만 다시 띄우지 않는다 — 모두의 자리가 찬 것은 알린다(이어 그리기가 거기서 멈춘다).
      if (options?.quietQuota && isQuotaExceeded(res.status, body) && body.scope !== 'global') return null
      if (notifyIfQuotaExceeded(res.status, body)) return null
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    const body = (await res.json()) as {
      jobId?: string
      skipped?: boolean
      deduped?: boolean
      status?: string
      reason?: string
      waitingForStyle?: boolean
    }
    // 서버 give-up 게이트(반복 실패 슬롯의 자율 재생성 차단) → jobId 없음. 에러 아님: null 로 조용히 종료.
    // 서버 "이미 있음"(자동 경로가 다 그려진 배경을 다시 요청, 2026-10-27)도 겹친 요청처럼 조용히 끝낸다 — 멈췄다는 안내가 아니다.
    // 그림체를 읽는 중이라 기다리게 한 답은 표시해 둔다 — 이어 그리기가 멈추지 않고 잠시 뒤 다시 본다.
    if (body.deduped || (body.skipped && body.reason === 'exists')) {
      options?.onJob?.({ jobId: null, status: 'deduped', ...(body.waitingForStyle ? { error: 'waiting_for_style' } : {}) })
      return null
    }
    if (body.skipped || !body.jobId) {
      options?.onJob?.({ jobId: null, status: 'skipped' })
      return null
    }
    options?.onJob?.({ jobId: body.jobId, status: 'queued', httpStatus: res.status })
    return await pollGenerationJob(body.jobId, { onStatus: options?.onJob })
  }
  // 비-fal provider → 기존 동기 blob + 클라 persist. FAL은 projectId 없이 우회하지 않는다.
  const blobUrl = await generateImage(prompt, projectId, '16:9', provider)
  if (projectId) {
    const persisted = await persistImage(projectId, 'location', locationId, column, blobUrl)
    options?.onJob?.({ jobId: null, status: 'completed', resultUrl: persisted })
    return persisted
  }
  options?.onJob?.({ jobId: null, status: 'completed', resultUrl: blobUrl })
  return blobUrl
}

// autogen 상세 로그 토글. 기본 off — 실패(✗)·시작/요약만 콘솔에 남기고, 단계별 진행 로그는 숨긴다.
//   디버깅 필요 시 true 로.
const AUTOGEN_DEBUG = false
const alog = (...args: unknown[]) => {
  if (AUTOGEN_DEBUG) console.log(...args)
}

// 단계별 소요시간 측정 (timing pipeline) — AUTOGEN_DEBUG 와 무관하게 항상 출력.
//   서버(writer)의 `[writer timing]` 과 짝을 이뤄 생성 전 구간을 단계별로 추적한다.
const atime = (step: string, ms: number, extra?: Record<string, unknown>) =>
  console.log(`[artist timing] ${step} ${(ms / 1000).toFixed(1)}s`, extra ?? '')

/**
 * 서버 핸드오프(assetImages step)가 미리 submit 한 로케이션 wide_shot 이 webhook 으로 DB 에 채워지길
 * 잠깐 기다린다 (중복 client 생성 방지). 채워지면 URL 반환, timeout 이면 null → 호출자가 client fallback.
 *   진입 시점엔 보통 이미 채워져 있어(server 와 캐릭터 main 이 같은 step8 에서 병렬 submit) 첫 조회에 바로 반환.
 */
async function waitForWorldWideShot(
  projectId: string,
  locationId: string,
  { timeoutMs = 30_000, intervalMs = 3_000 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<string | null> {
  const supabase = createClient()
  const started = Date.now()
  for (;;) {
    const { data } = await supabase
      .from('locations')
      .select('wide_shot')
      .eq('project_id', projectId)
      .eq('location_id', locationId)
      .maybeSingle()
    if (data?.wide_shot) return data.wide_shot as string
    if (Date.now() - started > timeoutMs) return null
    await new Promise((r) => setTimeout(r, intervalMs))
  }
}

/** 배경 후보 히스토리 행 → locationId 별 CandidateImage[](generated_at 내림차순). wide_shot 만 다룬다. */
type LocationCandidateRow = {
  id: string
  location_id: string
  view: string
  url: string
  source_hash: string | null
  appearance_hash: string | null
  is_selected: boolean | null
  generated_at: string
  variant_key?: string | null
}
/** 인물 한 칸(인물 × 모습 × 뷰)의 그림 기록을 다시 읽는다 — 새것부터. 읽지 못하면 null(기록은 그대로 둔다). */
async function loadCharacterSlotCandidates(projectId: string, characterId: string, appearanceKey: string, view: CharacterViewKey): Promise<CandidateImage[] | null> {
  const { data, error } = await createClient()
    .from('character_image_candidates')
    .select('id, character_id, appearance_key, view, url, source_hash, appearance_hash, is_selected, generated_at')
    .eq('project_id', projectId)
    .eq('character_id', characterId)
    .eq('appearance_key', appearanceKey)
  if (error || !data) return null
  return data
    .filter((row) => candidateViewToViewKey(row.view) === view)
    .map((row) => ({
      id: row.id,
      url: row.url,
      sourceHash: row.source_hash ?? null,
      appearanceHash: row.appearance_hash ?? null,
      isSelected: row.is_selected ?? false,
      generatedAt: row.generated_at,
    }))
    .sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))
}

/** 기본 모습(variant_key 없음)의 후보만 — 변형 후보는 groupLocationAppearances 가 모습별로 나눈다. */
function groupLocationCandidates(rows: LocationCandidateRow[], variantKey: string | null = null): Record<string, CandidateImage[]> {
  const out: Record<string, CandidateImage[]> = {}
  for (const row of rows) {
    if (row.view !== 'wide_shot') continue
    if ((row.variant_key ?? null) !== variantKey) continue
    ;(out[row.location_id] ??= []).push({
      id: row.id,
      url: row.url,
      sourceHash: row.source_hash ?? null,
      appearanceHash: row.appearance_hash ?? null,
      isSelected: row.is_selected ?? false,
      generatedAt: row.generated_at,
    })
  }
  for (const list of Object.values(out)) list.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))
  return out
}

type LocationAppearanceRow = {
  location_id: string
  appearance_key: string
  label: string
  narrative_time: string | null
  visual_description: string | null
  visual_description_native: string | null
  wide_shot: string | null
}
/** 배경 모습 변형 행 → locationId 별 LocationAppearance[](만든 순서). 후보는 variant_key 로 모습마다 나눈다. */
function groupLocationAppearances(rows: LocationAppearanceRow[], candidates: LocationCandidateRow[]): Record<string, LocationAppearance[]> {
  const out: Record<string, LocationAppearance[]> = {}
  for (const row of rows) {
    const byKey = groupLocationCandidates(candidates, row.appearance_key)[row.location_id] ?? []
    ;(out[row.location_id] ??= []).push({
      appearanceKey: row.appearance_key,
      label: row.label,
      narrativeTime: (row.narrative_time as NarrativeTime | null) ?? null,
      visualDescription: row.visual_description,
      visualDescriptionNative: row.visual_description_native,
      wideShot: row.wide_shot,
      candidates: byKey,
    })
  }
  return out
}

/** 배경 실패 맵의 키 — 기본 모습은 locationId, 변형은 `${locationId}:${appearanceKey}`. */
export function worldFailureKey(locationId: string, appearanceKey?: string | null): string {
  return appearanceKey && appearanceKey !== DEFAULT_LOCATION_APPEARANCE_KEY ? `${locationId}:${appearanceKey}` : locationId
}

/** 생성 직후 그 배경의 후보 히스토리를 다시 읽어 카드·팝업에 반영한다(best-effort). */
async function refreshLocationCandidates(
  projectId: string,
  locationId: string,
  set: (fn: (state: ArtistState) => Partial<ArtistState>) => void,
): Promise<void> {
  try {
    const { data } = await createClient()
      .from('location_image_candidates')
      .select('id, location_id, view, url, source_hash, appearance_hash, is_selected, generated_at, variant_key')
      .eq('project_id', projectId)
      .eq('location_id', locationId)
    const rows = (data ?? []) as LocationCandidateRow[]
    const candidates = groupLocationCandidates(rows)[locationId] ?? []
    set((state) => ({
      worldAssets: state.worldAssets.map((w) =>
        w.locationId === locationId
          ? {
              ...w,
              candidates,
              appearances: (w.appearances ?? []).map((a) => ({ ...a, candidates: groupLocationCandidates(rows, a.appearanceKey)[locationId] ?? [] })),
            }
          : w,
      ),
    }))
  } catch (err) {
    console.warn('[artist-store] location candidates refresh skipped:', err instanceof Error ? err.message : err)
  }
}

function worldFailuresFromStatus(
  rows: Array<{ locationId: string; appearanceKey?: string | null; error: string | null; failCount: number; safeFailCount: number; moderation: boolean }> | undefined,
): Record<string, ViewFailure> {
  const out: Record<string, ViewFailure> = {}
  for (const f of rows ?? []) {
    out[worldFailureKey(f.locationId, f.appearanceKey)] = { error: f.error, moderation: f.moderation, failCount: f.failCount, safeFailCount: f.safeFailCount }
  }
  return out
}

/** 소품 그림 실패(D7) — 생성 상태 창구의 propFailures → propId 별 실패. 배경 worldFailuresFromStatus 와 같은 모양. */
function propFailuresFromStatus(
  rows: Array<{ propId: string; appearanceKey?: string | null; error: string | null; failCount: number; safeFailCount: number; moderation: boolean }> | undefined,
): Record<string, ViewFailure> {
  const out: Record<string, ViewFailure> = {}
  // 칸(소품 × 모습)마다 — 기본 모습은 소품 id 그대로(propSlotKey, m1126 A3).
  for (const f of rows ?? []) out[propSlotKey(f.propId, f.appearanceKey)] = { error: f.error, moderation: f.moderation, failCount: f.failCount, safeFailCount: f.safeFailCount }
  return out
}

/** 소품 모습 행 하나를 다시 읽는다(m1126 A3) — 다 그린 모습 그림 · 지문을 카드에 넣는다(best-effort). */
async function refreshPropAppearanceRow(
  projectId: string,
  propId: string,
  appearanceKey: string,
  set: (fn: (state: ArtistState) => Partial<ArtistState>) => void,
): Promise<void> {
  try {
    const [{ data }, candidates] = await Promise.all([
      createClient()
        .from('prop_appearances')
        .select('prop_id, appearance_key, label, narrative_time, appearance, appearance_native, image_url, source_hash')
        .eq('project_id', projectId)
        .eq('prop_id', propId)
        .eq('appearance_key', appearanceKey)
        .maybeSingle(),
      readPropSlotCandidates(projectId, propId, appearanceKey),
    ])
    if (!data || useProjectStore.getState().projectId !== projectId) return
    const fresh = propAppearancesByProp([data as PropAppearanceRow]).get(propId)?.[0]
    if (!fresh) return
    set((state) => ({
      propAssets: state.propAssets.map((p) =>
        p.propId === propId
          ? {
              ...p,
              appearances: (p.appearances ?? []).map((a) =>
                a.appearanceKey === appearanceKey ? { ...fresh, ...(candidates ? { candidates } : a.candidates ? { candidates: a.candidates } : {}) } : a,
              ),
            }
          : p,
      ),
    }))
  } catch {
    /* best-effort */
  }
}

/** 소품 행 하나를 다시 읽는다(D7) — 다 그린 그림 · 그림 지문 · 생김새를 카드에 넣는다(best-effort). */
/** 그 칸(소품 × 모습)의 지난 그림을 다시 읽는다(m1126 A4) — 새로 그린 그림이 선택본이 되고 앞 그림이 지난 그림이 된다. 못 읽으면 null(있던 것 그대로). */
async function readPropSlotCandidates(projectId: string, propId: string, appearanceKey: string): Promise<CandidateImage[] | null> {
  try {
    const { data, error } = await createClient()
      .from('prop_image_candidates')
      .select('id, prop_id, appearance_key, url, source_hash, is_selected, generated_at')
      .eq('project_id', projectId)
      .eq('prop_id', propId)
      .eq('appearance_key', appearanceKey)
    if (error || !data) return null
    return propCandidatesBySlot(data as PropCandidateRow[]).get(propSlotKey(propId, appearanceKey)) ?? []
  } catch {
    return null
  }
}

async function refreshPropRow(
  projectId: string,
  propId: string,
  set: (fn: (state: ArtistState) => Partial<ArtistState>) => void,
): Promise<void> {
  try {
    const [{ data }, candidates] = await Promise.all([
      createClient()
        .from('props')
        .select('prop_id, name, appearance, appearance_native, image_url, source_hash, origin')
        .eq('project_id', projectId)
        .eq('prop_id', propId)
        .maybeSingle(),
      readPropSlotCandidates(projectId, propId, DEFAULT_PROP_APPEARANCE_KEY),
    ])
    if (!data || useProjectStore.getState().projectId !== projectId) return
    const [fresh] = propAssetsFromRows([data as PropRow], new Set())
    if (!fresh) return
    // 모습 목록은 이 행에 없다 — 카드가 들고 있던 모습을 그대로 둔다(m1126 A3). 지난 그림은 새로 읽은 것(못 읽었으면 있던 것).
    set((state) => ({
      propAssets: state.propAssets.map((p) =>
        p.propId === propId
          ? {
              ...fresh,
              ...(p.appearances ? { appearances: p.appearances } : {}),
              ...(candidates ? { candidates } : p.candidates ? { candidates: p.candidates } : {}),
            }
          : p,
      ),
    }))
  } catch {
    /* best-effort */
  }
}

/** 시도 뒤 소품 실패 상태 재조회(D7) — 배지 · 다시 그리기 단추가 새로고침 없이 최신화(best-effort). */
async function refreshPropFailures(projectId: string, set: (patch: Partial<ArtistState>) => void): Promise<void> {
  try {
    const res = await fetch(`/api/artist/generation-status?projectId=${encodeURIComponent(projectId)}`)
    if (!res.ok) return
    const { propFailures } = (await res.json()) as { propFailures?: Parameters<typeof propFailuresFromStatus>[0] }
    set({ propFailures: propFailuresFromStatus(propFailures) })
  } catch {
    /* best-effort */
  }
}

/** 시도 뒤 배경 실패 상태 재조회 — 배지·우회 버튼이 reload 없이 최신화(best-effort). */
async function refreshWorldFailures(
  projectId: string,
  set: (patch: Partial<ArtistState>) => void,
): Promise<void> {
  try {
    const res = await fetch(`/api/artist/generation-status?projectId=${encodeURIComponent(projectId)}`)
    if (!res.ok) return
    const { worldFailures } = (await res.json()) as { worldFailures?: Parameters<typeof worldFailuresFromStatus>[0] }
    set({ worldFailures: worldFailuresFromStatus(worldFailures) })
  } catch {
    /* best-effort */
  }
}

/** 약속 D15(2026-09-04): 다시 불러와도 고른 카드는 그대로 — 아직 있으면 유지, 없으면 첫 카드. */
function keepSelection(current: string | null, ids: readonly string[]): string | null {
  if (current && ids.includes(current)) return current
  return ids[0] ?? null
}

function readLocationAppearanceSelection(projectId: string, worlds: WorldAsset[], current: Record<string, string>): Record<string, string> {
  try {
    const saved = typeof localStorage === 'undefined' ? null : localStorage.getItem(`tale:artist-appearances:${projectId}`)
    const parsed = { ...(saved ? JSON.parse(saved) as Record<string, unknown> : {}), ...current }
    return Object.fromEntries(worlds.flatMap((world) => {
      const key = parsed?.[world.locationId]
      return typeof key === 'string' && (key === DEFAULT_LOCATION_APPEARANCE_KEY || world.appearances?.some((a) => a.appearanceKey === key))
        ? [[world.locationId, key]] : []
    }))
  } catch {
    return {}
  }
}

/** 새 캐릭터의 character_id 생성 — 이름 슬러그 + 짧은 난수 (프로젝트 내 충돌 회피) */
function makeCharacterId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24)
  const rand = Math.random().toString(36).slice(2, 7)
  return `char_${slug || 'new'}_${rand}`
}

// 캐릭터 인라인 편집의 DB PATCH — 디바운스(350ms)로 모아 1회 전송. 단, 이미지 생성 직전엔
//   sendCharacterPatchNow 로 즉시 flush + await 해서 서버(generate-sheet)가 최신 프롬프트를 읽게 한다
//   (편집 직후 생성 시 옛 프롬프트로 그려지던 버그 방지, #11 2026-07-11).
const charPatchTimers = new Map<string, ReturnType<typeof setTimeout>>()
const charPatchPending = new Map<
  string,
  { name?: string; role?: string; description?: string; appearance?: string }
>()
async function sendCharacterPatchNow(characterId: string): Promise<void> {
  const timer = charPatchTimers.get(characterId)
  if (timer) {
    clearTimeout(timer)
    charPatchTimers.delete(characterId)
  }
  const body = charPatchPending.get(characterId)
  if (!body) return
  charPatchPending.delete(characterId)
  const projectId = useProjectStore.getState().projectId
  if (!projectId) return
  const res = await fetch('/api/artist/character', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, characterId, ...body }),
  })
  if (!res.ok) {
    const b = await res.json().catch(() => ({}))
    throw new Error(b.error ?? `HTTP ${res.status}`)
  }
}
function scheduleCharacterPatch(
  characterId: string,
  patch: { name?: string; role?: string; description?: string; appearance?: string },
) {
  charPatchPending.set(characterId, { ...charPatchPending.get(characterId), ...patch })
  const prev = charPatchTimers.get(characterId)
  if (prev) clearTimeout(prev)
  charPatchTimers.set(
    characterId,
    setTimeout(() => {
      void sendCharacterPatchNow(characterId).catch((err) => {
        useArtistStore.setState({
          error:
            err instanceof Error
              ? `Failed to save character edits (card is kept): ${err.message}`
              : 'Character update failed',
        })
      })
    }, 350),
  )
}


/** 작업 배열을 동시 N개 제한으로 실행 (캐릭터/월드 병렬 생성용). */
export interface ArtistChatSelection {
  projectId: string
  /** prop = 소품 카드(D7, 2026-11-22) — 모습이 하나라 appearanceKey 는 'default'. */
  target: 'character' | 'background' | 'prop'
  id: string
  appearanceKey: string
  source: 'card' | 'appearance' | 'image'
  imageRevision?: string
}

interface ArtistState {
  chatSelection: ArtistChatSelection | null
  setChatSelection: (selection: ArtistChatSelection | null) => void
  sceneManifest: SceneManifest | null
  characterAssets: CharacterAsset[]
  /** per-character/per-view 생성 실패(콘텐츠정책/일반). G001은 채우기만 — 소비는 G002(배지·우회)·G003(온보딩). */
  viewFailures: ViewFailures
  /**
   * 제출 전 내용 검사(Creem)에 걸려 자리가 만들어지지도 않은 칸 — 인물은 characterRefusalKey,
   * 배경은 worldFailureKey. 값은 라우트가 알려준 대상 이름(모를 때 null).
   *
   * 새로고침하면 사라진다 — 서버 작업 기록이 없어 다시 읽을 것이 없기 때문이다(viewFailures 와 다른 점).
   *   그 칸이 다시 제출되거나 그려지면 지우고, 프로젝트를 옮기면(reset) 모두 사라진다.
   */
  contentRefusals: Record<string, { name: string | null }>
  /** 최종 룩 요약(art_style + color_meaning) — 온보딩 버블 카피용. 룩 미반영이면 null. */
  lookSummary: ArtistLookSummary | null
  worldAssets: WorldAsset[]
  /** 소품 카드(D7) — props 행. 예전 흐름의 사물(characters 표 행)은 characterAssets 에 남는다. 나오는 샷이 많은 순. */
  propAssets: PropAsset[]
  /** 소품마다 나오는 씬 · 샷 수(lib/artist/props propUsage). */
  propUsage: PropUsage
  selectedPropId: string | null
  selectProp: (id: string) => void
  /** 그리는 중인 소품(propId) — D7. 화면이 보낸 것 + 서버가 그리는 것(생성 상태의 대기 작업). */
  generatingProps: string[]
  /** 소품 그림 실패(reload-survivable) — 배경 worldFailures 와 같은 모양. 키 = propId. */
  propFailures: Record<string, ViewFailure>
  /** 소품 그림이 보내기 전 내용 검사(Creem)에 걸렸다 — 키 = propId, 값 = 라우트가 알려준 소품 이름(모를 때 null).
   *  인물 · 배경의 contentRefusals 와 같은 뜻(main 2026-11-25 오너)이고, 키가 섞이지 않게 따로 둔다. 새로고침 · 프로젝트를 옮기면 사라진다. */
  propContentRefusals: Record<string, { name: string | null }>
  /** 소품 그림 한 장 그리기(D7) — 지시문은 서버가 짓는다(소품 행 + 작품 그림체). auto = 빈칸 채우기(그림이 있으면 서버가 건너뛴다). */
  generateProp: (
    propId: string,
    actor?: GenerationActor,
    options?: GenerationRequestOptions & { instruction?: string; model?: ImageModelKey; safeMode?: boolean; appearanceKey?: string | null },
  ) => Promise<PropDrawOutcome>
  /** 그림 없는 소품 이어 그리기(D7 · 리드 결정 2) — 인물 · 배경을 다 그린 뒤 화면이 부른다. 실패한 소품은 건너뛰고, 자리가 없으면(429) 멈춘다. */
  continueMissingProps: () => Promise<void>
  /** 소품 생김새(원천) 고치기 — 그림은 그대로 둔다(다시 그리기 전까지 "설명 바뀜"). */
  updatePropAppearance: (propId: string, appearance: string) => Promise<void>
  /** Artist 새 흐름(m1126 O1): 인물 · 배경 · 소품 그림 작업이 한 번이라도 있었나(생성 상태 창구 imagesStarted) — null 은 아직 모름. */
  imagesStarted: boolean | null
  /** 이 프로젝트의 샷 수(loadData) — 0 보다 크면 씬 · 샷이 이미 나뉘었다(새 흐름 판정). */
  shotCount: number
  /** Artist 새 흐름의 [이미지 만들기] — 고른 그림체(바꿨으면 서버가 저장)로 인물 · 배경 · 소품 그림만 그린다(/api/artist/make-images).
   *  씬 · 샷 · 산문은 건드리지 않는다. ok = 그리기 시작했거나 이미 그리는 중, style = 서버가 바꿔 저장한 작품 그림체(안 바꿨으면 null). */
  makeImages: (styleAnchorKey?: string | null) => Promise<{ ok: boolean; style: string | null }>
  /** 카드에서 고른 소품 모습(m1126 A3) — 키 = propId, 값 = 모습 열쇠(기본 'default'). */
  selectedPropAppearances: Record<string, string>
  selectPropAppearance: (propId: string, appearanceKey: string) => void
  /** 소품 모습 만들기(m1126 A3, 배경 createLocationAppearance 와 같다) — generate 면 기본 그림을 참고해 바로 그린다. 새 모습 열쇠를 돌려준다. */
  createPropAppearance: (
    propId: string,
    label: string,
    appearance: string,
    narrativeTime: NarrativeTime | null,
    options?: GenerationRequestOptions & { generate?: boolean; actor?: GenerationActor },
  ) => Promise<string>
  /** 소품 모습 설명 고치기 — 그림은 그대로(다시 그리기 전까지 "설명 바뀜"). */
  updatePropAppearanceVariant: (propId: string, appearanceKey: string, appearance: string) => Promise<void>
  /** 소품 모습 지우기 — 기본 모습은 지울 수 없다. 그 모습을 보고 있었으면 기본으로 돌아간다. */
  deletePropAppearance: (propId: string, appearanceKey: string) => Promise<void>
  selectedCharacterId: string | null
  /** 인물 카드에서 고른 모습(#g4) — 키 = characterId, 값 = 모습 열쇠(없으면 기본 모습). 새 모습을 만들면 그 모습으로 옮긴다(배경 · 소품과 같다). */
  selectedCharacterAppearances: Record<string, string>
  selectCharacterAppearance: (characterId: string, appearanceKey: string) => void
  selectedLocationId: string | null
  selectedLocationAppearances: Record<string, string>
  selectLocationAppearance: (locationId: string, appearanceKey: string) => void
  /** 생성 중인 모습별 캐릭터 뷰 슬롯. */
  generatingViews: CharacterAppearanceSlot[]
  /** 생성 중인 배경 모습 슬롯(worldFailureKey). 기본 모습은 locationId, 변형은 locationId:appearanceKey. */
  generatingLocations: string[]
  selectedBoostPreset: string | null
  imageProvider: ImageProvider
  error: string | null
  /** 진입 게이트 영속 — 한 번 ready(진입 허용)에 도달한 projectId 는 탭 전환(route remount)에도
   *  다시 progress 게이트에 걸리지 않는다. page-local useState/타이머가 remount 로 리셋돼
   *  생성 도중 탭 전환 시 프로그레스 바가 재등장하던 버그 방지. reset()(프로젝트 전환)에만 비워진다. */
  enteredProjects: Record<string, boolean>
  /** Artist 자료(인물 · 배경 · 소품 · 씬)를 DB 에서 다 읽은 프로젝트 — 자료가 하나도 없어도 읽기가 끝나면 적는다, 읽기에 실패하면 적지 않는다.
   *  화면은 이 값이 지금 프로젝트가 아니고 카드도 없으면 숫자 0 · "아직 ~이 없어요" 대신 불러오는 중을 보인다(실제 프로젝트 QA a, 2026-11-23). */
  loadedProjectId: string | null

  loadData: () => Promise<void>
  /** 새 캐릭터 카드를 추가 (낙관적 로컬 + projectId 있으면 DB persist). 새 characterId 반환. */
  addCharacter: (input: NewCharacterInput) => Promise<string>
  /** 캐릭터 메타(이름/역할/설정/외형) 인라인 편집 — 낙관적 로컬 + 디바운스 DB PATCH. */
  updateCharacter: (
    characterId: string,
    patch: { name?: string; role?: CharacterRole; description?: string; appearance?: string },
  ) => void
  selectCharacter: (id: string) => void
  selectLocation: (id: string) => void
  /** 단일 뷰 생성 (main=T2I, 방향=main 기반 i2i). 서버가 view 컬럼만 갱신. */
  generateCharacterView: (
    characterId: string,
    appearanceKey: string,
    view: CharacterViewKey,
    actor?: GenerationActor,
    instruction?: string,
    safeMode?: boolean,
    model?: ImageModelKey,
    options?: GenerationRequestOptions,
  ) => Promise<GenerationJobReceipt | null>
  /** 모더레이션 우회(safe-mode) 재시도 — 유저 클릭 전용(#A). 서버가 자격/캡 판정, 일반 실패는 원본. */
  retryCharacterViewSafe: (characterId: string, appearanceKey: string, view: CharacterViewKey, model?: ImageModelKey) => Promise<void>
  /** generation-status 엔드포인트로 viewFailures 재조회(배지/우회버튼 reload 없이 최신화). */
  refreshViewFailures: () => Promise<void>
  /** main → 4방향(i2i)을 순서대로 생성. 카드 "Generate All Views"용. */
  generateCharacterAllViews: (
    characterId: string,
    appearanceKey: string,
    actor?: GenerationActor,
    instruction?: string,
    model?: ImageModelKey,
    options?: GenerationRequestOptions,
  ) => Promise<GenerationJobReceipt | null>
  generateWorldAsset: (
    locationId: string,
    actor?: GenerationActor,
    options?: GenerationRequestOptions,
  ) => Promise<void>
  generateWorldShot: (
    locationId: string,
    shot: WorldShotKey,
    promptOverride?: string,
    actor?: GenerationActor,
    model?: ImageModelKey,
    /** safeMode = 우회 재시도(B9). appearanceKey = 배경 모습 변형(C10, 없거나 'default' 면 기본 모습). */
    extra?: GenerationRequestOptions & { safeMode?: boolean; appearanceKey?: string | null },
  ) => Promise<void>
  /** 약속 C10: 배경 모습(변형) 만들기(만든 직후 이미지 자동 생성) / 이름·시점 바꾸기 / 설명 편집 / 지우기. */
  createLocationAppearance: (
    locationId: string,
    label: string,
    visualDescription: string,
    narrativeTime?: NarrativeTime,
    options?: AppearanceCreationOptions,
  ) => Promise<string>
  renameLocationAppearance: (locationId: string, appearanceKey: string, label: string, narrativeTime?: NarrativeTime | null) => Promise<void>
  updateLocationAppearanceDescription: (locationId: string, appearanceKey: string, visualDescription: string) => Promise<void>
  deleteLocationAppearance: (locationId: string, appearanceKey: string) => Promise<void>
  /** 배경(locationId) 생성 실패(reload-survivable) — 약속 B8. 캐릭터 viewFailures 와 같은 모양. */
  worldFailures: Record<string, ViewFailure>
  /** 배경 설명(원천) 편집 — 약속 B3·B6. 서버가 EN base 파생·저장, Writer 씬이 읽는 값이 바뀐다. */
  updateLocationDescription: (locationId: string, visualDescription: string, sourceSnapshot?: ArtistSourceSnapshot) => Promise<void>
  /** 배경 후보 히스토리에서 직전 이미지로 되돌리기 — 약속 B4. appearanceKey 는 변형(C10).
   *  다른 스타일 그림이라 서버가 막으면 { ok: false, code: 'other_style' } — 화면은 한국어 알림, quiet(채팅 도구)는 알림 없이 실패만 돌려준다. */
  selectLocationCandidate: (locationId: string, candidateId: string, appearanceKey?: string | null, opts?: { quiet?: boolean }) => Promise<{ ok: boolean; code?: string }>
  /** 콘텐츠 정책 거절 뒤 우회(safe) 재시도 — 약속 B9. */
  retryWorldShotSafe: (locationId: string, model?: ImageModelKey, appearanceKey?: string | null) => Promise<void>
  autoGenerateBaseImages: () => Promise<void>
  /** 리뉴얼 1차: [안 나온 그림 다시 그리기] — 대표 그림(인물 기본 모습 시트 · 배경 넓은 그림)이 없고 그리는 중도 아닌 것을 그린다.
   *  자동 그리기와 달리 서버 초안을 기다리던 인물도 그린다(서버 초안이 실패했을 때 영영 비지 않게).
   *  자동 생성과 같은 동시 장수 규칙(runAdaptivePool)으로 보낸다(2026-10-27 디자이너 QA 1차 #05). skipFailed 면 실패 기록이 있는 칸은 뺀다. */
  drawMissingImages: (opts?: { skipFailed?: boolean; quietQuota?: boolean }) => Promise<DrawMissingOutcome>
  /** 그림 상태(실패 · 서버가 그리는 중)를 읽어 카드 배지와 "그리는 중"을 맞추고, 서버가 다 그린 그림을 새로고침 없이 넣는다. */
  syncGenerationStatus: (projectId: string) => Promise<void>
  /** 마지막으로 그림 상태를 읽은 시각(ms) — 이어 그리기가 서버가 막 보낸 그림을 모른 채 다시 요청하지 않게 한다. */
  serverDrawCheckedAt: number | null
  /** 그리기 단계(디자인 뒤)를 이 화면이 처음 본 시각 — 이 뒤에 읽은 상태만 믿는다. */
  drawingBeganAt: { projectId: string; at: number } | null
  markDrawingBegan: (projectId: string) => void
  /** 내 한도에 막혀 못 그린 그림 이어 그리기(2026-10-27 디자이너 QA 1차 #06) — 횟수 · 멈춤(거절 · 보낸 것 없음). */
  drawContinue: {
    projectId: string | null
    rounds: number
    stopped: boolean
    running: boolean
    paused: boolean
    /** 내 한도에 막혀 기다리기 시작한 때(ms) — 새로 보낸 그림이 생기면 다시 잰다. 없으면 기다리는 중이 아니다(2026-10-27). */
    userWaitSince?: number | null
  }
  /** 서버 초안이 자리 때문에 건너뛴 칸의 축('char:<id>' · 'world:<id>') — 모두의 자리에 막힌 칸은 이어 그리지 않는다. */
  capacitySkips: Record<string, 'user' | 'global'>
  /** 앞의 그림이 다 끝났을 때 실패 기록 없는 빈칸을 이어 그린다. 거절(자리 없음 등)되거나 새로 보낸 것이 없으면 멈춘다. */
  continueMissingImages: () => Promise<void>
  /** 사람이 누른 [안 나온 그림 n장 다시 그리기] — 실패한 칸도 다시 그리고, 멈춘 이어 그리기를 다시 켠다. */
  redrawMissingImages: () => Promise<void>
  /** 온보딩 "진행" 단일 진입점 — look-pending 초안 + writer-추가 무이미지 캐릭터의 main 을 재생성(유저 클릭만). */
  refreshLookPendingDrafts: () => Promise<void>
  applyUpdates: (updates: ArtistUpdate[]) => Promise<void>
  /** 진입 허용된 projectId 기록 (멱등). 페이지가 ready 도달 시 1회 호출. */
  markEntered: (projectId: string) => void
  /** 약속 D15(2026-09-04): 보던 자리 — 떠났다 돌아와도 그대로. 고른 카드는 selected* 가 이미 기억한다.
   *  D13(2026-11-22)부터 걸러 보기 칸이 아니라 한 페이지의 마지막에 간 묶음(인물 · 배경 · 소품 — lib/artist/card-filter)이다.
   *  다른 화면이 정하면(Director 넘기기 창의 "채우러 가기") Artist 화면이 그 묶음으로 간다. */
  uiTab: ArtistSection
  setUiTab: (tab: ArtistSection) => void
  /** 승인된 원천 외형 변경을 로컬 반영(C3 F6) — fixedPrompt 갱신 → 기존 파생 이미지가 stale 로 표시(자동 재생성 없음). */
  applyAppearancePatch: (characterId: string, appearance: string, appearanceNative?: string | null) => void
  updateCharacterAppearance: (
    characterId: string,
    appearanceKey: string,
    appearance: string,
    sourceSnapshot?: ArtistSourceSnapshot,
  ) => Promise<void>
  /** 새 외형 타임라인 행 생성(#g4-chat 2026-08-31) — 무과금. 채팅 createAppearance / 향후 UI 공용. */
  createAppearance: (
    characterId: string,
    label: string,
    appearance: string,
    narrativeTime?: NarrativeTime,
    /** 약속 C4(2026-09-04 오너): 새 모습은 만든 직후 이미지를 자동 생성한다. actor 는 잡 귀속용. */
    options?: AppearanceCreationOptions,
  ) => Promise<string>
  /** 약속 C8: 모습 이름·시점 바꾸기 / 기본 모습 지정 / 지우기. */
  renameAppearance: (characterId: string, appearanceKey: string, label: string, narrativeTime?: NarrativeTime | null) => Promise<void>
  setDefaultAppearance: (characterId: string, appearanceKey: string) => Promise<void>
  deleteAppearance: (characterId: string, appearanceKey: string) => Promise<void>
  /** 후보 히스토리에서 이전 이미지를 선택본으로 되돌린다(#owner-keep-prev 2026-08-31). 무과금 — DB flip만. */
  selectCandidate: (
    characterId: string,
    appearanceKey: string,
    view: CharacterViewKey,
    candidateId: string,
  ) => Promise<void>
  /** 소품 지난 그림 채택(m1126 A4) — 그 칸(소품 × 모습, 기본 = 'default')의 지금 그림 · 그림 지문 · 기록 표시를 고른 그림으로. 다시 그리지 않는다.
   *  다른 작품 스타일 판 그림이면 서버가 거절한다(code other_style). 그 밖의 실패는 던진다. */
  selectPropCandidate: (propId: string, appearanceKey: string, candidateId: string) => Promise<{ ok: boolean; code?: string }>
  reset: () => void
}

// 프로젝트별로 진행 중인 loadData 읽기. 같은 프로젝트의 읽기가 끝나기 전에 또 부르면 그 읽기를 기다린다(DB 질문 8개를 겹쳐 보내지 않는다).
const loadDataInFlight = new Map<string, Promise<void>>()

function dedupeLoadData(projectId: string | null, run: () => Promise<void>): Promise<void> {
  if (!projectId) return run()
  const running = loadDataInFlight.get(projectId)
  if (running) return running
  const started = run().finally(() => {
    if (loadDataInFlight.get(projectId) === started) loadDataInFlight.delete(projectId)
  })
  loadDataInFlight.set(projectId, started)
  return started
}

/** [이미지 만들기](m1126 O1) 거절 까닭 — 영어 원문 = 사전 키. 없는 코드는 "시작하지 못했어요"로 알린다. */
const MAKE_IMAGES_ERROR_TEXT: Record<string, string> = {
  images_started: 'The images have already been started. To change the style, use Regenerate everything.',
  completed: 'The style cannot be changed after Storyboard opens.',
}

export const useArtistStore = create<ArtistState>((set, get) => ({
  sceneManifest: null,
  characterAssets: [],
  viewFailures: {},
  worldFailures: {},
  contentRefusals: {},
  lookSummary: null,
  worldAssets: [],
  propAssets: [],
  propUsage: {},
  selectedPropId: null,
  generatingProps: [],
  propFailures: {},
  propContentRefusals: {},
  selectedPropAppearances: {},
  imagesStarted: null,
  shotCount: 0,
  selectedCharacterId: null,
  selectedCharacterAppearances: {},
  selectCharacterAppearance: (characterId, appearanceKey) =>
    set((state) => ({ selectedCharacterAppearances: { ...state.selectedCharacterAppearances, [characterId]: appearanceKey } })),
  chatSelection: null,
  setChatSelection: selection => {
    if (selection === null) { set({ chatSelection: null });return }
    if (selection.projectId !== useProjectStore.getState().projectId) return
    const prop = selection.target === 'prop' ? get().propAssets.find(p => p.propId === selection.id) : undefined
    const exists = selection.target === 'prop'
      ? !!prop && selection.appearanceKey === DEFAULT_LOCATION_APPEARANCE_KEY
      : selection.target === 'character'
        ? get().characterAssets.some(c => c.characterId === selection.id && c.appearances.some(a => a.appearanceKey === selection.appearanceKey))
        : get().worldAssets.some(w => w.locationId === selection.id && (selection.appearanceKey === DEFAULT_LOCATION_APPEARANCE_KEY || w.appearances?.some(a => a.appearanceKey === selection.appearanceKey)))
    if (exists) {
      const world = get().worldAssets.find(w => w.locationId === selection.id)
      const url = selection.target === 'prop'
        ? prop?.imageUrl
        : selection.target === 'character'
          ? get().characterAssets.find(c => c.characterId === selection.id)?.appearances.find(a => a.appearanceKey === selection.appearanceKey)?.sheetUrl
          : selection.appearanceKey === DEFAULT_LOCATION_APPEARANCE_KEY ? world?.wideShot : world?.appearances?.find(a => a.appearanceKey === selection.appearanceKey)?.wideShot
      set({ chatSelection: { ...selection, imageRevision: inspectionImageRevision(url) } })
    }
  },
  selectedLocationId: null,
  selectedLocationAppearances: {},
  selectLocationAppearance: (locationId, appearanceKey) => {
    const world = get().worldAssets.find((item) => item.locationId === locationId)
    if (!world || (appearanceKey !== DEFAULT_LOCATION_APPEARANCE_KEY && !world.appearances?.some((a) => a.appearanceKey === appearanceKey))) return
    const selectedLocationAppearances = { ...get().selectedLocationAppearances, [locationId]: appearanceKey }
    set({ selectedLocationAppearances })
    const projectId = useProjectStore.getState().projectId
    try {
      if (projectId && typeof localStorage !== 'undefined') localStorage.setItem(`tale:artist-appearances:${projectId}`, JSON.stringify(selectedLocationAppearances))
    } catch { /* 브라우저 저장소가 막혀도 현재 선택은 유지한다. */ }
  },
  generatingViews: [],
  generatingLocations: [],
  serverDrawCheckedAt: null,
  drawingBeganAt: null,
  drawContinue: { projectId: null, rounds: 0, stopped: false, running: false, paused: false },
  capacitySkips: {},
  selectedBoostPreset: null,
  imageProvider: 'fal' as ImageProvider,
  error: null,
  enteredProjects: {},
  loadedProjectId: null,

  loadData: () => dedupeLoadData(useProjectStore.getState().projectId, async () => {
    const projectId = useProjectStore.getState().projectId
    // DB 읽기가 끝났는가(자료가 없어도) — 끝나면 loadedProjectId 를 적는다. 읽기 실패 · 다른 프로젝트로 옮긴 뒤의 답은 적지 않는다.
    let dbRead = false

    // Try loading from DB first
    if (projectId) {
      try {
        const supabase = createClient()
        const [
          { data: scenes },
          { data: dbChars },
          { data: dbLocs },
          { data: dbCandidates },
          { data: project },
          { data: dbAppearances },
          { data: dbLocCandidates },
          { data: dbLocAppearances },
          { data: dbProps },
          { data: dbShotProps },
          { data: dbPropAppearances },
          { data: dbPropCandidates },
        ] = await Promise.all([
          supabase
            .from('scenes')
            .select('*')
            .eq('project_id', projectId)
            .order('sort_order'),
          supabase
            .from('characters')
            .select('*')
            .eq('project_id', projectId),
          supabase
            .from('locations')
            .select('*')
            .eq('project_id', projectId),
          supabase
            .from('character_image_candidates')
            .select('id, character_id, appearance_key, view, url, source_hash, appearance_hash, is_selected, generated_at')
            .eq('project_id', projectId),
          supabase
            .from('projects')
            .select('design_tokens, style_anchor_key')
            .eq('id', projectId)
            .maybeSingle(),
          // #g4(2026-08-27): 캐릭터의 모습(시점·의상 변형). 기본 모습이 항상 하나 있다.
          supabase
            .from('character_appearances')
            .select('character_id, appearance_key, label, is_default, narrative_time, sheet_url, portrait_url, appearance, appearance_native, derived_from_url, costume')
            .eq('project_id', projectId)
            .order('is_default', { ascending: false }),
          // 배경 후보 히스토리(약속 B4) — 캐릭터 후보와 같은 소유자 SELECT 정책(20260904100000).
          supabase
            .from('location_image_candidates')
            .select('id, location_id, view, url, source_hash, appearance_hash, is_selected, generated_at, variant_key')
            .eq('project_id', projectId),
          // 배경 모습 변형(약속 C10) — 기본 모습은 locations 행 자체라 여기엔 변형만 있다.
          supabase
            .from('location_appearances')
            .select('location_id, appearance_key, label, narrative_time, visual_description, visual_description_native, wide_shot')
            .eq('project_id', projectId)
            .order('created_at'),
          // 소품(D7, 2026-11-22) — props 행 · 샷마다 소품 칸(나오는 샷 수를 센다). 소유자 SELECT 정책(20260827200000)이 있다.
          supabase
            .from('props')
            .select('prop_id, name, appearance, appearance_native, image_url, source_hash, origin')
            .eq('project_id', projectId)
            .order('created_at'),
          supabase
            .from('shots')
            .select('shot_id, scene_id, prop_placement:static_spec->prop_placement')
            .eq('project_id', projectId),
          // 소품 모습(m1126 A3) — 표가 아직 없는 환경(마이그레이션 전)이면 오류 → 모습 없이 카드만(아래 ?? []).
          supabase
            .from('prop_appearances')
            .select('prop_id, appearance_key, label, narrative_time, appearance, appearance_native, image_url, source_hash')
            .eq('project_id', projectId)
            .order('created_at'),
          // 소품 지난 그림(m1126 A4 — m-history 의 줄 · [채택]) — 인물 · 배경 후보와 같은 소유자 읽기 정책. 못 읽으면 기록만 빈 목록.
          supabase
            .from('prop_image_candidates')
            .select('id, prop_id, appearance_key, url, source_hash, is_selected, generated_at')
            .eq('project_id', projectId),
        ])
        if (useProjectStore.getState().projectId !== projectId) return
        dbRead = true
        const locCandidatesByLocation = groupLocationCandidates(dbLocCandidates ?? [])
        const locAppearancesByLocation = groupLocationAppearances(dbLocAppearances ?? [], dbLocCandidates ?? [])

        // 후보 히스토리: character_id + appearance_key + viewKey 로 그룹핑한다.
        const candidatesByAppearanceView: Record<string, Record<string, Record<string, CandidateImage[]>>> = {}
        for (const row of dbCandidates ?? []) {
          if (!row.appearance_key) continue
          const viewKey = candidateViewToViewKey(row.view)
          const appearanceMap = candidatesByAppearanceView[row.character_id] ?? {}
          const charMap = appearanceMap[row.appearance_key] ?? {}
          const list = charMap[viewKey] ?? []
          list.push({
            id: row.id,
            url: row.url,
            sourceHash: row.source_hash ?? null,
            appearanceHash: row.appearance_hash ?? null,
            isSelected: row.is_selected ?? false,
            generatedAt: row.generated_at,
          })
          charMap[viewKey] = list
          appearanceMap[row.appearance_key] = charMap
          candidatesByAppearanceView[row.character_id] = appearanceMap
        }
        // generated_at desc 정렬
        for (const appearanceMap of Object.values(candidatesByAppearanceView)) {
          for (const charMap of Object.values(appearanceMap)) {
            for (const key of Object.keys(charMap)) {
              charMap[key].sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))
            }
          }
        }
        const dbScenes = (scenes ?? []).map((s) => ({
          sceneId: s.scene_id,
          narrativeSummary: s.narrative_summary ?? '',
          originalTextQuote: s.original_text_quote ?? '',
          location: s.location ?? '',
          timeOfDay: s.time_of_day ?? '',
          mood: s.mood ?? '',
          charactersPresent: s.characters_present ?? [],
          estimatedDurationSeconds: s.estimated_duration_seconds ?? 30,
        }))
        const dbLocations = (dbLocs ?? []).map((l) => ({
          locationId: l.location_id,
          // 오픈캐스트 레거시 행의 slug 이름("location_1")은 표시 시점에 humanize(#opencast-name).
          name: displayNameOf(l.name, l.location_id),
          visualDescription: l.visual_description ?? l.style_description ?? '',
          visualDescriptionNative: l.visual_description_native ?? l.visual_description ?? l.style_description ?? '',
          timeOfDay: l.time_of_day ?? '',
          lightingDirection: l.lighting_direction ?? '',
          purpose: l.purpose ?? '',
          origin: l.origin === 'producer' ? ('producer' as const) : ('writer' as const),
          userEdited: l.user_edited === true,
          styleDescription: l.style_description ?? '',
          lightingSources: Array.isArray(l.lighting_sources) ? l.lighting_sources : [],
          props: Array.isArray(l.props) ? l.props : [],
        }))
        const sceneByLocation = new Map(dbScenes.map((scene) => [scene.location, scene]))
        // C2: 룩(전역 디자인 토큰 + 캐릭터 의상) 지문 — stale 비교 입력. 룩 미반영이면 null.
        const designTokens = (project?.design_tokens ?? null) as LookTokens | null
        // Q5: 앵커 키도 룩 지문 입력 — 서버(generate-sheet/draft-trigger)와 동일 raw 키를 넘겨 stale 비교 일치.
        const styleAnchorKey = (project?.style_anchor_key ?? null) as string | null

        if ((dbChars?.length ?? 0) || dbLocations.length) {
          const manifest: SceneManifest = {
            scenes: dbScenes,
            characters: (dbChars ?? []).map((c) => ({
              characterId: c.character_id,
              name: displayNameOf(c.name, c.character_id),
              role: c.role as 'protagonist' | 'antagonist' | 'supporting',
              description: c.description ?? '',
              fixedPrompt: c.appearance ?? '',
              referenceImages: [],
            })),
            locations: dbLocations,
          }
          // 캐릭터별 모습 묶음(#g4). 하나뿐이면 카드는 지금과 똑같이 보인다.
          const appearancesByChar = new Map<string, CharacterAppearance[]>()
          for (const a of dbAppearances ?? []) {
            const list = appearancesByChar.get(a.character_id as string) ?? []
            list.push({
              appearanceKey: a.appearance_key as string,
              label: a.label as string,
              isDefault: !!a.is_default,
              narrativeTime: (a.narrative_time as NarrativeTime | null) ?? null,
              sheetUrl: (a.sheet_url as string | null) ?? null,
              portraitUrl: (a.portrait_url as string | null) ?? null,
              appearance: (a.appearance as string | null) ?? null,
              appearanceNative: (a.appearance_native as string | null) ?? null,
              // #image-to-artist: 올린 원본 — 카드가 시트 옆에 함께 보여 준다.
              sourceImageUrl: (a.derived_from_url as string | null) ?? null,
              viewCandidates: candidatesByAppearanceView[a.character_id as string]?.[a.appearance_key as string] ?? {},
              // 모습별 다시 만들기(generate-sheet)는 이 모습의 의상으로 지문을 남긴다 — 인물 지문과 함께 본다(classifyLookImageStale).
              lookFingerprint: computeLookFingerprint(designTokens, a.costume as string[] | string | null, styleAnchorKey),
            })
            appearancesByChar.set(a.character_id as string, list)
          }

          const characterAssets: CharacterAsset[] = (dbChars ?? []).map((c) => ({
            characterId: c.character_id,
            name: displayNameOf(c.name, c.character_id),
            appearances: appearancesByChar.get(c.character_id as string) ?? [],
            views: {
              // 대표 이미지 = 기본 모습의 시트(#artist-main-authority). view_main 은 구 컬럼 폴백.
              main: mainImageFromAppearances(c.view_main ?? null, appearancesByChar.get(c.character_id as string)),
              back: c.view_back ?? null,
              sideLeft: c.view_side_left ?? null,
              sideRight: c.view_side_right ?? null,
            },
            entityType: c.entity_type === 'object' ? 'object' : 'person',
            description: c.description ?? '',
            fixedPrompt: c.appearance ?? '',
            // 생성·stale 은 fixedPrompt(영어 base), 표시는 appearance_native(유저 언어). 없으면 EN 폴백. (S2)
            appearanceNative: c.appearance_native ?? c.appearance ?? '',
            portrait: c.portrait ?? null,
            viewCandidates: {},
            lookFingerprint: computeLookFingerprint(designTokens, c.costume, styleAnchorKey),
            // 'user' = Artist 채팅(예전)으로 만들어진 카드 — 지우기 단추의 근거라 producer 로 뭉개지 않는다(2026-10-27 디자이너 QA 1차 #04).
            origin: c.origin === 'writer' ? 'writer' : c.origin === 'user' ? 'user' : 'producer',
          }))
          const worldAssets: WorldAsset[] = dbLocations.map((location) => {
            const scene = sceneByLocation.get(location.locationId)
            return {
              locationId: location.locationId,
              name: location.name,
              sceneId: scene?.sceneId ?? '',
              wideShot: (dbLocs ?? []).find((l) => l.location_id === location.locationId)?.wide_shot ?? null,
              visualDescription: location.visualDescription,
              visualDescriptionNative: location.visualDescriptionNative,
              timeOfDay: location.timeOfDay || scene?.timeOfDay || '',
              mood: scene?.mood ?? '',
              purpose: location.purpose,
              origin: location.origin,
              userEdited: location.userEdited,
              styleDescription: location.styleDescription,
              lightingSources: location.lightingSources,
              props: location.props,
              candidates: locCandidatesByLocation[location.locationId] ?? [],
              appearances: locAppearancesByLocation[location.locationId] ?? [],
            }
          })

          // 소품 카드(D7) — 같은 id 의 인물 행이 있으면 빼고, 나오는 샷이 많은 순으로.
          const props = propAssetsFromRows(
            (dbProps ?? []) as PropRow[],
            new Set(characterAssets.map((c) => c.characterId)),
            (dbPropAppearances ?? []) as PropAppearanceRow[],
            (dbPropCandidates ?? []) as PropCandidateRow[],
          )
          const usage = propUsage(props, dbScenes, (dbShotProps ?? []).map((row) => ({ shotId: String(row.shot_id), sceneId: (row as { scene_id?: string | null }).scene_id ?? null, propPlacement: (row as { prop_placement?: unknown }).prop_placement })))
          const propAssets = orderPropsByUsage(props, usage)

          // 룩 요약(온보딩 카피용) — design_tokens.l1.art_style + design_tokens.color_meaning(top-level).
          const dtFull = (project?.design_tokens ?? null) as
            | (LookTokens & { color_meaning?: Record<string, string> })
            | null
          set({
            loadedProjectId: projectId,
            sceneManifest: manifest,
            characterAssets,
            worldAssets,
            propAssets,
            propUsage: usage,
            shotCount: (dbShotProps ?? []).length,
            selectedPropId: keepSelection(get().selectedPropId, propAssets.map((p) => p.propId)),
            // 고른 소품 모습이 지워졌으면 기본으로(배경 모습과 같다).
            selectedPropAppearances: Object.fromEntries(
              Object.entries(get().selectedPropAppearances).filter(([propId, key]) =>
                propAssets.some((p) => p.propId === propId && (p.appearances ?? []).some((a) => a.appearanceKey === key)),
              ),
            ),
            lookSummary: dtFull
              ? { artStyle: dtFull.l1?.art_style ?? null, colorMeaning: dtFull.color_meaning ?? null }
              : null,
            selectedCharacterId: keepSelection(get().selectedCharacterId, characterAssets.map((c) => c.characterId)),
            // 고른 인물 모습이 지워졌으면 기본으로(소품 · 배경 모습과 같다).
            selectedCharacterAppearances: Object.fromEntries(
              Object.entries(get().selectedCharacterAppearances).filter(([characterId, key]) =>
                characterAssets.some((c) => c.characterId === characterId && c.appearances.some((a) => a.appearanceKey === key)),
              ),
            ),
            selectedLocationId: keepSelection(get().selectedLocationId, worldAssets.map((w) => w.locationId)),
            selectedLocationAppearances: readLocationAppearanceSelection(projectId, worldAssets, get().selectedLocationAppearances),
          })

          // 생성 상태(실패/대기) 조회 — 실패 배지 · 서버가 그리는 중인 그림 · 다 그린 그림 넣기(syncGenerationStatus). fire-and-forget.
          void get().syncGenerationStatus(projectId)
          return
        }
      } catch (err) {
        console.error('[artist-store] DB load failed, falling back:', err)
      }
    }

    // Fallback: load from writer store or mock data
    const writerManifest = useWriterStore.getState().sceneManifest
    if (writerManifest) {
      const characterAssets: CharacterAsset[] = writerManifest.characters.map(
        (c) => ({
          characterId: c.characterId,
          name: c.name,
          views: {
            main: null,
            back: null,
            sideLeft: null,
            sideRight: null,
          },
          entityType: 'person' as const,
          description: c.description ?? '',
          fixedPrompt: c.fixedPrompt ?? '',
          appearances: [],
          viewCandidates: {},
          origin: 'writer',
        }),
      )
      const worldAssets: WorldAsset[] = writerManifest.locations.map((loc) => {
        const scene = writerManifest.scenes.find(
          (s) => s.location === loc.locationId,
        )
        return {
          locationId: loc.locationId,
          name: loc.name,
          sceneId: scene?.sceneId ?? '',
          wideShot: null,
          visualDescription: loc.visualDescription ?? '',
        }
      })

      set({
        sceneManifest: writerManifest,
        characterAssets,
        worldAssets,
        selectedCharacterId: keepSelection(get().selectedCharacterId, characterAssets.map((c) => c.characterId)),
        selectedLocationId: keepSelection(get().selectedLocationId, worldAssets.map((w) => w.locationId)),
      })
      return
    }

    // No data available — keep empty state (don't show fake mock data)
    // 자료가 하나도 없는 프로젝트도 DB 읽기가 끝났으면 다 읽은 것이다 — 그때만 "아직 ~이 없어요"가 보인다.
    if (projectId && dbRead && useProjectStore.getState().projectId === projectId && get().loadedProjectId !== projectId) set({ loadedProjectId: projectId })
  }),

  // 새 캐릭터 카드 추가. 채팅(createCharacter)은 2026-10-27(디자이너 QA 1차 #04)부터 이 길을 쓰지 않는다.
  //   1) 낙관적으로 store(characterAssets + sceneManifest.characters)에 즉시 반영 → 카드 "뿅" 등장
  //   2) projectId 있으면 /api/artist/character 로 DB 영속 (실패해도 로컬 카드는 유지, error 표기)
  // 이미지(views)는 비워둠 — 사용자가 "Generate All Views" 로 생성하거나 autoGenerate가 보강.
  addCharacter: async (input) => {
    if (isDemoSession()) return ''
    const name = input.name.trim()
    if (!name) return ''
    const role: CharacterRole = input.role ?? 'supporting'
    const entityType: 'person' | 'object' = input.entityType === 'object' ? 'object' : 'person'
    const description = input.description?.trim() ?? ''
    const appearance = input.appearance?.trim() ?? ''
    const characterId = makeCharacterId(name)

    const asset: CharacterAsset = {
      characterId,
      name,
      views: { main: null, back: null, sideLeft: null, sideRight: null },
      entityType,
      description,
      fixedPrompt: appearance,
      appearances: [],
      viewCandidates: {},
      // 서버(/api/artist/character POST)가 origin 'user' 로 저장한다 — 화면도 같은 값을 든다.
      origin: 'user',
    }

    set((state) => ({
      characterAssets: [...state.characterAssets, asset],
      sceneManifest: state.sceneManifest
        ? {
            ...state.sceneManifest,
            characters: [
              ...state.sceneManifest.characters,
              {
                characterId,
                name,
                role,
                description,
                fixedPrompt: appearance,
                referenceImages: [],
              },
            ],
          }
        : state.sceneManifest,
      selectedCharacterId: characterId,
      error: null,
    }))

    const projectId = useProjectStore.getState().projectId
    if (projectId) {
      try {
        const res = await fetch('/api/artist/character', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId,
            characterId,
            name,
            role,
            entity_type: entityType,
            description,
            appearance,
          }),
        })
        if (!res.ok) {
          const body = await res.json().catch(() => ({}))
          throw new Error(body.error ?? `HTTP ${res.status}`)
        }
        if (entityType === 'person') {
          const { defaultAppearance } = (await res.json()) as { defaultAppearance?: CharacterAppearance }
          if (!defaultAppearance?.appearanceKey || !defaultAppearance.isDefault) {
            throw new Error('Saved character default appearance is missing')
          }
          set((state) => ({
            characterAssets: state.characterAssets.map((character) =>
              character.characterId === characterId
                ? {
                    ...character,
                    fixedPrompt: defaultAppearance.appearance ?? '',
                    appearanceNative: defaultAppearance.appearanceNative ?? undefined,
                    appearances: [defaultAppearance],
                  }
                : character,
            ),
            sceneManifest: state.sceneManifest
              ? {
                  ...state.sceneManifest,
                  characters: state.sceneManifest.characters.map((character) =>
                    character.characterId === characterId
                      ? { ...character, fixedPrompt: defaultAppearance.appearance ?? '' }
                      : character,
                  ),
                }
              : state.sceneManifest,
          }))
        }
      } catch (err) {
        set({
          error:
            err instanceof Error
              ? `Failed to save character (card is kept): ${err.message}`
              : 'Character save failed',
        })
      }
    }

    return characterId
  },

  // 캐릭터 메타 인라인 편집 — characterAssets(name/description/fixedPrompt)와
  //   sceneManifest.characters(name/role/description/fixedPrompt)를 함께 낙관적 갱신 후 디바운스 PATCH.
  updateCharacter: (characterId, patch) => {
    if (isDemoSession()) return
    set((state) => ({
      characterAssets: state.characterAssets.map((c) =>
        c.characterId === characterId
          ? {
              ...c,
              ...(patch.name !== undefined ? { name: patch.name } : {}),
              ...(patch.description !== undefined ? { description: patch.description } : {}),
              ...(patch.appearance !== undefined ? { fixedPrompt: patch.appearance } : {}),
            }
          : c,
      ),
      sceneManifest: state.sceneManifest
        ? {
            ...state.sceneManifest,
            characters: state.sceneManifest.characters.map((c) =>
              c.characterId === characterId
                ? {
                    ...c,
                    ...(patch.name !== undefined ? { name: patch.name } : {}),
                    ...(patch.role !== undefined ? { role: patch.role } : {}),
                    ...(patch.description !== undefined ? { description: patch.description } : {}),
                    ...(patch.appearance !== undefined ? { fixedPrompt: patch.appearance } : {}),
                  }
                : c,
            ),
          }
        : state.sceneManifest,
    }))

    const projectId = useProjectStore.getState().projectId
    if (!projectId) return
    scheduleCharacterPatch(characterId, patch)
  },

  selectCharacter: (id) => set({ selectedCharacterId: id }),

  selectLocation: (id) => set({ selectedLocationId: id }),
  selectProp: (id) => set({ selectedPropId: id }),
  selectPropAppearance: (propId, appearanceKey) =>
    set((state) => ({ selectedPropAppearances: { ...state.selectedPropAppearances, [propId]: appearanceKey } })),

  generateProp: async (propId, actor = 'ui', options) => {
    if (isDemoSession()) return 'skipped'
    const projectId = useProjectStore.getState().projectId
    if (!projectId || !get().propAssets.some((p) => p.propId === propId)) return 'skipped'
    // 칸(소품 × 모습)마다 그리는 중 · 실패 · 내용 검사를 센다 — 기본 모습은 소품 id 그대로(m1126 A3).
    const appearanceKey = options?.appearanceKey && options.appearanceKey !== DEFAULT_PROP_APPEARANCE_KEY ? options.appearanceKey : null
    const slot = propSlotKey(propId, appearanceKey)
    if (get().generatingProps.includes(slot)) return 'skipped'
    set((state) => ({ generatingProps: [...state.generatingProps, slot], error: null }))
    const locale = useLocaleStore.getState().locale
    try {
      const res = await fetch('/api/artist/generate-prop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId,
          propId,
          ...(appearanceKey ? { appearanceKey } : {}),
          actor,
          ...(options?.instruction?.trim() ? { instruction: options.instruction.trim() } : {}),
          ...(options?.model ? { model: options.model } : {}),
          ...(options?.safeMode ? { safeMode: true } : {}),
          ...(options?.traceId ? { traceId: options.traceId } : {}),
        }),
      })
      const body = (await res.json().catch(() => ({}))) as { jobId?: string; deduped?: boolean; skipped?: boolean; error?: string }
      // 자리가 없다(사람당 그림 자리 · 모두의 자리) — 그림 실패가 아니다. 카드의 [그리기]로 남긴다.
      //   사람이 누른 그리기(모습 추가 · 카드 [그리기])는 인물 · 배경 그림처럼 안내한다 — 모습 추가 창은 바로 닫히므로 안내가 없으면
      //   왜 안 그리는지 알 수 없다(오너 2026-12-01). 자동 이어 그리기는 지금처럼 조용히 멈춘다.
      if (res.status === 429) {
        if (actor === 'ui') notifyIfQuotaExceeded(res.status, body)
        return 'quota'
      }
      // 보내기 전 내용 검사에 걸렸다(main 2026-11-25, 인물 · 배경과 같다) — 작업 기록이 없어 화면이 기억해야 카드 · 창이 알린다.
      //   알림은 소품 이름을 말한다. 순화 재시도 자격은 없으니 그림 실패(propFailures)와 섞지 않는다.
      if (isContentPolicyBlocked(res.status, body)) {
        const name = contentRefusalName(body)
        set((state) => ({ propContentRefusals: { ...state.propContentRefusals, [slot]: { name } } }))
        options?.onContentRefusal?.(name)
        options?.onJob?.({ jobId: null, status: 'failed', httpStatus: res.status, error: body.error ?? `HTTP ${res.status}` })
        notifyContentPolicyBlocked(body)
        return 'failed'
      }
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
      if (body.jobId) {
        // 다시 보내 접수됐다 — 내용 검사 표시를 지운다(인물 · 배경과 같다).
        set((state) => (slot in state.propContentRefusals ? { propContentRefusals: withoutContentRefusal(state.propContentRefusals, slot) } : {}))
        options?.onJob?.({ jobId: body.jobId, status: 'queued' })
        await pollGenerationJob(body.jobId, { onStatus: options?.onJob })
        if (useProjectStore.getState().projectId !== projectId) return 'drawn'
        if (appearanceKey) await refreshPropAppearanceRow(projectId, propId, appearanceKey, set)
        else await refreshPropRow(projectId, propId, set)
        notifyGenerationComplete('artist', translate(locale, 'Prop image'))
        void refreshPropFailures(projectId, set)
        return 'drawn'
      }
      if (body.deduped) {
        // 다른 창 · 서버가 이미 그리는 중 — 그 작업을 이어 받는다(생성 상태의 대기 작업).
        void get().syncGenerationStatus(projectId)
      }
      void refreshPropFailures(projectId, set)
      return 'skipped'
    } catch (err) {
      if (useProjectStore.getState().projectId !== projectId) return 'failed'
      const raw = err instanceof Error ? err.message : String(err)
      // 그리는 중에서 빼기 전에 실패로 먼저 적는다 — 실패 기록을 다시 읽기 전 사이에 이어 그리기가 다시 요청하지 않게(배경과 같다).
      set((state) => ({ error: raw || 'Prop image failed', propFailures: { ...state.propFailures, [slot]: state.propFailures[slot] ?? { error: raw, moderation: false, failCount: 1, safeFailCount: 0 } } }))
      options?.onJob?.({ jobId: null, status: 'failed', error: raw })
      notifyGenerationFailed('artist', translate(locale, 'Prop image'), raw)
      void refreshPropFailures(projectId, set)
      return 'failed'
    } finally {
      set((state) => ({ generatingProps: state.generatingProps.filter((id) => id !== slot) }))
    }
  },

  makeImages: async (styleAnchorKey) => {
    const failed = { ok: false, style: null }
    const projectId = useProjectStore.getState().projectId
    if (!projectId || isDemoSession()) return failed
    const locale = useLocaleStore.getState().locale
    try {
      const res = await fetch('/api/artist/make-images', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, styleAnchorKey: styleAnchorKey ?? null }),
      })
      const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string; style?: string | null }
      // 다른 창에서 이미 [이미지 만들기]를 눌러 그리는 중 — 또 보내지 않고 그 그림을 기다린다.
      const alreadyDrawing = res.status === 409 && body.code === 'drafts_already_queued'
      if (!res.ok && !alreadyDrawing) {
        if (!notifyIfQuotaExceeded(res.status, body)) toast.error(translate(locale, MAKE_IMAGES_ERROR_TEXT[body.code ?? ''] ?? 'Could not start making the images. Please try again.'))
        return failed
      }
      const style = res.ok && typeof body.style === 'string' ? body.style : null
      if (useProjectStore.getState().projectId !== projectId) return { ok: true, style }
      set({ imagesStarted: true })
      // 서버가 그리는 그림을 그리는 중으로 세고 카드에 넣는다(생성 상태의 대기 작업) — 화면은 카드 · 진행 단계로 넘어간다.
      void get().syncGenerationStatus(projectId)
      return { ok: true, style }
    } catch {
      toast.error(translate(locale, 'Could not start making the images. Please try again.'))
      return failed
    }
  },

  createPropAppearance: async (propId, label, appearance, narrativeTime, options) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to create a prop appearance')
    const res = await fetch('/api/artist/prop-appearance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, propId, label, appearance, narrativeTime }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    const created = (await res.json()) as { appearanceKey: string; label: string; narrativeTime: NarrativeTime | null; appearance: string | null; appearanceNative: string | null }
    if (useProjectStore.getState().projectId !== projectId) return created.appearanceKey
    const english = created.appearance ?? ''
    set((state) => ({
      propAssets: state.propAssets.map((p) =>
        p.propId === propId
          ? {
              ...p,
              appearances: [
                ...(p.appearances ?? []),
                {
                  appearanceKey: created.appearanceKey,
                  label: created.label,
                  narrativeTime: created.narrativeTime,
                  appearance: english,
                  appearanceNative: created.appearanceNative?.trim() ? created.appearanceNative : english,
                  imageUrl: null,
                  sourceHash: null,
                },
              ],
            }
          : p,
      ),
    }))
    get().selectPropAppearance(propId, created.appearanceKey)
    // 만든 직후 바로 그린다 — 기본 그림을 같은 물건의 참고로(서버가 붙인다, 배경 모습과 같다). 그림은 무료(Take 없음).
    if (options?.generate) {
      const drawing = get().generateProp(propId, options.actor ?? 'ui', {
        appearanceKey: created.appearanceKey,
        ...(options.traceId ? { traceId: options.traceId } : {}),
        ...(options.onJob ? { onJob: options.onJob } : {}),
      })
      // 화면 단추는 그림을 기다리지 않는다(오너 2026-12-01) — 카드의 그 모습 칸이 그리는 중을 보인다.
      if (waitsForLookImage(options.actor)) await drawing
      else void drawing.catch(() => undefined)
    }
    return created.appearanceKey
  },

  updatePropAppearanceVariant: async (propId, appearanceKey, appearance) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to update a prop appearance')
    const res = await fetch('/api/artist/prop-appearance', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, propId, appearanceKey, appearance }),
    })
    const body = (await res.json().catch(() => ({}))) as { appearance?: string | null; appearanceNative?: string | null; error?: string }
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
    if (useProjectStore.getState().projectId !== projectId) return
    set((state) => ({
      propAssets: state.propAssets.map((p) =>
        p.propId === propId
          ? {
              ...p,
              appearances: (p.appearances ?? []).map((a) =>
                a.appearanceKey === appearanceKey
                  ? { ...a, appearance: body.appearance ?? appearance, appearanceNative: body.appearanceNative?.trim() ? body.appearanceNative : appearance }
                  : a,
              ),
            }
          : p,
      ),
    }))
  },

  deletePropAppearance: async (propId, appearanceKey) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to delete a prop appearance')
    const res = await fetch('/api/artist/prop-appearance', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, propId, appearanceKey }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    set((state) => {
      const { [propId]: picked, ...rest } = state.selectedPropAppearances
      return {
        propAssets: state.propAssets.map((p) => (p.propId === propId ? { ...p, appearances: (p.appearances ?? []).filter((a) => a.appearanceKey !== appearanceKey) } : p)),
        selectedPropAppearances: picked === appearanceKey ? rest : state.selectedPropAppearances,
      }
    })
  },

  continueMissingProps: async () => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId || isDemoSession()) return
    const tried = propAutoTried.get(projectId) ?? new Set<string>()
    propAutoTried.set(projectId, tried)
    for (;;) {
      if (useProjectStore.getState().projectId !== projectId) return
      if (propsToAutoDraw(get().propAssets, { generating: get().generatingProps, failures: get().propFailures, tried }).length === 0) return
      // 한 번에 함께 청하는 수는 인물 · 배경과 같은 창구에 묻는다 — 러프가 도는 동안 1장, 아니면 2장(main 2026-11-24 오너 3 → 2).
      const limit = await fetchArtistGenerationLimit()
      if (useProjectStore.getState().projectId !== projectId) return
      const targets = propsToAutoDraw(get().propAssets, { generating: get().generatingProps, failures: get().propFailures, tried }).slice(0, limit)
      if (targets.length === 0) return
      for (const propId of targets) tried.add(propId)
      const outcomes = await Promise.all(targets.map((propId) => get().generateProp(propId, 'auto')))
      // 자리가 없으면 거기서 멈춘다 — 남은 소품은 카드의 [그리기]로 남는다(다음에 이 화면을 열면 다시 이어 그린다).
      if (outcomes.includes('quota')) {
        for (const propId of targets) tried.delete(propId)
        return
      }
    }
  },

  updatePropAppearance: async (propId, appearance) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to update a prop')
    const res = await fetch('/api/artist/appearance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, characterId: propId, appearance }),
    })
    const body = (await res.json().catch(() => ({}))) as { appearance?: string; appearanceNative?: string | null; error?: string }
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`)
    if (useProjectStore.getState().projectId !== projectId) return
    set((state) => ({
      propAssets: state.propAssets.map((p) =>
        p.propId === propId ? { ...p, appearance: body.appearance ?? appearance, appearanceNative: body.appearanceNative?.trim() ? body.appearanceNative : (body.appearance ?? appearance) } : p,
      ),
    }))
  },

  // 단일 뷰 생성 (crop 폐기, 2026-06-05). main=T2I, 방향=main 기반 i2i. 서버가 해당 뷰 컬럼만 갱신.
  generateCharacterView: async (characterId, appearanceKey, view, actor = 'ui', instruction, safeMode, model, options) => {
    if (isDemoSession()) return null
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return null
    if (!appearanceKey) {
      const error = `Appearance key is required for character ${characterId}`
      set({ error })
      throw new Error(error)
    }
    const character = get().characterAssets.find((asset) => asset.characterId === characterId)
    if (!character?.appearances.some((appearance) => appearance.appearanceKey === appearanceKey)) {
      const error = `Appearance ${appearanceKey} was not found for character ${characterId}`
      set({ error })
      throw new Error(error)
    }
    const slot = { characterId, appearanceKey, view }
    const key = `${characterId}:${appearanceKey}:${view}`
    // 제출 전 내용 검사 거절을 기억하는 칸 — 카드 배지·상세 안내가 이 키로 찾는다.
    const refusalKey = characterRefusalKey(characterId, appearanceKey, view)
    if (get().generatingViews.some((active) => sameCharacterAppearanceSlot(active, characterId, appearanceKey, view))) {
      options?.onJob?.({ jobId: null, status: 'deduped' })
      return { jobId: null, status: 'deduped' }
    }
    // 연타 방어(#double-fire) — 사람이 누른 경로만. autogen 은 자체 흐름으로 중복을 관리하므로
    //   1초 창에 걸리면 정상 재시도가 조용히 사라진다.
    if (actor === 'ui' && !claimAction(`artist:character:${key}`)) {
      options?.onJob?.({ jobId: null, status: 'deduped' })
      return { jobId: null, status: 'deduped' }
    }

    // 편집(디바운스 저장)이 서버에 닿기 전에 생성 라우트가 DB를 읽어 옛 프롬프트로 그리는 레이스 방지 —
    //   대기 중인 캐릭터 수정 PATCH 를 먼저 flush+await 한 뒤 제출한다(#11).
    try {
      await sendCharacterPatchNow(characterId)
    } catch {
      // 저장 실패해도 생성은 시도(서버가 현재 DB 기준으로 그림). 에러는 updateCharacter 경로에서 표면화.
    }

    set((state) => ({
      generatingViews: [...state.generatingViews, slot],
      error: null,
    }))
    const t0 = Date.now()
    let activeJobId: string | null = null
    let lastReceipt: GenerationJobReceipt | null = null
    const onJob: GenerationJobObserver = (receipt) => {
      lastReceipt = receipt
      // 이 칸의 새 제출이 정식 접수됐다(작업 번호가 붙었다) — 이번엔 내용 검사를 지나왔다는 뜻이니 지난 거절 기억을 지운다.
      if (receipt.jobId && receipt.status === 'queued') {
        set((state) => ({ contentRefusals: withoutContentRefusal(state.contentRefusals, refusalKey) }))
      }
      options?.onJob?.(receipt)
    }
    alog(`[autogen] char ${key} → submitting…`)
    try {
      const res = await fetch('/api/artist/generate-sheet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId,
          characterId,
          appearanceKey,
          view,
          actor,
          instruction,
          safeMode,
          model,
          ...(options?.traceId ? { traceId: options.traceId } : {}),
        }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        const error = body.error ?? `HTTP ${res.status}`
        onJob({ jobId: null, status: 'failed', httpStatus: res.status, error, quotaScope: quotaScopeOf(res.status, body) })
        // 제출 전 내용 검사에 걸렸다 — 작업 기록이 생기기 전에 끝나 카드에 실패 배지가 남지 않는다 — 화면이 그 칸을 기억한다.
        if (isContentPolicyBlocked(res.status, body)) {
          const name = contentRefusalName(body)
          set((state) => ({ contentRefusals: { ...state.contentRefusals, [refusalKey]: { name } } }))
        }
        if ((options?.quietQuota && isQuotaExceeded(res.status, body) && body.scope !== 'global') || notifyIfQuotaExceeded(res.status, body)) {
          return { jobId: null, status: 'failed', httpStatus: res.status, error }
        }
        throw new Error(body.error ?? `HTTP ${res.status}`)
      }
      // 비동기: 라우트는 jobId만 반환 — 완료까지 polling (webhook이 서버사이드로 storage+DB 갱신).
      const body = (await res.json()) as { jobId?: string; skipped?: boolean; deduped?: boolean; waitingForStyle?: boolean }
      // 서버 dedupe(이미 같은 슬롯에 queued 잡 존재) → 새 fal 제출 없이 종료. 에러/재시도 아님(중복 방지).
      //   그림체를 읽는 중이라 기다리게 한 답은 표시해 둔다(이어 그리기가 멈추지 않고 잠시 뒤 다시 본다).
      if (body.deduped) {
        alog(`[autogen] char ${key} — 이미 큐에 있음(서버 dedupe), 제출 생략`)
        onJob({ jobId: null, status: 'deduped', httpStatus: res.status, ...(body.waitingForStyle ? { error: 'waiting_for_style' } : {}) })
        return { jobId: null, status: 'deduped', httpStatus: res.status }
      }
      // 서버 give-up 게이트(반복 실패 슬롯의 자율 재생성 차단) → jobId 없음.
      //   에러는 아니지만 **조용히 끝내면 안 된다** — 화면상 아무 일도 안 일어난 것과 구분이 안 되고,
      //   원인이 고쳐져도 자동으로는 복구되지 않아 사람이 눌러야 한다(2026-08-13 실사용에서 막힌 지점).
      // 서버 "이미 있음" 게이트(#artist-main-authority): 자동 생성이 시트가 있는 슬롯을 다시 만들지 않는다 —
      //   정상 상태이므로 조용히 끝낸다(give-up 안내와 다르다).
      if (body.skipped && (body as { reason?: string }).reason === 'exists') {
        alog(`[autogen] char ${key} — sheet already exists, server skipped (no submit)`)
        onJob({ jobId: null, status: 'skipped', httpStatus: res.status })
        return { jobId: null, status: 'skipped', httpStatus: res.status }
      }
      if (body.skipped || !body.jobId) {
        alog(`[autogen] char ${key} — give-up 게이트로 자동 생성 skip`)
        notifyGenerationGaveUp('artist', translate(useLocaleStore.getState().locale, 'Character image'))
        onJob({ jobId: null, status: 'skipped', httpStatus: res.status })
        return { jobId: null, status: 'skipped', httpStatus: res.status }
      }
      const jobId = body.jobId
      activeJobId = jobId
      alog(`[autogen] char ${key} job ${jobId} queued, polling…`)
      onJob({ jobId, status: 'queued', httpStatus: res.status })
      const url = await pollGenerationJob(jobId, { onStatus: onJob })
      alog(`[autogen] char ${key} ✓ done in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
      atime(`char ${key}`, Date.now() - t0)
      set((state) => {
        // 성공 → 해당 슬롯 실패 상태 낙관적 제거(거짓-실패 잔존 방지, P1). finally 의 refresh 가 서버 기준으로 재확인.
        const charFailures = state.viewFailures[characterId]
        let viewFailures = state.viewFailures
        const appearanceFailures = charFailures?.[appearanceKey]
        if (appearanceFailures && appearanceFailures[view]) {
          const { [view]: _drop, ...rest } = appearanceFailures
          void _drop
          viewFailures = { ...state.viewFailures, [characterId]: { ...charFailures, [appearanceKey]: rest } }
        }
        return {
          characterAssets: state.characterAssets.map((a) =>
            a.characterId === characterId
              ? {
                  ...a,
                  appearances: a.appearances.map((appearance) =>
                    appearance.appearanceKey === appearanceKey
                      ? { ...appearance, sheetUrl: view === 'main' ? url : appearance.sheetUrl }
                      : appearance,
                  ),
                }
              : a,
          ),
          viewFailures,
          // 그려졌으니 제출 전 거절 기억도 지운다 — "내용 검사에 걸림" 배지가 그린 칸에 남지 않게.
          contentRefusals: withoutContentRefusal(state.contentRefusals, refusalKey),
        }
      })
      // 새 그림의 기록을 다시 읽는다 — 상세의 기록(시계) · "바뀜" 표시가 새 그림 기준이 되게(2026-10-20 팝업 e2e). 못 읽어도 그림은 그대로.
      const candidates = await loadCharacterSlotCandidates(projectId, characterId, appearanceKey, view).catch(() => null)
      if (candidates?.length && useProjectStore.getState().projectId === projectId) {
        set((state) => ({
          characterAssets: state.characterAssets.map((a) =>
            a.characterId === characterId
              ? {
                  ...a,
                  appearances: a.appearances.map((appearance) =>
                    appearance.appearanceKey === appearanceKey
                      ? { ...appearance, viewCandidates: { ...appearance.viewCandidates, [view]: candidates } }
                      : appearance,
                  ),
                }
              : a,
          ),
        }))
      }
      const asset = get().characterAssets.find((a) => a.characterId === characterId)
      if (asset) registerCharacterCard(asset, projectId)
      notifyGenerationComplete('artist', translate(useLocaleStore.getState().locale, 'Character image')) // 다른 stage에 있을 때만 알림(store가 판단)
      return { jobId, status: 'completed', resultUrl: url, httpStatus: res.status }
    } catch (err) {
      console.warn(
        `[autogen] char ${key} ✗ failed in ${((Date.now() - t0) / 1000).toFixed(1)}s:`,
        err instanceof Error ? err.message : err,
      )
      const raw = err instanceof Error ? err.message : String(err)
      const receipt = lastReceipt as GenerationJobReceipt | null
      if (!receipt || !['failed', 'timed_out'].includes(receipt.status)) onJob({ jobId: activeJobId, status: 'failed', error: raw })
      // 실패를 그 자리에서 적는다 — 그리는 중에서 빠진 뒤 실패 기록을 다시 읽기 전 사이에 이어 그리기가 다시 요청하지 않게(검증 지적 1).
      set((state) => ({ error: raw || 'Character view generation failed', viewFailures: withViewFailure(state.viewFailures, characterId, appearanceKey, view) }))
      // 카드의 작은 배지는 스크롤하면 사라진다 — 채팅은 stage 를 옮겨도 남는 기록이다.
      notifyGenerationFailed('artist', translate(useLocaleStore.getState().locale, 'Character image'), raw)
      return { jobId: activeJobId, status: 'failed', error: raw }
    } finally {
      set((state) => ({
        generatingViews: state.generatingViews.filter(
          (active) => !sameCharacterAppearanceSlot(active, characterId, appearanceKey, view),
        ),
      }))
      // 시도 후 실패 상태(viewFailures) 갱신 — 배지/우회버튼이 reload 없이 최신화. best-effort.
      void get().refreshViewFailures()
    }
  },

  retryCharacterViewSafe: async (characterId, appearanceKey, view, model) => {
    await get().generateCharacterView(characterId, appearanceKey, view, 'ui', undefined, true, model)
  },

  // 생성 상태(실패/대기) 조회 — generation_jobs 는 RLS 로 클라 직접 불가 → owner-checked 엔드포인트.
  //   per-character/per-view 실패(reload-survivable)를 viewFailures 로 보관하고, 서버가 그리는 중인(queued) 대표 그림 · 배경은
  //   "그리는 중"으로 세면서 /api/generation-jobs/[id] reconcile(pollGenerationJob)로 마무리해 카드에 바로 넣는다
  //   (webhook 누락 안전망 · 2026-10-27 디자이너 QA 1차 #05 #06: 서버 그림을 세지 않아 그리는 중에 다시 그리기가 떴고,
  //   모습 키가 빠져 다 그린 그림이 새로고침해야 보였다). 같은 작업은 pollGenerationJob 이 하나로 합친다.
  syncGenerationStatus: async (projectId) => {
    // 읽기를 시작한 시각을 남긴다 — 그리기 단계가 시작되기 전에 보낸 읽기의 답은 "그 뒤의 상태"로 치지 않는다.
    const requestedAt = Date.now()
    try {
      const res = await fetch(
        `/api/artist/generation-status?projectId=${encodeURIComponent(projectId)}`,
      )
      if (!res.ok) return
      const { failures, queuedMain, worldFailures, queuedWorld, capacitySkips, propFailures, queuedProps, imagesStarted } = (await res.json()) as {
        imagesStarted?: boolean | null
        capacitySkips?: Record<string, 'user' | 'global'>
        propFailures?: Parameters<typeof propFailuresFromStatus>[0]
        queuedProps?: Array<{ propId: string; appearanceKey?: string | null; jobId: string }>
        failures: Array<{
          characterId: string
          appearanceKey: string
          view: string
          error: string | null
          failCount: number
          safeFailCount: number
          moderation: boolean
        }>
        queuedMain: Array<{ characterId: string; appearanceKey: string; jobId: string }>
        queuedWorld?: Array<{ locationId: string; appearanceKey: string | null; jobId: string }>
        worldFailures?: Array<{
          locationId: string
          column: string
          error: string | null
          failCount: number
          safeFailCount: number
          moderation: boolean
        }>
      }
      if (useProjectStore.getState().projectId !== projectId) return
      const vf: ViewFailures = {}
      for (const f of failures) {
        if (!f.appearanceKey) continue
        ;((vf[f.characterId] ??= {})[f.appearanceKey] ??= {})[f.view] = {
          error: f.error,
          moderation: f.moderation,
          failCount: f.failCount,
          safeFailCount: f.safeFailCount,
        }
      }
      set({
        worldFailures: worldFailuresFromStatus(worldFailures),
        viewFailures: vf,
        capacitySkips: capacitySkips ?? {},
        propFailures: propFailuresFromStatus(propFailures),
        // 새 흐름 판정(m1126 O1) — 한 번 참이면 이 화면에서는 다시 거짓으로 돌리지 않는다(창구가 모르면 null 이 와도 있던 값을 둔다).
        //   읽는 사이 다른 프로젝트로 옮겼으면 그 프로젝트 값을 건드리지 않는다.
        imagesStarted:
          useProjectStore.getState().projectId !== projectId || get().imagesStarted === true
            ? get().imagesStarted
            : typeof imagesStarted === 'boolean' ? imagesStarted : get().imagesStarted,
      })
      // 서버가 그리는 중인 소품(D7) — 그리는 중으로 세고 작업 확인(reconcile)으로 마무리해 카드에 바로 넣는다(배경과 같다).
      for (const { propId, appearanceKey, jobId } of queuedProps ?? []) {
        // 칸(소품 × 모습)마다 — 모습 그림이면 그 모습 행을 다시 읽는다(m1126 A3).
        const slot = propSlotKey(propId, appearanceKey)
        if (get().generatingProps.includes(slot)) continue
        set((state) => ({ generatingProps: [...state.generatingProps, slot] }))
        void pollGenerationJob(jobId)
          .then(() => (appearanceKey ? refreshPropAppearanceRow(projectId, propId, appearanceKey, set) : refreshPropRow(projectId, propId, set)))
          .catch(() => {
            if (useProjectStore.getState().projectId !== projectId) return
            set((state) => ({ propFailures: { ...state.propFailures, [slot]: state.propFailures[slot] ?? { error: 'failed', moderation: false, failCount: 1, safeFailCount: 0 } } }))
            void refreshPropFailures(projectId, set)
          })
          .finally(() => {
            if (useProjectStore.getState().projectId !== projectId) return
            set((state) => ({ generatingProps: state.generatingProps.filter((id) => id !== slot) }))
          })
      }
      for (const { locationId, appearanceKey, jobId } of queuedWorld ?? []) {
        const slotKey = worldFailureKey(locationId, appearanceKey)
        if (get().generatingLocations.includes(slotKey)) continue
        set((state) => ({ generatingLocations: [...state.generatingLocations, slotKey] }))
        void pollGenerationJob(jobId)
          .then((url) => {
            if (useProjectStore.getState().projectId !== projectId) return
            set((state) => ({ worldAssets: state.worldAssets.map((world) =>
              world.locationId !== locationId ? world : appearanceKey && appearanceKey !== DEFAULT_LOCATION_APPEARANCE_KEY
                ? { ...world, appearances: (world.appearances ?? []).map((appearance) => appearance.appearanceKey === appearanceKey ? { ...appearance, wideShot: url } : appearance) }
                : { ...world, wideShot: url },
            ) }))
            return refreshLocationCandidates(projectId, locationId, set)
          })
          .catch(() => {
            if (useProjectStore.getState().projectId !== projectId) return
            // 그리는 중에서 빼기 전에 실패로 먼저 적는다 — 실패 기록을 다시 읽기 전 사이에 이어 그리기가 다시 요청하지 않게(검증 지적 1).
            set((state) => ({ worldFailures: { ...state.worldFailures, [slotKey]: state.worldFailures[slotKey] ?? { error: 'failed', moderation: false, failCount: 1, safeFailCount: 0 } } }))
            void refreshWorldFailures(projectId, set)
          })
          .finally(() => {
            if (useProjectStore.getState().projectId !== projectId) return
            set((state) => ({ generatingLocations: state.generatingLocations.filter((key) => key !== slotKey) }))
          })
      }
      for (const { characterId, appearanceKey, jobId } of queuedMain) {
        if (!appearanceKey) continue
        const slot: CharacterAppearanceSlot = { characterId, appearanceKey, view: 'main' }
        if (get().generatingViews.some((active) => sameCharacterAppearanceSlot(active, characterId, appearanceKey, 'main'))) continue
        set((state) => ({ generatingViews: [...state.generatingViews, slot] }))
        void pollGenerationJob(jobId)
          .then((url) => {
            if (useProjectStore.getState().projectId !== projectId) return
            set((state) => ({
              characterAssets: state.characterAssets.map((ca) => {
                if (ca.characterId !== characterId) return ca
                const appearances = ca.appearances.map((appearance) =>
                  appearance.appearanceKey === appearanceKey ? { ...appearance, sheetUrl: url } : appearance,
                )
                return { ...ca, appearances, views: { ...ca.views, main: mainImageFromAppearances(ca.views.main, appearances) } }
              }),
            }))
          })
          .catch(() => {
            if (useProjectStore.getState().projectId !== projectId) return
            // 그리는 중에서 빼기 전에 실패로 먼저 적는다 — 실패 기록을 다시 읽기 전 사이에 이어 그리기가 다시 요청하지 않게(검증 지적 1).
            set((state) => ({ viewFailures: withViewFailure(state.viewFailures, characterId, appearanceKey, 'main') }))
            void get().refreshViewFailures()
          })
          .finally(() => {
            if (useProjectStore.getState().projectId !== projectId) return
            set((state) => ({
              generatingViews: state.generatingViews.filter((active) => !sameCharacterAppearanceSlot(active, characterId, appearanceKey, 'main')),
            }))
          })
      }
      set({ serverDrawCheckedAt: requestedAt })
    } catch {
      // best-effort — 상태 조회 실패는 로드를 막지 않는다.
    }
  },

  refreshViewFailures: async () => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return
    try {
      const res = await fetch(
        `/api/artist/generation-status?projectId=${encodeURIComponent(projectId)}`,
      )
      if (!res.ok) return
      const { failures, worldFailures } = (await res.json()) as {
        failures: Array<{
          characterId: string
          appearanceKey: string
          view: string
          error: string | null
          failCount: number
          safeFailCount: number
          moderation: boolean
        }>
        worldFailures?: Parameters<typeof worldFailuresFromStatus>[0]
      }
      const vf: ViewFailures = {}
      for (const f of failures) {
        if (!f.appearanceKey) continue
        ;((vf[f.characterId] ??= {})[f.appearanceKey] ??= {})[f.view] = {
          error: f.error,
          moderation: f.moderation,
          failCount: f.failCount,
          safeFailCount: f.safeFailCount,
        }
      }
      set({ viewFailures: vf, worldFailures: worldFailuresFromStatus(worldFailures) })
    } catch {
      // best-effort
    }
  },

  // main → 4방향 순서 생성. 방향 i2i 는 main 이 DB 에 있어야 하므로 main 을 먼저 await 한 뒤
  // 4방향을 제한된 풀로 병렬 생성. 카드 "Generate All Views" / 시트 재생성용.
  // object 캐릭터는 main 만 생성 — 방향뷰 불필요.
  generateCharacterAllViews: async (characterId, appearanceKey, actor = 'ui', instruction, model, options) => {
    // 캐릭터 = 턴어라운드 시트 1장(모든 뷰 포함), 사물 = 단일 이미지 — 둘 다 main 하나만 생성(#7·#9 2026-07-11).
    //   방향뷰(개별 i2i) 생성 폐기: 라우트가 사람 main 을 와이드 턴어라운드로 그린다.
    return await get().generateCharacterView(characterId, appearanceKey, 'main', actor, instruction, undefined, model, options)
  },

  generateWorldAsset: async (locationId, actor = 'ui', options) => {
    if (isDemoSession()) return
    const { sceneManifest, selectedBoostPreset, imageProvider } = get()
    const location = sceneManifest?.locations.find(
      (l) => l.locationId === locationId,
    )
    const scene = sceneManifest?.scenes.find((s) => s.location === locationId) ?? null
    if (!location) return
    if (get().generatingLocations.includes(locationId)) return

    set((state) => ({
      generatingLocations: [...state.generatingLocations, locationId],
      error: null,
    }))

    try {
      const pid = useProjectStore.getState().projectId
      if (pid && shouldMarkWorldGenerationUserEdited(actor)) {
        await markLocationUserEdited(pid, locationId)
        set((state) => ({
          worldAssets: state.worldAssets.map((w) =>
            w.locationId === locationId ? { ...w, userEdited: true } : w,
          ),
          sceneManifest: state.sceneManifest
            ? {
                ...state.sceneManifest,
                locations: state.sceneManifest.locations.map((l) =>
                  l.locationId === locationId ? { ...l, userEdited: true } : l,
                ),
              }
            : state.sceneManifest,
        }))
      }

      // 배경 = 이미지 1장(#6·#9): consistency 위해 wide 1컷만 생성·관리. establishing 생성 폐기.
      //   suffix는 WORLD_SHOT_SUFFIX 단일 출처 사용 (generateWorldShot과 동일 문구).
      const wideShot = await generateAndPersistWorldShot(
        pid,
        locationId,
        'wide_shot',
        buildWorldShotPromptForLocation(location, scene, selectedBoostPreset, 'wideShot'),
        imageProvider,
        actor,
        options,
        { descriptionHash: computeWorldDescriptionHash(location.visualDescription) },
      )
      if (wideShot) {
        set((state) => ({
          worldAssets: state.worldAssets.map((w) =>
            w.locationId === locationId ? { ...w, wideShot } : w,
          ),
        }))
        if (pid) await refreshLocationCandidates(pid, locationId, set)
      }
      if (pid) void refreshWorldFailures(pid, set)
      notifyGenerationComplete('artist', translate(useLocaleStore.getState().locale, 'Background image')) // 다른 stage에 있을 때만 알림(store가 판단)
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err)
      set({ error: raw || 'World generation failed' })
      options?.onJob?.({ jobId: null, status: 'failed', error: raw })
      notifyGenerationFailed('artist', translate(useLocaleStore.getState().locale, 'Background image'), raw)
    } finally {
      set((state) => ({
        generatingLocations: state.generatingLocations.filter(
          (id) => id !== locationId,
        ),
      }))
    }
  },

  generateWorldShot: async (locationId, shot, promptOverride, actor = 'ui', model, extra) => {
    if (isDemoSession()) return
    const pid = useProjectStore.getState().projectId
    const variantKey = extra?.appearanceKey && extra.appearanceKey !== DEFAULT_LOCATION_APPEARANCE_KEY ? extra.appearanceKey : null
    const slotKey = worldFailureKey(locationId, variantKey)
    // 1초 안에 다시 누른 요청 — 겹친 요청으로 알린다. 답 없이 끝나면 재생성 이어 그리기가 그 칸을 실패로 적었다(2026-10-28 검토 지적).
    if (actor === 'ui' && !claimAction(`artist:world:${pid}:${slotKey}:${shot}`)) {
      extra?.onJob?.({ jobId: null, status: 'deduped' })
      return
    }
    if (get().generatingLocations.includes(slotKey)) {
      extra?.onJob?.({ jobId: null, status: 'deduped' })
      return
    }
    const { sceneManifest, selectedBoostPreset, imageProvider } = get()
    const location = sceneManifest?.locations.find(
      (l) => l.locationId === locationId,
    )
    const scene = sceneManifest?.scenes.find((s) => s.location === locationId) ?? null
    if (!location) {
      console.warn(`[autogen] world ${locationId}:${shot} SKIPPED — no matching location in sceneManifest`)
      extra?.onJob?.({ jobId: null, status: 'failed', error: 'Background not found' })
      return
    }

    // location 단위 가드를 두지 않음 — 같은 로케이션의 wide/establishing 을 병렬 생성할 수 있어야 함.
    set((state) => ({
      generatingLocations: [...state.generatingLocations, slotKey],
      error: null,
    }))

    const t0 = Date.now()
    let lastReceipt: GenerationJobReceipt | null = null
    const onJob: GenerationJobObserver = (receipt) => {
      lastReceipt = receipt
      // 이 칸의 새 제출이 정식 접수됐다 — 인물 경로와 같은 이유로 지난 제출 전 거절 기억을 지운다.
      if (receipt.jobId && receipt.status === 'queued') {
        set((state) => ({ contentRefusals: withoutContentRefusal(state.contentRefusals, slotKey) }))
      }
      extra?.onJob?.(receipt)
    }
    alog(`[autogen] world ${locationId}:${shot} → submitting…`)
    try {
      // 모습의 환경 조건은 그 모습 설명에서만 읽는다. 기존 씬의 낮/조명이 섞이지 않게 한다.
      const variant = variantKey
        ? get().worldAssets.find((w) => w.locationId === locationId)?.appearances?.find((a) => a.appearanceKey === variantKey) ?? null
        : null
      if (variantKey && !variant) throw new Error('Background appearance not found')
      // 사용자 편집 프롬프트 우선, 없으면 Producer-only 또는 Writer scene context 를 포함한 기본 프롬프트.
      const prompt =
        promptOverride ??
        (variant
          ? buildWorldShotPromptForAppearance(location, variant.visualDescription ?? '', selectedBoostPreset, shot)
          : buildWorldShotPromptForLocation(location, scene, selectedBoostPreset, shot))
      if (pid && shouldMarkWorldGenerationUserEdited(actor)) {
        await markLocationUserEdited(pid, locationId)
        if (useProjectStore.getState().projectId !== pid) return
        set((state) => ({
          worldAssets: state.worldAssets.map((w) =>
            w.locationId === locationId ? { ...w, userEdited: true } : w,
          ),
          sceneManifest: state.sceneManifest
            ? {
                ...state.sceneManifest,
                locations: state.sceneManifest.locations.map((l) =>
                  l.locationId === locationId ? { ...l, userEdited: true } : l,
                ),
              }
            : state.sceneManifest,
        }))
      }
      const url = await generateAndPersistWorldShot(
        pid,
        locationId,
        WORLD_SHOT_COLUMN[shot] as 'wide_shot',
        prompt,
        imageProvider,
        actor,
        {
          traceId: extra?.traceId,
          onJob,
          quietQuota: extra?.quietQuota,
          // 제출 전 내용 검사에 걸렸다 — 어떤 배경 모습이 걸렸는지 그 칸(slotKey) 에 이름과 함께 적어 둔다.
          onContentRefusal: (name) =>
            set((state) => ({ contentRefusals: { ...state.contentRefusals, [slotKey]: { name } } })),
        },
        {
          model,
          safeMode: extra?.safeMode,
          descriptionHash: computeWorldDescriptionHash(variant?.visualDescription ?? location.visualDescription),
          appearanceKey: variantKey,
        },
      )
      if (useProjectStore.getState().projectId !== pid) return
      if (pid) void refreshWorldFailures(pid, set)
      if (!url) {
        // 서버가 같은 배경을 이미 그리는 중이라 겹친 요청을 건너뛰었거나(deduped) 자리 부족 안내를 이미 띄웠으면 조용히 끝낸다 —
        //   멈췄다는 안내는 서버 give-up 게이트(skipped)일 때만(캐릭터 경로와 같은 구분, 2026-10-20 e2e 의 거짓 경고).
        const last = lastReceipt as GenerationJobReceipt | null
        if (last?.status !== 'skipped') return
        // 서버 give-up 게이트로 자동 생성 skip — 에러는 아니지만 사용자에게는 알려야 한다(캐릭터 경로와 동일 이유).
        alog(`[autogen] world ${locationId}:${shot} — give-up 게이트로 자동 생성 skip`)
        notifyGenerationGaveUp('artist', translate(useLocaleStore.getState().locale, 'Background image'))
        return
      }
      alog(`[autogen] world ${locationId}:${shot} ✓ done in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
      atime(`world ${locationId}:${shot}`, Date.now() - t0)
      set((state) => ({
        worldAssets: state.worldAssets.map((w) =>
          w.locationId !== locationId
            ? w
            : variantKey
              ? { ...w, appearances: (w.appearances ?? []).map((a) => (a.appearanceKey === variantKey ? { ...a, wideShot: url } : a)) }
              : { ...w, [shot]: url },
        ),
        // 그려졌으니 제출 전 거절 기억도 지운다(인물 경로와 같은 사상).
        contentRefusals: withoutContentRefusal(state.contentRefusals, slotKey),
      }))
      if (pid) await refreshLocationCandidates(pid, locationId, set)
      notifyGenerationComplete('artist', translate(useLocaleStore.getState().locale, 'Background image')) // 다른 stage에 있을 때만 알림(store가 판단)
    } catch (err) {
      console.warn(
        `[autogen] world ${locationId}:${shot} ✗ failed in ${((Date.now() - t0) / 1000).toFixed(1)}s:`,
        err instanceof Error ? err.message : err,
      )
      const raw = err instanceof Error ? err.message : String(err)
      const receipt = lastReceipt as GenerationJobReceipt | null
      if (!receipt || !['failed', 'timed_out'].includes(receipt.status)) onJob({ jobId: receipt?.jobId ?? null, status: 'failed', error: raw })
      if (useProjectStore.getState().projectId !== pid) return
      set((state) => ({
        error: raw || 'World generation failed',
        worldFailures: { ...state.worldFailures, [slotKey]: {
          error: raw, moderation: false,
          failCount: (state.worldFailures[slotKey]?.failCount ?? 0) + 1,
          safeFailCount: state.worldFailures[slotKey]?.safeFailCount ?? 0,
        } },
      }))
      notifyGenerationFailed('artist', translate(useLocaleStore.getState().locale, 'Background image'), raw)
    } finally {
      // 같은 locationId 가 중복될 수 있으므로 한 건만 제거. startedAt 은 마지막 작업이 끝날 때만 정리.
      set((state) => {
        if (useProjectStore.getState().projectId !== pid) return {}
        const idx = state.generatingLocations.indexOf(slotKey)
        if (idx === -1) return {}
        const next = state.generatingLocations.slice()
        next.splice(idx, 1)
        return { generatingLocations: next }
      })
    }
  },

  // 약속 B3·B6(2026-09-04): 배경 설명(원천) 편집 — 팝업 프롬프트 편집과 채팅 승인이 함께 쓴다.
  updateLocationDescription: async (locationId, visualDescription, sourceSnapshot) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to update a background')
    const res = await fetch('/api/artist/location', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, locationId, visualDescription, ...(sourceSnapshot ? { sourceSnapshot } : {}) }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    const body = (await res.json()) as { visualDescription?: string | null; visualDescriptionNative?: string | null }
    if (projectId !== useProjectStore.getState().projectId) return
    const en = body.visualDescription ?? visualDescription
    const native = body.visualDescriptionNative ?? visualDescription
    set((state) => ({
      worldAssets: state.worldAssets.map((w) =>
        w.locationId === locationId ? { ...w, visualDescription: en, visualDescriptionNative: native, userEdited: true } : w,
      ),
      sceneManifest: state.sceneManifest
        ? {
            ...state.sceneManifest,
            locations: state.sceneManifest.locations.map((l) =>
              l.locationId === locationId ? { ...l, visualDescription: en, visualDescriptionNative: native, userEdited: true } : l,
            ),
          }
        : state.sceneManifest,
    }))
  },

  // 약속 B4: 후보 히스토리에서 되돌리기 — 서버가 선택본 flip + locations.wide_shot 미러.
  selectLocationCandidate: async (locationId, candidateId, appearanceKey, opts) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to select a background image')
    const variantKey = appearanceKey && appearanceKey !== DEFAULT_LOCATION_APPEARANCE_KEY ? appearanceKey : null
    const res = await fetch('/api/artist/select-location-candidate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, locationId, view: 'wide_shot', candidateId, ...(variantKey ? { appearanceKey: variantKey } : {}) }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      // 다른 스타일 그림 — 채팅 도구가 "바꿨어요"라고 말하지 않게 실패를 돌려준다(2026-10-31 재검토 지적).
      if (body.code === 'other_style') {
        if (!opts?.quiet) refusedOtherStyle()
        return { ok: false, code: 'other_style' }
      }
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    const { url } = (await res.json()) as { url: string }
    set((state) => ({
      worldAssets: state.worldAssets.map((w) => {
        if (w.locationId !== locationId) return w
        if (variantKey) {
          return {
            ...w,
            appearances: (w.appearances ?? []).map((a) =>
              a.appearanceKey === variantKey
                ? { ...a, wideShot: url, candidates: a.candidates.map((c) => ({ ...c, isSelected: c.id === candidateId })) }
                : a,
            ),
          }
        }
        return { ...w, wideShot: url, candidates: (w.candidates ?? []).map((c) => ({ ...c, isSelected: c.id === candidateId })) }
      }),
    }))
    return { ok: true }
  },

  createLocationAppearance: async (locationId, label, visualDescription, narrativeTime, options) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to create a background appearance')
    const res = await fetch('/api/artist/location-appearance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, locationId, label, visualDescription, narrativeTime }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    const created = (await res.json()) as {
      appearanceKey: string
      label: string
      narrativeTime: NarrativeTime | null
      visualDescription: string | null
      visualDescriptionNative: string | null
    }
    if (useProjectStore.getState().projectId !== projectId) {
      options?.onCreated?.(created.appearanceKey)
      options?.onJob?.({ jobId: null, status: 'skipped', error: 'Project changed before image generation' })
      return created.appearanceKey
    }
    set((state) => ({
      worldAssets: state.worldAssets.map((w) =>
        w.locationId === locationId
          ? {
              ...w,
              appearances: [
                ...(w.appearances ?? []),
                {
                  appearanceKey: created.appearanceKey,
                  label: created.label,
                  narrativeTime: created.narrativeTime,
                  visualDescription: created.visualDescription,
                  visualDescriptionNative: created.visualDescriptionNative,
                  wideShot: null,
                  candidates: [],
                },
              ],
            }
          : w,
      ),
    }))
    get().selectLocationAppearance(locationId, created.appearanceKey)
    options?.onCreated?.(created.appearanceKey)
    // 약속 C4·C10: 만든 직후 이미지 자동 생성 — 기본 모습 wide_shot 을 연속성 참조로(서버가 붙인다).
    if (options?.generate) {
      const drawing = get().generateWorldShot(locationId, 'wideShot', undefined, options.actor ?? 'ui', options.model, {
        appearanceKey: created.appearanceKey,
        ...(options.traceId ? { traceId: options.traceId } : {}),
        ...(options.onJob ? { onJob: options.onJob } : {}),
      })
      // 화면 단추는 그림을 기다리지 않는다(오너 2026-12-01) — 카드의 그 모습 칸이 그리는 중을 보인다.
      if (waitsForLookImage(options.actor)) await drawing
      else void drawing.catch(() => undefined)
    }
    return created.appearanceKey
  },

  renameLocationAppearance: async (locationId, appearanceKey, label, narrativeTime) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to rename a background appearance')
    const res = await fetch('/api/artist/location-appearance', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, locationId, appearanceKey, label, ...(narrativeTime !== undefined ? { narrativeTime } : {}) }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    const row = (await res.json()) as { label: string; narrativeTime: NarrativeTime | null }
    set((state) => ({
      worldAssets: state.worldAssets.map((w) =>
        w.locationId === locationId
          ? { ...w, appearances: (w.appearances ?? []).map((a) => (a.appearanceKey === appearanceKey ? { ...a, label: row.label, narrativeTime: row.narrativeTime } : a)) }
          : w,
      ),
    }))
  },

  updateLocationAppearanceDescription: async (locationId, appearanceKey, visualDescription) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to update a background appearance')
    const res = await fetch('/api/artist/location-appearance', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, locationId, appearanceKey, visualDescription }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    const row = (await res.json()) as { visualDescription: string | null; visualDescriptionNative: string | null }
    set((state) => ({
      worldAssets: state.worldAssets.map((w) =>
        w.locationId === locationId
          ? {
              ...w,
              appearances: (w.appearances ?? []).map((a) =>
                a.appearanceKey === appearanceKey
                  ? { ...a, visualDescription: row.visualDescription ?? visualDescription, visualDescriptionNative: row.visualDescriptionNative ?? visualDescription }
                  : a,
              ),
            }
          : w,
      ),
    }))
  },

  deleteLocationAppearance: async (locationId, appearanceKey) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to delete a background appearance')
    const res = await fetch('/api/artist/location-appearance', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, locationId, appearanceKey }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    set((state) => ({
      worldAssets: state.worldAssets.map((w) =>
        w.locationId === locationId ? { ...w, appearances: (w.appearances ?? []).filter((a) => a.appearanceKey !== appearanceKey) } : w,
      ),
    }))
  },

  // 약속 B9: 우회(safe) 재시도 — 서버가 슬롯의 최근 실패가 moderation 류일 때만 순화 변환을 적용한다.
  retryWorldShotSafe: async (locationId, model, appearanceKey) => {
    await get().generateWorldShot(locationId, 'wideShot', undefined, 'ui', model, { safeMode: true, appearanceKey: appearanceKey ?? null })
  },

  // Artist 탭 unlock 이후 비어있는 이미지 자동생성 (crop 폐기 후 재설계, 2026-06-05 / main 우선 2단계 2026-06-07).
  //   대표 이미지(프로듀서 캐릭터 view_main, 로케이션 wide_shot)는 writer v2Design 직후 서버 초안이 채운다.
  //   이 함수는 post-unlock 경로라 design_tokens/look 이 이미 존재하는 상태에서만 보강한다.
  //   producer main 은 서버 초안 트리거(draft-trigger.ts)가 단일 생산자다(C1) — 여기서
  //   client 가 main 을 다시 자동 제출하지 않는다(이중 생성/과금 방지; 서버 실패는 카드 배지로 표시).
  //   여기선 writer-origin 오픈캐스트 main 과 월드 fallback 만 보강한다(자연 캐시 skip).
  drawMissingImages: async (opts = {}) => {
    const pid = useProjectStore.getState().projectId
    const { characterAssets, worldAssets, generatingViews, generatingLocations, viewFailures, worldFailures, capacitySkips } = get()
    // [완료하기]와 같은 기준 — 대표 모습에 시트가 있어야 그린 것이다(completion-gaps). 그리는 중인 칸은 다시 보내지 않는다(같은 그림이 두 번 나간다).
    const targets = missingDrawTargets({
      characters: characterAssets,
      worlds: worldAssets,
      drawingViews: generatingViews,
      drawingLocations: generatingLocations,
      failedViews: viewFailures,
      failedLocations: worldFailures,
      capacitySkips,
    }, { skipFailed: opts.skipFailed })
    const receipts: GenerationJobReceipt[] = []
    const onJob: GenerationJobObserver = (receipt) => { receipts.push(receipt) }
    // 늦게 시작하는 그림은 그때의 프로젝트를 읽는다 — 다른 프로젝트로 옮겼으면 보내지 않는다(옮겨 간 프로젝트에 과금하지 않게).
    const sameProject = () => !!pid && useProjectStore.getState().projectId === pid
    const tasks: Array<() => Promise<void>> = [
      ...targets.characters.map(({ characterId, appearanceKey }) => async () => {
        if (!sameProject()) return
        await get().generateCharacterView(characterId, appearanceKey, 'main', 'auto', undefined, undefined, undefined, { onJob, quietQuota: opts.quietQuota })
      }),
      ...targets.worlds.map((locationId) => async () => {
        if (!sameProject()) return
        await get().generateWorldShot(locationId, 'wideShot', undefined, 'auto', undefined, { onJob, quietQuota: opts.quietQuota })
      }),
    ]
    // 자동 생성과 같은 가변 동시 장수(러프 중 1 · 아니면 3) — 한꺼번에 보내면 유저 한도(6)에 막힌다(2026-10-27 디자이너 QA 1차 #05).
    //   한 장의 실패가 나머지를 막지 않는다(각 생성 함수가 실패를 스스로 알린다).
    await runAdaptivePool(tasks, fetchArtistGenerationLimit).catch(() => undefined)
    // 접수 전에 거절됐다(자리 없음 · 이용권 · 내용 규칙) — 자리 없음이면 어느 자리였는지 함께 본다.
    const refusals = receipts.filter((receipt) => receipt.status === 'failed' && !receipt.jobId && (receipt.httpStatus ?? 0) >= 400)
    const refusedScope = refusals.length === 0
      ? null
      : refusals.some((receipt) => receipt.quotaScope === 'global') ? 'global'
        : refusals.every((receipt) => receipt.quotaScope === 'user') ? 'user'
          : 'other'
    return {
      requested: tasks.length,
      // 보낸 장수 — 접수 번호가 붙고 실패로 끝나지 않은 작업 수(같은 작업의 진행 알림은 한 번만, 마지막 알림 기준).
      //   실패로 끝난 그림을 보낸 것으로 세면 다음 바퀴가 같은 칸을 다시 요청(과금)한다(검증 지적 1).
      submitted: (() => {
        const last = new Map<string, GenerationJobReceipt['status']>()
        for (const receipt of receipts) if (receipt.jobId) last.set(receipt.jobId, receipt.status)
        return [...last.values()].filter((status) => status !== 'failed' && status !== 'timed_out').length
      })(),
      refused: refusals.length > 0,
      refusedScope,
      waitingForStyle: receipts.some((receipt) => receipt.error === 'waiting_for_style'),
    }
  },

  markDrawingBegan: (projectId) => {
    if (get().drawingBeganAt?.projectId === projectId) return
    set({ drawingBeganAt: { projectId, at: Date.now() } })
  },

  continueMissingImages: async () => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return
    const current = get().drawContinue
    const mine = current.projectId === projectId ? current : { projectId, rounds: 0, stopped: false, running: false, paused: false, userWaitSince: null }
    // 내 한도에 막혀 기다리는 중이면(처음 막힌 뒤 30분 안) 바퀴 상한을 보지 않는다(2026-10-27 오너 재확인).
    const userWaiting = mine.userWaitSince != null && Date.now() - mine.userWaitSince < USER_LIMIT_WAIT_MAX_MS
    if (mine.running || mine.stopped || mine.paused) return
    if (mine.rounds >= DRAW_CONTINUE_MAX_ROUNDS && !userWaiting) {
      // 바퀴를 다 썼고 내 한도 기다림도 끝났다 — 그대로 돌아가면 판단이 "이어 그리기"에 머문다. 멈추고 단추로 남긴다.
      set({ drawContinue: { ...mine, stopped: true, userWaitSince: null } })
      return
    }
    set({ drawContinue: { ...mine, running: true } })
    // 이미 내 한도에 막혀 기다리는 중이면 다시 볼 때 같은 한도 안내를 다시 띄우지 않는다(처음 막힐 때 한 번만, 검토).
    const outcome = await get().drawMissingImages({ skipFailed: true, quietQuota: mine.userWaitSince != null })
    if (useProjectStore.getState().projectId !== projectId) return
    // 잠시 쉬었다가 다시 본다 — 쉬는 동안 판단은 "기다림"이라 단추도 뜨지 않는다.
    const pauseFor = (ms: number) => {
      setTimeout(() => {
        const now = get().drawContinue
        if (now.projectId === projectId && now.paused) set({ drawContinue: { ...now, paused: false } })
      }, ms)
    }
    // 그림체를 읽는 중이라 기다리게 했다 — 바퀴로 세지 않고 멈추지 않는다(읽기가 끝나면 서버가 빈칸을 그린다).
    if (outcome.waitingForStyle && outcome.submitted === 0 && !outcome.refused) {
      set({ drawContinue: { ...mine, running: false, paused: true } })
      pauseFor(STYLE_WAIT_RECHECK_MS)
      return
    }
    const rounds = mine.rounds + 1
    // 내 한도에 막혔다 — 내 다른 그림이 끝나기를 기다렸다가 다시 본다(2026-09-11 오너 (가)). 기다림은 바퀴 수가 아니라 시간으로 끊는다:
    //   처음 막힌 뒤 30분(새로 보낸 그림이 생기면 다시 잰다)까지 1분마다 다시 보고, 그래도 자리가 없으면 멈추고 단추로 남긴다(2026-10-27).
    //   모두의 자리가 찼거나 다른 까닭으로 거절됐거나 새로 보낸 것이 없으면(겹친 요청 · 이미 있음뿐) 멈추고 단추로 남긴다(자동 재시도 없음).
    const now = Date.now()
    const userWaitSince = outcome.refusedScope === 'user' ? (outcome.submitted > 0 ? now : mine.userWaitSince ?? now) : null
    const waitForMine = userWaitSince != null && now - userWaitSince < USER_LIMIT_WAIT_MAX_MS
    set({
      drawContinue: {
        projectId,
        rounds,
        stopped: waitForMine ? false : outcome.refusedScope === 'user' || outcome.refused || outcome.submitted === 0 || rounds >= DRAW_CONTINUE_MAX_ROUNDS,
        running: false,
        paused: waitForMine,
        userWaitSince: waitForMine ? userWaitSince : null,
      },
    })
    if (waitForMine) pauseFor(USER_LIMIT_RECHECK_MS)
  },

  redrawMissingImages: async () => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return
    // 이어 그리기와 동시에 돌지 않는다 — 함께 돌면 자리보다 많이 보내거나 같은 그림을 두 번 요청할 수 있다.
    const current = get().drawContinue
    if (current.projectId === projectId && current.running) return
    set({ drawContinue: { projectId, rounds: 0, stopped: false, running: true, paused: false, userWaitSince: null } })
    try {
      await get().drawMissingImages()
    } finally {
      const now = get().drawContinue
      if (now.projectId === projectId) set({ drawContinue: { ...now, running: false } })
    }
  },

  autoGenerateBaseImages: async () => {
    const { characterAssets, worldAssets } = get()
    const projectId = useProjectStore.getState().projectId
    // 동시 in-flight 상한은 가변이다 — 러프 스토리보드가 도는 동안 1장, 아니면 2장(runAdaptivePool).

    // 방향뷰(main reference i2i) + 월드 빈칸 보강. main 은 서버 초안이 채우므로 client 는 main 제출 안 함.
    const restTasks: Array<() => Promise<void>> = []
    const queuedRest: string[] = []
    const skipped: string[] = []
    for (const c of characterAssets) {
      // 캐릭터 = 턴어라운드 시트 1장(#7): 방향뷰 자동 생성 폐기. main(시트) 빈칸만 자율 채움.
      if (c.entityType === 'object') {
        // 사물: 단일 이미지는 사용자 버튼 생성(자동 대상 아님) — 기존 동작 유지.
        skipped.push(`char ${c.characterId} (object — 버튼 생성)`)
        continue
      }
      if (c.views.main != null) {
        skipped.push(`char ${c.characterId}:main (이미 있음)`)
        continue
      }
      // main(턴어라운드 시트) 빈칸: writer-origin(오픈캐스트)은 서버 초안 대상이 아니므로 post-unlock 자율 생성,
      //   producer 인물은 writer v2Design 서버 초안이 채우므로 대기. 멱등: generateCharacterView 가 generatingViews/서버 dedupe.
      if (c.origin === 'writer') {
        queuedRest.push(`char ${c.characterId}:main (opencast 턴어라운드 자율)`)
        restTasks.push(async () => {
          // 차례를 기다리는 사이 다른 프로젝트(시리즈 다른 화 — 인물 번호가 같다)로 옮겼으면 보내지 않는다(2026-10-27 검토).
          if (useProjectStore.getState().projectId !== projectId) return
          await get().generateCharacterView(c.characterId, requireDefaultAppearanceKey(c), 'main', 'auto')
        })
      } else {
        skipped.push(`char ${c.characterId}:main (server 초안 대기)`)
      }
    }
    for (const w of worldAssets) {
      // 약속 D9·D10(2026-09-04): 이 세션에서 이미 도는(대기 포함) 배경은 다시 요청하지 않는다 — Artist↔Writer 왕복으로
      //   페이지가 다시 마운트돼도 요청은 하나다. 서버 큐에 queued 잡이 있으면 라우트(hasQueuedWorldShotJob)가 또 막는다.
      if (get().generatingLocations.includes(w.locationId)) {
        skipped.push(`world ${w.locationId}:wideShot (already generating)`)
        continue
      }
      if (w.wideShot == null) {
        // (b) 중복 제거: writer v2Design 서버 초안이 이미 wide 를 submit 했으면 webhook 으로 채워진다 →
        //   잠깐 기다렸다 채워지면 client skip, timeout 이면 post-unlock client fallback 생성.
        const locId = w.locationId
        queuedRest.push(`world ${locId}:wideShot (await v2Design server draft → fallback)`)
        restTasks.push(async () => {
          if (!projectId) {
            await get().generateWorldShot(locId, 'wideShot', undefined, 'auto')
            return
          }
          set((s) => ({
            generatingLocations: [...s.generatingLocations, locId],
          }))
          const url = await waitForWorldWideShot(projectId, locId).catch(() => null)
          set((s) => {
            const idx = s.generatingLocations.indexOf(locId)
            if (idx === -1) return {}
            const next = s.generatingLocations.slice()
            next.splice(idx, 1)
            return { generatingLocations: next }
          })
          if (url) {
            alog(`[autogen] world ${locId}:wideShot ✓ server pre-gen 채움 (client skip)`)
            set((s) => ({
              worldAssets: s.worldAssets.map((x) =>
                x.locationId === locId ? { ...x, wideShot: url } : x,
              ),
            }))
            return
          }
          alog(`[autogen] world ${locId}:wideShot — server pre-gen 미도착, client fallback`)
          // 기다리는 사이 다른 프로젝트(시리즈 다른 화 — 장소 id 가 같다)로 옮겼으면 보내지 않는다(2026-10-27).
          if (useProjectStore.getState().projectId !== projectId) return
          await get().generateWorldShot(locId, 'wideShot', undefined, 'auto')
        })
      } else {
        skipped.push(`world ${w.locationId}:wideShot`)
      }
      // establishing shot 자동 생성 폐기(#6·#9) — 배경은 wide 1장만.
    }

    console.log(
      `[autogen] start — rest:${restTasks.length} @ 가변 동시 장수(러프 생성 중 1 · 아니면 3) (producer main=서버 초안 / writer main=자율)`,
      { then: queuedRest, skipped },
    )
    const t0 = Date.now()
    await runAdaptivePool(restTasks, fetchArtistGenerationLimit)
    atime('autogen total', Date.now() - t0, { rest: restTasks.length })
  },

  // 온보딩 "진행" 단일 진입점(유저 클릭만 — architecture §5). look-pending 은 룩 부재 초안 레거시 전용 +
  //   writer 가 추가한 무이미지 캐릭터(origin='writer' && main 없음)의 main 을 재생성한다. 멱등:
  //   generateCharacterView 가 generatingViews/서버 dedupe 로 중복 제출을 막는다.
  refreshLookPendingDrafts: async () => {
    const { characterAssets, viewFailures } = get()
    const targets = characterAssets.filter((c) => {
      const appearanceKey = requireDefaultAppearanceKey(c)
      // 콘텐츠정책/일반 실패 슬롯은 일괄 비대상 — 카드별 우회(safe) 전용(버블 카피 계약과 정합).
      if (viewFailures[c.characterId]?.[appearanceKey]?.main) return false
      const defaultLook = c.appearances.find((appearance) => appearance.appearanceKey === appearanceKey)
      const selectedMain = (defaultLook?.viewCandidates.main ?? []).find((cand) => cand.isSelected)
      // v2Design 이전에 만들어진 룩 부재 초안만 이 분기로 온다(legacy-only). 모습별로 다시 만든 그림은 초안이 아니다.
      const lookPending =
        classifyLookImageStale(c.fixedPrompt, [c.lookFingerprint, defaultLook?.lookFingerprint], {
          sourceHash: selectedMain?.sourceHash ?? null,
          appearanceHash: selectedMain?.appearanceHash ?? null,
        }) === 'look-pending'
      const writerNoMain = c.origin === 'writer' && c.views.main == null
      return lookPending || writerNoMain
    })
    if (targets.length === 0) return
    await runAdaptivePool(
      targets.map((c) => async () => {
        await get().generateCharacterView(c.characterId, requireDefaultAppearanceKey(c), 'main', 'ui')
      }),
      fetchArtistGenerationLimit,
    )
  },

  applyUpdates: async (updates) => {
    // 채팅 명령에는 새 인물 만들기가 없다(2026-10-27 디자이너 QA 1차 #04) — 인물 · 배경은 확정한 산문에서 나온다.
    for (const u of updates) {
      if (u.type === 'regenerateCharacter') {
        const character = get().characterAssets.find((asset) => asset.characterId === u.characterId)
        if (!character) throw new Error(`Character ${u.characterId} was not found`)
        // 약속 C6(2026-09-04): 채팅이 특정 모습을 짚으면 그 모습을 다시 그린다 — 없거나 모르는 키면 기본 모습.
        const requested = u.appearanceKey && character.appearances.some((a) => a.appearanceKey === u.appearanceKey)
          ? u.appearanceKey
          : null
        const appearanceKey = requested ?? requireDefaultAppearanceKey(character)
        // 채팅발 재생성 — generation_jobs.actor='chat' 귀속 (chat-aware-regeneration).
        if (u.views?.length) {
          await runAdaptivePool(
            u.views.map((v) => async () => {
              await get().generateCharacterView(u.characterId, appearanceKey, v, 'chat', u.instruction, undefined, u.model)
            }),
            fetchArtistGenerationLimit,
          )
        } else {
          await get().generateCharacterAllViews(u.characterId, appearanceKey, 'chat', u.instruction, u.model)
        }
      } else if (u.type === 'regenerateWorldAsset') {
        const world = get().worldAssets.find((w) => w.locationId === u.locationId)
        const variantKey = u.appearanceKey && world?.appearances?.some((a) => a.appearanceKey === u.appearanceKey) ? u.appearanceKey : null
        if (variantKey) await get().generateWorldShot(u.locationId, 'wideShot', undefined, 'chat', undefined, { appearanceKey: variantKey })
        else await get().generateWorldAsset(u.locationId, 'chat')
      } else if (u.type === 'createAppearance') {
        await get().createAppearance(u.characterId, u.label, u.appearance, u.narrativeTime)
      } else if (u.type === 'regenerateProp') {
        await get().generateProp(u.propId, 'chat', { instruction: u.instruction, model: u.model, safeMode: u.safeMode })
      }
    }
  },

  markEntered: (projectId) =>
    set((state) =>
      state.enteredProjects[projectId]
        ? state
        : { enteredProjects: { ...state.enteredProjects, [projectId]: true } },
    ),
  uiTab: 'characters',
  setUiTab: (tab) => set({ uiTab: tab }),

  updateCharacterAppearance: async (characterId, appearanceKey, appearance, sourceSnapshot) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to update an appearance')
    const res = await fetch('/api/artist/character-appearance', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, characterId, appearanceKey, appearance, ...(sourceSnapshot ? { sourceSnapshot } : {}) }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    const saved = (await res.json()) as { appearance?: string | null; appearanceNative?: string | null }
    const en = saved.appearance ?? appearance
    const native = saved.appearanceNative ?? appearance
    const character = get().characterAssets.find((item) => item.characterId === characterId)
    if (character?.appearances.some((item) => item.appearanceKey === appearanceKey && item.isDefault)) {
      get().applyAppearancePatch(characterId, en, native)
      return
    }
    set((state) => ({
      characterAssets: state.characterAssets.map((character) =>
        character.characterId === characterId
          ? {
              ...character,
              appearances: character.appearances.map((item) =>
                item.appearanceKey === appearanceKey ? { ...item, appearance: en, appearanceNative: native } : item,
              ),
            }
          : character,
      ),
    }))
  },

  applyAppearancePatch: (characterId, appearance, appearanceNative = appearance) =>
    set((state) => ({
      characterAssets: state.characterAssets.map((character) =>
        character.characterId === characterId
          ? {
              ...character,
              fixedPrompt: appearance,
              appearanceNative: appearanceNative ?? undefined,
              appearances: character.appearances.map((item) =>
                item.isDefault ? { ...item, appearance, appearanceNative } : item,
              ),
            }
          : character,
      ),
      sceneManifest: state.sceneManifest
        ? {
            ...state.sceneManifest,
            characters: state.sceneManifest.characters.map((character) =>
              character.characterId === characterId ? { ...character, fixedPrompt: appearance } : character,
            ),
          }
        : state.sceneManifest,
    })),

  // 채팅 createAppearance(#g4-chat 2026-08-31) 배선 — 새 서사 시점 모습 "행"만 만든다. 이미지 생성은
  //   트리거하지 않는다(무과금 원칙). 서버가 appearance_key(label 슬러그 + 중복 suffix)를 정해 반환.
  createAppearance: async (characterId, label, appearance, narrativeTime, options) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to create an appearance')
    const res = await fetch('/api/artist/character-appearance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, characterId, label, appearance, narrativeTime }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    const created = (await res.json()) as {
      appearanceKey: string
      label: string
      narrativeTime: NarrativeTime | null
      appearance: string | null
      appearanceNative: string | null
    }
    if (useProjectStore.getState().projectId !== projectId) {
      options?.onCreated?.(created.appearanceKey)
      options?.onJob?.({ jobId: null, status: 'skipped', error: 'Project changed before image generation' })
      return created.appearanceKey
    }
    set((state) => ({
      characterAssets: state.characterAssets.map((c) =>
        c.characterId === characterId
          ? {
              ...c,
              appearances: [
                ...c.appearances,
                {
                  appearanceKey: created.appearanceKey,
                  label: created.label,
                  isDefault: false,
                  narrativeTime: created.narrativeTime,
                  sheetUrl: null,
                  portraitUrl: null,
                  appearance: created.appearance,
                  appearanceNative: created.appearanceNative,
                  viewCandidates: {},
                },
              ],
            }
          : c,
      ),
    }))
    // 카드를 새 모습 칸으로 옮긴다 — 그리는 중이 카드에 보이게(배경 · 소품 모습과 같다, 오너 2026-12-01).
    get().selectCharacterAppearance(characterId, created.appearanceKey)
    options?.onCreated?.(created.appearanceKey)
    // 약속 C4: 만든 직후 이미지 자동 생성(기본 모습 얼굴을 참조) — 호출자가 켤 때만(승인·버튼 뒤).
    if (options?.generate) {
      const drawing = options.traceId || options.onJob
        ? get().generateCharacterView(characterId, created.appearanceKey, 'main', options.actor ?? 'ui', undefined, undefined, options.model, { traceId: options.traceId, onJob: options.onJob })
        : get().generateCharacterView(characterId, created.appearanceKey, 'main', options.actor ?? 'ui', undefined, undefined, options.model)
      if (waitsForLookImage(options.actor)) await drawing
      else void drawing.catch(() => undefined)
    }
    return created.appearanceKey
  },

  renameAppearance: async (characterId, appearanceKey, label, narrativeTime) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to rename an appearance')
    const res = await fetch('/api/artist/character-appearance', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, characterId, appearanceKey, label, ...(narrativeTime !== undefined ? { narrativeTime } : {}) }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    const row = (await res.json()) as { label: string; narrativeTime: NarrativeTime | null }
    set((state) => ({
      characterAssets: state.characterAssets.map((c) =>
        c.characterId === characterId
          ? {
              ...c,
              appearances: c.appearances.map((a) =>
                a.appearanceKey === appearanceKey ? { ...a, label: row.label, narrativeTime: row.narrativeTime } : a,
              ),
            }
          : c,
      ),
    }))
  },

  setDefaultAppearance: async (characterId, appearanceKey) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to change the default appearance')
    const res = await fetch('/api/artist/character-appearance', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, characterId, appearanceKey, isDefault: true }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    const row = (await res.json()) as { narrativeTime: NarrativeTime | null }
    set((state) => ({
      characterAssets: state.characterAssets.map((c) =>
        c.characterId === characterId
          ? {
              ...c,
              appearances: c.appearances.map((a) =>
                a.appearanceKey === appearanceKey
                  ? { ...a, isDefault: true, narrativeTime: row.narrativeTime ?? a.narrativeTime }
                  : { ...a, isDefault: false },
              ),
            }
          : c,
      ),
    }))
  },

  deleteAppearance: async (characterId, appearanceKey) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to delete an appearance')
    const res = await fetch('/api/artist/character-appearance', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, characterId, appearanceKey }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    set((state) => {
      // 카드가 지운 모습을 보고 있었으면 기본 모습으로 돌아간다(소품 모습 지우기와 같다).
      const { [characterId]: picked, ...rest } = state.selectedCharacterAppearances
      return {
        characterAssets: state.characterAssets.map((c) =>
          c.characterId === characterId
            ? { ...c, appearances: c.appearances.filter((a) => a.appearanceKey !== appearanceKey) }
            : c,
        ),
        selectedCharacterAppearances: picked === appearanceKey ? rest : state.selectedCharacterAppearances,
      }
    })
  },

  // 후보 히스토리에서 이전 이미지를 선택본으로 되돌린다(#owner-keep-prev 2026-08-31) —
  //   finalize 는 슬롯당 최근 N장을 보관하므로(selectCandidatesToEvict) 이 액션이 그 보관분을 되살린다.
  //   재생성 없이 DB flip만 하므로 fal 과금이 없다.
  selectPropCandidate: async (propId, appearanceKey, candidateId) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) throw new Error('A project is required to select a prop image')
    const res = await fetch('/api/artist/select-prop-candidate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, propId, appearanceKey, candidateId }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      if (body.code === 'other_style') {
        refusedOtherStyle()
        return { ok: false, code: 'other_style' }
      }
      throw new Error(body.error ?? `HTTP ${res.status}`)
    }
    const { url, sourceHash } = (await res.json()) as { url: string; sourceHash?: string | null }
    // 다른 프로젝트로 옮겼으면 그 프로젝트 카드를 고치지 않는다.
    if (useProjectStore.getState().projectId !== projectId) return { ok: true }
    const pick = <C extends { id: string; isSelected: boolean }>(list: C[] | undefined) => list?.map((c) => ({ ...c, isSelected: c.id === candidateId }))
    set((state) => ({
      propAssets: state.propAssets.map((p) => {
        if (p.propId !== propId) return p
        if (appearanceKey === DEFAULT_PROP_APPEARANCE_KEY) return { ...p, imageUrl: url, sourceHash: sourceHash ?? null, candidates: pick(p.candidates) }
        return {
          ...p,
          appearances: (p.appearances ?? []).map((a) =>
            a.appearanceKey === appearanceKey ? { ...a, imageUrl: url, sourceHash: sourceHash ?? null, candidates: pick(a.candidates) } : a,
          ),
        }
      }),
    }))
    return { ok: true }
  },

  selectCandidate: async (characterId, appearanceKey, view, candidateId) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return
    const res = await fetch('/api/artist/select-candidate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, characterId, appearanceKey, view, candidateId }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      if (body.code === 'other_style') return refusedOtherStyle()
      set({ error: body.error ?? `Candidate selection failed HTTP ${res.status}` })
      return
    }
    // 서버가 대표 얼굴도 고른 시트에서 다시 잘라 준다(2026-10-28) — 카드 얼굴이 고른 그림을 따라간다.
    const { url, portraitUrl } = (await res.json()) as { url: string; portraitUrl?: string }
    set((state) => ({
      characterAssets: state.characterAssets.map((c) => {
        if (c.characterId !== characterId) return c
        return {
          ...c,
          appearances: c.appearances.map((a) => {
            if (a.appearanceKey !== appearanceKey) return a
            const prevCandidates = a.viewCandidates[view] ?? []
            const nextCandidates = prevCandidates.map((cand) => ({
              ...cand,
              isSelected: cand.id === candidateId,
            }))
            return {
              ...a,
              sheetUrl: view === 'main' ? url : a.sheetUrl,
              portraitUrl: view === 'main' && portraitUrl ? portraitUrl : a.portraitUrl,
              viewCandidates: { ...a.viewCandidates, [view]: nextCandidates },
            }
          }),
        }
      }),
    }))
  },

  reset: () =>
    set({
      chatSelection: null,
      sceneManifest: null,
      characterAssets: [],
      viewFailures: {},
      contentRefusals: {},
      lookSummary: null,
      worldAssets: [],
      propAssets: [],
      propUsage: {},
      selectedPropId: null,
      generatingProps: [],
      propFailures: {},
      propContentRefusals: {},
      selectedPropAppearances: {},
      imagesStarted: null,
      shotCount: 0,
      selectedCharacterId: null,
      selectedCharacterAppearances: {},
      selectedLocationId: null,
      selectedLocationAppearances: {},
      generatingViews: [],
      generatingLocations: [],
      serverDrawCheckedAt: null,
      drawingBeganAt: null,
      drawContinue: { projectId: null, rounds: 0, stopped: false, running: false, paused: false },
      capacitySkips: {},
      selectedBoostPreset: null,
      imageProvider: 'fal' as ImageProvider,
      error: null,
      enteredProjects: {},
      loadedProjectId: null,
    }),
}))

/** World 샷의 기본 생성 프롬프트 (dialog 표시·편집 초기값용) */
export function worldShotDefaultPrompt(
  locationId: string,
  shot: WorldShotKey,
): string {
  const { sceneManifest, selectedBoostPreset } = useArtistStore.getState()
  const location = sceneManifest?.locations.find(
    (l) => l.locationId === locationId,
  )
  const scene = sceneManifest?.scenes.find((s) => s.location === locationId) ?? null
  if (!location) return ''
  return buildWorldShotPromptForLocation(
    location,
    scene,
    selectedBoostPreset,
    shot,
  )
}
