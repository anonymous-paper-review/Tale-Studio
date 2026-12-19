// BytePlus 에서 만들다 실패한 Seedance 영상은 먼저 fal 의 같은 모델로 다시 만들고, 그다음은 지금처럼 미니맥스 → 해피홀스로 넘긴다
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
  falKeyById: vi.fn(),
  markFailed: vi.fn(),
  attach: vi.fn(),
  getJob: vi.fn(),
  release: vi.fn(),
  hold: vi.fn(),
  claimResult: vi.fn(),
  claims: [] as Array<{ patch: Record<string, unknown>; filters: Array<[string, unknown]> }>,
}))

vi.mock('@/lib/fal/keys', () => ({
  falKeyById: mocks.falKeyById,
  FalUnknownKeyError: class FalUnknownKeyError extends Error {
    constructor(id: string | null) {
      super(`unknown fal key id: ${id ?? '(missing)'}`)
      this.name = 'FalUnknownKeyError'
    }
  },
}))
vi.mock('@/lib/director-video-takes', () => ({
  markDirectorVideoAttemptFailed: mocks.markFailed,
  attachProviderRequestToReservedVideoJob: mocks.attach,
}))
vi.mock('@/lib/generation-jobs', () => ({ getGenerationJobById: mocks.getJob }))
vi.mock('@/lib/billing/take-hold', () => ({ releaseTakesForJob: mocks.release, holdTakesForVideoJob: mocks.hold }))
vi.mock('@/lib/fal/webhook-url', () => ({ resolveWebhookUrl: () => 'https://app.test/api/fal/webhook' }))
vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table !== 'generation_jobs') throw new Error(`unexpected table ${table}`)
      const claim = { patch: {} as Record<string, unknown>, filters: [] as Array<[string, unknown]> }
      const chain = {
        update(patch: Record<string, unknown>) {
          claim.patch = patch
          return chain
        },
        eq(column: string, value: unknown) {
          claim.filters.push([column, value])
          return chain
        },
        select() {
          mocks.claims.push(claim)
          return Promise.resolve(mocks.claimResult())
        },
      }
      return chain
    },
  },
}))

import { failDirectorVideoAttemptOrFallback } from '@/lib/director/video-fallback'
import { MODERATION_FIXTURE } from '../fixtures/_moderation.ts'

const START = 'https://media.test/shots/sh_01_01_storyboard_start.png'
const END = 'https://media.test/shots/sh_01_01_storyboard_end.png'
const LIKENESS = 'status=422 | Unprocessable Entity | body={"detail":[{"msg":"The images or videos provided may contain likenesses of real people","type":"content_policy_violation"}]}'

function seedanceJob(snapshotPatch: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    project_id: 'project-1',
    request_id: 'byteplus:cgt-1',
    model: 'bytedance/seedance-2.0/reference-to-video',
    provider: 'fal',
    kind: 'shot_video',
    status: 'queued',
    video_clip_id: 'clip-1',
    target: { workspaceId: 'workspace-1', writerShotId: 'sh_01_01', videoClipId: 'clip-1' },
    fal_key_id: 'prod-2000',
    idempotency_key: 'idem-1',
    result_url: null,
    error: null,
    input_snapshot: {
      requestedModel: 'seedance',
      resolved_model_key: 'seedance',
      full_prompt: 'Motion contract: Camera: LOCKED tripod shot.',
      duration_seconds: 6,
      aspect_ratio: '16:9',
      generation_method: 'I2V',
      reference_image_url: START,
      reference_image_urls: [START, END],
      reference_image_roles: ['start', 'end'],
      fal_request: { model: 'bytedance/seedance-2.0/reference-to-video', input: { prompt: 'x' } },
      moderation: MODERATION_FIXTURE,
      ...snapshotPatch,
    },
  } as never
}

function submittedEndpoints(): string[] {
  return mocks.submit.mock.calls.map(([endpoint]) => endpoint as string)
}

function submittedInput(call = 0): Record<string, unknown> {
  return (mocks.submit.mock.calls[call][1] as { input: Record<string, unknown> }).input
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.claims.length = 0
  mocks.falKeyById.mockImplementation((id: string) => ({ id, client: { queue: { submit: mocks.submit } } }))
  mocks.submit.mockResolvedValue({ request_id: 'fallback-request-1' })
  mocks.claimResult.mockReturnValue({ data: [{ id: 'job-1' }], error: null })
  mocks.attach.mockResolvedValue(undefined)
  mocks.markFailed.mockResolvedValue(undefined)
})

describe('같이 정한 것', () => {
  // 왜: BytePlus 가 바쁘거나 만료 · 일시 오류로 실패하면 fal 의 같은 모델은 대개 만들어 낸다. 사용자가 고른 모델 그대로 받게 한다.
  it('BytePlus 에서 만들다 실패하면 같은 테이크를 fal 의 같은 모델로 다시 만든다', async () => {
    const result = await failDirectorVideoAttemptOrFallback(seedanceJob(), '[byteplus] failed: InternalServiceError')

    expect(submittedEndpoints()).toEqual(['bytedance/seedance-2.0/reference-to-video'])
    expect(submittedInput()).toEqual({ prompt: 'x' })
    expect(mocks.attach).toHaveBeenCalledWith('project-1', 'job-1', 'fallback-request-1', {
      provider: 'fal',
      model: 'bytedance/seedance-2.0/reference-to-video',
      falKeyId: 'prod-2000',
    })
    expect(mocks.markFailed).not.toHaveBeenCalled()
    expect(result).toMatchObject({ status: 'queued', request_id: 'fallback-request-1' })
  })
})

describe('혼자 정한 것', () => {
  // 왜: fal 의 같은 모델까지 실패했으면 그다음은 이미 정한 순서(미니맥스 → 해피홀스)를 그대로 따른다.
  it('fal 의 같은 모델로 다시 만든 것도 실패하면 미니맥스로 넘긴다', async () => {
    const job = seedanceJob({
      video_fallback: { steps: [{ model: 'fal-same-model', endpoint: 'bytedance/seedance-2.0/reference-to-video', reason: '[byteplus] failed', started_at: '2026-12-19T10:00:00.000Z' }] },
    })
    ;(job as { request_id: string }).request_id = 'fal-request-2'

    await failDirectorVideoAttemptOrFallback(job, LIKENESS)

    expect(submittedEndpoints()).toEqual(['minimax/h3-max/image-to-video'])
  })

  // 왜: fal 로 다시 만들기를 한 번 했으면 같은 실패를 되풀이하지 않는다.
  it('fal 의 같은 모델로 다시 만들기는 한 테이크에 한 번만 한다', async () => {
    const job = seedanceJob({
      video_fallback: { steps: [{ model: 'fal-same-model', endpoint: 'bytedance/seedance-2.0/reference-to-video', reason: '[byteplus] failed', started_at: '2026-12-19T10:00:00.000Z' }] },
    })

    await failDirectorVideoAttemptOrFallback(job, 'again')

    expect(submittedEndpoints()).toEqual(['minimax/h3-max/image-to-video'])
  })
})
