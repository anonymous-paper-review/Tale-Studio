// Storyboard 채팅의 실사 그림 요청이 반복 실패로 멈춘 샷을 그리는 중이라 하지 않고 멈춘 까닭과 Writer 콘티 카드의 [패널 생성]을 알리는지 검사한다(검토 rev-w-lock 중간 1 · 리드 2026-12-02)
import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({
  redraw: vi.fn(),
  start: vi.fn(async () => {}),
  notify: vi.fn(),
  mark: vi.fn(),
  clear: vi.fn(),
}))
vi.mock('@/features/writer/board-ui-store', () => ({ useBoardUiStore: { getState: () => ({ markCardDrawing: calls.mark, clearCardDrawing: calls.clear }) } }))
vi.mock('@/lib/storyboard/redraw-image', () => ({ redrawStoryboardImage: calls.redraw }))
vi.mock('@/lib/storyboard/start-real', () => ({ startStoryboardReal: calls.start }))

const state = vi.hoisted(() => ({
  writer: { sceneManifest: { scenes: [{ sceneId: 's1' }] }, shots: [] as Array<Record<string, unknown>> },
  images: { projectId: 'p1', images: {} as Record<string, unknown> },
  jobs: [] as unknown[],
  director: { realBatchBusy: false, realBatchCancelled: false, realBatchShotIds: null },
}))
vi.mock('@/stores/writer-store', () => ({ useWriterStore: { getState: () => state.writer } }))
vi.mock('@/lib/storyboard/real-images-store', () => ({ useStoryboardRealImages: { getState: () => state.images } }))
vi.mock('@/stores/director-store', () => ({ useDirectorCanvasStore: { getState: () => state.director } }))
vi.mock('@/lib/generation-queue', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), activeJobsSnapshot: () => state.jobs }))

import { runStoryboardImageUpdates } from '@/lib/storyboard/chat-images'
import { useRoughFillStore } from '@/lib/storyboard/rough-fill-store'

const conti = { url: 'https://x/r.png', status: 'completed', errorMessage: null, generatedAt: 1, frames: { start: 'a', direction: 'b', end: 'c' } }
const real = { url: 'https://x/real.png', status: 'completed', generatedAt: 2, frames: { start: 'r1', direction: 'r2', end: 'r3' } }

beforeEach(() => {
  for (const fn of Object.values(calls)) fn.mockReset()
  calls.start.mockResolvedValue(undefined)
  calls.redraw.mockResolvedValue({ ok: true, jobId: 'job-1', done: Promise.resolve('drawn') })
  state.writer.shots = [
    { shotId: 'sh_01_01', sceneId: 's1', prompt: 'Mina at the bus stop', actionDescription: '미나', roughStoryboard: conti },
    { shotId: 'sh_01_02', sceneId: 's1', actionDescription: '버스', roughStoryboard: conti },
    { shotId: 'sh_01_03', sceneId: 's1', actionDescription: '빈 샷', roughStoryboard: null },
  ]
  state.images = { projectId: 'p1', images: { sh_01_01: real } }
  state.jobs = []
  useRoughFillStore.setState({ projectId: null, pending: {}, gaveUp: {}, running: false })
})

const run = (updates: Array<{ type: 'generateImage'; id?: string; change?: string }>) =>
  runStoryboardImageUpdates('p1', updates, { locale: 'ko', notify: calls.notify, traceId: 't-1' })

describe('반복 실패로 멈춘 샷의 실사 그림 요청', () => {
  // 왜(검토 rev-w-lock 중간 1): 서버는 멈춘 샷을 건너뛴다 — 이어 그리기가 돌아도 그리는 중이 아니고 "그려지면 다시 부탁하라"도 거짓이다.
  //   카드와 같은 사실(멈춘 까닭 · 다시 그리는 곳 Writer 콘티의 그 카드)을 그 샷 이름으로 알린다.
  it('채팅이 반복 실패로 멈춘 샷을 그리라고 하면 맡기지 않고 멈춘 까닭과 Writer 콘티 카드의 [패널 생성]을 알린다', async () => {
    useRoughFillStore.setState({ projectId: 'p1', pending: {}, gaveUp: { sh_01_03: true }, running: true })
    await run([{ type: 'generateImage', id: 'sh_01_03' }])
    expect(calls.redraw).not.toHaveBeenCalled()
    expect(calls.notify).toHaveBeenCalledTimes(1)
    expect(calls.notify).toHaveBeenCalledWith('⚠ 샷 3은(는) 콘티 그림이 여러 번 실패해 멈췄어요. Writer 콘티에서 그 카드의 [패널 생성]을 눌러 주세요.')
  })

  // 왜: 샷 없이 실사를 만들라고 해도 [시작]과 같은 알림 — 멈춘 샷은 콘티 그림 없음(그려지면 다시)과 따로 알린다.
  it('채팅이 샷 없이 실사를 만들라고 하면 반복 실패로 멈춘 샷은 따로 알린다', async () => {
    useRoughFillStore.setState({ projectId: 'p1', pending: {}, gaveUp: { sh_01_03: true }, running: false })
    await run([{ type: 'generateImage' }])
    expect(calls.notify).toHaveBeenCalledWith('⚠ 콘티 그림이 여러 번 실패해 멈춘 샷 3은(는) 빼고 만들어요. Writer 콘티에서 그 카드의 [패널 생성]을 눌러 주세요.')
    expect(calls.notify).not.toHaveBeenCalledWith(expect.stringContaining('콘티 그림이 아직 없는'))
    expect(calls.start).toHaveBeenCalledWith('p1', ['sh_01_02'])
  })
})
