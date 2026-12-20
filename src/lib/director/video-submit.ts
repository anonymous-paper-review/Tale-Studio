import { createHmac, timingSafeEqual } from 'node:crypto'
import { videoAspectRatioFromFormat } from '@/lib/project-aspect'
import { parseProjectFormat } from '@/types/project'
import { NextResponse } from 'next/server'
import { resolveStyleAnchorByKey } from '@/lib/style-anchor'
import { resolvePhotoLook } from '@/lib/style-facets/photo-look'
import { promptName } from '@/lib/director/still-prompt'
import { designGear, entryNote, subjectAnchor, withoutCameraMoves, withoutContradictedLedgerMotions, type ContractSubject } from '@/lib/director/video-design'
import { cameraConfigFromShotDesign, isDefaultCamera } from '@/lib/writer/shot-config-from-design'
import { getUser } from '@/lib/supabase/auth'
import { resolveSubmitIdentity } from '@/lib/director/video-submit-identity'
import { demoWriteBlock } from '@/lib/demo/guard-server'
import {
  type FalVideoSubmitRequest,
  buildFalReferenceToVideoRequest,
  submitFalReferenceToVideo,
} from '@/lib/director/fal-video-request'
import {
  type DialogueLine,
  type DialogueSpeaker,
  buildVideoPrompt,
} from '@/lib/director/video-prompt'
import { directorPromptOf } from '@/lib/director/director-prompt'
import { ensureMinImageSide, VideoReferenceTooSmallError } from '@/lib/director/video-ref-min-size'
import { videoDirectionLine } from '@/lib/writer/direction-read'
import { loadShotDesignByMainId, resolveShotDesign } from '@/lib/writer/shot-design-state'
import type { ShotDesign, ShotDynamicSpec } from '@/lib/writer/types/pipeline'
import { getGenerationJobById, linkGenerationJobToChatTrace, userOwnsProject } from '@/lib/generation-jobs'
import { isChatTraceId } from '@/lib/chat-trace'
import { chatTraceBelongsToProject } from '@/lib/chat-trace-server'
import { checkGenerationCapacity, checkProjectVideoBudget, syncFalKeyLimits } from '@/lib/generation-quota'
import { quotaRejectionResponse, videoBudgetRejectionResponse, capacityReservationRejection } from '@/lib/api/quota'
import {
  assertUserTextAllowed,
  assertModerationReceipt,
  reusableModerationReceipt,
  type ModerationReceipt,
} from '@/lib/moderation/creem'
import { moderationRejectionResponse } from '@/lib/api/moderation'
import { deriveEnBatch } from '@/lib/writer/i18n/derive-en'
import { resolveWebhookUrl } from '@/lib/fal/webhook-url'
import { buildBestEffortFalRequestCapturePatch } from '@/lib/fal/observability'
import {
  DEFAULT_VIDEO_RESOLUTION,
  VIDEO_MODELS,
  effectiveVideoResolution,
  isVideoResolution,
  normalizeProvider,
  type VideoModelKey,
} from '@/lib/video-models'
import {
  attachProviderRequestToReservedVideoJob,
  markDirectorVideoAttemptFailed,
  reserveDirectorVideoRegeneration,
  reserveDirectorVideoTake,
  updateDirectorVideoTakeMetadata,
} from '@/lib/director-video-takes'
import {
  isStandaloneVideoOwnerKey,
  normalizeStandaloneVideoConfig,
} from '@/lib/director/standalone-video'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { holdTakesForVideoJob } from '@/lib/billing/take-hold'
import { takeCostForVideo } from '@/lib/billing/take-cost'
import { hasStoryboardImage } from '@/lib/director/storyboard-image'
import { currentStoryboardVersion } from '@/lib/director/storyboard-image-versions'
import { MAX_REQUEST_REFERENCE_IMAGES, clampReferenceImages, resolveVideoReferenceFrames } from '@/lib/director/video-reference-frames'
import {
  DEFAULT_VIDEO_MODE,
  RETIRED_START_END,
  isKnownVideoMode,
  isVideoMode,
  parseContinueFrom,
  type ContinueFrom,
  type VideoMode,
} from '@/lib/director/video-modes'
import { isRoughImageUrl, resolveModeFrames, type LabeledImage, type ModeFramesResult } from '@/lib/director/video-mode-frames'
import { checkContinueSource } from '@/lib/director/video-continue-source'
import {
  MISSING_CHARACTER_SHEETS,
  loadPropsForReferences,
  loadSceneWorldRefs,
  loadShotReferencePlans,
  missingSheetsMessage,
  type ShotRowForReferences,
} from '@/lib/director/shot-references'
import { directorRefsExcludeWorld, parseDirectorRefs } from '@/lib/director/director-refs'
import { planShotPropRefs } from '@/lib/director/shot-prop-refs'
import type { Json } from '@/types/database'
import type { CameraConfig, CameraPreset } from '@/types'
import type { StandaloneVideoConfig, StoryboardImage } from '@/types/director'

// reference-to-video는 레퍼런스 이미지가 필수. 레퍼런스 없는 T2V는 이 Kling 엔드포인트로 폴백.
const FAL_T2V_FALLBACK_MODEL = 'fal-ai/kling-video/v2.1/master/text-to-video'

// 2026-10-11: 자체 호스팅('local') 제공자를 지웠다 — 결제 심사용 정책 문서가 밝힌 처리 업체(fal) 밖으로
//   사용자 글·그림이 나가는 길을 남기지 않는다. 요청 본문이 예전 'local' 을 보내도 거절하지 않고
//   fal 기본 모델로 정규화한다(예전 저장 데이터 보호).
type VideoProvider = 'fal'
type GenerationMethod = 'T2V' | 'I2V'

type VideoSubmission = {
  taskId: string
  provider: VideoProvider
  model: string
  /** #fal-key-pool — 어떤 fal 키로 나갔는지. */
  falKeyId?: string
}

class CharacterAppearanceContractError extends Error {}

/** 설계 → 카메라 값. 설계 칸 모양이 이상하면 null — 근사값 하나 때문에 유료 생성 요청이 끊기지 않게. */
function designCameraOf(staticSpec: unknown, dynamicSpec: unknown): CameraConfig | null {
  try {
    return cameraConfigFromShotDesign({ static_spec: staticSpec ?? undefined, dynamic_spec: dynamicSpec ?? undefined } as unknown as ShotDesign)
  } catch {
    return null
  }
}

// 실행 기록의 샷 설계는 크다 — 영상 일괄은 한 번에 100샷까지 차례로 준비하므로 프로젝트마다 잠깐 기억해 다시 읽지 않는다.
//   읽지 못했거나 빈 결과는 기억하지 않는다(loadShotDesignByMainId 는 실패를 빈 표로 돌려준다).
const DESIGN_MEMO_MS = 60_000
const designMemo = new Map<string, { at: number; designs: ReturnType<typeof loadShotDesignByMainId> }>()
function designsOfRun(projectId: string): ReturnType<typeof loadShotDesignByMainId> {
  const now = Date.now()
  for (const [key, memo] of designMemo) if (now - memo.at >= DESIGN_MEMO_MS) designMemo.delete(key)
  const hit = designMemo.get(projectId)
  if (hit) return hit.designs
  const designs = loadShotDesignByMainId(projectId)
  designMemo.set(projectId, { at: now, designs })
  designs.then((byId) => { if (!byId.size) designMemo.delete(projectId) }, () => designMemo.delete(projectId))
  return designs
}
export function _clearDesignMemoForTest(): void {
  designMemo.clear()
}

const CAMERA_AXES = ['horizontal', 'vertical', 'pan', 'tilt', 'roll', 'zoom'] as const
const sameCameraConfig = (a: CameraConfig | null | undefined, b: CameraConfig | null | undefined) =>
  !!a && !!b && CAMERA_AXES.every((axis) => (a[axis] ?? 0) === (b[axis] ?? 0))

function requireCharacterAppearanceKeys(value: unknown, shotId: string): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CharacterAppearanceContractError(`Character appearance contract error: shot ${shotId} has no character_appearance_keys snapshot`)
  }
  const entries = Object.entries(value)
  if (entries.some(([characterId, appearanceKey]) => !characterId || typeof appearanceKey !== 'string' || !appearanceKey.trim())) {
    throw new CharacterAppearanceContractError(`Character appearance contract error: shot ${shotId} has a malformed character_appearance_keys snapshot`)
  }
  return Object.fromEntries(entries.map(([characterId, appearanceKey]) => [characterId, appearanceKey.trim()]))
}

function isJsonValue(value: unknown): value is Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJsonValue)
  if (!value || typeof value !== 'object') return false
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return false
  return Object.values(value).every(isJsonValue)
}

function canonicalJson(value: Json): string {
  if (value === null || typeof value !== 'object') {
    const serialized = JSON.stringify(value)
    if (typeof serialized !== 'string') throw new Error('Validated JSON primitive has no canonical representation')
    return serialized
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  return `{${Object.keys(value).sort().map((key) => {
    const child = value[key]
    if (!isJsonValue(child)) throw new Error('Validated JSON object contains an invalid value')
    return `${JSON.stringify(key)}:${canonicalJson(child)}`
  }).join(',')}}`
}

function snapshotValueMatches(snapshot: Record<string, unknown>, candidate: Record<string, unknown>): boolean {
  // resolution: 1080p 일 때만 적힌다 — 칸이 없는 옛 720p 작업은 720p 요청과 그대로 맞는다(둘 다 없음).
  return [
    'prompt', 'full_prompt', 'camera', 'duration_seconds', 'aspect_ratio', 'generation_method',
    'provider', 'model', 'resolved_model_key', 'resolution', 'reference_image_url', 'reference_image_urls',
    'reference_image_roles',
    'movement_preset', 'camera_preset', 'fal_request', 'new_take_metadata',
  ].every((key) => {
    const snapshotHasKey = Object.prototype.hasOwnProperty.call(snapshot, key)
    const candidateHasKey = Object.prototype.hasOwnProperty.call(candidate, key)
    if (!snapshotHasKey || !candidateHasKey) return snapshotHasKey === candidateHasKey
    return isJsonValue(snapshot[key]) && isJsonValue(candidate[key])
      && canonicalJson(snapshot[key]) === canonicalJson(candidate[key])
  })
}

// 새 테이크 기록(video_clips.override)에 남길 수 있는 칸 — 영상 노드 설정(VideoOverride)과 같다.
// changeNote: 샷 상세 영상 고치기의 바꿀 점 — Take 에 기록으로 남아 다음 Take 칸에 미리 채워진다(디자이너 11/13 D7 · 리드 검토 c ③).
// videoMode · continueFrom: 영상 만드는 방식과 ① 이어서의 출처(오너 2026-11-27 N4a) — Take 에 적혀 [다시 만들기] · 노드 · Lumi 가 이어받는다.
const NEW_TAKE_OVERRIDE_KEYS = ['prompt', 'camera', 'lighting', 'cameraPreset', 'provider', 'resolution', 'changeNote', 'videoMode', 'continueFrom'] as const

/**
 * 새 테이크에 남길 설정(2026-10-31 리뷰). 평범한 객체만 받는다(아니면 undefined → 400, video-takes PATCH 와 같은 규칙).
 * 아는 칸만 남기고, 해상도는 720p · 1080p 만 남긴다. 없거나 null 이면 빈 설정. 이 값은 기록일 뿐 Take · 요청 해상도를 정하지 않는다.
 */
export function newTakeOverride(value: unknown): Record<string, Json> | undefined {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) return undefined
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return undefined
  const source = value as Record<string, unknown>
  const kept: Record<string, Json> = {}
  for (const key of NEW_TAKE_OVERRIDE_KEYS) {
    if (!Object.hasOwn(source, key)) continue
    if (key === 'resolution' && !isVideoResolution(source.resolution)) continue
    if (key === 'changeNote' && (typeof source.changeNote !== 'string' || source.changeNote.length > 2000)) continue
    // 고를 수 있는 넷만 남긴다 — 폐기한 'start_end'(옛 Take 가 물려준 값)는 새 Take 기록에 남기지 않는다.
    if (key === 'videoMode' && !isVideoMode(source.videoMode)) continue
    if (key === 'continueFrom') {
      const continueFrom = parseContinueFrom(source.continueFrom)
      if (continueFrom) kept.continueFrom = { ...continueFrom }
      continue
    }
    if (isJsonValue(source[key])) kept[key] = source[key]
  }
  return kept
}

