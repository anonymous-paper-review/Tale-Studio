// Storyboard 보드가 이어 그리기 저장소의 반복 실패로 멈춘 샷을 카드 · 그리는 중 판정에 넘기는지 — 멈춘 샷 카드가 그리는 중으로 덮이지 않고 멈춘 까닭을 보이는지 검사한다(검토 rev-w-lock 재검토 낮음 1)
import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const conti = (id: string) => ({ url: `https://x/${id}-rough.png`, status: 'completed', errorMessage: null, generatedAt: 1, frames: { start: `https://x/${id}-rough.png`, direction: 'd', end: 'e' } })
const real = (id: string) => ({ url: `https://x/${id}-real.png`, status: 'completed', generatedAt: 2, frames: { start: `https://x/${id}-real.png`, direction: 'rd', end: 're' } })
const shot = (shotId: string, sceneId: string, roughStoryboard: unknown) => ({
  shotId,
  sceneId,
  shotType: 'MS',
  actionDescription: `${shotId} 움직임`,
  characters: [],
  durationSeconds: 4,
  dialogueLines: [],
  camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 },
  lighting: { position: 'front', brightness: 50, colorTemp: 5600 },
  roughStoryboard,
})

const data = vi.hoisted(() => ({
  project: { projectId: 'p1' },
  writer: {
    sceneManifest: { scenes: [{ sceneId: 's1', location: '', timeOfDay: '', narrativeSummary: '' }, { sceneId: 's2', location: '', timeOfDay: '', narrativeSummary: '' }], characters: [], locations: [] },
    shots: [] as unknown[],
    loadProject: async () => {},
  },
  images: { projectId: 'p1', images: {} as Record<string, unknown>, load: async () => {} },
  jobs: [] as unknown[],
  director: { realBatchBusy: false, realBatchCancelled: false, realBatchShotIds: null as string[] | null },
  board: { shotEditId: null, setShotEditId: () => {}, directorConfirmOpen: false, setDirectorConfirmOpen: () => {}, cardDrawing: {} as Record<string, string> },
  chatUi: { mentionedRefs: [] as string[] },
  chat: { offerSuggestion: () => {}, messages: [], messagesLoadedProjectId: null },
  roughFill: { projectId: null as string | null, pending: {} as Record<string, true>, gaveUp: {} as Record<string, true>, running: false },
  status: null as Record<string, unknown> | null,
  restart: () => {},
}))
vi.mock('@/stores/project-store', () => ({ useProjectStore: (select: (s: unknown) => unknown) => select(data.project) }))
vi.mock('@/stores/writer-store', () => ({ useWriterStore: (select: (s: unknown) => unknown) => select(data.writer) }))
vi.mock('@/lib/storyboard/real-images-store', () => ({
  useStoryboardRealImages: Object.assign((select: (s: unknown) => unknown) => select(data.images), { getState: () => data.images }),
}))
vi.mock('@/lib/generation-queue', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), useActiveGenerationJobs: () => data.jobs }))
vi.mock('@/stores/director-store', () => ({ useDirectorCanvasStore: (select: (s: unknown) => unknown) => select(data.director) }))
vi.mock('@/features/writer/board-ui-store', () => ({
  useBoardUiStore: Object.assign((select: (s: unknown) => unknown) => select(data.board), { getState: () => data.board }),
}))
vi.mock('@/stores/chat-ui-store', () => ({ useChatUiStore: (select: (s: unknown) => unknown) => select(data.chatUi) }))
vi.mock('@/stores/global-chat-store', () => ({ useGlobalChatStore: (select: (s: unknown) => unknown) => select(data.chat) }))
vi.mock('@/stores/artist-store', () => ({ useArtistStore: (select: (s: unknown) => unknown) => select({ characterAssets: [], worldAssets: [] }) }))
vi.mock('@/lib/billing/use-take-balance', () => ({ useTakeBalance: () => ({ mode: 'off', failed: false, loading: false }) }))
vi.mock('@/features/storyboard/storyboard-header', () => ({ StoryboardHeader: () => null }))
vi.mock('@/features/storyboard/real-shot-dialog', () => ({ RealShotDialog: () => null }))
vi.mock('@/features/writer/storyboard-director-dialog', () => ({ StoryboardDirectorDialog: () => null }))
vi.mock('@/features/writer/storyboard-director', () => ({ handOverToDirector: vi.fn() }))
vi.mock('@/components/lumi/lumi', () => ({ Lumi: () => null }))
vi.mock('@/lib/i18n', async () => {
  const { translate } = await import('@/lib/i18n/translate')
  return { translate, useLocale: () => 'ko', useT: () => (text: string, params?: Record<string, string | number>) => translate('ko', text, params) }
})
vi.mock('@/stores/locale-store', () => ({ useLocaleStore: (select: (s: unknown) => unknown) => select({ locale: 'ko' }) }))
// 이어 그리기(서버 요청 · 효과)는 tests/writer/real-rough-fill 이 본다 — 여기서는 보드가 그리는 중을 어떻게 보이는지만.
vi.mock('@/features/storyboard/use-rough-fill', () => ({ useStoryboardRoughFill: () => {} }))
// Writer 실행 상태(씬 · 샷 나누기)는 값으로 꾸민다. 잠금 덮개 · [이어서 다시 시도] · 기다리는 카드는 브라우저에서만 그려지니 받은 값을 표시로 남긴다.
vi.mock('@/lib/writer/use-writer-status', () => ({ useWriterStatus: () => ({ status: data.status, error: null, restart: data.restart }) }))
vi.mock('@/components/ai-busy-overlay', async () => {
  const { createElement } = await import('react')
  return {
    AiBusyOverlay: (props: { open: boolean; title: string; progressLabel?: string; lumi?: unknown }) =>
      props.open ? createElement('div', { 'data-busy-overlay': props.title, 'data-progress': props.progressLabel ?? '', 'data-lumi': props.lumi ? 'yes' : 'no' }) : null,
  }
})
vi.mock('@/components/layout/writer-resume-button', async () => {
  const { createElement } = await import('react')
  return { WriterResumeButton: (props: { projectId: string | null }) => createElement('button', { 'data-resume': props.projectId }, '이어서 다시 시도') }
})
vi.mock('@/components/feedback/stage-wait', async () => {
  const { createElement } = await import('react')
  return { StageWaitCard: (props: { stage: string }) => createElement('div', { 'data-stage-wait': props.stage }) }
})
// 이어 그리기 상태(보낸 샷 · 멈춘 샷 · 도는 중)는 다른 상점처럼 값으로 꾸민다(프로젝트 거르기는 진짜 roughFillPendingOf · roughFillGaveUpOf).
vi.mock('@/lib/storyboard/rough-fill-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/storyboard/rough-fill-store')>()
  return {
    ...actual,
    useRoughFillStore: (select: (s: unknown) => unknown) => select(data.roughFill),
    useRoughFillPending: (projectId: string | null) => actual.roughFillPendingOf(data.roughFill, projectId),
    useRoughFillGaveUp: (projectId: string | null) => actual.roughFillGaveUpOf(data.roughFill, projectId),
  }
})

