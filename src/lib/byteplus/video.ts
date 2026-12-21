// BytePlus ModelArk(ByteDance 직접 계약) 영상 생성 — Seedance 를 fal 보다 먼저 쓴다(오너 2026-12-19).
//
// 왜: 같은 Seedance 2.0 720p 가 fal $0.3024/초 · BytePlus $0.1512/초(2026-11 조사)라 직접 계약이 반값이다.
//   BytePlus 가 접수를 거절하거나(동시 한도 · 사람 얼굴 · 키 오류) 만들다 실패하면 fal 로 넘긴다
//   (접수 거절 → fal-video-request.submitVideoPreferringBytePlus, 만들다 실패 → video-fallback 의 'fal-same-model').
//
// 작업 행은 fal 작업과 같은 모양을 그대로 쓴다 — provider 'fal' · fal_key_id(fal 자리)를 잡아 둔 채,
//   접수 번호만 'byteplus:<BytePlus task id>' 로 적는다. 그래서 DB 바꿈(마이그레이션)이 없고, 실패해 fal 로
//   넘길 때 이미 잡아 둔 fal 자리를 그대로 쓴다. 진행 확인(reconcile)은 접수 번호 앞머리로 BytePlus 에 묻는다.
//
// 켜고 끄기: BYTEPLUS_ARK_API_KEY 가 있으면 켜지고, 없으면 지금처럼 fal 만 쓴다.
//   모델 이름 · 주소가 바뀌면 코드 대신 Vercel 값으로 고친다(BYTEPLUS_ARK_BASE_URL · BYTEPLUS_SEEDANCE_2_0_MODEL ·
//   BYTEPLUS_SEEDANCE_2_5_MODEL · BYTEPLUS_MEDIA_ALLOWED_HOSTS).
// API: POST {base}/contents/generations/tasks · GET {base}/contents/generations/tasks/{id} (docs.byteplus.com ModelArk).
import type { FalVideoSubmitRequest } from '@/lib/director/fal-video-request'
import { resolveWebhookBaseUrl } from '@/lib/fal/webhook-url'

export const BYTEPLUS_REQUEST_PREFIX = 'byteplus:'

const DEFAULT_BASE_URL = 'https://ark.ap-southeast.bytepluses.com/api/v3'
const DEFAULT_MODELS = {
  'seedance-2.0': 'dreamina-seedance-2-0-260128',
  'seedance-2.5': 'dreamina-seedance-2-5-260628',
} as const
/** 접수 요청은 짧다 — 오래 걸리면 fal 로 넘긴다. */
const SUBMIT_TIMEOUT_MS = 20_000
const FETCH_TIMEOUT_MS = 15_000
const BYTEPLUS_MEDIA_DOMAIN = 'bytepluses.com'

export function isBytePlusRequestId(requestId: string | null | undefined): boolean {
  return typeof requestId === 'string' && requestId.startsWith(BYTEPLUS_REQUEST_PREFIX)
}

function apiKey(): string | null {
  const key = process.env.BYTEPLUS_ARK_API_KEY?.trim()
  return key ? key : null
}

function baseUrl(): string {
  return (process.env.BYTEPLUS_ARK_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, '')
}

/** fal 입구 → BytePlus 모델 이름. Seedance 2.0 · 2.5 만 — 그 밖은 null(fal 로만 보낸다). */
export function bytePlusModelForFalEndpoint(falEndpoint: string): string | null {
  if (falEndpoint.startsWith('bytedance/seedance-2.0/')) {
    return process.env.BYTEPLUS_SEEDANCE_2_0_MODEL?.trim() || DEFAULT_MODELS['seedance-2.0']
  }
  if (falEndpoint.startsWith('bytedance/seedance-2.5/')) {
    return process.env.BYTEPLUS_SEEDANCE_2_5_MODEL?.trim() || DEFAULT_MODELS['seedance-2.5']
  }
  return null
}

/** 이 요청을 BytePlus 로 먼저 보낼지 — 키가 있고 Seedance 일 때. */
export function bytePlusModelFor(request: FalVideoSubmitRequest): string | null {
  if (!apiKey()) return null
  return bytePlusModelForFalEndpoint(request.model)
}

type BytePlusContent =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string }; role: 'reference_image' }

/**
 * fal Seedance 요청을 BytePlus 칸 이름으로 옮긴다. fal Seedance reference-to-video 는 그림을 전부 참고 그림으로
 * 받으므로(시작 · 끝 구도는 지시문이 말한다) BytePlus 에서도 전부 reference_image 로 싣는다 — 같은 영상이 나오게.
 * negative_prompt 칸은 BytePlus 에 없어 싣지 않는다. 워터마크는 끈다.
 */