function requireReservedVideoSnapshot(job: { input_snapshot?: Json; provider?: string; model: string }) {
  const snapshot = job.input_snapshot
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new Error('Reserved video job has no immutable input snapshot')
  }
  const input = snapshot as Record<string, unknown>
  if (typeof input.full_prompt !== 'string' || (input.generation_method !== 'T2V' && input.generation_method !== 'I2V')) {
    throw new Error('Reserved video job has an invalid immutable input snapshot')
  }
  const falRequest = input.fal_request
  if (
    job.provider !== 'fal' ||
    !falRequest ||
    typeof falRequest !== 'object' ||
    Array.isArray(falRequest) ||
    typeof (falRequest as { model?: unknown }).model !== 'string' ||
    !(falRequest as { model: string }).model ||
    !(falRequest as { input?: unknown }).input ||
    typeof (falRequest as { input: unknown }).input !== 'object' ||
    Array.isArray((falRequest as { input: unknown }).input)
  ) {
    throw new Error('Reserved video job has an invalid immutable FAL input snapshot')
  }
  const request = falRequest as FalVideoSubmitRequest
  return { input, provider: 'fal' as const, model: request.model, falRequest: request }
}

/**
 * 준비된 입력에서 검사 영수증을 꺼낸다(#creem-moderation 2026-10-11). 영수증이 없는 입력은 제출하지
 * 않는다 — 묶음처럼 저장했다 다시 내는 경로에서도 "검사 없는 제출"이 생기지 않게 하는 자리다.
 * (이 배포 전에 저장된 묶음 항목은 영수증이 없어 여기서 멈춘다. 사용자가 다시 담으면 새 영수증이 생긴다.)
 * 영수증에는 검사한 글의 해시가 들어 있어야 한다 — 그 해시가 "이 영수증이 어떤 글의 것이냐"를 말해주고,
 * prepare 가 재생 요청의 글과 대조해 다르면 새로 검사한다.
 */
function requireModerationReceipt(input: Record<string, Json | undefined>): ModerationReceipt {
  const value = input.moderation
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Video submission has no content-moderation receipt')
  }
  const receipt = value as unknown as ModerationReceipt
  assertModerationReceipt(receipt, 'Video submission')
  if (receipt.decision === 'allow' && typeof receipt.text_sha256 !== 'string') {
    throw new Error('Video submission has an invalid content-moderation receipt')
  }
  return receipt
}

/* ── FAL.ai T2V fallback (레퍼런스 이미지 없음) ── */
function buildFalT2VFallbackRequest(
  prompt: string,
  durationSeconds: number,
  aspectRatio: string,
): FalVideoSubmitRequest {
  return {
    model: FAL_T2V_FALLBACK_MODEL,
    input: {
      prompt,
      negative_prompt: 'blurry, low quality, distorted, deformed',
      duration: durationSeconds >= 10 ? '10' : '5',
      aspect_ratio: aspectRatio,
    },
  }
}

class AmbiguousVideoSubmissionError extends Error {
  constructor(
    readonly requestId?: string,
    readonly status?: number,
    cause?: unknown,
  ) {
    super('Video provider submission outcome is unknown; the reserved attempt was left queued', { cause })
    this.name = 'AmbiguousVideoSubmissionError'
  }
}

function isTransientStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500
}

function isAmbiguousSubmitError(error: unknown): error is Error & { request_id?: unknown; requestId?: unknown; status?: unknown } {
  if (!(error instanceof Error)) return false
  if (providerRequestIdFromError(error)) return true
  const rawStatus = (error as unknown as { status?: unknown }).status
  const status = typeof rawStatus === 'number' ? rawStatus : undefined
  return error.name === 'AbortError' || error instanceof TypeError || (status !== undefined && isTransientStatus(status))
}

function providerRequestIdFromError(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const value = (error as { request_id?: unknown; requestId?: unknown }).request_id
    ?? (error as { requestId?: unknown }).requestId
  return typeof value === 'string' && value ? value : undefined
}

class RecoveryInputError extends Error {
  constructor(readonly status: 400 | 409, message: string) {
    super(message)
    this.name = 'RecoveryInputError'
  }
}

type RecoveryReceiptPayload = {
  projectId: string
  jobId: string
  provider: VideoProvider
  taskId: string
  model: string
  exp: number
}

function recoverySecret(): string {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret) throw new Error('SUPABASE_SERVICE_ROLE_KEY is required for video recovery receipts')
  return secret
}

function encodeReceipt(payload: RecoveryReceiptPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = createHmac('sha256', `director-video-recovery:${recoverySecret()}`).update(encoded).digest('base64url')
  return `${encoded}.${signature}`
}

function decodeReceipt(receipt: unknown, storedBatchRecovery = false): RecoveryReceiptPayload {
  if (typeof receipt !== 'string' || receipt.length > 4096) throw new RecoveryInputError(400, 'Invalid recovery receipt')
  const [encoded, signature, extra] = receipt.split('.')
  if (!encoded || !signature || extra) throw new RecoveryInputError(400, 'Invalid recovery receipt')
  const expected = createHmac('sha256', `director-video-recovery:${recoverySecret()}`).update(encoded).digest()
  const supplied = Buffer.from(signature, 'base64url')
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new RecoveryInputError(400, 'Invalid recovery receipt')
  let payload: unknown
  try { payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) } catch { throw new RecoveryInputError(400, 'Invalid recovery receipt') }
  if (!payload || typeof payload !== 'object') throw new RecoveryInputError(400, 'Invalid recovery receipt')
  const value = payload as RecoveryReceiptPayload
  if (typeof value.projectId !== 'string' || typeof value.jobId !== 'string' ||
    value.provider !== 'fal' || typeof value.taskId !== 'string' ||
    !value.taskId || typeof value.model !== 'string') throw new RecoveryInputError(400, 'Invalid recovery receipt')
  if (typeof value.exp !== 'number' || !Number.isFinite(value.exp) || (!storedBatchRecovery && value.exp < Date.now())) {
    throw new RecoveryInputError(409, 'Recovery receipt has expired')
  }
  return value
}

function sanitizeProviderEvidence(error: unknown, providerStatus: number | undefined): { cause: string; code: string } {
  const rawCause = error instanceof Error ? error.message : String(error)
  const cause = rawCause.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500)
  const rawCode = error && typeof error === 'object' && 'code' in error
    ? (error as { code?: unknown }).code
    : undefined
  const code = typeof rawCode === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(rawCode)
    ? rawCode
    : providerStatus !== undefined
      ? `HTTP_${providerStatus}`
      : 'AMBIGUOUS_SUBMISSION'
  return { cause: cause || 'Provider submission outcome is unknown', code }
}

async function recordAmbiguousVideoSubmission(
  projectId: string,
  jobId: string,
  providerStatus: number | undefined,
  evidence: { cause: string; code: string },
): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc('record_director_video_submission_resolution', {
    p_project_id: projectId,
    p_job_id: jobId,
    p_provider_status: providerStatus ?? null,
    p_cause: evidence.cause,
    p_code: evidence.code,
  })
  if (error) throw error
  if (!data) throw new Error('Reserved video job recovery resolution CAS did not match')
}

async function readVideoReplay(
  projectId: string,
  writerShotId: string,
  videoClipId: string | null | undefined,
  idempotencyKey: string,
) {
  const query = supabaseAdmin
    .from('generation_jobs')
    .select('id, video_clip_id, target, input_snapshot')
    .eq('project_id', projectId)
    .eq('kind', 'shot_video')
    .eq('idempotency_key', idempotencyKey)
  const { data: existingReplay, error } = videoClipId
    ? await query.eq('video_clip_id', videoClipId).maybeSingle()
    : await query.contains('target', { retakeMode: 'new_take' }).maybeSingle()
  if (error) throw error
  const target = existingReplay && typeof existingReplay.target === 'object' && existingReplay.target !== null && !Array.isArray(existingReplay.target)
    ? existingReplay.target as Record<string, unknown>
    : null
  const exactReplay = Boolean(existingReplay) && (
    videoClipId
      ? target?.retakeMode === 'regeneration' && target.writerShotId === writerShotId && target.videoClipId === videoClipId
      : target?.retakeMode === 'new_take' && target.writerShotId === writerShotId
  )
  return { existingReplay, exactReplay }
}

/** 방식대로 그림을 고를 때 읽는 샷 행(영상 준비의 shots select). */
type ModeShotRow = ShotRowForReferences & { storyboard_image?: unknown; rough_storyboard?: unknown }

/**
 * ② 레퍼런스의 소품 그림 — 실사 샷 그림과 같은 규칙(그 샷 소품 칸에 나오는 소품 중 그림이 있는 것, 2장까지 · 씬의 이야기 속 때에 맞는 모습).
 *   dev 는 이 칸을 비워 뒀다(소품 함수 전). 읽지 못하면 소품 없이 만든다(실사 길과 같다).
 */
async function loadShotPropReferenceImages(projectId: string, shot: ModeShotRow): Promise<LabeledImage[]> {
  try {
    const props = await loadPropsForReferences(projectId)
    if (!props.length) return []
    let narrativeTime: string | null = null
    if (typeof shot.scene_id === 'string' && shot.scene_id) {
      const { data: scene } = await supabaseAdmin.from('scenes').select('narrative_time').eq('project_id', projectId).eq('scene_id', shot.scene_id).maybeSingle()
      const value = (scene as { narrative_time?: unknown } | null)?.narrative_time
      narrativeTime = typeof value === 'string' ? value : null
    }
    return planShotPropRefs(shot.static_spec, props, undefined, narrativeTime).map((ref) => ({ url: ref.url, label: `prop: ${ref.name}` }))
  } catch (error) {
    console.warn('[director/generate-video] reference props skipped:', error instanceof Error ? error.message : error)
    return []
  }
}

const MODE_FRAME_ERRORS: Record<Exclude<ModeFramesResult, { ok: true }>['code'], { status: 400 | 409; error: string }> = {
  missing_storyboard: { status: 409, error: 'The live-action storyboard is missing for this shot. Generate it before the video.' },
  missing_middle_frame: { status: 409, error: "This shot's live-action storyboard has no middle (direction) panel. Generate the live-action storyboard again first." },
  // dev 리드 D1: 실사를 그린 뒤 콘티 러프가 바뀌었으면 실사 가운데 장(고치기 전 움직임)과 읽은 줄(고친 뒤 움직임)이 다르다.
  middle_outdated: { status: 409, error: 'Redraw the live-action storyboard after editing the rough to use Start + middle.' },
  missing_reference_images: { status: 409, error: 'This shot has no images to use as references.' },
  missing_continue_frame: { status: 400, error: 'Invalid request: continueFrom is required for continue' },
}

