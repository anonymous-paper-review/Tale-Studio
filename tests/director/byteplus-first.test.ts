// Seedance 영상은 BytePlus 직접 계약 키로 먼저 만들고, BytePlus 가 못 받거나 실패하면 fal 로 넘긴다 (오너 2026-12-19)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  falSubmit: vi.fn(),
  falKeyById: vi.fn(),
  fetch: vi.fn(),
}))

vi.mock('@/lib/fal/keys', () => ({
  falKeyById: mocks.falKeyById,
  FalUnknownKeyError: class FalUnknownKeyError extends Error {},
}))

import { buildFalReferenceToVideoRequest, submitVideoPreferringBytePlus } from '@/lib/director/fal-video-request'
import {
  BYTEPLUS_REQUEST_PREFIX,
  buildBytePlusVideoRequest,
  fetchBytePlusVideo,
  isBytePlusMediaHost,
} from '@/lib/byteplus/video'
import { MODERATION_FIXTURE } from '../fixtures/_moderation.ts'

const START = 'https://media.test/start.png'
const END = 'https://media.test/end.png'
const CALLBACK = 'https://app.test/api/byteplus/webhook?jobId=job-1'

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function seedanceRequest() {
  return buildFalReferenceToVideoRequest('seedance', 'A quiet harbor at dawn', [START, END], 6, '16:9', '720p')
}

