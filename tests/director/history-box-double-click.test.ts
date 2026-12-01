// 기록 상자의 칸을 두 번 눌러도(더블클릭) 둘째 클릭이 상자 밑으로 새지 않는다 — Director 노드 캔버스에 새 샷이 생기지 않고, 방금 연 상세가 닫히지 않는다 (검토 hist2-review 2회차 F1, 2026-12-02)
import { readFileSync } from 'node:fs'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand/vanilla'

// 이 파일은 React 훅을 꾸며 두고 부품을 함수로 불러 그 안의 요소(상자가 받는 누름 · 칸 누르기)를 직접 부른다 — history-preview 와 같은 방식.
//   빈 캔버스 클릭 · 더블클릭은 Director 페이지와 같은 차례(받을지 먼저 본다 — paneTakesClick)로 진짜 Director 저장소에 물려 부르고,
//   페이지가 정말 그 차례인지는 페이지 글에서 확인한다(페이지는 React Flow 가 있어야 그려진다).
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0 }))
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useCallback: (callback: unknown) => callback,
  useMemo: (factory: () => unknown) => factory(),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  useDebugValue: () => {},
  useState: (initial: unknown) => {
    const slot = hooks.cursor++
    if (!(slot in hooks.slots)) hooks.slots[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial
    return [hooks.slots[slot], (value: unknown) => { hooks.slots[slot] = typeof value === 'function' ? (value as (prev: unknown) => unknown)(hooks.slots[slot]) : value }]
  },
  useRef: (initial: unknown) => {
    const slot = hooks.cursor++
    if (!(slot in hooks.slots)) hooks.slots[slot] = { current: initial }
    return hooks.slots[slot]
  },
  useEffect: () => {},
  useLayoutEffect: () => {},
}))
vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla')
  const create = (initializer?: StateCreator<unknown>) => {
    if (!initializer) return create
    const store = createStore(initializer)
    return Object.assign((selector?: (state: unknown) => unknown) =>
      selector ? selector(store.getState()) : store.getState(), store)
  }
  return { create }
})

import { VersionHistoryHover, VersionStrip, type VersionStripCard } from '@/components/version-history/version-history-hover'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { msSinceHistoryBoxPress } from '@/components/version-history/box-press'
import { BOX_PRESS_PANE_GUARD_MS, paneTakesClick } from '@/features/director/canvas-interaction'
import { useDirectorCanvasStore as director } from '@/stores/director-store'
import { useLocaleStore } from '@/stores/locale-store'

type Element = ReactElement<Record<string, unknown>>
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elements(node.props.children as ReactNode)]
}

let shotId: string
let take1: string
let take2: string
/** 노드 보기 영상 카드의 기록 상자 — 지금 Take 2 + 지난 Take 1. 칸을 누르면 영상 카드가 하듯 그 Take 의 샷 상세(영상 탭)를 연다. */
function render(): Element[] {
  hooks.cursor = 0
  const cards: VersionStripCard[] = [
    { id: take2, label: 'Take 2', thumbUrl: null, videoUrl: 'https://media.test/take-2.mp4', current: true },
    { id: take1, label: 'Take 1', thumbUrl: null, videoUrl: 'https://media.test/take-1.mp4' },
  ]
  return elements((VersionHistoryHover as unknown as (props: Record<string, unknown>) => ReactNode)({
    cards, more: 0, children: 'card',
    onOpen: (takeId: string) => director.getState().openShotDetail(takeId, 'video'),
    onMore: () => director.getState().openShotDetail(take2, 'video'),
  }))
}
const box = () => render().find((el) => el.type === HoverCard)!
const isOpen = () => box().props.open === true
const content = () => render().find((el) => el.type === HoverCardContent)!
/** 카드에 마우스를 올려 상자를 열고, 상자가 화면에 붙는다. frame = 상자를 감싼 틀. */
function openBox() {
  const card = { getBoundingClientRect: () => ({ top: 200, bottom: 400, left: 700, width: 300 }), contains: () => true, parentElement: null, dispatchEvent: () => true }
  const trigger = render().find((el) => el.type === HoverCardTrigger)!
  ;(trigger.props.onPointerEnter as (event: unknown) => void)({ currentTarget: card, target: card, preventDefault: () => {} })
  ;(box().props.onOpenChange as (open: boolean) => void)(true)
  const frame = { style: {} as Record<string, string> }
  const attached = content().props.ref as ((node: unknown) => unknown) | undefined
  attached?.({ parentElement: frame, addEventListener: () => {}, removeEventListener: () => {} })
  return { frame }
}
/** 마우스 사건 흉내 — 번짐을 막았는지 센다. */
const pointer = () => ({ stopped: 0, stopPropagation() { this.stopped += 1 } })
/** 상자 안을 누른다(누름) — 칸 · 틈 어디든 상자가 받는다. */
const pressBox = () => (content().props.onPointerDown as (event: unknown) => void)(pointer())
/** 상자의 index 번째 칸을 누른다(클릭). */
function clickCell(index: number) {
  const strip = render().find((el) => el.type === VersionStrip)!
  const buttons = elements((VersionStrip as unknown as (props: Record<string, unknown>) => ReactNode)(strip.props)).filter((el) => el.type === 'button' && el.props['data-testid'] === 'version-strip-card')
  ;(buttons[index]!.props.onClick as () => void)()
}

