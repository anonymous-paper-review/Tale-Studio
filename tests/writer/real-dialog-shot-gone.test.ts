// Storyboard 샷 팝업이 열린 채 그 샷이 보드에서 사라져도 오류 없이 닫히는지 — 팝업이 렌더마다 같은 수의 훅을 부르는지 검사한다
import { isValidElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 화면 함수를 직접 부른다(브라우저 없이). 훅은 부른 차례대로 칸을 세고, 리액트처럼 다시 그릴 때 앞 렌더보다 훅을 적게(많이) 부르면 리액트와 같은 오류를 낸다.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0 }))
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>()
  const slot = (init: () => unknown) => {
    const index = hooks.cursor++
    if (!(index in hooks.slots)) hooks.slots[index] = init()
    return index
  }
  return {
    ...react,
    useState: (initial: unknown) => [hooks.slots[slot(() => (typeof initial === 'function' ? (initial as () => unknown)() : initial))], () => {}],
    useReducer: (_reducer: unknown, initial: unknown) => [hooks.slots[slot(() => initial)], () => {}],
    useRef: (initial: unknown) => hooks.slots[slot(() => ({ current: initial }))],
    useMemo: (factory: () => unknown) => { hooks.cursor++; return factory() },
    useCallback: (callback: unknown) => { hooks.cursor++; return callback },
    useEffect: () => { hooks.cursor++ },
    useLayoutEffect: () => { hooks.cursor++ },
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => { hooks.cursor++; return snapshot() },
    useId: () => { hooks.cursor++; return ':gone:' },
    useDebugValue: () => {},
  }
})

const data = vi.hoisted(() => ({
  project: { projectId: 'p1' },
  writer: {
    sceneManifest: { scenes: [{ sceneId: 's1', location: '', timeOfDay: '' }], characters: [], locations: [] },
    shots: [] as Array<Record<string, unknown>>,
  },
  images: { projectId: 'p1', images: {} as Record<string, unknown> },
  board: { shotEditId: null, shotEditVersionId: null, realArrowShotId: null, cardDrawing: {} as Record<string, string> },
  fill: { projectId: 'p1', pending: {} as Record<string, true>, gaveUp: {} as Record<string, true>, running: false },
}))
// 상점 훅은 zustand 처럼 훅 하나(외부 저장소 구독)로 센다 — 고른 값은 꾸민 값에서.
vi.mock('@/stores/project-store', async () => {
  const { useSyncExternalStore } = await import('react')
  return { useProjectStore: (select: (s: unknown) => unknown) => useSyncExternalStore(() => () => {}, () => select(data.project)) }
})
vi.mock('@/stores/writer-store', async () => {
  const { useSyncExternalStore } = await import('react')
  return { useWriterStore: Object.assign((select: (s: unknown) => unknown) => useSyncExternalStore(() => () => {}, () => select(data.writer)), { getState: () => data.writer }) }
})
vi.mock('@/lib/storyboard/real-images-store', async () => {
  const { useSyncExternalStore } = await import('react')
  return { useStoryboardRealImages: Object.assign((select: (s: unknown) => unknown) => useSyncExternalStore(() => () => {}, () => select(data.images)), { getState: () => ({ load: vi.fn(async () => {}) }) }) }
})
vi.mock('@/features/writer/board-ui-store', async () => {
  const { useSyncExternalStore } = await import('react')
  return { useBoardUiStore: Object.assign((select: (s: unknown) => unknown) => useSyncExternalStore(() => () => {}, () => select(data.board)), { getState: () => data.board }) }
})
vi.mock('@/lib/storyboard/rough-fill-store', async (original) => {
  const actual = await original<typeof import('@/lib/storyboard/rough-fill-store')>()
  const { useSyncExternalStore } = await import('react')
  return {
    ...actual,
    useRoughFillStore: (select: (s: unknown) => unknown) => useSyncExternalStore(() => () => {}, () => select(data.fill)),
    useRoughFillPending: (projectId: string | null) => useSyncExternalStore(() => () => {}, () => actual.roughFillPendingOf(data.fill, projectId)),
    useRoughFillGaveUp: (projectId: string | null) => useSyncExternalStore(() => () => {}, () => actual.roughFillGaveUpOf(data.fill, projectId)),
  }
})
vi.mock('@/lib/generation-queue', async (importOriginal) => {
  const { useSyncExternalStore } = await import('react')
  return { ...(await importOriginal<Record<string, unknown>>()), useActiveGenerationJobs: () => useSyncExternalStore(() => () => {}, () => []) }
})
vi.mock('@/lib/i18n', async () => {
  const { translate } = await import('@/lib/i18n/translate')
  const { useSyncExternalStore } = await import('react')
  return {
    translate,
    useLocale: () => useSyncExternalStore(() => () => {}, () => 'ko'),
    useT: () => useSyncExternalStore(() => () => {}, () => (text: string, params?: Record<string, string | number>) => translate('ko', text, params)),
  }
})
vi.mock('@/lib/demo/context', async (original) => ({ ...(await original<typeof import('@/lib/demo/context')>()), isDemoSession: () => false }))
// 닫기 전 물음(화살표 편집기)은 이 시험 밖 — 부모 창이 받는 값만 꾸민다.
vi.mock('@/features/writer/unsaved-arrows-confirm', () => ({
  useUnsavedArrowsGuard: () => ({ requestClose: () => {}, confirm: {}, endAsk: {} }),
  UnsavedArrowsConfirm: () => null,
  EndRedrawAsk: () => null,
}))

