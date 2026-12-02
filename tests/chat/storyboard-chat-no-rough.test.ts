// Storyboard 채팅의 실사 그림 요청이 콘티 그림 없는 샷을 그리러 Writer 로 보내지 않고 그리는 중 · 이야기 없음을 사실대로 알리는지 검사한다(w-live 찾은 것 1 · 리드 2026-12-02)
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
  useRoughFillStore.setState({ projectId: null, pending: {}, running: false })
})

const run = (updates: Array<{ type: 'generateImage'; id?: string; change?: string }>) =>
  runStoryboardImageUpdates('p1', updates, { locale: 'ko', notify: calls.notify, traceId: 't-1' })

describe('콘티 그림이 없는 샷의 실사 그림 요청', () => {
  // 왜(리드 2026-12-02 — 채팅 말도 카드와 같은 사실로): 이야기가 빈 샷은 콘티 그림을 그리지 못한다 — "그려지면 다시 부탁하라"가 거짓이다.
  it('채팅이 이야기가 빈 샷을 그리라고 하면 맡기지 않고 그 샷은 이야기가 없어 콘티 그림을 그릴 수 없다고 알린다', async () => {
    state.writer.shots = [...state.writer.shots, { shotId: 'sh_01_04', sceneId: 's1', actionDescription: '', roughStoryboard: null }]
    await run([{ type: 'generateImage', id: 'sh_01_04' }])
    expect(calls.redraw).not.toHaveBeenCalled()
    expect(calls.notify).toHaveBeenCalledWith('⚠ 샷 4은(는) 이야기가 없어 콘티 그림을 그릴 수 없어요.')
  })

  // 왜(w-live 찾은 것 1): 이어 그리기가 서버에 고르게 보낸 동안은 작업이 아직 큐에 없다 — 그 샷은 콘티 그림을 그리는 중이라고 알린다.
  it('채팅이 실사를 부탁할 때 이어 그리기가 도는 중이면 콘티 그림 없는 샷은 그리는 중이라고 알린다', async () => {
    useRoughFillStore.setState({ projectId: 'p1', pending: {}, running: true })
    await run([{ type: 'generateImage', id: 'sh_01_03' }])
    expect(calls.redraw).not.toHaveBeenCalled()
    expect(calls.notify).toHaveBeenCalledWith('⚠ 샷 3은(는) 콘티 그림을 그리는 중이에요. 다 그린 뒤 다시 부탁해 주세요.')
  })

  // 왜: 샷 없이 실사를 만들라고 해도 [시작]과 같은 알림 — 이야기가 빈 샷은 그릴 수 없어 뺀다고 따로 알린다.
  it('채팅이 샷 없이 실사를 만들라고 하면 이야기가 빈 샷은 그릴 수 없어 뺀다고 알린다', async () => {
    state.writer.shots = [...state.writer.shots, { shotId: 'sh_01_04', sceneId: 's1', actionDescription: '  ', roughStoryboard: null }]
    await run([{ type: 'generateImage' }])
    expect(calls.notify).toHaveBeenCalledWith('⚠ 이야기가 없는 샷 4은(는) 그릴 수 없어 빼고 만들어요.')
  })
})