let menuClosed = 0
/** 빈 캔버스에 떨어진 클릭 — Director 페이지와 같은 차례: 받을지 먼저 보고, 받으면 고름을 풀고 연 상세 · 메뉴를 닫는다. */
function clickPane() {
  if (!paneTakesClick(msSinceHistoryBoxPress())) return
  director.getState().selectNode(null)
  director.getState().selectEdge(null)
  director.getState().closeShotDetail()
  menuClosed += 1
}
/** 빈 캔버스에 떨어진 더블클릭 — Director 페이지와 같은 차례: 받을지 먼저 보고, 받으면 그 자리에 새 샷을 만들어 고른다. */
function doubleClickPane() {
  if (!paneTakesClick(msSinceHistoryBoxPress())) return
  const id = director.getState().addShotNode(null, { x: 900, y: 600 })
  if (id) director.getState().selectNode(id)
}
const nodeCount = () => director.getState().nodes.length
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)

let clock = Date.parse('2026-12-02T03:00:00Z')
beforeEach(() => {
  hooks.slots = []
  hooks.cursor = 0
  menuClosed = 0
  // 시험마다 한참 뒤의 때에서 시작한다 — 앞 시험에서 상자를 누른 때가 이 시험에 묻어 오지 않게.
  clock += 3_600_000
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(clock)
  vi.stubGlobal('window', { innerWidth: 1440, innerHeight: 900 })
  director.setState({
    projectId: 'box-double-click', nodes: [], edges: [], popupNodeId: null, selectedNodeId: null, selectedEdgeId: null, detailNodeId: null, detailVersionId: null,
    viewMode: 'node', pickedShotIds: [],
  })
  shotId = director.getState().addShotNode(null, { x: 0, y: 0 })
  director.getState().updateNodeData<'shot'>(shotId, { label: 'Shot 1', writerShotId: 'w1' })
  take1 = director.getState().addVideoTake(shotId)!
  take2 = director.getState().addVideoTake(shotId)!
  director.setState({ selectedNodeId: null, detailNodeId: null })
  useLocaleStore.setState({ locale: 'ko' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('혼자 정한 것 (리드, 검토 2회차 F1)', () => {
  it('닫히는 기록 상자도 전처럼 마우스를 받아, 지난 칸을 빨리 두 번 눌러도 둘째 클릭이 상자 밑 화면에 떨어지지 않는다', () => {
    // 왜: 상자는 칸을 누르면 닫히는데, 닫히는 0.15초 동안 마우스를 안 받게 했더니(r1) 빠른 더블클릭의 둘째 클릭이 상자 밑 Director 캔버스에 떨어져
    //   방금 연 상세가 닫히고 새 샷이 생겼다(12/02 화면 확인: 클릭 사이 70 · 120ms 에서 노드 6 → 7). 닫히는 상자가 전처럼 받으면 둘째 클릭은 칸이 받는다.
    const { frame } = openBox()
    pressBox()
    clickCell(1)
    expect(isOpen()).toBe(false)
    expect(director.getState().detailNodeId).toBe(take1)
    // 닫히는 상자: 마우스를 안 받게 하는 표시가 없고, 상자를 감싼 틀도 건드리지 않는다.
    expect(String(content().props.className)).not.toContain('pointer-events-none')
    expect(frame.style.pointerEvents).toBeUndefined()
    // 둘째 클릭도 그 칸이 받는다 — 같은 Take 의 상세를 다시 여는 것뿐이다(다른 일은 일어나지 않는다).
    const count = nodeCount()
    pressBox()
    clickCell(1)
    expect(director.getState().detailNodeId).toBe(take1)
    expect(nodeCount()).toBe(count)
    // 상자가 받은 누름 · 클릭 · 더블클릭은 카드 · 캔버스로 번지지 않는다.
    for (const name of ['onPointerDown', 'onClick', 'onDoubleClick']) {
      const event = pointer()
      ;(content().props[name] as (event: unknown) => void)(event)
      expect(event.stopped, name).toBe(1)
    }
  })

  it('Director 노드 보기에서 기록 상자의 칸을 두 번 눌러도 캔버스에 새 샷이 생기지 않고, 연 상세가 닫히지 않는다', () => {
    // 왜: 느리게 두 번 누르면(클릭 사이 0.25초 이상) 둘째 클릭 때는 상자가 이미 사라져 그 자리 밑의 빈 캔버스가 받는다 — 빈 캔버스 클릭은 상세를 닫고,
    //   빈 캔버스 더블클릭은 새 샷을 만든다(12/02 화면 확인: 250 · 400ms 에서 노드 6 → 7, 상세가 새 샷 것으로 바뀜. 운영에도 있던 구멍).
    //   둘째 클릭의 클릭 수는 브라우저마다 달라, 상자 안을 누른 때부터 0.8초 안에 빈 캔버스에 떨어진 클릭 · 더블클릭을 받지 않는다.
    openBox()
    pressBox()
    clickCell(1)
    expect(director.getState().detailNodeId).toBe(take1)
    director.getState().togglePickedShot(shotId)
    const count = nodeCount()
    // 0.4초 뒤 둘째 클릭이 빈 캔버스에 떨어진다 — 클릭, 이어 더블클릭.
    later(400)
    clickPane()
    doubleClickPane()
    expect(nodeCount()).toBe(count)
    expect(director.getState().detailNodeId).toBe(take1)
    // 고름 · 메뉴도 그대로 둔다.
    expect(director.getState().pickedShotIds).toEqual([shotId])
    expect(director.getState().selectedNodeId).toBeNull()
    expect(menuClosed).toBe(0)
    // 0.8초가 되기 직전까지 같다.
    later(BOX_PRESS_PANE_GUARD_MS - 400 - 1)
    clickPane()
    doubleClickPane()
    expect(nodeCount()).toBe(count)
    expect(director.getState().detailNodeId).toBe(take1)
    expect(BOX_PRESS_PANE_GUARD_MS).toBe(800)
    // Director 페이지의 빈 캔버스 클릭 · 더블클릭이 맨 앞에서 이것을 본다 — 고름 풀기 · 상세 닫기 · 새 샷 만들기보다 먼저.
    const page = readFileSync('src/app/studio/director/page.tsx', 'utf8')
    const guard = 'if (!paneTakesClick(msSinceHistoryBoxPress())) return'
    const click = page.slice(page.indexOf('onPaneClick={() => {'))
    expect(click.indexOf(guard)).toBeGreaterThan(-1)
    expect(click.indexOf(guard)).toBeLessThan(click.indexOf('selectNode(null)'))
    const twice = page.slice(page.indexOf('const onPaneDoubleClick = useCallback('))
    expect(twice.indexOf(guard)).toBeGreaterThan(-1)
    expect(twice.indexOf(guard)).toBeLessThan(twice.indexOf('addShotNode('))
  })

  it('기록 상자를 누른 지 0.8초가 지나면, 빈 캔버스 클릭은 전처럼 상세를 닫고 더블클릭은 새 샷을 만든다', () => {
    // 왜: 상세를 연 뒤 빈 캔버스를 눌러 닫는 것은 늘 쓰는 길이다 — 상자를 누른 직후의 떨어진 클릭만 가려내고, 그 뒤에는 막지 않는다.
    openBox()
    pressBox()
    clickCell(1)
    const count = nodeCount()
    later(BOX_PRESS_PANE_GUARD_MS)
    clickPane()
    expect(director.getState().detailNodeId).toBeNull()
    expect(menuClosed).toBe(1)
    doubleClickPane()
    expect(nodeCount()).toBe(count + 1)
    // 받을지는 누른 뒤 지난 시간으로만 정한다: 0.8초 안이면 안 받고, 0.8초부터 받는다.
    expect([0, 399, 799].map((ms) => paneTakesClick(ms))).toEqual([false, false, false])
    expect([800, 5000].map((ms) => paneTakesClick(ms))).toEqual([true, true])
  })

  it('기록 상자를 누르지 않고 빈 캔버스를 두 번 누르면 전처럼 새 샷이 생긴다', () => {
    // 왜: 정상 경로 고정 — 빈 캔버스 더블클릭으로 이미지 노드를 만드는 것(8/31)과 빈 캔버스 클릭으로 상세를 닫는 것은 그대로다.
    director.getState().openShotDetail(take1, 'video')
    const count = nodeCount()
    clickPane()
    expect(director.getState().detailNodeId).toBeNull()
    expect(menuClosed).toBe(1)
    clickPane()
    doubleClickPane()
    expect(nodeCount()).toBe(count + 1)
    const made = director.getState().nodes.at(-1)!
    expect(director.getState().selectedNodeId).toBe(made.id)
    // 상자를 누른 적이 없거나(null) 누른 지 한참 됐으면 늘 받는다.
    expect(paneTakesClick(null)).toBe(true)
    expect(paneTakesClick(msSinceHistoryBoxPress())).toBe(true)
  })
})
