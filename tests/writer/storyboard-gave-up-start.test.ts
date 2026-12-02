// Storyboard 머리 [시작]이 이어 그리기 저장소의 반복 실패로 멈춘 샷을 콘티 그림 없음이 아니라 멈춘 샷으로 알리는지 — 머리가 저장소 값을 [시작] 판정에 넘기는 연결을 검사한다(검토 rev-w-lock 재검토 낮음 1)
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const conti = (id: string) => ({ url: `https://x/${id}.png`, status: 'completed', errorMessage: null, generatedAt: 1, frames: { start: 'a', direction: 'b', end: 'c' } })

const data = vi.hoisted(() => ({
  project: { projectId: 'p1' },
  writer: {
    sceneManifest: { scenes: [{ sceneId: 's1' }], characters: [], locations: [] },
    shots: [] as Array<Record<string, unknown>>,
  },
  images: { projectId: 'p1', images: {} as Record<string, unknown> },
  director: { realBatchBusy: false, realBatchCancelled: false, realBatchShotIds: null as string[] | null },
  chat: { loading: false, directorHandoff: null },
  board: { setDirectorConfirmOpen: () => {} },
  roughFill: { projectId: 'p1' as string | null, pending: {} as Record<string, true>, gaveUp: {} as Record<string, true>, running: false },
  toasts: [] as string[],
}))
// 화면 함수를 직접 부른다(브라우저 없이) — 상점 · 번역은 값으로 꾸미고, 나온 요소 나무에서 [시작]의 onClick 을 시험이 누른다.
vi.mock('@/stores/project-store', () => ({ useProjectStore: (select: (s: unknown) => unknown) => select(data.project) }))
vi.mock('@/stores/writer-store', () => ({ useWriterStore: (select: (s: unknown) => unknown) => select(data.writer) }))
vi.mock('@/lib/storyboard/real-images-store', () => ({ useStoryboardRealImages: (select: (s: unknown) => unknown) => select(data.images) }))
vi.mock('@/stores/director-store', () => ({ useDirectorCanvasStore: (select: (s: unknown) => unknown) => select(data.director) }))
vi.mock('zustand/react/shallow', () => ({ useShallow: (select: unknown) => select }))
vi.mock('@/stores/global-chat-store', () => ({ useGlobalChatStore: (select: (s: unknown) => unknown) => select(data.chat) }))
vi.mock('@/features/writer/board-ui-store', () => ({ useBoardUiStore: (select: (s: unknown) => unknown) => select(data.board) }))
// 일괄 러너는 부르기만 받는다 — 실사를 만들지 않는다(tests/writer/real-start · real-start-runner 가 본다).
vi.mock('@/lib/storyboard/start-real', () => ({ startStoryboardReal: vi.fn(async () => {}), stopStoryboardReal: vi.fn() }))
vi.mock('@/lib/generation-queue', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), useActiveGenerationJobs: () => [] }))
vi.mock('@/lib/i18n', async () => {
  const { translate } = await import('@/lib/i18n/translate')
  return { translate, useLocale: () => 'ko', useT: () => (text: string, params?: Record<string, string | number>) => translate('ko', text, params) }
})
vi.mock('sonner', () => ({ toast: { info: (text: string) => { data.toasts.push(text) }, error: vi.fn(), success: vi.fn() } }))
// 이어 그리기 상태(보낸 샷 · 멈춘 샷 · 도는 중)는 값으로 꾸민다(프로젝트 거르기는 진짜 roughFillPendingOf · roughFillGaveUpOf).
vi.mock('@/lib/storyboard/rough-fill-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/storyboard/rough-fill-store')>()
  return {
    ...actual,
    useRoughFillStore: (select: (s: unknown) => unknown) => select(data.roughFill),
    useRoughFillPending: (projectId: string | null) => actual.roughFillPendingOf(data.roughFill, projectId),
    useRoughFillGaveUp: (projectId: string | null) => actual.roughFillGaveUpOf(data.roughFill, projectId),
  }
})

import { StoryboardHeaderActions } from '@/features/storyboard/header-actions'

/** 요소 나무에서 data-testid 가 그것인 요소. */
function find(node: ReactNode, testId: string): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, testId)
      if (hit) return hit
    }
    return null
  }
  if (!isValidElement(node)) return null
  const props = node.props as Record<string, unknown>
  if (props['data-testid'] === testId) return node as ReactElement<Record<string, unknown>>
  return find(props.children as ReactNode, testId)
}
/** [시작]을 누른다 — 머리 화면 함수를 불러 그 단추의 onClick 을 부른다. */
function pressStart(): void {
  const button = find(StoryboardHeaderActions() as ReactNode, 'storyboard-start')
  if (!button) throw new Error('[시작] 단추가 없다')
  ;(button.props.onClick as () => void)()
}

beforeEach(() => {
  // 이 시험을 위해 지은 샷 — a 는 콘티 그림이 있어 [시작]이 만든다, g 는 콘티 그림이 없고 이야기가 있으며 서버가 반복 실패로 멈춘 샷이다.
  data.writer.shots = [
    { shotId: 'a', sceneId: 's1', durationSeconds: 4, actionDescription: '미나가 돌아본다', roughStoryboard: conti('a') },
    { shotId: 'g', sceneId: 's1', durationSeconds: 3, actionDescription: '우산을 접는다', roughStoryboard: null },
  ]
  data.roughFill = { projectId: 'p1', pending: {}, gaveUp: {}, running: false }
  data.toasts = []
})

describe('반복 실패로 멈춘 샷과 머리 [시작]', () => {
  // 왜(검토 rev-w-lock 재검토 낮음 1): 머리가 저장소의 멈춘 샷을 [시작] 판정에 넘기는 연결은 소스 두 줄만 보는 시험으로는 못 잡았다(빼도 통과).
  //   그 연결이 빠지면 멈춘 샷이 다시 "콘티 그림이 그려지면 다시 [시작]을 누르라"는 알림에 들어간다 — 끝내 안 그려지니 거짓이다(323a1ce2 가 고친 고장).
  it('이어 그리기 저장소에 반복 실패로 멈춘 샷이 있으면 [시작]을 누를 때 그 샷을 콘티 그림 없음이 아니라 멈춘 샷으로 알린다', () => {
    // 견줄 판: 멈춘 샷이 아니면 같은 샷은 콘티 그림 없음 알림에 든다.
    pressStart()
    expect(data.toasts).toEqual(['콘티 그림이 아직 없는 샷 2은(는) 빼고 만들어요. 콘티 그림이 그려지면 다시 [시작]을 눌러 주세요.'])
    data.toasts = []
    data.roughFill = { projectId: 'p1', pending: {}, gaveUp: { g: true }, running: false }
    pressStart()
    expect(data.toasts).toEqual(['콘티 그림이 여러 번 실패해 멈춘 샷 2은(는) 빼고 만들어요. Writer 콘티에서 그 카드의 [패널 생성]을 눌러 주세요.'])
  })
})