import { RealShotDialog } from '@/features/storyboard/real-shot-dialog'

type Component = (props: Record<string, unknown>) => unknown
/** 한 컴포넌트의 훅 칸 — 다시 그릴 때 앞 렌더와 훅 수가 다르면 리액트와 같은 오류를 낸다. */
function mount(component: Component): (props: Record<string, unknown>) => unknown {
  const own = { slots: [] as unknown[], last: -1 }
  return (props) => {
    hooks.slots = own.slots
    hooks.cursor = 0
    const out = component(props)
    if (own.last >= 0 && hooks.cursor < own.last) throw new Error('Rendered fewer hooks than expected. This may be caused by an accidental early return statement.')
    if (own.last >= 0 && hooks.cursor > own.last) throw new Error('Rendered more hooks than during the previous render.')
    own.last = hooks.cursor
    return out
  }
}
/** 요소 나무에서 그 샷을 그리는 창 몸통 요소(함수 컴포넌트, props.shotId). */
function bodyOf(node: ReactNode, shotId: string): { type: Component; props: Record<string, unknown> } | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = bodyOf(child, shotId)
      if (hit) return hit
    }
    return null
  }
  if (!isValidElement(node)) return null
  const props = node.props as Record<string, unknown>
  if (typeof node.type === 'function' && props.shotId === shotId) return { type: node.type as Component, props }
  return bodyOf(props.children as ReactNode, shotId)
}

beforeEach(() => {
  // 이 시험을 위해 지은 샷 하나 — 콘티 그림은 없다(그림 칸 없이 창을 그린다).
  data.writer.shots = [{ shotId: 'n', sceneId: 's1', shotType: 'MS', durationSeconds: 4, actionDescription: '버스가 선다', roughStoryboard: null, dialogueLines: [] }]
  data.board.cardDrawing = {}
})

describe('열린 Storyboard 샷 팝업과 사라진 샷', () => {
  // 왜: 막 더한 샷이 저장에 실패해 되돌려지거나 다른 곳에서 지워져, 팝업이 열린 채 그 샷이 보드에서 사라질 수 있다.
  //   팝업이 샷이 없을 때 일찍 빠지는 자리 뒤에서 훅을 하나 더 부르고 있어, 그때 훅 수가 줄어 화면이 오류로 깨졌다(11/27부터).
  it('창이 열린 채 샷이 사라져도 창이 오류 없이 닫힌다', () => {
    const body = bodyOf(mount(RealShotDialog as unknown as Component)({ shotId: 'n', onOpenChange: () => {} }) as ReactNode, 'n')
    expect(body).not.toBeNull()
    const render = mount(body!.type)
    expect(render(body!.props)).not.toBeNull()
    data.writer.shots = []
    let after: unknown = 'not rendered'
    expect(() => { after = render(body!.props) }).not.toThrow()
    expect(after).toBeNull()
  })
})
