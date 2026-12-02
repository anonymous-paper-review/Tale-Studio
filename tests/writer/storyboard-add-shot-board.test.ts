// Storyboard 보드가 머리 탭 옆에 [+ 샷 추가]를 두는지 — 씬 · 샷이 있을 때만, [+ 씬 추가]는 없이 — 를 보드를 실제로 그려 검사한다(오너 2026-12-02 "storyboard에서도 샷 추가 가능하게" · 리드)
import { createElement } from 'react'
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
  roughFill: { projectId: null as string | null, pending: {} as Record<string, true>, running: false },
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
// 머리는 탭 옆 도구 칸(tabTools)만 그린다 — 보드가 [+ 샷 추가]를 거기 두는지 본다.
vi.mock('@/features/storyboard/storyboard-header', () => ({ StoryboardHeader: (props: { tabTools?: unknown }) => (props.tabTools ?? null) }))
// [+ 샷 추가] 부품 자체(창 · 공유 보기)는 tests/writer/storyboard-add-shot.test.ts 가 본다 — 여기서는 보드가 어디에 두는지만.
vi.mock('@/features/storyboard/add-shot', async () => {
  const { createElement: h } = await import('react')
  return { StoryboardAddShot: () => h('button', { 'data-testid': 'storyboard-add-shot' }, '샷 추가') }
})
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
// 이어 그리기 상태는 다른 상점처럼 값으로 꾸민다(프로젝트 거르기는 진짜 roughFillPendingOf).
vi.mock('@/lib/storyboard/rough-fill-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/storyboard/rough-fill-store')>()
  return { ...actual, useRoughFillPending: (projectId: string | null) => actual.roughFillPendingOf(data.roughFill, projectId) }
})

import { RealBoardView } from '@/features/storyboard/real-board-view'

const board = () => renderToStaticMarkup(createElement(RealBoardView))

beforeEach(() => {
  data.writer.shots = [shot('a', 's1', conti('a')), shot('b', 's1', conti('b')), shot('c', 's2', null)]
  data.images = { projectId: 'p1', images: { b: real('b') }, load: async () => {} }
  data.jobs = []
  data.status = null
})

describe('Storyboard 보드 머리의 [+ 샷 추가]', () => {
  // 왜(리드 — 자리는 가장 작게, 혼자 정한 것): 콘티의 [+ 샷 추가]가 있던 자리처럼 탭 옆 한 곳에 둔다. 어디에 넣을지는 창 왼쪽에서 고른다.
  //   [+ 씬 추가]는 두지 않는다(오너는 샷만 말했다).
  it('Storyboard 보드는 씬 · 샷이 있으면 머리 탭 옆에 [+ 샷 추가] 하나를 두고 [+ 씬 추가]는 두지 않는다', () => {
    const html = board()
    expect(html.match(/data-testid="storyboard-add-shot"/g)?.length).toBe(1)
    expect(html).not.toContain('씬 추가')
  })

  // 왜: 정상 경로 고정 — 씬 · 샷이 아직 없는 보드(나누는 중 · 멈춤)에는 더할 씬이 없다(콘티 보드와 같은 규칙).
  it('씬 · 샷이 아직 없는 Storyboard 보드에는 [+ 샷 추가]가 없다', () => {
    data.writer.shots = []
    expect(board()).not.toContain('storyboard-add-shot')
  })
})
