// Storyboard 가 열린 프로젝트의 Writer 콘티 보드가 고치는 단추를 감추고 보기만 되는 샷 창을 여는지 검사한다(오너 2026-12-02 "storyboard 넘어오면 writer에서 수정 못 하게 막아줘. (producer가 잠긴 것처럼)")
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand/vanilla'

// 화면 함수를 직접 부른다(브라우저 없이) — added-shot-board.test.ts 와 같은 방식: 훅은 자리 순서대로 값을 지키고, 효과는 바뀐 deps 만 다시 돈다.
//   React 처럼 보드(자식)의 효과가 먼저 돈다 — 레이아웃(부모)이 지금 단계 값을 주소에 맞추는 일은 이 시험에서 일어나지 않는다(그 사이를 본다).
const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  dirty: false,
  effects: [] as Array<{ effect: () => void | (() => void); deps?: readonly unknown[] }>,
  mounted: [] as Array<{ deps?: readonly unknown[]; cleanup: void | (() => void) } | undefined>,
}))
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>()
  const same = (a?: readonly unknown[], b?: readonly unknown[]) => !!a && !!b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
  const memo = (factory: () => unknown, deps?: readonly unknown[]) => {
    const slot = hooks.cursor++
    const prev = hooks.slots[slot] as { deps?: readonly unknown[]; value: unknown } | undefined
    if (prev && same(prev.deps, deps)) return prev.value
    const value = factory()
    hooks.slots[slot] = { deps, value }
    return value
  }
  const effect = (run: () => void | (() => void), deps?: readonly unknown[]) => { hooks.effects.push({ effect: run, deps }) }
  return {
    ...react,
    useState: (initial: unknown) => {
      const slot = hooks.cursor++
      if (!(slot in hooks.slots)) hooks.slots[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      return [hooks.slots[slot], (value: unknown) => {
        const next = typeof value === 'function' ? (value as (prev: unknown) => unknown)(hooks.slots[slot]) : value
        if (Object.is(next, hooks.slots[slot])) return
        hooks.slots[slot] = next
        hooks.dirty = true
      }]
    },
    useRef: (initial: unknown) => {
      const slot = hooks.cursor++
      if (!(slot in hooks.slots)) hooks.slots[slot] = { current: initial }
      return hooks.slots[slot]
    },
    useCallback: (callback: unknown, deps?: readonly unknown[]) => memo(() => callback, deps),
    useMemo: (factory: () => unknown, deps?: readonly unknown[]) => memo(factory, deps),
    useEffect: effect,
    useLayoutEffect: effect,
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
    useDebugValue: () => {},
    useId: () => ':board:',
  }
})
vi.mock('react-dom', async (original) => ({ ...(await original<typeof import('react-dom')>()), createPortal: (node: unknown) => node }))
vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla')
  const create = (initializer?: StateCreator<unknown>) => {
    if (!initializer) return create
    const store = createStore(initializer)
    return Object.assign((selector?: (state: unknown) => unknown) => (selector ? selector(store.getState()) : store.getState()), store)
  }
  return { create }
})
// 화면 주소 — 사용자가 연 화면. 지금 단계 값(저장소)은 레이아웃이 주소를 본 뒤에야 바뀐다.
const route = vi.hoisted(() => ({ path: '/studio/conti' }))
vi.mock('next/navigation', () => ({ usePathname: () => route.path, useRouter: () => ({ push: () => {}, replace: () => {} }) }))
// Writer 실행 상태 — 기본은 아직 못 읽음(null).
const writer = vi.hoisted(() => ({ status: null as null | Record<string, unknown> }))
vi.mock('@/lib/writer/use-writer-status', () => ({ useWriterStatus: () => ({ status: writer.status, restart: () => {} }) }))
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: () => {
      const query = { eq: () => query, then: (resolve: (value: { error: null }) => unknown) => Promise.resolve({ error: null }).then(resolve) }
      return { insert: async () => ({ error: null }), update: () => query }
    },
    auth: { getUser: async () => ({ data: { user: null } }) },
  }),
}))
vi.mock('@/lib/generation-jobs-client', () => ({ pollGenerationJob: vi.fn(() => new Promise(() => {})) }))
vi.mock('@/lib/writer/debug-events-client', () => ({ recordWriterObservabilityEventClient: vi.fn() }))
vi.mock('@/lib/shots-cache', () => ({ invalidateShots: vi.fn().mockResolvedValue(undefined), loadShotsResult: vi.fn() }))
vi.mock('@/lib/generation-queue', async (original) => ({ ...(await original<typeof import('@/lib/generation-queue')>()), refreshGenerationQueue: vi.fn() }))
// 더한 샷 그리기 장부 — 보드가 넘기는 그리기 함수를 받아 두고, 장부가 보일 상태는 시험이 정한다(장부 규칙은 tests/writer/added-shot-board 가 본다).
const added = vi.hoisted(() => ({
  views: new Map<string, unknown>(),
  draw: null as null | ((shotId: string, options: { redraw: boolean }) => Promise<unknown>),
}))
vi.mock('@/features/writer/use-added-shot-draws', () => ({
  useAddedShotDraws: (input: { draw: (shotId: string, options: { redraw: boolean }) => Promise<unknown> }) => {
    added.draw = input.draw
    return added.views
  },
}))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn() } }))