/**
 * 영상 만드는 방식(오너 2026-11-27 N4a)대로 그림을 고른다 — ① 이어서 출처 확인 · ② 인물 시트 · 배경 · 소품 · ③ 실사 가운데 장.
 *   막히면 Take 를 잡기 전에 응답(400 · 409, code 포함)을 돌려준다. 그림 고르는 규칙 자체는 video-mode-frames(순수 함수).
 */
async function selectModeFrames(
  mode: VideoMode,
  input: { projectId: string; workspaceId: string; writerShotId: string; shot: ModeShotRow; continueFrom: ContinueFrom | null },
): Promise<Extract<ModeFramesResult, { ok: true }> | Response> {
  const { projectId, workspaceId, writerShotId, shot } = input
  let continueFrameUrl: string | null = null
  if (mode === 'continue' && input.continueFrom) {
    const check = await checkContinueSource({ projectId, workspaceId, shotId: writerShotId, sceneId: shot.scene_id ?? null, continueFrom: input.continueFrom })
    if (!check.ok) return NextResponse.json({ error: check.error, code: check.code, shotId: writerShotId }, { status: check.status })
    continueFrameUrl = check.frameUrl
  }
  let references: Parameters<typeof resolveModeFrames>[0]['references'] = null
  if (mode === 'reference') {
    const plan = (await loadShotReferencePlans(projectId, [shot])).get(writerShotId)
    if (plan?.missing.length) {
      return NextResponse.json(
        { error: missingSheetsMessage(plan.missing), code: MISSING_CHARACTER_SHEETS, shotId: writerShotId, missing: plan.missing },
        { status: 409 },
      )
    }
    // 인물 목록이 없는 샷은 계획이 없다 — 배경만 따로 읽는다(사람이 배경을 뺀 샷은 빼고).
    const worldRef = plan
      ? plan.worldRef
      : shot.scene_id && !directorRefsExcludeWorld(parseDirectorRefs(shot.director_refs))
        ? (await loadSceneWorldRefs(projectId, [shot.scene_id])).get(shot.scene_id) ?? null
        : null
    // 지시문은 영어다 — 인물은 저장된 영어 이름(움직임 약속 · 실사 그림체 지시문과 같은 promptName)으로 부르고, 없으면 이름 그대로.
    const characterIds = (plan?.characterRefs ?? []).map((ref) => ref.characterId)
    const { data: nameRows } = characterIds.length
      ? await supabaseAdmin.from('characters').select('character_id, name, name_en, name_en_source').eq('project_id', projectId).in('character_id', characterIds)
      : { data: [] }
    const rows = (Array.isArray(nameRows) ? nameRows : []) as Array<{ character_id?: unknown; name?: unknown; name_en?: unknown; name_en_source?: unknown }>
    const sheetName = (ref: { characterId: string; name: string }) => {
      const row = rows.find((candidate) => candidate.character_id === ref.characterId)
      return row ? promptName(row, ref.name) : ref.name
    }
    references = {
      characters: (plan?.characterRefs ?? []).map((ref) => ({ url: ref.url, label: `character sheet: ${sheetName(ref)}` })),
      world: worldRef ? { url: worldRef, label: 'the location' } : null,
      props: await loadShotPropReferenceImages(projectId, shot),
    }
  }
  const selected = resolveModeFrames({
    mode,
    storyboardImage: shot.storyboard_image,
    roughStoryboard: shot.rough_storyboard,
    continueFrameUrl,
    references,
  })
  if (!selected.ok) {
    const { status, error } = MODE_FRAME_ERRORS[selected.code]
    return NextResponse.json({ error, code: selected.code, shotId: writerShotId }, { status })
  }
  return selected
}

export interface PreparedDirectorVideoSubmission {
  ownerId: string
  projectId: string
  workspaceId: string
  writerShotId: string
  videoClipId: string | null
  standalone: boolean
  standaloneConfig: StandaloneVideoConfig | null
  modelKey: VideoModelKey
  takeAmount: number
  provider: VideoProvider
  idempotencyKey: string
  traceId: string | null
  jobActor: 'chat' | 'ui'
  inputSnapshot: Record<string, Json | undefined>
  takeLabel: string | null
  override: Json
  canvasPosition: Json | null
  recoveryReceipt: string | null
}

export interface PreparedVideoSubmitOptions {
  reserve?: (input: Parameters<typeof reserveDirectorVideoTake>[0]) => ReturnType<typeof reserveDirectorVideoTake>
  recoveryReceipt?: string
  /** 서버에 저장된 같은 묶음의 증표만 만료 후에도 서명 검증하여 연결한다. 외부 body로 받지 않는다. */
  batchRecoveryId?: string
}

export async function submitDirectorVideoRequest(req: Request): Promise<Response> {
  const prepared = await prepareVideoRequest(req, null)
  if (prepared instanceof Response) return prepared
  return submitPreparedVideo(prepared, {}, true)
}

/** #batch-resume: 서버가 확정한 신원으로 입력만 고정한다. 예약과 과금은 하지 않는다. */
export function prepareDirectorVideoSubmission(req: Request, trustedUserId: string) {
  return prepareVideoRequest(req, { userId: trustedUserId })
}

/** 외부 body로는 호출하지 않는다. 준비해 저장한 입력만 이 진입점으로 제출한다. */
export function submitPreparedDirectorVideo(
  prepared: PreparedDirectorVideoSubmission,
  options: PreparedVideoSubmitOptions = {},
): Promise<Response> {
  return submitPreparedVideo(prepared, options, false)
}

