// BytePlus 가 작업 상태를 알려 오면 알림 내용을 믿지 않고 BytePlus 에 다시 물어 확인한다
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getJob: vi.fn(), reconcile: vi.fn(), continueBatch: vi.fn() }))

vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: () => { throw new Error('no request scope') },
}))
vi.mock('@/lib/generation-jobs', () => ({ getGenerationJobById: mocks.getJob }))
vi.mock('@/lib/fal/reconcile', () => ({ reconcileJobFromFal: mocks.reconcile }))
vi.mock('@/lib/director/batch-continue', () => ({ continueVideoBatch: mocks.continueBatch }))

import { POST } from '@/app/api/byteplus/webhook/route'

const JOB_ID = '11111111-2222-4333-8444-555555555555'
const JOB = { id: JOB_ID, project_id: 'project-1', status: 'queued', request_id: 'byteplus:cgt-1', batch_id: null }

function call(jobId = JOB_ID) {
  return POST(new Request(`https://app.test/api/byteplus/webhook?jobId=${jobId}`, { method: 'POST', body: '{"status":"succeeded"}' }))
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.reconcile.mockResolvedValue({ ...JOB, status: 'completed' })
})

describe('혼자 정한 것', () => {
  // 왜: 정상 경로 고정. 화면을 닫아도 BytePlus 가 끝났다고 알리면 영상이 저장된다. 알림엔 서명이 없어 내용 대신 BytePlus 에 직접 묻는다.
  it('BytePlus 알림이 오면 그 작업을 BytePlus 에 다시 물어 확인한다', async () => {
    mocks.getJob.mockResolvedValue(JOB)

    const response = await call()

    expect(response.status).toBe(200)
    expect(mocks.reconcile).toHaveBeenCalledWith(JOB)
  })

  // 왜: 누가 이 주소를 아무렇게나 불러도 fal 작업이나 끝난 작업에는 아무 일도 일어나지 않아야 한다.
  it('BytePlus 로 보낸 진행 중 작업이 아니면 알림을 받아도 아무것도 하지 않는다', async () => {
    mocks.getJob.mockResolvedValueOnce({ ...JOB, request_id: 'fal-request-1' })
    mocks.getJob.mockResolvedValueOnce({ ...JOB, status: 'completed' })

    await call()
    await call()
    await call('not-a-job-id')

    expect(mocks.reconcile).not.toHaveBeenCalled()
  })

  // 왜: 영상 일괄 생성 중이면 하나가 저장된 뒤 같은 묶음의 다음 영상을 낸다(fal 알림과 같은 동작).
  it('일괄 생성 중인 영상이 BytePlus 알림으로 저장되면 같은 묶음의 다음 영상을 낸다', async () => {
    mocks.getJob.mockResolvedValue({ ...JOB, batch_id: 'batch-1' })

    await call()

    expect(mocks.continueBatch).toHaveBeenCalledWith({ batchId: 'batch-1', projectId: 'project-1' })
  })
})