import { RoughStoryboardView } from '@/features/writer/rough-storyboard-view'
import { WriterHeader } from '@/features/writer/writer-header'
import { StoryboardShotDialog } from '@/features/writer/storyboard-shot-dialog'
import { AddedRedrawStatus } from '@/features/writer/added-redraw-status'
import { useBoardUiStore } from '@/features/writer/board-ui-store'
import { roughRedrawOfferHere } from '@/lib/writer/chat-rough-redraw'
import { WriterWorkspace } from '@/features/writer/writer-workspace'
import { _setGenerationQueueSnapshotForTests } from '@/lib/generation-queue'
import { useArtistStore } from '@/stores/artist-store'
import { useGlobalChatStore } from '@/stores/global-chat-store'
import { useLocaleStore } from '@/stores/locale-store'
import { useProjectStore } from '@/stores/project-store'
import { useWriterStore } from '@/stores/writer-store'
import { useWriterUiStore } from '@/stores/writer-ui-store'
import type { Scene, Shot, StageId } from '@/types'

type Element = ReactElement<Record<string, unknown>>
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elements(node.props.children as ReactNode)]
}
const same = (a?: readonly unknown[], b?: readonly unknown[]) => !!a && !!b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))

/** 작업 공간의 훅 자리 — 보드의 훅 자리와 따로 둔다(작업 공간도 붙어 있는 동안 제 값을 지킨다). 작업 공간의 효과는 돌리지 않는다. */
let workspaceSlots: unknown[] = []
/** 작업 공간(콘티 화면)을 지금 주소 · 지금 단계 값으로 그려 보드에 넘긴 값을 받는다. */
function boardProps(): Record<string, unknown> {
  const saved = { slots: hooks.slots, cursor: hooks.cursor, effects: hooks.effects }
  hooks.slots = workspaceSlots
  hooks.cursor = 0
  hooks.effects = []
  try {
    const board = elements(WriterWorkspace()).find((node) => node.type === RoughStoryboardView)
    if (!board) throw new Error('the rough storyboard board was not rendered')
    return board.props
  } finally {
    Object.assign(hooks, saved)
  }
}
/** 보드를 그 값으로 그려 화면에 붙인다 — 바뀐 deps 의 효과만 다시 돌고, 그 사이 상태가 바뀌면 가라앉을 때까지 다시 그린다. */
function commitBoard(props: Record<string, unknown>) {
  for (let pass = 0; pass < 10; pass++) {
    hooks.dirty = false
    hooks.cursor = 0
    hooks.effects = []
    ;(RoughStoryboardView as (props: Record<string, unknown>) => ReactNode)(props)
    hooks.effects.forEach(({ effect, deps }, index) => {
      const prev = hooks.mounted[index]
      if (prev && same(prev.deps, deps)) return
      if (typeof prev?.cleanup === 'function') prev.cleanup()
      hooks.mounted[index] = { deps, cleanup: effect() }
    })
    if (!hooks.dirty) return
  }
  throw new Error('the board kept re-rendering')
}
/** 보드를 한 번 그린 결과(효과는 돌리지 않는다). */
function renderBoard(stage: 'conti' | 'writer'): Element[] {
  hooks.cursor = 0
  hooks.effects = []
  return elements((RoughStoryboardView as (props: Record<string, unknown>) => ReactNode)({ stage }))
}
function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children)
  return ''
}
function unmount() {
  for (const mounted of hooks.mounted) if (typeof mounted?.cleanup === 'function') mounted.cleanup()
  hooks.mounted = []
  hooks.slots = []
  workspaceSlots = []
}