async function prepareVideoRequest(
  req: Request,
  trustedCaller: { userId: string } | null,
): Promise<PreparedDirectorVideoSubmission | Response> {
  const demoBlocked = demoWriteBlock(req)
  if (demoBlocked) return demoBlocked
  let projectId = ''
  try {
    const identity = await resolveSubmitIdentity(trustedCaller === null
      ? { getUser }
      : { getUser, onBehalfOfUserId: trustedCaller.userId })
    if (!identity.ok) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const user = { id: identity.userId }
    const body = (await req.json()) as {
      shotId?: string; projectId?: string; writerShotId?: string | null; prompt?: string; camera?: CameraConfig
      durationSeconds?: number; aspectRatio?: string; generationMethod?: GenerationMethod; provider?: VideoProvider
      model?: string; referenceImageUrl?: string; referenceImageUrls?: string[]
      referenceImageRoles?: Array<'start' | 'end' | 'ref'>; movementPreset?: string | null
      cameraPreset?: CameraPreset | null
      idempotencyKey?: string; videoClipId?: string; takeLabel?: string | null; override?: Json; canvasPosition?: Json | null
      recoveryReceipt?: string; traceId?: string; actor?: string; standaloneVideoKey?: string
      standaloneConfig?: unknown
      /** Director 배선 5: 사람이 배선한 프레임('manual')만 존중, 그 밖('auto')은 서버가 DB 실사로 정한다. */
      frameSource?: 'manual' | 'auto'
      /** 영상 노드가 고른 해상도(오너 2026-10-31) — '720p' | '1080p', 없으면 720p. */
      resolution?: unknown
      /** 영상 고치기의 바꿀 점(오너 2026-11-26 O5 · (e)(f)) — 샷 글에 붙이지 않고 따로 받아 움직임 약속 바로 뒤에 싣는다. */
      changeNote?: unknown
      /** 'director' = Director 화면이 지금 보이는 글(막 고친 글 포함)을 보냈다 — DB 의 고친 글(director_prompt)로 바꾸지 않는다. */
      promptSource?: unknown
      /** 영상 만드는 방식(오너 2026-11-27 N4a) — 없으면 서버가 그림을 고르는 요청('auto')은 기본(시작+프롬프트), 손 배선 · 옛 요청은 보낸 그림에서 끝만 뺀다. */
      videoMode?: unknown
      /** ① 이어서의 출처 — videoMode 'continue' 일 때 필수. */
      continueFrom?: unknown
    }
    let {
      prompt,
      camera,
      durationSeconds,
      provider,
      model,
      cameraPreset,
    } = body
    const {
      aspectRatio,
      generationMethod: clientGenerationMethod = 'T2V',
      referenceImageUrl: clientReferenceImageUrl,
      movementPreset,
      idempotencyKey,
      videoClipId,
      takeLabel,
      override,
      canvasPosition,
      recoveryReceipt,
    } = body
    const standaloneVideoKey = body.standaloneVideoKey
    const standalone = standaloneVideoKey !== undefined
    // #u16 복원(2026-08-31 오너 지시): trace 영속화(chat_traces)와 헬퍼가 재착륙해 소속 검증이
    //   가능해졌다 — 이미지 라우트(스트립·배치)와 동일 계약으로 영상 라우트 배선을 복원한다.
    const traceId = body.traceId
    const jobActor = body.actor === 'chat' ? 'chat' : 'ui'
    if (traceId !== undefined && !isChatTraceId(traceId)) {
      return NextResponse.json({ error: 'Invalid request: traceId must be a UUID' }, { status: 400 })
    }
    // 영상 고치기의 바꿀 점(오너 2026-11-26 O5 · (e)(f)) — 한두 문장이다. 긴 글이 지시문을 밀어내지 않게 Take 를 잡기 전에 막는다.
    if (body.changeNote !== undefined && (typeof body.changeNote !== 'string' || body.changeNote.length > 1000)) {
      return NextResponse.json({ error: 'Invalid request: changeNote must be text up to 1000 characters' }, { status: 400 })
    }
    const change = typeof body.changeNote === 'string' ? body.changeNote.trim() : ''
    // V2 refs(#real-strip): [START, END] 등 다중 레퍼런스. referenceImageUrl(단일)과 병행 수신 —
    //   단일은 I2V 판별·스냅샷 하위호환 축, 배열은 실제 제출 레퍼런스로 우선.
    // dev 방안 고장 1(오너 2026-11-27 N4a "dev에서 수정한 것처럼"): 예전에는 그림을 앞 4장만 남기고 역할이 4개를 넘으면 역할을 통째로 버려,
    //   참고 그림을 세 장 넘게 이으면 역할을 잃은 시작 그림 앞에 DB 시작 그림이 한 장 더 붙었다. 이제 역할째 받아 시작은 첫 장만 남기고
    //   참고 그림부터 덜어, 그래도 넘으면 뒤에서 잘라 MAX_REQUEST_REFERENCE_IMAGES 안으로 받는다(검토 rev-video A, 모델별 상한은 모델이 정해진 뒤 한 번 더).
    const rawClientReferenceImageUrls = Array.isArray(body.referenceImageUrls)
      ? body.referenceImageUrls.filter((u): u is string => typeof u === 'string' && !!u)
      : undefined
    const referenceImageRolesV2 = Array.isArray(body.referenceImageRoles)
      ? body.referenceImageRoles.every(
          // 화면이 보내는 역할은 셋뿐 — 미들('direction')은 서버가 방식대로 고를 때만 생긴다(N4a).
          (role): role is 'start' | 'end' | 'ref' =>
            role === 'start' || role === 'end' || role === 'ref',
        )
        ? body.referenceImageRoles
        : undefined
      : undefined
    const requestImages = rawClientReferenceImageUrls?.length
      ? clampReferenceImages(
          rawClientReferenceImageUrls,
          referenceImageRolesV2?.length === rawClientReferenceImageUrls.length ? referenceImageRolesV2 : undefined,
          MAX_REQUEST_REFERENCE_IMAGES,
        )
      : null
    const clientReferenceImageUrls = requestImages ? requestImages.urls : rawClientReferenceImageUrls
    const clientAlignedRoles = requestImages?.roles as Array<'start' | 'end' | 'ref'> | undefined
    let writerShotId = body.writerShotId ?? body.shotId
    projectId = body.projectId ?? ''
    if (
      !projectId
      || !idempotencyKey
      || (standalone
        ? !videoClipId || !isStandaloneVideoOwnerKey(standaloneVideoKey)
        : !writerShotId || !prompt)
    ) {
      return NextResponse.json({ error: 'Invalid request: projectId, shotId, prompt, and idempotencyKey are required' }, { status: 400 })
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
      return NextResponse.json({ error: 'Invalid request: idempotencyKey must be a UUID' }, { status: 400 })
    }
    // 해상도(오너 2026-10-31): 720p · 1080p 만 받는다 — 그 밖의 값(4k 등)은 몇 배를 잡을지 정한 적이 없다.
    if (body.resolution != null && !isVideoResolution(body.resolution)) {
      return NextResponse.json({ error: 'Invalid request: resolution must be 720p or 1080p' }, { status: 400 })
    }
    // 영상 만드는 방식(오너 2026-11-27 N4a): 모르는 이름은 어떤 그림을 보낼지 정한 적이 없다 — Take 를 잡기 전에 거절한다.
    //   폐기한 'start_end'(옛 Take 다시 만들기 · 옛 화면)는 거절하지 않고 기본 방식으로 만든다. 독립 영상(샷 없음)은 방식이 없다.
    if (body.videoMode != null && !isKnownVideoMode(body.videoMode)) {
      return NextResponse.json({ error: 'Invalid request: videoMode must be continue, reference, start_middle or start_prompt' }, { status: 400 })
    }
    // 서버가 그림을 고르는 요청('auto' — 화면 · 일괄)은 방식이 없으면 기본 방식(시작+프롬프트, 오너 M1)으로 만든다.
    //   손 배선('manual')은 방식이 없다(손 배선이 이긴다). 그림을 직접 보낸 옛 요청(frameSource 없음)은 보낸 그림에서 끝만 뺀다.
    const videoMode: VideoMode | null = standalone
      ? null
      : isVideoMode(body.videoMode)
        ? body.videoMode
        : body.frameSource !== 'manual' && (body.videoMode === RETIRED_START_END || body.frameSource === 'auto')
          ? DEFAULT_VIDEO_MODE
          : null
    const continueFrom = videoMode === 'continue' ? parseContinueFrom(body.continueFrom) : null
    if (videoMode === 'continue' && !continueFrom) {
      return NextResponse.json({ error: 'Invalid request: continueFrom is required for continue' }, { status: 400 })
    }
    const takeSettingsSent = newTakeOverride(override)
    if (!takeSettingsSent) {
      return NextResponse.json({ error: 'Invalid request: override must be a plain JSON object or null' }, { status: 400 })
    }
    // 새 Take 기록은 실제로 쓰는 방식만 — 방식 없는 요청(손 배선 · 옛 요청)이면 방식을, 이어서가 아니면 이어서 출처를 남기지 않는다.
    const newTakeSettings: Record<string, Json> = { ...takeSettingsSent }
    if (!videoMode || newTakeSettings.videoMode !== videoMode) delete newTakeSettings.videoMode
    if (videoMode !== 'continue') delete newTakeSettings.continueFrom
    if (clientGenerationMethod === 'I2V' && !clientReferenceImageUrl) return NextResponse.json({ error: 'Invalid request: referenceImageUrl is required for I2V' }, { status: 400 })
    if (!(await userOwnsProject(projectId, user.id))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    if (traceId && !(await chatTraceBelongsToProject(projectId, traceId))) {
      return NextResponse.json({ error: 'Invalid request: traceId does not belong to project' }, { status: 409 })
    }

    const [{ data: project, error: projectError }, { data: shot, error: shotError }] = await Promise.all([
      supabaseAdmin.from('projects').select('workspace_id, style_anchor_key, custom_style_anchor, settings').eq('id', projectId).maybeSingle(),
      // #motion-contract: dynamic_spec(모션 계약 소스) + design_ref(구버전 state 폴백 조인 키) 동봉.
      standalone
        ? Promise.resolve({ data: null, error: null })
        // 방식(N4a): 씬 · 순서(① 앞 샷) · 인물 · 무대(② 참고 그림)도 같이 읽는다.
        //   소리 메모(sound_cues)도 함께 — 칸 이름을 적지 않고 행 전체로 읽어, 칸을 아직 안 만든 DB 에서도 요청이 거부되지 않게(2026-12-20).
        : supabaseAdmin.from('shots').select('*').eq('project_id', projectId).eq('shot_id', writerShotId).maybeSingle(),
    ])
    if (projectError) throw projectError
    if (shotError) throw shotError
    if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    // 화면비의 기준은 Producer 포맷(2026-09-30 오너 지시, 실측: 세로 프로젝트 영상이 1280×720). 화면이 보낸 값은
    //   포맷이 없는 옛 프로젝트의 대비값일 뿐이다 — 이미지 경로(generate-storyboard, #fal-canvas)와 같은 규칙.
    const effectiveAspectRatio =
      videoAspectRatioFromFormat(parseProjectFormat((project as { settings?: { format?: unknown } | null }).settings?.format)) ??
      aspectRatio ??
      '16:9'
    if (!standalone && !shot) return NextResponse.json({ error: 'Invalid request: writerShotId does not belong to project' }, { status: 400 })
    // Director 에서 고친 샷 글(shots.director_prompt)이 있으면 화면이 보낸 글보다 먼저 쓴다(리드 2026-11-26) — Storyboard · 다른 기기 ·
    //   묶음 이어가기는 Writer 글을 보낸다. 그 글은 저장된 Writer 글과 달라 작가의 움직임 글은 지금 규칙대로 싣지 않는다(promptIsStoredComposition).
    //   Director 화면은 지금 보이는 글(저장 전 0.5초 안에 막 고친 글 포함)을 보내므로 그 글을 그대로 쓴다 — DB 는 아직 옛 글일 수 있다.
    const directorPrompt = standalone || body.promptSource === 'director' ? null : directorPromptOf(shot)
    if (directorPrompt) prompt = directorPrompt
    // #ref-gate(2026-09-02 오너 결정): writer 샷의 실사 영상은 실사 스토리보드(시작 프레임)가 있어야 한다 —
    //   클라가 준 프레임을 검사 없이 받던 무음 폴백 폐지. 409 code 로 막고 클라가 실사 완성을 기다렸다가 자동 재개.
    //   (러프 previz 영상은 별도 잡 종류 shot_previz_video / 별도 라우트라 이 게이트와 무관.)
    //   storyboard_image 는 JSONB {url, frames, status} — 판정은 hasStoryboardImage 한 곳(클라 대기 판정과 공유).
    if (!standalone && shot && !hasStoryboardImage(shot.storyboard_image)) {
      return NextResponse.json(
        {
          error: `The live-action storyboard is missing for shot ${writerShotId}. Generate it before the video.`,
          code: 'missing_storyboard',
          shotId: writerShotId,
        },
        { status: 409 },
      )
    }
    // Director 배선 5 (2026-09-06): 참조 프레임은 서버가 DB 로 정한다 — 클라 스토어가 낡아도 이미지 없이 T2V 로 나가거나
    //   옛 프레임이 실리지 않는다. 사람이 배선한 프레임(frameSource 'manual')은 존중하고 빠진 시작 프레임만 채운다.
    const frames = resolveVideoReferenceFrames({
      frameSource: body.frameSource === 'manual' || body.frameSource === 'auto' ? body.frameSource : undefined,
      referenceImageUrl: clientReferenceImageUrl,
      referenceImageUrls: clientReferenceImageUrls,
      referenceImageRoles: clientAlignedRoles,
      storyboardImage: standalone ? null : shot!.storyboard_image,
    })
    // 영상 만드는 방식(오너 2026-11-27 N4a): 방식이 있는 요청의 그림은 서버가 DB 에서 그 방식대로 고른다(화면이 보낸 목록은 쓰지 않는다).
    const modeSelection = videoMode && shot ? await selectModeFrames(videoMode, {
      projectId,
      workspaceId: project.workspace_id as string,
      writerShotId: writerShotId!,
      shot: shot as unknown as ModeShotRow,
      continueFrom,
    }) : null
    if (modeSelection instanceof Response) return modeSelection
    const chosenFrames = modeSelection
      ? { generationMethod: 'I2V' as const, referenceImageUrl: modeSelection.urls[0] ?? null, referenceImageUrls: modeSelection.urls, referenceImageRoles: modeSelection.roles }
      : frames
    // 오너 V1 "영상 생성에는 무조건 실사 그림만": 러프(목각 인형) 그림이 섞이면 Take 를 잡기 전에 멈춘다 — 몰래 빼고 만들지 않는다.
    //   지금 화면은 러프를 보내지 않는다(시작+미들의 미들도 실사 가운데 장) — 걸리면 고장이다.
    const shotRough = standalone ? null : (shot as { rough_storyboard?: unknown } | null)?.rough_storyboard
    const imagesToSend = [...(chosenFrames.referenceImageUrls ?? []), ...(chosenFrames.referenceImageUrl ? [chosenFrames.referenceImageUrl] : [])]
    if (imagesToSend.some((url) => isRoughImageUrl(url, shotRough))) {
      return NextResponse.json(
        { error: 'Rough (wooden mannequin) images cannot be used to make a video.', code: 'rough_image_not_allowed', shotId: writerShotId },
        { status: 400 },
      )
    }
    const generationMethod: GenerationMethod = chosenFrames.generationMethod
    // 판 기록이 있는 실사만 — 판이 하나뿐인 옛 실사(판 목록 없음)는 주소로 그 판을 안다(검토 rev-video C).
    const storyboardForVersion = standalone || !shot ? null : (shot.storyboard_image as StoryboardImage | null)
    const storyboardVersionId = storyboardForVersion?.versions?.length ? currentStoryboardVersion(storyboardForVersion)?.id ?? null : null
    const referenceImageUrl = chosenFrames.referenceImageUrl ?? undefined
    let referenceImageUrlsV2 = chosenFrames.referenceImageUrls
    let alignedReferenceImageRoles = chosenFrames.referenceImageRoles
    let standaloneConfig: StandaloneVideoConfig | null = null
    if (standalone) {
      const { data: clip, error } = await supabaseAdmin
        .from('video_clips')
        .select('id, shot_id')
        .eq('id', videoClipId)
        .eq('project_id', projectId)
        .is('deleted_at', null)
        .maybeSingle()
      if (error) throw error
      if (!clip || clip.shot_id !== standaloneVideoKey) {
        return NextResponse.json({ error: 'Invalid request: videoClipId does not belong to standaloneVideoKey' }, { status: 400 })
      }
      standaloneConfig = normalizeStandaloneVideoConfig(body.standaloneConfig)
      if (!standaloneConfig) {
        return NextResponse.json({ error: 'Standalone video configuration is invalid' }, { status: 400 })
      }
      if (!standaloneConfig.prompt) {
        return NextResponse.json(
          { error: 'Standalone video prompt is required' },
          { status: 400 },
        )
      }
      writerShotId = standaloneVideoKey!
      prompt = standaloneConfig.prompt
      camera = standaloneConfig.camera
      durationSeconds = standaloneConfig.durationSeconds
      provider = 'fal'
      model = standaloneConfig.provider
      cameraPreset = standaloneConfig.cameraPreset
    }
    if (!writerShotId || prompt === undefined) {
      return NextResponse.json({ error: 'Video generation input is incomplete' }, { status: 400 })
    }
    const characterAppearanceKeys = standalone
      ? {}
      : requireCharacterAppearanceKeys(shot!.character_appearance_keys, writerShotId)
    const { existingReplay, exactReplay } = await readVideoReplay(projectId, writerShotId, videoClipId, idempotencyKey)
    if (videoClipId && !standalone) {
      const { data: clip, error } = await supabaseAdmin.from('video_clips').select('id, shot_id').eq('id', videoClipId).eq('project_id', projectId).is('deleted_at', null).maybeSingle()
      if (error) throw error
      if (!clip || clip.shot_id !== writerShotId) return NextResponse.json({ error: 'Invalid request: videoClipId does not belong to writerShotId' }, { status: 400 })
    }
    if (existingReplay && !exactReplay) {
      return NextResponse.json({ error: 'Invalid request: idempotencyKey is already reserved for a different video operation' }, { status: 409 })
    }
    if (recoveryReceipt && !exactReplay) {
      return NextResponse.json(
        { error: 'Invalid request: recoveryReceipt can only recover an existing reservation' },
        { status: 409 },
      )
    }
    if (!exactReplay && trustedCaller === null) {
      // #f4: 프로젝트 총량(100)이 동시성보다 먼저 — "지금 바빠서"가 아니라 "예산 소진"은 더 강한 no 다.
      const budget = await checkProjectVideoBudget(projectId, user.id)
      if (!budget.ok) return videoBudgetRejectionResponse(budget, { projectId, kind: 'shot_video', userId: user.id })
      const quota = await checkGenerationCapacity(user.id, 'video')
      if (!quota.ok) return quotaRejectionResponse(quota, { projectId, kind: 'shot_video', userId: user.id })
    }

    // 모델 이름은 무엇이 와도 fal 카탈로그 키로만 정규화된다 — 지운 'local' 은 기본 모델로.
    const modelKey: VideoModelKey = normalizeProvider(model ?? '')
    const dur = durationSeconds ?? 5
    // 모델이 받는 장 수 안으로(dev 방안 고장 1 · N4a) — 시작 · 미들은 남기고 참고 그림만 뒤에서부터 덜어 낸다. 손 배선이든 ② 레퍼런스든 같다
    //   (레퍼런스는 샷 실사 → 인물 → 배경 → 소품 순이라 소품 → 배경 → 인물 순으로 덜리고, 덜어 낸 그림의 이름은 글에서도 뺀다). 덜어 낸 수는 기록 · 응답에 남긴다.
    let referenceLabels: string[] | null = modeSelection?.labels ?? null
    // 화면이 보낸 그림을 그대로 쓰는 요청이면 한 요청 상한(시작은 첫 장만 · 12장)에서 덜어 낸 수도 센다(검토 rev-video A).
    let droppedReferenceImages = !modeSelection && frames.source === 'client' ? requestImages?.dropped ?? 0 : 0
    if (referenceImageUrlsV2?.length) {
      const clamped = clampReferenceImages(referenceImageUrlsV2, alignedReferenceImageRoles, VIDEO_MODELS[modelKey].maxImageUrls)
      if (clamped.dropped > 0) {
        referenceImageUrlsV2 = clamped.urls
        alignedReferenceImageRoles = clamped.roles
        if (referenceLabels) referenceLabels = clamped.keptIndices.map((index) => modeSelection!.labels![index]!)
        droppedReferenceImages += clamped.dropped
      }
    }

    // #motion-contract: 모션 계약 소스 해석 — shots.dynamic_spec(신규 persist) 우선,
    //   구버전 프로젝트는 writer_runs.state.shotDesign 을 design_ref 로 조인(러프보드와 동일 패턴).
    //   둘 다 없으면 null → 계약 없는 레거시 프롬프트(기존 동작 그대로).
    //   replay/recovery(exactReplay)는 스냅샷 프롬프트를 재사용하므로 state 폴백을 건너뛴다.
    let dynamicSpec = standalone ? null : (shot!.dynamic_spec as ShotDynamicSpec | null) ?? null
    let staticSpec: unknown = standalone ? null : ((shot as { static_spec?: unknown } | null)?.static_spec ?? null)
    if (!standalone && !dynamicSpec && !exactReplay) {
      try {
        // #split-spec: ref 체계 프로젝트에서 ref 없는 샷(분할 자식)은 main-id 폴백 금지 —
        //   옆 샷 설계의 모션 계약이 잘못 붙는다. 그런 샷은 계약 없는 레거시 프롬프트로.
        const designRef = (shot!.design_ref as string | null) ?? null
        const { count } = await supabaseAdmin
          .from('shots')
          .select('shot_id', { count: 'exact', head: true })
          .eq('project_id', projectId)
          .not('design_ref', 'is', null)
        const designById = await loadShotDesignByMainId(projectId)
        const design = resolveShotDesign(designById, { shotId: writerShotId, designRef }, (count ?? 0) > 0)
        dynamicSpec = design?.dynamicSpec ?? null
        staticSpec = staticSpec ?? design?.staticSpec ?? null
      } catch {
        dynamicSpec = null // best-effort — 계약 없이 진행
      }
    }

    const submitRefUrls = referenceImageUrl
      ? referenceImageUrlsV2?.length
        ? referenceImageUrlsV2
        : [referenceImageUrl]
      : null
    // 실제로 만들 해상도(오너 2026-10-31) — 고른 모델이 낼 수 있으면 고른 값, 아니면 모델 기본값(Kling O3 Pro 는
    //   해상도 칸이 없다). 독립 영상은 해상도를 고르지 않고(설정 전체를 그 영상이 갖는다), 참고 그림 없는 글 영상은
    //   해상도 칸이 없는 T2V 입구로 나간다 — 둘 다 기본 해상도다. 이 값 하나가 요청 · 작업 기록 · Take 를 정한다.
    const resolution = effectiveVideoResolution(modelKey, !standalone && submitRefUrls ? body.resolution : null)
    // 영상 카메라 기재 억제(#F-004 B7 2026-08-12) — 앵커 매체가 실사(live_action)가 아니면
    //   "shot on Arri Alexa, 35mm…" 기재 문구를 뺀다. 실측(dc531572, 3D 애니메이션 프로젝트):
    //   영상 프롬프트가 실사 카메라 촬영을 지시해 앵커 룩과 정면 충돌했다. 앵커가 없거나
    //   medium 미상은 기존 그대로(실사 프로젝트 동작 불변).
    const videoAnchor = await resolveStyleAnchorByKey(
      (project as { style_anchor_key?: string | null }).style_anchor_key ?? null,
    ).catch(() => null)
    const suppressGear = !!(videoAnchor?.medium && videoAnchor.medium !== 'live_action')
    // 실사 그림체(오너 2026-11-23 "2 모두 적용을 실사 스타일로 지정해주고 바로 main에") — 기준 그림 없이 그리는 실사만 새 영상 지시문을 쓴다.
    //   일본 멜로를 비롯한 다른 그림체 · 사용자가 올린 그림체 · 독립 영상은 지금 지시문 그대로다.
    const photoLook = videoAnchor?.medium === 'live_action' ? await resolvePhotoLook(project as { style_anchor_key?: string | null; custom_style_anchor?: unknown }) : null
    const aligned = !standalone && !!photoLook
    // #w-c(2026-08-31 오너 확정, 실측 sh_02_09): 수동 샷(shots.prompt=NULL)은 한국어 액션
    //   원문이 그대로 영상 프롬프트로 흘러온다 — EN 파생은 previz 라우트에만 있었다(감사 W3).
    //   서버 최종 방어로 여기서 파생한다: 이미 영어면 deriveEnBatch 가 LLM 없이 통과라 파이프라인
    //   샷은 비용 0, 실패 항목은 맵에 없어 원문 폴백. 대사 원문은 dialogueClause 가 따로 싣는다.
    let promptEn = prompt
    // 바꿀 점도 같은 한 번의 번역에 싣는다(한국어면 영어로, 이미 영어면 LLM 없이 그대로).
    let changeEn = change
    try {
      const derived = await deriveEnBatch([{ id: 'p', native: prompt }, ...(change ? [{ id: 'c', native: change }] : [])], 'director video prompt')
      const en = derived.get('p')
      if (en) promptEn = en
      const enChange = derived.get('c')
      if (enChange) changeEn = enChange
    } catch (err) {
      console.warn('[director/generate-video] EN derive skipped:', err instanceof Error ? err.message : err)
    }
    // #g7-speakers(2026-08-27 오너 확정): 대사 화자를 "이름 (외형 앵커)"로 접지 — 샷 프롬프트가
    //   캐릭터를 이름 없이 외형으로만 묘사하므로 이름만으로는 화면 속 누구인지 알 수 없다.
    //   대사에 characterId 가 실제로 있을 때만 조회(무대사 샷 비용 0·테스트 목 순서 불변),
    //   실패는 fail-open — 화자 표기는 정확도 보조지 유료 생성의 성립 조건이 아니다.
    // #direction-unify(2026-09-02 오너 실측 sh_01_02): 영상의 장면 프로즈가 shots.prompt = **첫 프레임 묘사**
    //   ("lying motionlessly, eyes closed")라 모션 계약과 싸우며 정지를 부추겼고, writer 의 연출 프로즈
    //   (dynamic_spec.motion_prompt — "opens eyes and turns head to scan")는 previz·영상 어디에도 안 실렸다.
    //   사용자가 프롬프트를 덮어쓰지 않았을 때(body == shots.prompt)만 motion_prompt 를 앞에 싣는다.
    const writerMotionPrompt = (() => {
      const mp = (shot?.dynamic_spec as { motion_prompt?: unknown } | null | undefined)?.motion_prompt
      return typeof mp === 'string' && mp.trim() ? mp.trim() : null
    })()
    const promptIsStoredComposition =
      !standalone && typeof shot?.prompt === 'string' && shot.prompt.trim() === prompt.trim()
    // 실사 그림체: 카메라는 움직임 약속 한 곳이 정한다 — 작가의 움직임 글에서 카메라 말을 빼고 인물 · 환경의 움직임만 싣는다.
    const motionProse = aligned && writerMotionPrompt && dynamicSpec ? withoutCameraMoves(writerMotionPrompt) : writerMotionPrompt
    // 고친 연출 장을 AI 가 읽은 줄(오너 2026-11-22 Q4 · 리드 D2 — 끝 장과 상관없이 지금 연출 장을 읽은 줄). 실사 가운데 장을 고쳐 읽은 줄이
    //   지금 실사 가운데 장의 것이면 그 줄, 아니면 콘티 줄(오너 2026-11-27 N4b — videoDirectionLine).
    //   있으면 영상의 움직임은 그 줄이 정한다 — 작가의 옛 움직임 글은 붙이지 않고, 옛 움직임 약속은 buildVideoPrompt 가 뺀다.
    //   없거나 낡았으면(연출 장 주소가 바뀜) null — 지시 · 검사 · 기록이 이 기능 전과 같다.
    const directionLine = standalone ? null : videoDirectionLine(shot as { storyboard_image?: unknown; rough_storyboard?: unknown } | null)
    const promptForVideo =
      motionProse && writerMotionPrompt && promptIsStoredComposition && !promptEn.includes(writerMotionPrompt) && !directionLine
        ? `${motionProse} ${promptEn}`
        : promptEn
    const dialogueLines = !standalone && Array.isArray(shot!.dialogue_lines) ? (shot!.dialogue_lines as DialogueLine[]) : null
    // 소리 메모(만화 효과음, 2026-12-20 오너 "효과음은 영상 프롬프트로") — 샷 행에서 읽는다. 칸이 없는 DB(마이그레이션 전)면 없이 간다.
    const rawSound = standalone ? null : (shot as { sound_cues?: unknown } | null)?.sound_cues
    const soundCues = Array.isArray(rawSound) ? rawSound.filter((c): c is string => typeof c === 'string') : null
    let dialogueSpeakers: Record<string, DialogueSpeaker> | null = null
    const speakerIds = [...new Set(
      (dialogueLines ?? [])
        .filter((line) => (line?.text ?? '').trim() && (line?.characterId ?? '').trim())
        .map((line) => line.characterId!.trim()),
    )].sort()
    if (speakerIds.length) {
      const speakerPairs = speakerIds.map((characterId) => {
        const appearanceKey = characterAppearanceKeys[characterId]
        if (!appearanceKey) {
          throw new CharacterAppearanceContractError(`Character appearance contract error: dialogue speaker ${characterId} has no appearance snapshot`)
        }
        return { characterId, appearanceKey }
      })
      const [{ data: chars, error: charsError }, { data: appearanceRows, error: appearancesError }] = await Promise.all([
        supabaseAdmin.from('characters').select(aligned ? 'character_id, name, name_en, name_en_source' : 'character_id, name').eq('project_id', projectId).in('character_id', speakerIds),
        supabaseAdmin.from('character_appearances').select('character_id, appearance_key, appearance').eq('project_id', projectId).in('character_id', speakerIds).in('appearance_key', [...new Set(speakerPairs.map(({ appearanceKey }) => appearanceKey))]),
      ])
      if (charsError) throw charsError
      if (appearancesError) throw appearancesError
      const charsById = new Map(((chars ?? []) as unknown as Array<Record<string, unknown>>).map((character) => [character.character_id as string, character]))
      const appearancesByPair = new Map((appearanceRows ?? []).map((appearance) => [
        `${appearance.character_id as string}\u0000${appearance.appearance_key as string}`,
        appearance,
      ]))
      dialogueSpeakers = Object.fromEntries(speakerPairs.map(({ characterId, appearanceKey }) => {
        const character = charsById.get(characterId)
        const appearance = appearancesByPair.get(`${characterId}\u0000${appearanceKey}`)
        if (!character || typeof character.name !== 'string' || !character.name.trim()) {
          throw new CharacterAppearanceContractError(`Character appearance contract error: dialogue speaker ${characterId} has no character identity`)
        }
        if (!appearance || typeof appearance.appearance !== 'string' || !appearance.appearance.trim()) {
          throw new CharacterAppearanceContractError(`Character appearance contract error: ${characterId}/${appearanceKey} has no required appearance`)
        }
        // 실사 그림체는 움직임 약속과 같은 이름으로 부른다 — 저장된 영어 이름이 있으면 그것.
        return [characterId, { name: aligned ? promptName(character, character.name) : character.name, appearance: appearance.appearance }] as const
      }))
    }
    // #camera-motivation(2026-09-07): 카메라 동기의 대상이 인물이면 이름을 찾아 계약문의 Purpose 절에 싣는다.
    //   대상이 없거나 표지면 조회 없음(비용 0) — 표지 라벨은 씬 무대에 있으나 여기서는 대상 없는 문장으로 둔다.
    let motivationTargetNames: Record<string, string> | null = null
    const motivationTarget = (dynamicSpec?.camera_motion as { target?: unknown } | undefined)?.target
    if (!standalone && typeof motivationTarget === 'string' && motivationTarget.trim()) {
      const { data: targetRows } = await supabaseAdmin
        .from('characters')
        .select(aligned ? 'character_id, name, name_en, name_en_source' : 'character_id, name')
        .eq('project_id', projectId)
        .eq('character_id', motivationTarget.trim())
        .limit(1)
      const row = (targetRows as unknown as Array<Record<string, unknown>> | null)?.[0]
      if (row && typeof row.name === 'string' && row.name.trim()) motivationTargetNames = { [row.character_id as string]: aligned ? promptName(row, row.name) : row.name }
    }
    // 실사 그림체: 움직임 약속의 동작 · 시선 주인도 이름과 짧은 겉모습으로 부른다 — "subject 1 · 2"가 누구인지 적혀 있지 않았다.
    //   부를 인물이 없으면 조회 없음(비용 0). 조회 실패는 그대로 진행한다 — 이름은 정확도 보조지 유료 생성의 조건이 아니다.
    const contractSpec = aligned ? withoutContradictedLedgerMotions(dynamicSpec, staticSpec) : dynamicSpec
    let subjects: Map<string, ContractSubject> | null = null
    const movers = aligned
      ? [
          ...(Array.isArray(contractSpec?.character_motion) ? contractSpec.character_motion.map((m) => m?.character_id) : []),
          ...(Array.isArray(contractSpec?.gaze_arc) ? contractSpec.gaze_arc.flatMap((g) => [g?.character_id, g?.from, g?.to]) : []),
        ]
      : []
    const namedIds = [...new Set(movers.filter((id): id is string => typeof id === 'string' && !!id.trim()).map((id) => id.trim()))].sort()
    if (namedIds.length) {
      try {
        const { data: nameRows } = await supabaseAdmin
          .from('characters')
          .select('character_id, name, name_en, name_en_source')
          .eq('project_id', projectId)
          .in('character_id', namedIds)
        const people = (Array.isArray(nameRows) ? nameRows : []).filter((row) => typeof row?.name === 'string' && row.name.trim())
        if (people.length) {
          const { data: looks } = await supabaseAdmin
            .from('character_appearances')
            .select('character_id, appearance_key, appearance, is_default')
            .eq('project_id', projectId)
            .in('character_id', people.map((row) => row.character_id as string))
          const lookOf = (id: string) => {
            const rows = (Array.isArray(looks) ? looks : []).filter((row) => row.character_id === id)
            return rows.find((row) => row.appearance_key === characterAppearanceKeys[id]) ?? rows.find((row) => row.is_default)
          }
          subjects = new Map(people.map((row) => [
            row.character_id as string,
            {
              name: promptName(row, row.name),
              anchor: subjectAnchor(lookOf(row.character_id as string)?.appearance as string | null | undefined),
              entry: entryNote(staticSpec, row.character_id as string),
            },
          ]))
        }
      } catch (err) {
        console.warn('[director/generate-video] contract names skipped:', err instanceof Error ? err.message : err)
      }
    }
    // 실사 그림체: 샷의 카메라 값이 설계에서 온 그대로인가 — Director 는 설계의 카메라 값으로 빈 카메라를 채워 저장한다. 그 값은 움직임 약속이
    //   이미 말하므로 다시 싣지 않고, 사람이 고친 값이면 그 값이 약속의 카메라가 된다. 채울 때는 실행 기록(writer_runs)의 설계를 쓰므로,
    //   지금 샷 설계와 다르면 그 설계와도 견준다 — 설계를 나중에 고친 샷, 그리고 나누거나 번호를 바꾼 프로젝트에서 같은 번호의 다른 샷
    //   설계로 잘못 채운 값(shot-configs 는 화면 번호로 찾는다)을 사람이 고친 것으로 보지 않게.
    let designCamera: CameraConfig | null = aligned && (dynamicSpec || staticSpec) ? designCameraOf(staticSpec, dynamicSpec) : null
    if (aligned && dynamicSpec && camera && !isDefaultCamera(camera) && !sameCameraConfig(camera, designCamera)) {
      try {
        const designById = await designsOfRun(projectId)
        const designRef = (shot!.design_ref as string | null) ?? null
        const filledBy = [designRef ? designById.get(designRef) : null, designById.get(writerShotId)]
        const filled = filledBy.map((spec) => (spec ? designCameraOf(spec.staticSpec, spec.dynamicSpec) : null)).find((value) => sameCameraConfig(camera, value))
        if (filled) designCamera = filled
      } catch {
        // 실행 기록을 못 읽으면 지금 설계와만 견준다.
      }
    }
    const { fullPrompt, prompt_parts: promptParts } = buildVideoPrompt({
      prompt: promptForVideo, // #direction-unify
      camera,
      movementPreset,
      cameraPreset: suppressGear ? null : cameraPreset,
      generationMethod,
      modelKey,
      durationSeconds: dur,
      startEndReference: (submitRefUrls?.length ?? 0) >= 2,
      ...(alignedReferenceImageRoles ? { referenceImageRoles: alignedReferenceImageRoles } : {}),
      dynamicSpec: contractSpec,
      // #g7 (2026-08-27 오너 확정: 음성은 영상 생성기에 맡긴다) — 대사를 프롬프트에 싣는다.
      //   DB 에 있는데 여태 아무도 읽지 않아 모델이 대사의 존재를 몰랐다.
      dialogueLines,
      dialogueSpeakers, // #g7-speakers
      ...(soundCues?.length ? { soundCues } : {}),
      characterNames: motivationTargetNames, // #camera-motivation
      // 실사 그림체만: 카메라 한 번 · 설계 렌즈와 빛 · 인물 이름 · 설계 없는 샷의 규칙. 다른 그림체는 지금 그대로.
      ...(aligned ? {
        aligned: true,
        designCamera,
        designAngle: staticSpec ? designCameraOf(staticSpec, null) : null,
        gearDesign: designGear(staticSpec),
        subjects,
        fallbackContract: !dynamicSpec,
      } : {}),
      // 영상 고치기(오너 O5 · (e)(f)) — 바꿀 점은 샷 글에 붙이지 않고(그래야 움직임 글이 남는다) 움직임 약속 바로 뒤에.
      ...(changeEn ? { change: changeEn } : {}),
      // 콘티에서 고친 연출 장을 읽은 줄(오너 Q4) — 맨 앞, 움직임은 이 줄이 정한다.
      ...(directionLine ? { directionLine } : {}),
      // 방식 문장(오너 2026-11-27 N4a) — 그림 역할 · 방식 · 진실, 맨 뒤.
      ...(videoMode ? { videoMode, referenceLabels } : {}),
    })
    // #creem-moderation(2026-10-11): 최종 프롬프트가 확정된 직후·자리 예약(submitPreparedVideo) 전에
    //   사용자 글만 검사한다 — 샷 산문(모션 프롬프트 포함)과 대사. 모션 계약·카메라 기재·negative_prompt
    //   같은 우리 고정 문구는 보내지 않는다. 이 경로는 지금 요청이 아니라 나중 요청(묶음 이어가기)이
    //   저장된 스냅샷을 그대로 다시 내므로, 영수증을 input_snapshot 에 남긴다(해시 포함) — 이 경로는
    //   작업 행 자체가 영수증을 들고 있어 별도 관측 이벤트를 더 쓰지 않는다(이미지·previz 는 반대).
    // 실사 그림체: 움직임 약속 · 대사에 싣는 인물 이름과 겉모습도 사람이 고쳐 쓸 수 있는 글이다 — 같이 검사한다.
    const moderationParts = [
      promptForVideo,
      ...(changeEn ? [changeEn] : []),
      // 읽은 줄에는 사람이 연출 장에 쓴 손글씨 · 고친 글이 옮겨진다(오너 Q4) — 사용자 글처럼 같이 검사한다.
      ...(directionLine ? [directionLine] : []),
      // ② 레퍼런스 그림 이름에는 사람이 정한 인물 · 소품 이름이 들어간다(N4a) — 같이 검사한다.
      ...(referenceLabels ?? []),
      ...(dialogueLines ?? []).map((line) => line?.text),
      // 소리 메모는 대본에서 온 사람 글이다 — 대사처럼 같이 검사한다.
      ...(soundCues ?? []),
      ...(subjects ? [...subjects.values()].flatMap((person) => [person.name, person.anchor]) : []),
      ...(aligned && dialogueSpeakers ? Object.values(dialogueSpeakers).flatMap((speaker) => [speaker.name, speaker.appearance]) : []),
      ...(aligned && motivationTargetNames ? Object.values(motivationTargetNames) : []),
    ]
    // 재생(exactReplay)은 이미 통과한 예약을 다시 내는 것이다 — 저장된 영수증의 해시가 지금 글의
    //   해시와 같을 때만 그 영수증을 다시 쓴다. 다르면 새로 검사한다(예전 영수증이 다른 글을 통과시키지 못하게).
    let moderation = exactReplay
      ? await reusableModerationReceipt(
          (existingReplay?.input_snapshot as { moderation?: unknown } | null | undefined)?.moderation,
          moderationParts,
        )
      : null
    if (!moderation) {
      try {
        moderation = await assertUserTextAllowed(
          moderationParts,
          { projectId, kind: 'shot_video', userId: user.id },
        )
      } catch (error) {
        const rejected = moderationRejectionResponse(error, { projectId, kind: 'shot_video', userId: user.id })
        if (rejected) return rejected
        throw error
      }
    }
    // H3 Max · Turbo 는 256 × 256 보다 작은 그림을 거절한다(m-qa 2026-11-27: 9:16 일괄 실사 칸 235 × 421 → 422 → 대체 모델로 넘어감).
    //   작은 그림만 비율 그대로 키워 우리 보관함 주소로 보낸다. 다른 모델 요청은 그대로. 키울 수 없으면 Take 를 잡기 전에 막는다.
    //   작업 기록의 원래 그림 주소(Take 의 시작 · 끝 판정 — madeFrames)는 그대로 두고, 보낸 주소는 fal_reference_image_urls 로 따로 적는다(대체 모델도 그 주소).
    const minImageSide = VIDEO_MODELS[modelKey].minImageSide
    let falRefUrls = submitRefUrls
    if (submitRefUrls && minImageSide) {
      try {
        falRefUrls = await ensureMinImageSide(submitRefUrls, minImageSide, { workspaceId: project.workspace_id as string, projectId })
      } catch (error) {
        if (!(error instanceof VideoReferenceTooSmallError)) throw error
        return NextResponse.json({
          // 키우기는 보낼 그림 전부(시작 · 가운데 장 · 참고 · 이음 장면)에 걸린다 — 어느 역할인지 말하지 않는다(검토 rev-video B, 화면은 code 를 보고 사용자 언어로 띄운다).
          error: `One of the images is smaller than ${minImageSide} px, which this video model does not accept, and it could not be enlarged. Choose another video model or remake the images. (${error.message})`,
          code: 'reference_image_too_small',
        }, { status: 422 })
      }
    }
    const enlargedRefUrls = !!falRefUrls && !!submitRefUrls && falRefUrls.some((url, index) => url !== submitRefUrls[index]) ? falRefUrls : null
    const falSubmitRequest = falRefUrls
      // 그림 역할(start · end · ref)은 첫 · 마지막 장면 칸이 있는 모델(H3 Max)만 쓴다 — 목록과 같은 순서일 때만 넘긴다.
      ? buildFalReferenceToVideoRequest(modelKey, fullPrompt, falRefUrls, dur, effectiveAspectRatio, resolution, referenceImageUrlsV2?.length ? alignedReferenceImageRoles : undefined)
      : buildFalT2VFallbackRequest(fullPrompt, dur, effectiveAspectRatio)
    const falCapture = buildBestEffortFalRequestCapturePatch(falSubmitRequest.input, falSubmitRequest.model)
    const normalizedNewTakeMetadata = {
      take_label: takeLabel ?? null,
      override: newTakeSettings,
      canvas_position: canvasPosition ?? null,
    }
    const inputSnapshot = {
      prompt,
      full_prompt: fullPrompt,
      prompt_parts: promptParts,
      camera: camera ?? null,
      duration_seconds: dur,
      aspect_ratio: effectiveAspectRatio,
      generation_method: generationMethod,
      provider: provider ?? null,
      model: model ?? null,
      resolved_model_key: modelKey,
      // 자동 대체 · 복구가 처음 요청과 같은 해상도를 다시 쓴다(video-fallback). 기본값(720p)이 아닐 때만 적는다 —
      //   배열 키와 같은 규칙: 이 칸이 없는 옛 예약 작업의 재생 비교(RPC 의 스냅샷 비교)와 어긋나지 않게. 없으면 720p.
      ...(resolution !== DEFAULT_VIDEO_RESOLUTION ? { resolution } : {}),
      reference_image_url: referenceImageUrl ?? null,
      // 배열 키는 존재할 때만 — 구버전 예약 잡의 리플레이 비교(snapshotValueMatches)와 호환.
      ...(referenceImageUrlsV2?.length ? { reference_image_urls: referenceImageUrlsV2 } : {}),
      ...(alignedReferenceImageRoles ? { reference_image_roles: alignedReferenceImageRoles } : {}),
      // H3 에 보내려고 키운 그림 주소(있을 때만 — 다른 모델 · 큰 그림 요청은 이 기능 전 기록 모양 그대로). 대체 모델도 이 주소를 쓴다.
      ...(enlargedRefUrls ? { fal_reference_image_urls: enlargedRefUrls } : {}),
      // 실은 읽은 줄(오너 Q4) — 실었을 때만 적는다(없는 요청은 이 기능 전 기록 모양 그대로, 재생 비교 보호).
      ...(directionLine ? { direction_read: promptParts.directionRead ?? directionLine } : {}),
      // 방식(N4a) — 기본도 적는다(기본이 시작+프롬프트로 바뀌어 "안 적음"으로는 옛 시작+끝 작업과 못 가른다). 재생 비교 칸이 아니다.
      ...(videoMode ? { video_mode: videoMode } : {}),
      ...(videoMode === 'continue' && continueFrom
        ? { continue_from: { video_clip_id: continueFrom.videoClipId, generation_job_id: continueFrom.generationJobId, frame_url: continueFrom.frameUrl } }
        : {}),
      ...(referenceLabels ? { reference_labels: referenceLabels } : {}),
      ...(droppedReferenceImages > 0 ? { dropped_reference_images: droppedReferenceImages } : {}),
      // 그때 지금이던 실사 판(검토 rev-video C) — 실사 화살표만 고친 판은 시작 · 끝 주소가 앞 판과 같아 주소로는 어느 판으로 만들었는지 모른다.
      //   Take 줄이 이 id 로 판 번호를 적는다. 샷 실사가 있을 때만 적는다(재생 비교 칸이 아니다 — 같은 요청을 다시 내면 같은 값).
      ...(storyboardVersionId ? { storyboard_version_id: storyboardVersionId } : {}),
      movement_preset: movementPreset ?? null,
      camera_preset: cameraPreset ?? null,
      ...(videoClipId ? {} : { new_take_metadata: normalizedNewTakeMetadata }),
      ...falCapture,
      fal_model: falSubmitRequest.model,
      fal_request: falSubmitRequest,
      moderation,
    } as unknown as Record<string, Json | undefined>

    return JSON.parse(JSON.stringify({
      ownerId: user.id,
      projectId,
      workspaceId: project.workspace_id,
      writerShotId,
      videoClipId: videoClipId ?? null,
      standalone,
      standaloneConfig,
      modelKey,
      takeAmount: takeCostForVideo(modelKey, resolution),
      provider: 'fal',
      idempotencyKey,
      traceId: traceId ?? null,
      jobActor,
      inputSnapshot,
      takeLabel: normalizedNewTakeMetadata.take_label,
      override: normalizedNewTakeMetadata.override,
      canvasPosition: normalizedNewTakeMetadata.canvas_position,
      recoveryReceipt: recoveryReceipt ?? null,
    })) as PreparedDirectorVideoSubmission
  } catch (err) {
    if (err instanceof RecoveryInputError) return NextResponse.json({ error: err.message }, { status: err.status })
    if (err instanceof CharacterAppearanceContractError) return NextResponse.json({ error: err.message }, { status: 409 })
    const error = err instanceof Error ? err.message : String(err)
    console.error('[director/generate-video] preparation failed:', error)
    return NextResponse.json({ error }, { status: /clip already has a queued attempt|idempotency mismatch/i.test(error) ? 409 : 500 })
  }
}

async function submitPreparedVideo(
  prepared: PreparedDirectorVideoSubmission,
  options: PreparedVideoSubmitOptions,
  checksPerformed: boolean,
): Promise<Response> {
  let reservation: Awaited<ReturnType<typeof reserveDirectorVideoTake>> | null = null
  const { projectId, writerShotId, videoClipId, modelKey, idempotencyKey, inputSnapshot, traceId, jobActor, standaloneConfig } = prepared
  const user = { id: prepared.ownerId }
  const project = { workspace_id: prepared.workspaceId }
  const recoveryReceipt = options.recoveryReceipt ?? prepared.recoveryReceipt
  const normalizedNewTakeMetadata = {
    take_label: prepared.takeLabel,
    override: prepared.override,
    canvas_position: prepared.canvasPosition,
  }
  try {
    if (!checksPerformed) {
      if (typeof user.id !== 'string' || !user.id.trim()) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      }
      if (!await userOwnsProject(projectId, user.id)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      const { existingReplay, exactReplay } = await readVideoReplay(projectId, writerShotId, videoClipId, idempotencyKey)
      if (existingReplay && !exactReplay) {
        return NextResponse.json({ error: 'Invalid request: idempotencyKey is already reserved for a different video operation' }, { status: 409 })
      }
      if (recoveryReceipt && !exactReplay) {
        return NextResponse.json({ error: 'Invalid request: recoveryReceipt can only recover an existing reservation' }, { status: 409 })
      }
      if (!exactReplay) {
        const budget = await checkProjectVideoBudget(projectId, user.id)
        if (!budget.ok) return videoBudgetRejectionResponse(budget, { projectId, kind: 'shot_video', userId: user.id })
        const quota = await checkGenerationCapacity(user.id, 'video')
        if (!quota.ok) return quotaRejectionResponse(quota, { projectId, kind: 'shot_video', userId: user.id })
      }
    }

    // 영수증 확인은 예약·과금보다 먼저다 — 검사 없는 입력으로는 자리도 잡지 않는다.
    const moderation = requireModerationReceipt(inputSnapshot)

    // FAL 예약 트리거가 계정별 상한을 판정할 수 있도록 환경의 키 한도를 먼저 동기화한다.
    await syncFalKeyLimits()

    // #video-capacity-trigger: 예약 RPC 자체가 동시 경쟁 한도 거절을 던질 수 있다 — 이 예외만 이 자리에서
    //   429 로 전환한다(hold/provider 는 아직 불리지 않았다). 다른 예외는 그대로 바깥 층의 기존
    //   catch 로 전파된다.
    try {
      reservation = videoClipId
        ? await reserveDirectorVideoRegeneration({ projectId, videoClipId, model: modelKey, target: { workspaceId: project.workspace_id, shotId: writerShotId, writerShotId, videoClipId, retakeMode: 'regeneration' }, idempotencyKey, inputSnapshot, userId: user.id, workspaceId: project.workspace_id, provider: 'fal', actor: jobActor })
        : await (options.reserve ?? reserveDirectorVideoTake)({ projectId, shotId: writerShotId, model: modelKey, target: { workspaceId: project.workspace_id, shotId: writerShotId, writerShotId, retakeMode: 'new_take' }, idempotencyKey, inputSnapshot, userId: user.id, workspaceId: project.workspace_id, provider: 'fal', actor: jobActor, takeLabel: normalizedNewTakeMetadata.take_label as string | null, override: normalizedNewTakeMetadata.override, canvasPosition: normalizedNewTakeMetadata.canvas_position })
    } catch (reserveError) {
      // 다른 요청키의 진행 작업은 재생(replay)으로 가장하지 않는다. 새 예약/차감 없이 현재 작업을 안내한다.
      const busy = reserveError as { code?: unknown; message?: unknown; details?: unknown } | null
      if (busy?.code === 'P0001' && busy.message === 'director_video_shot_busy' &&
        typeof busy.details === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(busy.details)) {
        return NextResponse.json({
          error: 'A video is already being generated for this shot.',
          code: 'director_video_shot_busy', existingJobId: busy.details, status: 'queued',
        }, { status: 409 })
      }
      const rejection = capacityReservationRejection(reserveError, { projectId, kind: 'shot_video', userId: user.id })
      if (rejection) return rejection
      throw reserveError
    }
    // #payments-phase-2 #gen-quota-atomic-gate: Take hold — 예약(RPC) 직후 원자 관문. replay 는
    //   이미 처음 시도에서 hold 된 같은 잡을 재사용하는 것이라 다시 hold 하지 않는다(중복 차감 방지).
    if (!reservation.replayed) {
      const holdAmount = prepared.takeAmount
      const hold = await holdTakesForVideoJob({
        workspaceId: project.workspace_id as string,
        userId: user.id,
        jobId: reservation.job_id,
        amount: holdAmount,
        projectId,
      })
      if (!hold.ok && hold.insufficient) {
        try {
          await markDirectorVideoAttemptFailed(projectId, reservation.job_id, 'insufficient_takes')
        } catch (transitionErr) {
          console.error('[director/generate-video] insufficient-takes failure transition failed:', transitionErr instanceof Error ? transitionErr.message : transitionErr)
        }
        return NextResponse.json(
          { error: 'insufficient_takes', required: holdAmount, balance: hold.balance },
          { status: 402 },
        )
      }
      if (!hold.ok) throw new Error('Take reservation was not approved')
    }
    if (traceId) {
      try {
        await linkGenerationJobToChatTrace(projectId, reservation.job_id, traceId)
      } catch (error) {
        // Trace 연결은 관측 기능이다. 영상 예약이 성공한 뒤 연결 실패가 생성 자체를
        // 실패로 보이게 만들면 유료 잡이 고아가 되므로 best-effort로 남긴다.
        console.error('[director/generate-video] trace link failed:', error)
      }
    }
    const reservedJob = await getGenerationJobById(reservation.job_id)
    if (!reservedJob) throw new Error('Reserved video job not found')
    // 모델이 받지 않아 덜어 낸 참고 그림 수(dev 방안 고장 1) — 덜었을 때만 싣는다.
    const droppedImages = typeof inputSnapshot.dropped_reference_images === 'number' ? inputSnapshot.dropped_reference_images : 0
    const response = { shotId: writerShotId, jobId: reservation.job_id, videoClipId: reservation.video_clip_id, takeNumber: reservation.take_number, replayed: reservation.replayed, provider: reservedJob.provider ?? 'fal', model: reservedJob.model, taskId: reservedJob.request_id.startsWith('reserved:') ? undefined : reservedJob.request_id, ...(droppedImages > 0 ? { droppedImages } : {}) }
    if (reservedJob.status !== 'queued') {
      return NextResponse.json({ ...response, status: reservedJob.status })
    }
    if (!reservedJob.request_id.startsWith('reserved:')) {
      return NextResponse.json({ ...response, status: 'generating' })
    }
    const reservedSubmission = requireReservedVideoSnapshot(reservedJob)
    const storedSnapshot = (
      !videoClipId &&
      reservation.replayed &&
      !Object.prototype.hasOwnProperty.call(reservedSubmission.input, 'new_take_metadata')
    )
      ? { ...reservedSubmission.input, new_take_metadata: normalizedNewTakeMetadata }
      : reservedSubmission.input
    if (!snapshotValueMatches(storedSnapshot, inputSnapshot as unknown as Record<string, unknown>)) {
      return NextResponse.json({ error: 'Invalid request: idempotencyKey replay does not match the reserved video input' }, { status: 409 })
    }
    if (standaloneConfig && videoClipId) {
      await updateDirectorVideoTakeMetadata(projectId, videoClipId, {
        override: standaloneConfig as unknown as Json,
      })
    }
    let result: VideoSubmission
    if (recoveryReceipt) {
      if (options.batchRecoveryId && (!options.reserve || reservedJob.batch_id !== options.batchRecoveryId)) {
        throw new RecoveryInputError(409, 'Recovery receipt does not belong to the stored batch')
      }
      const receipt = decodeReceipt(recoveryReceipt, Boolean(options.batchRecoveryId))
      if (
        receipt.projectId !== projectId ||
        receipt.jobId !== reservation.job_id ||
        receipt.provider !== reservedSubmission.provider ||
        receipt.model !== reservedSubmission.model
      ) {
        return NextResponse.json({ error: 'Recovery receipt does not match this reserved job' }, { status: 409 })
      }
      result = { taskId: receipt.taskId, provider: receipt.provider, model: receipt.model }
    } else {
      if (reservation.replayed) {
        const resolution = reservedJob.response_snapshot && typeof reservedJob.response_snapshot === 'object' && !Array.isArray(reservedJob.response_snapshot)
          ? (reservedJob.response_snapshot as { submission_resolution?: { state?: unknown } }).submission_resolution
          : undefined
        const manualRecoveryRequired = resolution?.state === 'manual_recovery_required'
        return NextResponse.json(
          {
            error: manualRecoveryRequired
              ? 'Video provider submission requires manual recovery; retrying could duplicate paid work'
              : 'Reserved video submission state is unknown; a valid recovery receipt is required',
            jobId: reservation.job_id,
            videoClipId: reservation.video_clip_id,
            takeNumber: reservation.take_number,
            status: 'queued',
            retryable: false,
            ...(manualRecoveryRequired ? { unresolved: true, resolution: 'manual_recovery_receipt_required' } : {}),
          },
          { status: 409 },
        )
      }
      try {
        result = await submitFalReferenceToVideo(
          reservedSubmission.falRequest,
          resolveWebhookUrl(reservedJob.id),
          reservedJob.fal_key_id,
          moderation,
        )
      } catch (error) {
        if (error instanceof AmbiguousVideoSubmissionError || isAmbiguousSubmitError(error)) {
          const requestId = error instanceof AmbiguousVideoSubmissionError
            ? error.requestId
            : providerRequestIdFromError(error)
          if (requestId) {
            result = { taskId: requestId, provider: reservedSubmission.provider, model: reservedSubmission.model }
          } else {
            const providerStatus = error instanceof AmbiguousVideoSubmissionError
              ? error.status
              : typeof error === 'object' && error !== null && 'status' in error && typeof (error as { status?: unknown }).status === 'number'
                ? (error as { status: number }).status
                : undefined
            const cause = error instanceof AmbiguousVideoSubmissionError ? error.cause : error
            const evidence = sanitizeProviderEvidence(cause, providerStatus)
            console.error('[director/generate-video] ambiguous provider submission:', {
              provider: reservedSubmission.provider,
              status: providerStatus,
              cause: evidence.cause,
              code: evidence.code,
            })
            try {
              await recordAmbiguousVideoSubmission(projectId, reservation.job_id, providerStatus, evidence)
            } catch (persistenceError) {
              console.error(
                '[director/generate-video] ambiguous submission resolution persistence failed:',
                persistenceError instanceof Error ? persistenceError.message : String(persistenceError),
              )
              return NextResponse.json({
                error: 'Video provider submission outcome is unknown; retrying could duplicate paid work',
                jobId: reservation.job_id,
                videoClipId: reservation.video_clip_id,
                takeNumber: reservation.take_number,
                status: 'queued',
                retryable: true,
                unresolved: true,
                resolution: 'manual_recovery_receipt_required',
                providerStatus,
              }, { status: 503 })
            }
            return NextResponse.json({
              error: 'Video provider submission outcome is unknown; retrying could duplicate paid work',
              jobId: reservation.job_id,
              videoClipId: reservation.video_clip_id,
              takeNumber: reservation.take_number,
              status: 'queued',
              retryable: false,
              unresolved: true,
              resolution: 'manual_recovery_receipt_required',
              providerStatus,
            }, { status: 503 })
          }
        } else {
          throw error
        }
      }
    }
    try {
      await attachProviderRequestToReservedVideoJob(projectId, reservation.job_id, result.taskId, { provider: result.provider, model: result.model, falKeyId: result.falKeyId })
    } catch (attachmentError) {
      const error = attachmentError instanceof Error ? attachmentError.message : String(attachmentError)
      console.error('[director/generate-video] provider request attachment failed:', error)
      const recoveryReceipt = encodeReceipt({
        projectId,
        jobId: reservation.job_id,
        provider: result.provider,
        taskId: result.taskId,
        model: result.model,
        exp: Date.now() + 15 * 60_000,
      })
      return NextResponse.json({
        error,
        jobId: reservation.job_id,
        videoClipId: reservation.video_clip_id,
        takeNumber: reservation.take_number,
        recoveryReceipt,
        provider: result.provider,
        model: result.model,
        status: 'generating',
        retryable: true,
      }, { status: 500 })
    }
    return NextResponse.json({ ...response, taskId: result.taskId, provider: result.provider, model: result.model, status: 'generating' })
  } catch (err) {
    if (err instanceof RecoveryInputError) return NextResponse.json({ error: err.message }, { status: err.status })
    if (err instanceof CharacterAppearanceContractError) return NextResponse.json({ error: err.message }, { status: 409 })
    const errMsg = err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
      ? err.message : String(err)
    if (reservation && projectId) {
      try {
        await markDirectorVideoAttemptFailed(projectId, reservation.job_id, errMsg)
      } catch (transitionErr) {
        const transitionMsg = transitionErr instanceof Error ? transitionErr.message : String(transitionErr)
        console.error('[director/generate-video] submission failed:', errMsg)
        console.error('[director/generate-video] failure transition failed:', transitionMsg)
        return NextResponse.json({
          error: errMsg,
          transitionError: transitionMsg,
          jobId: reservation.job_id,
          videoClipId: reservation.video_clip_id,
          takeNumber: reservation.take_number,
          status: 'generating',
          retryable: true,
        }, { status: 500 })
      }
      console.error('[director/generate-video]', errMsg)
      return NextResponse.json({
        error: errMsg,
        jobId: reservation.job_id,
        videoClipId: reservation.video_clip_id,
        takeNumber: reservation.take_number,
        status: 'failed',
      }, { status: 500 })
    }
    console.error('[director/generate-video]', errMsg)
    const duplicateActiveAttempt = /clip already has a queued attempt|idempotency mismatch/i.test(errMsg)
    return NextResponse.json({ error: errMsg }, { status: duplicateActiveAttempt ? 409 : 500 })
  }
}