function bytePlusBody(call = 0): Record<string, unknown> {
  const init = mocks.fetch.mock.calls[call][1] as RequestInit
  return JSON.parse(String(init.body)) as Record<string, unknown>
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', mocks.fetch)
  vi.stubEnv('WEBHOOK_BASE_URL', 'https://app.test')
  mocks.falKeyById.mockImplementation((id: string) => ({ id, client: { queue: { submit: mocks.falSubmit } } }))
  mocks.falSubmit.mockResolvedValue({ request_id: 'fal-request-1' })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('같이 정한 것', () => {
  // 왜: 정상 경로 고정. 직접 계약 단가가 fal 의 절반이라 키가 들어오면 Seedance 영상은 BytePlus 가 먼저 받는다.
  it('BytePlus 키가 있으면 Seedance 영상은 BytePlus 로 먼저 보낸다', async () => {
    vi.stubEnv('BYTEPLUS_ARK_API_KEY', 'test-byteplus-key')
    mocks.fetch.mockResolvedValue(jsonResponse(200, { id: 'cgt-1' }))

    const result = await submitVideoPreferringBytePlus(seedanceRequest(), 'https://app.test/api/fal/webhook', 'prod-2000', MODERATION_FIXTURE, 'job-1')

    expect(mocks.falSubmit).not.toHaveBeenCalled()
    expect(String(mocks.fetch.mock.calls[0][0])).toBe('https://ark.ap-southeast.bytepluses.com/api/v3/contents/generations/tasks')
    expect((mocks.fetch.mock.calls[0][1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer test-byteplus-key' })
    expect(bytePlusBody().callback_url).toBe(CALLBACK)
    expect(result).toEqual({
      taskId: `${BYTEPLUS_REQUEST_PREFIX}cgt-1`,
      provider: 'fal',
      model: 'bytedance/seedance-2.0/reference-to-video',
      falKeyId: 'prod-2000',
    })
  })

  // 왜: 개인 계정은 동시 3개라 바쁜 시간엔 BytePlus 가 접수를 거절한다(429). 사람 얼굴 참고 그림도 접수에서 거절된다(400).
  //   그때 사용자가 실패를 보지 않게 같은 요청을 바로 fal 로 보낸다.
  it('BytePlus 가 접수를 거절하면 같은 요청을 바로 fal 로 보낸다', async () => {
    vi.stubEnv('BYTEPLUS_ARK_API_KEY', 'test-byteplus-key')
    mocks.fetch.mockResolvedValue(jsonResponse(429, { error: { code: 'ServerOverloaded', message: 'busy' } }))
    const request = seedanceRequest()

    const result = await submitVideoPreferringBytePlus(request, 'https://app.test/api/fal/webhook', 'prod-2000', MODERATION_FIXTURE, 'job-1')

    expect(mocks.falSubmit).toHaveBeenCalledWith(request.model, { input: request.input, webhookUrl: 'https://app.test/api/fal/webhook' })
    expect(result.taskId).toBe('fal-request-1')
  })

  // 왜: BytePlus 쪽 망 오류로 답을 못 받아도 사용자는 영상을 받아야 한다.
  it('BytePlus 에 닿지 못하면 같은 요청을 바로 fal 로 보낸다', async () => {
    vi.stubEnv('BYTEPLUS_ARK_API_KEY', 'test-byteplus-key')
    mocks.fetch.mockRejectedValue(new TypeError('fetch failed'))

    const result = await submitVideoPreferringBytePlus(seedanceRequest(), undefined, 'prod-2000', MODERATION_FIXTURE, 'job-1')

    expect(mocks.falSubmit).toHaveBeenCalledTimes(1)
    expect(result.taskId).toBe('fal-request-1')
  })
})

describe('혼자 정한 것', () => {
  // 왜: 키를 넣기 전(또는 키를 빼서 끄고 싶을 때)은 지금과 똑같이 동작해야 한다.
  it('BytePlus 키가 없으면 지금처럼 fal 로만 보낸다', async () => {
    const result = await submitVideoPreferringBytePlus(seedanceRequest(), undefined, 'prod-2000', MODERATION_FIXTURE, 'job-1')

    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(result.taskId).toBe('fal-request-1')
  })

  // 왜: 직접 계약은 Seedance(ByteDance 모델)만이다. 다른 회사 모델은 BytePlus 에 없다.
  it('Seedance 가 아닌 모델은 BytePlus 키가 있어도 fal 로 보낸다', async () => {
    vi.stubEnv('BYTEPLUS_ARK_API_KEY', 'test-byteplus-key')
    const request = buildFalReferenceToVideoRequest('happy-horse', 'x', [START], 5, '16:9', '720p')

    await submitVideoPreferringBytePlus(request, undefined, 'prod-2000', MODERATION_FIXTURE, 'job-1')

    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(mocks.falSubmit).toHaveBeenCalledTimes(1)
  })

  // 왜: 정상 경로 고정. fal 에 보내던 것과 같은 영상이 나와야 한다 — 지시문 · 참고 그림 · 길이 · 해상도 · 화면 비율 · 소리를 BytePlus 칸 이름으로 옮긴다.
  it('BytePlus 요청에는 fal 요청과 같은 지시문 · 참고 그림 · 길이 · 해상도 · 화면 비율 · 소리를 담고 워터마크는 넣지 않는다', () => {
    const body = buildBytePlusVideoRequest(seedanceRequest(), 'dreamina-seedance-2-0-260128', CALLBACK)

    expect(body).toEqual({
      model: 'dreamina-seedance-2-0-260128',
      content: [
        { type: 'text', text: 'A quiet harbor at dawn' },
        { type: 'image_url', image_url: { url: START }, role: 'reference_image' },
        { type: 'image_url', image_url: { url: END }, role: 'reference_image' },
      ],
      duration: 6,
      resolution: '720p',
      ratio: '16:9',
      generate_audio: true,
      watermark: false,
      callback_url: CALLBACK,
    })
  })

  // 왜: Seedance 2.5 도 BytePlus 에 있다. 모델 이름이 바뀌면 코드 대신 Vercel 값으로 고칠 수 있게 한다.
  it('Seedance 2.5 는 BytePlus 의 Seedance 2.5 모델로 보낸다', async () => {
    vi.stubEnv('BYTEPLUS_ARK_API_KEY', 'test-byteplus-key')
    mocks.fetch.mockResolvedValue(jsonResponse(200, { id: 'cgt-25' }))
    const request = buildFalReferenceToVideoRequest('seedance-2.5', 'x', [START], 5, '16:9', '720p')

    await submitVideoPreferringBytePlus(request, undefined, 'prod-2000', MODERATION_FIXTURE, 'job-1')

    expect(bytePlusBody().model).toBe('dreamina-seedance-2-5-260628')
  })

  // 왜: 만든 영상 주소는 우리 서버가 내려받는다. BytePlus 저장소 밖 주소는 받지 않는다(엉뚱한 곳을 대신 열지 않게).
  it('BytePlus 영상 주소는 BytePlus 저장소 도메인일 때만 받는다', () => {
    expect(isBytePlusMediaHost('ark-content-generation-ap-southeast-1.tos-ap-southeast-1.bytepluses.com')).toBe(true)
    expect(isBytePlusMediaHost('evilbytepluses.com')).toBe(false)
    expect(isBytePlusMediaHost('example.com')).toBe(false)
  })
})

describe('BytePlus 진행 상황 읽기', () => {
  // 왜: 정상 경로 고정. 다 만들어지면 그 영상 주소로 저장을 시작한다.
  it('BytePlus 가 다 만들었다고 하면 완성으로 보고 영상 주소를 넘긴다', async () => {
    vi.stubEnv('BYTEPLUS_ARK_API_KEY', 'test-byteplus-key')
    mocks.fetch.mockResolvedValue(jsonResponse(200, { id: 'cgt-1', status: 'succeeded', content: { video_url: 'https://x.bytepluses.com/v.mp4' } }))

    const result = await fetchBytePlusVideo('byteplus:cgt-1')

    expect(String(mocks.fetch.mock.calls[0][0])).toBe('https://ark.ap-southeast.bytepluses.com/api/v3/contents/generations/tasks/cgt-1')
    expect(result).toMatchObject({ status: 'COMPLETED', url: 'https://x.bytepluses.com/v.mp4' })
  })

  // 왜: BytePlus 가 만들다 거절(사람 얼굴 등) · 만료하면 실패로 보고 다음 생성처로 넘긴다. 실패 사유는 기록에 남긴다.
  it('BytePlus 가 실패나 만료를 알리면 실패로 보고 사유를 남긴다', async () => {
    vi.stubEnv('BYTEPLUS_ARK_API_KEY', 'test-byteplus-key')
    mocks.fetch.mockResolvedValueOnce(jsonResponse(200, { id: 'cgt-1', status: 'failed', error: { code: 'OutputVideoSensitiveContentDetected', message: 'blocked' } }))
    mocks.fetch.mockResolvedValueOnce(jsonResponse(200, { id: 'cgt-2', status: 'expired' }))

    const failed = await fetchBytePlusVideo('byteplus:cgt-1')
    const expired = await fetchBytePlusVideo('byteplus:cgt-2')

    expect(failed).toMatchObject({ status: 'FAILED' })
    expect((failed as { error: string }).error).toContain('OutputVideoSensitiveContentDetected')
    expect(expired).toMatchObject({ status: 'FAILED' })
  })

  // 왜: 아직 만드는 중이면 기다린다 — 다음 확인 때 다시 본다.
  it('BytePlus 가 아직 만드는 중이면 기다린다', async () => {
    vi.stubEnv('BYTEPLUS_ARK_API_KEY', 'test-byteplus-key')
    mocks.fetch.mockResolvedValueOnce(jsonResponse(200, { id: 'cgt-1', status: 'queued' }))
    mocks.fetch.mockResolvedValueOnce(jsonResponse(200, { id: 'cgt-1', status: 'running' }))

    expect(await fetchBytePlusVideo('byteplus:cgt-1')).toEqual({ status: 'IN_QUEUE' })
    expect(await fetchBytePlusVideo('byteplus:cgt-1')).toEqual({ status: 'IN_PROGRESS' })
  })
})