const scene: Scene = {
  sceneId: 'sc_01', sortOrder: 0, location: 'hall', timeOfDay: 'night', mood: '', narrativeSummary: '',
  originalTextQuote: '', charactersPresent: [], estimatedDurationSeconds: 5,
}
const drawnShot = (shotId: string, sortOrder: number): Shot => ({
  shotId, sceneId: 'sc_01', sortOrder, shotType: 'MS', actionDescription: `${shotId} 문을 연다`, characters: [], durationSeconds: 5,
  generationMethod: 'T2V', dialogueLines: [], camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 },
  lighting: { position: 'front', brightness: 50, colorTemp: 5000 },
  roughStoryboard: { status: 'completed', url: `${shotId}.png` } as Shot['roughStoryboard'],
})

const autoGenerateBaseImages = vi.fn(async () => {})
const offerSuggestion = vi.fn()

/** 러프를 다 그린 프로젝트의 보드를 그 주소(기본 콘티)로 연다 — 지금 단계 값은 아직 앞 화면(previous)일 수 있다. */
function openConti(projectId: string, previous: StageId, reached: StageId, path = '/studio/conti') {
  _setGenerationQueueSnapshotForTests({ projectId, jobs: [] })
  useProjectStore.setState({ projectId, currentStage: previous, reachedStage: reached })
  useWriterStore.setState({
    sceneManifest: { scenes: [scene], characters: [], locations: [] },
    shots: [drawnShot('sh_01_01', 0), drawnShot('sh_01_02', 1)],
    loadProject: vi.fn(async () => {}),
    error: null,
  })
  useGlobalChatStore.setState({ offerSuggestion, messages: [], messagesLoadedProjectId: projectId })
  route.path = path
  commitBoard(boardProps())
}

beforeEach(() => {
  added.views = new Map()
  added.draw = null
  hooks.slots = []
  hooks.mounted = []
  workspaceSlots = []
  writer.status = null
  autoGenerateBaseImages.mockClear()
  offerSuggestion.mockClear()
  useLocaleStore.setState({ locale: 'ko' })
  useWriterUiStore.setState({ activeTab: 'storyboard', setActiveTab: vi.fn() })
  // Artist 목록은 이미 읽혀 있다 — 채우기가 시작되면 기다리지 않고 바로 그림을 부른다.
  useArtistStore.setState({ characterAssets: [{ id: 'c1' }] as never, autoGenerateBaseImages, loadData: vi.fn() })
  vi.stubGlobal('document', { body: {}, cookie: '' })
  vi.stubGlobal('window', { location: { pathname: '/studio/conti', search: '' } })
  vi.stubGlobal('fetch', vi.fn(async () => ({ status: 200, ok: true, json: async () => ({ ok: true, data: null }) })))
})
afterEach(() => {
  unmount()
  vi.unstubAllGlobals()
})


/** 보드가 그린 것 중 이름 · 글이 그것인 단추 · 머리 · 샷 창. */
const textAll = (tree: Element[]) => tree.map(textOf).join(' ')
const headerOf = (tree: Element[]) => tree.find((node) => node.type === WriterHeader)
const shotDialogOf = (tree: Element[]) => tree.find((node) => node.type === StoryboardShotDialog)
const pencils = (tree: Element[]) => tree.filter((node) => typeof node.props['aria-label'] === 'string' && (node.props['aria-label'] as string).endsWith(' 고치기'))

