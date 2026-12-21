// BytePlus 로 보낸 영상은 BytePlus 에 진행 상황을 묻고, 다 만들어지면 fal 영상과 똑같이 저장한다
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  finalizeGenerationJob: vi.fn(),
  falVideoFetch: vi.fn(),
  fetchBytePlusVideo: vi.fn(),
  fallback: vi.fn(),
}))

vi.mock('@/lib/supabase/admin', () => ({ supabaseAdmin: { from: vi.fn(), rpc: vi.fn() } }))
vi.mock('@/lib/fal/finalize', () => ({
  finalizeGenerationJob: mocks.finalizeGenerationJob,
  DirectorVideoCompletionPersistenceError: class extends Error {},
}))
vi.mock('@/lib/writer/llm/fal', () => ({ falImageFetch: vi.fn(), falVideoFetch: mocks.falVideoFetch }))
vi.mock('@/lib/byteplus/video', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/byteplus/video')>()),
  fetchBytePlusVideo: mocks.fetchBytePlusVideo,
}))
vi.mock('@/lib/director/video-fallback', () => ({ failDirectorVideoAttemptOrFallback: mocks.fallback }))
vi.mock('@/lib/director-video-takes', () => ({ markDirectorVideoAttemptFailed: vi.fn() }))

import { reconcileJobFromFal } from '@/lib/fal/reconcile'
import type { GenerationJob } from '@/lib/generation-jobs'

const JOB = {
  id: 'job-1',
  project_id: 'project-1',
  request_id: 'byteplus:cgt-1',
  model: 'bytedance/seedance-2.0/reference-to-video',
  kind: 'shot_video',
  status: 'queued',
  target: { workspaceId: 'ws-1', writerShotId: 'sh_01_01', videoClipId: 'clip-1' },
  video_clip_id: 'clip-1',
  provider: 'fal',
  result_url: null,
  error: null,
  fal_key_id: 'prod-2000',
} as unknown as GenerationJob

beforeEach(() => {
  vi.resetAllMocks()
})

describe('혼자 정한 것', () => {
  // 왜: 정상 경로 고정. BytePlus 로 보낸 작업을 fal 에 물으면 "그런 요청 없음"으로 실패 처리된다 — 반드시 BytePlus 에 묻는다.
  it('BytePlus 로 보낸 영상은 fal 이 아니라 BytePlus 에 진행 상황을 묻고 다 만들어지면 저장한다', async () => {
    mocks.fetchBytePlusVideo.mockResolvedValue({ status: 'COMPLETED', url: 'https://x.bytepluses.com/v.mp4', raw: { id: 'cgt-1' } })
    mocks.finalizeGenerationJob.mockResolvedValue('https://storage.test/v.mp4')

    const result = await reconcileJobFromFal(JOB)

    expect(mocks.falVideoFetch).not.toHaveBeenCalled()
    expect(mocks.fetchBytePlusVideo).toHaveBeenCalledWith('byteplus:cgt-1')
    expect(mocks.finalizeGenerationJob).toHaveBeenCalledWith(JOB, { media: 'video', url: 'https://x.bytepluses.com/v.mp4', payload: { id: 'cgt-1' } })
    expect(result).toMatchObject({ status: 'completed', result_url: 'https://storage.test/v.mp4' })
  })

  // 왜: BytePlus 가 실패를 알리면 실패로 끝내지 않고 다음 생성처(fal 같은 모델 → 미니맥스 → 해피홀스)로 넘긴다.
  it('BytePlus 가 실패를 알리면 다음 생성처로 넘긴다', async () => {
    mocks.fetchBytePlusVideo.mockResolvedValue({ status: 'FAILED', error: '[byteplus] failed: InternalServiceError' })
    mocks.fallback.mockResolvedValue({ ...JOB, request_id: 'fal-request-1' })

    await reconcileJobFromFal(JOB)

    expect(mocks.fallback).toHaveBeenCalledTimes(1)
    expect(mocks.finalizeGenerationJob).not.toHaveBeenCalled()
  })
})
