// Storyboard 이어 그리기가 서버의 반복 실패 건너뜀을 그 프로젝트의 멈춘 샷으로 기억하고, 다시 보내지거나 그림이 생기면 잊는지 검사한다(검토 rev-w-lock 중간 1 · 리드 2026-12-02)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({
  refresh: vi.fn(),
  quota: vi.fn((_status: number, _body: unknown) => true),
  poll: vi.fn(async (_jobId: string) => 'https://x/rough.png'),
  invalidate: vi.fn(async (_projectId: string) => {}),
  load: vi.fn(async () => {}),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
}))
vi.mock('@/lib/generation-queue', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), refreshGenerationQueue: calls.refresh }))
vi.mock('@/lib/generation-jobs-client', () => ({ pollGenerationJob: calls.poll }))
vi.mock('@/lib/generation-quota-toast', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), notifyIfQuotaExceeded: calls.quota }))
vi.mock('@/lib/shots-cache', () => ({ invalidateShots: calls.invalidate }))
vi.mock('@/stores/writer-store', () => ({ useWriterStore: { getState: () => ({ loadProject: calls.load }) } }))
vi.mock('sonner', () => ({ toast: { info: calls.toastInfo, error: calls.toastError } }))

import { fillMissingRoughs } from '@/lib/storyboard/rough-fill'
import { roughFillGaveUpOf, useRoughFillStore } from '@/lib/storyboard/rough-fill-store'

// 이 시험을 위해 지은 서버 답 — 보낸 샷과 건너뛴 샷(까닭).
const reply = (submitted: string[], skipped: Array<[string, string]>) => ({
  status: 200,
  body: { ok: true, data: { submitted: submitted.map((shotId) => ({ shotId, jobId: 'job-1' })), skipped: skipped.map(([shotId, reason]) => ({ shotId, reason })), remaining: 0 } },
})
let replies: Array<{ status: number; body: unknown }>

beforeEach(() => {
  for (const fn of Object.values(calls)) fn.mockClear()
  useRoughFillStore.setState({ projectId: null, pending: {}, gaveUp: {}, running: false })
  replies = []
  vi.stubGlobal('fetch', vi.fn(async () => {
    const next = replies.shift() ?? reply([], [])
    return new Response(JSON.stringify(next.body), { status: next.status })
  }))
})
afterEach(() => vi.unstubAllGlobals())

const fill = (projectId: string) => fillMissingRoughs(projectId, { locale: 'ko', isAborted: () => false })
const stopped = (projectId: string) => Object.keys(roughFillGaveUpOf(useRoughFillStore.getState(), projectId)).sort()

describe('반복 실패로 멈춘 샷 기억', () => {
  // 왜(검토 rev-w-lock 중간 1): 서버가 반복 실패로 건너뛴 샷은 이 화면에서 끝내 그려지지 않는다 — 화면이 그 사실을 알아야
  //   카드 · 팝업 · [시작] · 채팅이 "저절로 그려요" · "그리는 중"이라 하지 않고 다시 그리는 곳을 알린다. 다른 까닭(이야기 없음 · 이미 있음)은 멈춤이 아니다.
  it('이어 그리기가 받은 답에서 반복 실패로 건너뛴 샷은 그 프로젝트의 멈춘 샷으로 남긴다', async () => {
    replies = [reply(['a'], [['g', 'gave_up'], ['e', 'no_info'], ['x', 'exists']])]
    expect(await fill('p1')).toBe('done')
    expect(stopped('p1')).toEqual(['g'])
    expect(stopped('p2')).toEqual([])
  })

  // 왜(혼자 정한 것): Writer 콘티에서 그 샷을 다시 그리는 동안(그리는 중)이나 그 뒤 또 실패한 때에도 표시가 맞고,
  //   지웠다 같은 번호로 다시 더한 새 샷이 옛 표시를 물려받지 않게 — 뒤 답이 보냈거나 이미 그림이 있다고 하면 지우고, 그리는 중이라는 답에는 그대로 둔다.
  it('멈춘 샷이 뒤 답에서 다시 보내지거나 그림이 이미 있다고 나오면 멈춘 샷에서 빼고, 그리는 중이라는 답에는 그대로 둔다', async () => {
    replies = [reply([], [['g', 'gave_up'], ['h', 'gave_up'], ['i', 'gave_up']])]
    await fill('p1')
    replies = [reply(['g'], [['h', 'exists'], ['i', 'in_flight']])]
    await fill('p1')
    expect(stopped('p1')).toEqual(['i'])
  })

  // 왜(혼자 정한 것): 멈춘 샷 표시가 다른 프로젝트 보드로 새지 않게 — 앞 프로젝트로 돌아오면 그 화면의 다음 이어 그리기 답이 다시 알려 준다.
  it('다른 프로젝트의 이어 그리기가 시작되면 앞 프로젝트의 멈춘 샷 표시는 버린다', async () => {
    replies = [reply([], [['g', 'gave_up']])]
    await fill('p1')
    expect(stopped('p1')).toEqual(['g'])
    await fill('p2')
    expect(stopped('p1')).toEqual([])
    expect(stopped('p2')).toEqual([])
  })
})