describe('Storyboard 가 열린 프로젝트의 콘티 보드', () => {
  // 왜(오너 "producer 처럼"): Storyboard 로 넘어간 뒤 Writer 로 돌아와 씬 · 샷을 더하면 Storyboard 실사 · Director 와 어긋난다 — 더하기는 Storyboard · Director 에서.
  it('Storyboard 가 열린 프로젝트의 콘티 보드는 [+ 씬 추가] · [+ 샷 추가]와 카드 연필을 보이지 않는다', () => {
    openConti('p-locked-tools', 'conti', 'writer')
    const tree = renderBoard('conti')
    expect(headerOf(tree)?.props.tools ?? null).toBeNull()
    expect(textAll(tree)).not.toContain('샷 추가')
    expect(pencils(tree)).toEqual([])
  })

  // 왜(산문 잠금과 같은 모양): 왜 못 고치는지와 어디서 고치는지를 머리에서 알린다 — 대사 탭도 같은 머리를 쓴다.
  it('Storyboard 가 열린 프로젝트의 콘티 보드는 머리에 잠금 안내를 단다', () => {
    openConti('p-locked-banner', 'conti', 'writer')
    expect(headerOf(renderBoard('conti'))?.props.locked).toBe(true)
  })

  // 왜: 카드를 눌러 그 샷의 이야기 · 대사 · 세 장은 확인할 수 있어야 한다 — 고치는 창 대신 보기만 되는 창.
  it('Storyboard 가 열린 프로젝트의 콘티 보드에서 카드를 누르면 보기만 되는 샷 창이 열린다', () => {
    openConti('p-locked-dialog', 'conti', 'writer')
    expect(shotDialogOf(renderBoard('conti'))?.props.readOnly).toBe(true)
  })

  // 왜(혼자 정한 것): 그림이 없는 샷 채우기는 내용을 바꾸지 않는다(Producer 잠금의 [다시 시도]와 같다) — Storyboard 카드의
  //   "Writer 에서 그린 뒤 [시작]"이 참으로 남고, 반복 실패로 멈춘 샷이 갈 곳을 잃지 않는다.
  it('Storyboard 가 열린 프로젝트의 콘티 보드도 그림이 없는 샷의 [패널 생성]은 남긴다', () => {
    _setGenerationQueueSnapshotForTests({ projectId: 'p-locked-missing', jobs: [] })
    useProjectStore.setState({ projectId: 'p-locked-missing', currentStage: 'conti', reachedStage: 'writer' })
    useWriterStore.setState({
      sceneManifest: { scenes: [scene], characters: [], locations: [] },
      shots: [drawnShot('sh_01_01', 0), { ...drawnShot('sh_01_02', 1), roughStoryboard: undefined }],
      loadProject: vi.fn(async () => {}),
      error: null,
    })
    useGlobalChatStore.setState({ offerSuggestion, messages: [], messagesLoadedProjectId: 'p-locked-missing' })
    route.path = '/studio/conti'
    expect(textAll(renderBoard('conti'))).toContain('패널 생성')
  })

  // 왜(w-chat 알림 뒤 점검): 이야기가 빈 샷 카드는 "스토리(액션)를 입력하면 생성할 수 있어요"라고 한다 — 잠긴 콘티에는 이야기를 적을 곳이 없어 거짓 초대다
  //   (리드 결정 (a): 이야기 빈 샷만 잠금 예외는 두지 않는다). 사실대로 그릴 수 없다고만 한다.
  it('Storyboard 가 열린 프로젝트의 콘티 보드는 이야기가 빈 샷에 이야기를 적으라고 하지 않고 그릴 수 없다고 한다', () => {
    _setGenerationQueueSnapshotForTests({ projectId: 'p-locked-empty', jobs: [] })
    useProjectStore.setState({ projectId: 'p-locked-empty', currentStage: 'conti', reachedStage: 'writer' })
    useWriterStore.setState({
      sceneManifest: { scenes: [scene], characters: [], locations: [] },
      shots: [drawnShot('sh_01_01', 0), { ...drawnShot('sh_01_02', 1), actionDescription: '', roughStoryboard: undefined }],
      loadProject: vi.fn(async () => {}),
      error: null,
    })
    useGlobalChatStore.setState({ offerSuggestion, messages: [], messagesLoadedProjectId: 'p-locked-empty' })
    route.path = '/studio/conti'
    const text = textAll(renderBoard('conti'))
    expect(text).toContain('이야기가 없는 샷이라 그릴 수 없어요.')
    expect(text).not.toContain('스토리(액션)를 입력하면 생성할 수 있어요')
    // 정상 경로 고정 — 잠기지 않은 콘티는 지금처럼 이야기를 적으면 그릴 수 있다고 한다.
    useProjectStore.setState({ reachedStage: 'artist' })
    expect(textAll(renderBoard('conti'))).toContain('스토리(액션)를 입력하면 생성할 수 있어요')
  })

  // 왜: 콘티 채팅 첫 안내는 "고칠 씬 · 샷을 말해 주세요"라고 한다 — 잠긴 콘티에서는 거짓 초대다.
  it('Storyboard 가 열린 프로젝트의 콘티 보드는 고칠 씬 · 샷을 말해 달라는 첫 안내를 채팅에 남기지 않는다', () => {
    openConti('p-locked-brief', 'conti', 'writer')
    expect(offerSuggestion).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'conti-brief:p-locked-brief' }))
  })

  // 왜(리드 2026-12-02 "Storyboard 보드의 [+ 샷 추가]는 그대로 — 같은 부품이면 단계로만 갈라라"): 오너는 Storyboard 에서 샷을 더하기를 원한다 —
  //   잠금은 콘티 화면에만 걸리고, 같은 보드를 Storyboard 주소에 붙이면 Storyboard 가 열려 있어도 잠그지 않는다.
  it('Storyboard 주소에 붙은 보드는 Storyboard 가 열려 있어도 잠그지 않는다 — 잠금은 콘티 화면에만 걸린다', () => {
    openConti('p-storyboard-open', 'writer', 'writer', '/studio/writer')
    const tree = renderBoard('writer')
    expect(headerOf(tree)?.props.locked).toBeFalsy()
    expect(headerOf(tree)?.props.tools).toBeTruthy()
    expect(shotDialogOf(tree)?.props.readOnly).toBeFalsy()
  })

  // 왜(검토 rev-w-lock 낮음 2): 잠기기 전 콘티 채팅이 띄운 [러프 다시 그리기] 카드는 대화 상태로 되살아난다 — 잠긴 콘티로 돌아오면
  //   눌러도 그리지 않는 죽은 단추로 남았다. 잠긴 콘티 보드는 다시 그리기를 받는 보드로 열리지 않아 카드가 보이지 않는다(채팅의 같은 판정).
  it('잠긴 콘티에서는 잠기기 전에 남은 채팅 [러프 다시 그리기] 카드를 보이지 않는다', () => {
    const card = (projectId: string) => ({ kind: 'roughRedraw', projectId, shotIds: ['sh_01_01'] })
    openConti('p-locked-card', 'conti', 'writer')
    expect(roughRedrawOfferHere(card('p-locked-card'), useBoardUiStore.getState().boardProjectId)).toBe(false)
    unmount()
    // 정상 경로 고정 — 잠기지 않은 콘티는 지금처럼 카드를 보이고 받는다.
    openConti('p-open-card', 'artist', 'artist')
    expect(roughRedrawOfferHere(card('p-open-card'), useBoardUiStore.getState().boardProjectId)).toBe(true)
  })

  // 왜(검토 rev-w-lock 낮음 3): 그려 둔 그림의 다시 그리기 줄의 [다시 시도]는 덮어 그린다(force) — 잠긴 콘티 그림이 바뀌면 Storyboard 실사에 "러프 바뀜"이 뜬다.
  //   잠긴 콘티는 그림이 없는 샷 채우기만 남긴다(혼자 정한 것과 같은 줄).
  it('잠긴 콘티는 그려 둔 그림을 다시 그리는 차례의 줄과 [다시 시도]를 보이지 않는다', () => {
    added.views = new Map([['sh_01_02', { phase: 'stopped', redraw: true, redrawFailed: true }]])
    openConti('p-locked-redraw-line', 'conti', 'writer')
    expect(renderBoard('conti').some((node) => node.type === AddedRedrawStatus)).toBe(false)
    unmount()
    // 정상 경로 고정 — 잠기지 않은 콘티는 지금처럼 그 줄과 [다시 시도]를 보인다.
    openConti('p-open-redraw-line', 'artist', 'artist')
    expect(renderBoard('conti').some((node) => node.type === AddedRedrawStatus)).toBe(true)
  })

  // 왜(검토 rev-w-lock 낮음 3): 더한 샷 장부는 페이지에 하나라 화면을 옮겨도 남는다 — 잠기기 전에 기다리던 "한 번 더 그리기"(force)를
  //   잠긴 콘티 보드가 다시 붙을 때 이어 보내면 그려 둔 그림을 덮어 그렸다. 잠긴 뒤에는 보내지 않고 내려놓는다. 그림 없는 샷 채우기는 그대로 보낸다.
  it('잠긴 콘티는 장부에 남은 그려 둔 그림 다시 그리기를 보내지 않고 내려놓고, 그림이 없는 샷 채우기는 지금처럼 보낸다', async () => {
    openConti('p-locked-ledger', 'conti', 'writer')
    const roughCalls = () => (fetch as unknown as { mock: { calls: Array<[unknown]> } }).mock.calls.filter(([url]) => String(url).includes('/api/writer/rough-storyboard')).length
    const before = roughCalls()
    expect(await added.draw!('sh_01_02', { redraw: true })).toEqual({ kind: 'skipped' })
    expect(roughCalls()).toBe(before)
    await added.draw!('sh_01_02', { redraw: false })
    expect(roughCalls()).toBe(before + 1)
  })

  // 왜: 정상 경로 고정 — Storyboard 가 아직 열리지 않은 콘티는 지금처럼 더하고 고친다.
  it('아직 Storyboard 가 열리지 않은 콘티 보드는 지금처럼 [+ 씬 추가] · [+ 샷 추가] · 카드 연필과 고치는 샷 창을 보인다', () => {
    openConti('p-open-tools', 'artist', 'artist')
    const tree = renderBoard('conti')
    expect(headerOf(tree)?.props.tools).toBeTruthy()
    expect(headerOf(tree)?.props.locked).toBeFalsy()
    expect(textAll(tree)).toContain('샷 추가')
    expect(pencils(tree).length).toBeGreaterThan(0)
    expect(shotDialogOf(tree)?.props.readOnly).toBeFalsy()
  })
})