export function buildBytePlusVideoRequest(
  request: FalVideoSubmitRequest,
  model: string,
  callbackUrl?: string,
): Record<string, unknown> {
  const input = request.input
  const content: BytePlusContent[] = []
  if (typeof input.prompt === 'string' && input.prompt) content.push({ type: 'text', text: input.prompt })
  const images = Array.isArray(input.image_urls) ? input.image_urls : []
  for (const url of images) {
    if (typeof url === 'string' && url) content.push({ type: 'image_url', image_url: { url }, role: 'reference_image' })
  }
  const body: Record<string, unknown> = { model, content }
  const duration = typeof input.duration === 'number' ? input.duration : Number(input.duration)
  if (Number.isFinite(duration) && duration > 0) body.duration = Math.round(duration)
  if (typeof input.resolution === 'string') body.resolution = input.resolution
  if (typeof input.aspect_ratio === 'string') body.ratio = input.aspect_ratio
  if (typeof input.generate_audio === 'boolean') body.generate_audio = input.generate_audio
  body.watermark = false
  if (callbackUrl) body.callback_url = callbackUrl
  return body
}

export class BytePlusRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message)
    this.name = 'BytePlusRequestError'
  }
}

async function bytePlusFetch(path: string, init: RequestInit, timeoutMs: number): Promise<Record<string, unknown>> {
  const key = apiKey()
  if (!key) throw new BytePlusRequestError('BytePlus API key is not configured')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let response: Response
  try {
    response = await fetch(`${baseUrl()}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timer)
  }
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    body = null
  }
  const record = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  if (!response.ok) {
    const error = record.error && typeof record.error === 'object' ? record.error as { code?: unknown; message?: unknown } : {}
    const code = typeof error.code === 'string' ? error.code : undefined
    const message = typeof error.message === 'string' ? error.message : response.statusText
    // 키 값은 오류 문장에 넣지 않는다 — 코드 · 사유 · 상태만.
    throw new BytePlusRequestError(`[byteplus] ${code ?? 'error'}: ${message} (status ${response.status})`, response.status, code)
  }
  return record
}

/** BytePlus 에 영상 생성을 접수한다. 돌려주는 값은 'byteplus:' 를 붙인 접수 번호. */
export async function submitBytePlusVideo(
  request: FalVideoSubmitRequest,
  model: string,
  callbackUrl?: string,
): Promise<string> {
  const body = buildBytePlusVideoRequest(request, model, callbackUrl)
  const result = await bytePlusFetch('/contents/generations/tasks', { method: 'POST', body: JSON.stringify(body) }, SUBMIT_TIMEOUT_MS)
  if (typeof result.id !== 'string' || !result.id) throw new BytePlusRequestError('[byteplus] submit response has no task id')
  return `${BYTEPLUS_REQUEST_PREFIX}${result.id}`
}

export type BytePlusVideoFetchResult =
  | { status: 'IN_QUEUE' | 'IN_PROGRESS' }
  | { status: 'COMPLETED'; url: string; raw: unknown }
  | { status: 'FAILED'; error: string }

/** 접수 번호('byteplus:<id>')로 BytePlus 의 진행 상황을 읽어 fal 조회와 같은 모양으로 돌려준다. */
export async function fetchBytePlusVideo(requestId: string): Promise<BytePlusVideoFetchResult> {
  const taskId = requestId.startsWith(BYTEPLUS_REQUEST_PREFIX) ? requestId.slice(BYTEPLUS_REQUEST_PREFIX.length) : requestId
  const task = await bytePlusFetch(`/contents/generations/tasks/${encodeURIComponent(taskId)}`, { method: 'GET' }, FETCH_TIMEOUT_MS)
  const status = typeof task.status === 'string' ? task.status : ''
  if (status === 'succeeded') {
    const content = task.content && typeof task.content === 'object' ? task.content as { video_url?: unknown } : {}
    if (typeof content.video_url !== 'string' || !content.video_url) {
      return { status: 'FAILED', error: '[byteplus] succeeded without video_url' }
    }
    return { status: 'COMPLETED', url: content.video_url, raw: task }
  }
  if (status === 'failed' || status === 'expired' || status === 'cancelled') {
    const error = task.error && typeof task.error === 'object' ? task.error as { code?: unknown; message?: unknown } : {}
    const code = typeof error.code === 'string' ? error.code : status
    const message = typeof error.message === 'string' ? error.message : ''
    return { status: 'FAILED', error: `[byteplus] ${status}: ${code}${message ? ` ${message}` : ''}` }
  }
  if (status === 'running') return { status: 'IN_PROGRESS' }
  return { status: 'IN_QUEUE' }
}

/** BytePlus 저장소 도메인(또는 그 아래)인가. 포트 · 스킴 검사는 호출부 몫. 접미사는 점까지 포함해서 본다. */
export function isBytePlusMediaHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase()
  if (host === BYTEPLUS_MEDIA_DOMAIN || host.endsWith(`.${BYTEPLUS_MEDIA_DOMAIN}`)) return true
  const extra = process.env.BYTEPLUS_MEDIA_ALLOWED_HOSTS?.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean) ?? []
  return extra.includes(host)
}

/** BytePlus 가 끝났다고 알릴 주소 — 받으면 BytePlus 에 다시 물어 확인한다(알림 내용은 믿지 않는다). */
export function bytePlusCallbackUrl(jobId: string): string | undefined {
  const base = resolveWebhookBaseUrl()
  if (!base) return undefined
  return `${base}/api/byteplus/webhook?jobId=${encodeURIComponent(jobId)}`
}