import { RealBoardView } from '@/features/storyboard/real-board-view'

const board = () => renderToStaticMarkup(createElement(RealBoardView))
/** 카드마다 (샷 id, 그림 종류, 기다림). */
const cards = (html: string) => [...html.matchAll(/data-shot-id="([^"]+)" data-picture="([^"]+)" data-wait="([^"]+)"/g)].map(([, id, picture, wait]) => ({ id, picture, wait }))

beforeEach(() => {
  data.writer.shots = [shot('a', 's1', conti('a')), shot('b', 's1', conti('b')), shot('c', 's2', null)]
  data.images = { projectId: 'p1', images: { b: real('b') }, load: async () => {} }
  data.jobs = []
  data.director = { realBatchBusy: false, realBatchCancelled: false, realBatchShotIds: null }
  data.board.cardDrawing = {}
  data.roughFill = { projectId: null, pending: {}, gaveUp: {}, running: false }
  data.status = null
})

const STOPPED = '여러 번 실패해 그리기를 멈췄어요. Writer 콘티에서 이 샷 카드의 [패널 생성]을 눌러 주세요.'

describe('반복 실패로 멈춘 샷의 보드 카드', () => {
  // 왜(검토 rev-w-lock 재검토 낮음 1): 보드가 저장소의 멈춘 샷을 그리는 중 판정 · 카드에 넘기는 연결은 함수 · 카드만 보는 시험으로는 못 잡았다(빼도 통과).
  //   그 연결이 빠지면 이어 그리기가 도는 동안 멈춘 샷 카드가 다시 "그리는 중"으로 덮이고, 끝나면 "저절로 그려요"라고 한다(323a1ce2 가 고친 고장).
  it('이어 그리기 저장소에 반복 실패로 멈춘 샷이 있으면 보드 카드는 이어 그리기가 돌아도 그리는 중으로 덮지 않고 멈춘 까닭과 Writer 콘티 카드의 [패널 생성]을 보인다', () => {
    // 견줄 판: 멈춘 샷이 아니면 이어 그리기가 도는 동안 그 카드(콘티 그림 없음 · 이야기 있음)는 그리는 중이다.
    data.roughFill = { projectId: 'p1', pending: {}, gaveUp: {}, running: true }
    expect(cards(board()).find((card) => card.id === 'c')).toEqual({ id: 'c', picture: 'none', wait: 'rough' })
    data.roughFill = { projectId: 'p1', pending: {}, gaveUp: { c: true }, running: true }
    const html = board()
    expect(cards(html).find((card) => card.id === 'c')).toEqual({ id: 'c', picture: 'none', wait: 'none' })
    expect(html).toContain(STOPPED)
    expect(html).not.toContain('Storyboard 화면을 열어 두면 저절로 그려요.')
  })
})
