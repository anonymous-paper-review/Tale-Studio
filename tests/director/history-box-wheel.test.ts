// 기록 상자 위에서 휠을 굴리면 상자가 닫히고 그 굴림이 밑의 목록 · 노드 캔버스로 넘어가, 상자가 스크롤을 가로막지 않는다 (검토 hist2-review r1, 2026-12-02)
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 이 파일은 React 훅을 꾸며 두고 부품을 함수로 불러 그 안의 요소(상자가 다는 휠 듣개 · 상자 열림)를 직접 부른다 — history-box-hold 와 같은 방식.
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

import { VersionHistoryHover } from '@/components/version-history/version-history-hover'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'

type Element = ReactElement<Record<string, unknown>>
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elements(node.props.children as ReactNode)]
}

const cards = [
  { id: 'now', label: 'v2', thumbUrl: null, current: true },
  { id: 'job-1', label: 'v1', thumbUrl: null },
]
/** 상자를 한 번 그린다(훅 자리를 처음부터). */
function render(): Element[] {
  hooks.cursor = 0
  return elements((VersionHistoryHover as unknown as (props: Record<string, unknown>) => ReactNode)({
    cards, more: 0, onOpen: () => {}, onMore: () => {}, children: 'card',
  }))
}
const box = () => render().find((el) => el.type === HoverCard)!
const isOpen = () => box().props.open === true
const content = () => render().find((el) => el.type === HoverCardContent)!

/** 스크롤 칸 흉내 — 지금 자리(scrollTop)와 더 내릴 수 있는 끝(max)이 있고, 굴린 값(scrolled)을 적는다. */
type FakePane = { parentElement: FakePane | null; overflowY: string; overflowX: string; scrollHeight: number; clientHeight: number; scrollTop: number; scrollWidth: number; clientWidth: number; scrollLeft: number; scrolled: Array<{ top: number; left: number }>; scrollBy: (options: { top?: number; left?: number }) => void }
function scroller(over: Partial<FakePane> & { max?: number } = {}): FakePane {
  const { max = 500, ...rest } = over
  const el: FakePane = {
    parentElement: null, overflowY: 'auto', overflowX: 'hidden', scrollHeight: 1000 + max, clientHeight: 1000, scrollTop: 0, scrollWidth: 800, clientWidth: 800, scrollLeft: 0, scrolled: [],
    scrollBy: ({ top = 0, left = 0 }) => { el.scrolled.push({ top, left }) },
    ...rest,
  }
  return el
}
/** 스크롤 칸이 아닌 틀(노드 캔버스의 겉 칸 등). */
const plain = (parent: FakePane | null = null): FakePane => ({ ...scroller({ max: 0 }), overflowY: 'hidden', parentElement: parent })

/** 카드 — 다시 보낸 굴림(sent)을 적는다. taken = 카드를 담은 화면(노드 캔버스 등)이 그 굴림을 받아 처리했다. */
function card(parent: FakePane | null, taken = false) {
  const sent: Array<Record<string, unknown>> = []
  return {
    sent,
    getBoundingClientRect: () => ({ top: 200, bottom: 400, left: 100, width: 300 }),
    contains: () => true,
    dispatchEvent: (event: Event) => { sent.push(event as unknown as Record<string, unknown>); return !taken },
    parentElement: parent,
  }
}
/** 카드에 마우스를 올려 상자를 연다. */
function hoverCard(target: ReturnType<typeof card>) {
  const trigger = render().find((el) => el.type === HoverCardTrigger)!
  ;(trigger.props.onPointerEnter as (event: unknown) => void)({ currentTarget: target, target, preventDefault: () => {} })
  ;(box().props.onOpenChange as (open: boolean) => void)(true)
}
/** 카드에 마우스를 올려 상자를 열고, 상자가 화면에 붙을 때 다는 휠 듣개를 꺼낸다. */
function openBox(target: ReturnType<typeof card>) {
  hoverCard(target)
  const frame = { style: {} as Record<string, string> }
  const listeners: Record<string, { fn: (event: unknown) => void; options: unknown }> = {}
  const node = { parentElement: frame, addEventListener: (type: string, fn: (event: unknown) => void, options: unknown) => { listeners[type] = { fn, options } }, removeEventListener: () => {} }
  ;(content().props.ref as (node: unknown) => unknown)(node)
  return { frame, listeners }
}
/** 상자 위에서 굴린 휠 하나. */
function wheel(listeners: Record<string, { fn: (event: unknown) => void }>, over: Record<string, unknown> = {}) {
  const event = {
    deltaX: 0, deltaY: 120, deltaMode: 0, clientX: 300, clientY: 470, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
    prevented: 0, preventDefault() { this.prevented += 1 }, stopped: 0, stopPropagation() { this.stopped += 1 }, ...over,
  }
  listeners.wheel!.fn(event)
  return event
}

beforeEach(() => {
  hooks.slots = []
  hooks.cursor = 0
  vi.stubGlobal('window', { innerWidth: 1440, innerHeight: 900 })
  // 스크롤 칸인지는 흉내 낸 칸의 overflow 로 본다.
  vi.stubGlobal('getComputedStyle', (el: { overflowY?: string; overflowX?: string }) => ({ overflowY: el.overflowY ?? 'visible', overflowX: el.overflowX ?? 'visible' }))
  // 시험 환경(node)에는 WheelEvent 가 없다 — 다시 보내는 굴림의 값만 담는 흉내.
  vi.stubGlobal('WheelEvent', class { type: string; constructor(type: string, init: Record<string, unknown>) { this.type = type; Object.assign(this, init) } })
})
afterEach(() => vi.unstubAllGlobals())

describe('혼자 정한 것 (리드, 검토 r1)', () => {
  it('기록 상자 위에서 휠을 굴리면 상자가 닫히고, 그 굴림만큼 카드가 든 목록이 굴러간다', () => {
    // 왜: 상자는 화면 맨 위 층에 따로 떠 있어 그 위의 휠은 목록에 닿지 않는다 — 카드 위에서 굴리던 손이, 카드를 따라 올라온 상자 위에 놓이면 목록이 멈추고
    //   마우스를 치워야 다시 굴러갔다(검토 r1). 한 칸 상자가 생겨 그림이 있는 카드 전부에서 생긴다.
    const list = scroller()
    const target = card(list)
    const { listeners } = openBox(target)
    expect(isOpen()).toBe(true)
    const event = wheel(listeners)
    expect(isOpen()).toBe(false)
    expect(list.scrolled).toEqual([{ top: 120, left: 0 }])
    // 브라우저가 따로 굴리지 않게 막는다 — 브라우저가 상자 밑 목록을 직접 굴릴 때도 두 번 굴러가지 않는다. 막으려면 막을 수 있는 듣개여야 한다.
    expect(event.prevented).toBe(1)
    expect(listeners.wheel!.options).toMatchObject({ passive: false })
    // 상자가 받은 굴림은 여기서 끝낸다 — 밑으로는 카드에 다시 보낸 것 하나만 간다(화면의 휠 듣개가 같은 굴림을 두 번 받지 않게).
    expect(event.stopped).toBe(1)
    // 위로 굴릴 때도.
    hooks.slots = []
    const up = scroller({ scrollTop: 300 })
    wheel(openBox(card(up)).listeners, { deltaY: -80 })
    expect(up.scrolled).toEqual([{ top: -80, left: 0 }])
    // 줄 단위로 오는 휠(3줄)은 줄 높이를 곱해 굴린다.
    hooks.slots = []
    const lines = scroller()
    wheel(openBox(card(lines)).listeners, { deltaY: 3, deltaMode: 1 })
    expect(lines.scrolled).toEqual([{ top: 48, left: 0 }])
    // 가까운 칸이 그 방향으로 더 못 굴리면 바깥 칸이 굴러간다.
    hooks.slots = []
    const page = scroller()
    const inner = scroller({ max: 200, scrollTop: 200, parentElement: page })
    wheel(openBox(card(inner)).listeners)
    expect(inner.scrolled).toEqual([])
    expect(page.scrolled).toEqual([{ top: 120, left: 0 }])
  })

  it('노드 캔버스에서는 상자 위 굴림을 카드에 다시 보내 캔버스가 옮겨지고, 목록은 따로 굴리지 않는다', () => {
    // 왜: 노드 캔버스는 스크롤 칸이 아니라 휠을 직접 듣고 옮긴다 — 상자 위의 휠은 캔버스에 닿지 않아, 상자가 마우스 밑에 놓이면 캔버스가 멈췄다
    //   (12/02 화면 확인: 굴림 100 넷에 50 · 0 · 0 · 0). 같은 굴림을 카드에 다시 보내면 캔버스가 평소처럼 듣는다.
    const outer = scroller()
    const target = card(plain(outer), true)
    const { listeners } = openBox(target)
    wheel(listeners, { deltaX: 4 })
    expect(isOpen()).toBe(false)
    expect(target.sent).toHaveLength(1)
    expect(target.sent[0]).toMatchObject({ type: 'wheel', bubbles: true, cancelable: true, deltaX: 4, deltaY: 120, deltaMode: 0, clientX: 300, clientY: 470, ctrlKey: false })
    // 캔버스가 받았으면 목록까지 굴리지 않는다(두 번 움직이지 않게).
    expect(outer.scrolled).toEqual([])
  })

  it('상자가 닫히는 동안에도 들어온 굴림은 밑으로 넘긴다', () => {
    // 왜: 상자는 닫힐 때 0.15초 동안 화면에 남아 전처럼 마우스를 받는다(안 받게 하면 칸을 두 번 누를 때 둘째 클릭이 밑으로 샌다 — 검토 2회차 F1).
    //   그동안 상자에 온 굴림도 넘겨야 목록이 끊기지 않는다. 이어진 굴림은 브라우저가 처음 닿은 상자에 계속 보내기도 한다(검토 r1).
    const list = scroller()
    const { listeners } = openBox(card(list))
    wheel(listeners)
    expect(isOpen()).toBe(false)
    wheel(listeners, { deltaY: 60 })
    expect(list.scrolled).toEqual([{ top: 120, left: 0 }, { top: 60, left: 0 }])
  })

  it('Ctrl 을 누른 굴림(확대 몸짓)은 카드에 넘기기만 하고 목록은 굴리지 않는다', () => {
    // 왜: Ctrl+휠(트랙패드 두 손가락 벌리기도 이렇게 온다)은 스크롤이 아니라 보드 축척 · 캔버스 확대다 — 목록을 굴리면 확대하려던 손에 화면이 딸려 간다.
    //   카드에 넘기면 보드 · 캔버스가 평소처럼 받는다.
    const list = scroller()
    const target = card(list)
    const { listeners } = openBox(target)
    wheel(listeners, { ctrlKey: true })
    expect(isOpen()).toBe(false)
    expect(target.sent).toHaveLength(1)
    expect(target.sent[0]).toMatchObject({ type: 'wheel', ctrlKey: true })
    expect(list.scrolled).toEqual([])
  })

  it('⌘ 를 누른 굴림은 카드 위에서처럼 목록을 굴린다', () => {
    // 왜: 확대 몸짓은 Ctrl 뿐이다 — 카드 위에서는 ⌘ 를 누른 채 굴려도 목록이 굴러가는데, 상자 위에서만 상자가 닫히고 목록이 멈췄다(검토 2회차 참고 4).
    const list = scroller()
    const target = card(list)
    const { listeners } = openBox(target)
    wheel(listeners, { metaKey: true })
    expect(isOpen()).toBe(false)
    expect(target.sent[0]).toMatchObject({ type: 'wheel', metaKey: true })
    expect(list.scrolled).toEqual([{ top: 120, left: 0 }])
    // 화면(보드 · 캔버스)이 ⌘ 굴림을 받아 처리했으면 목록까지 굴리지 않는다 — 다른 굴림과 같은 규칙.
    hooks.slots = []
    const outer = scroller()
    const taken = card(plain(outer), true)
    wheel(openBox(taken).listeners, { metaKey: true })
    expect(taken.sent).toHaveLength(1)
    expect(outer.scrolled).toEqual([])
  })

  it('카드 위에서 굴려 목록이 굴러가는 것만으로는 상자를 닫지 않는다', () => {
    // 왜: 정상 경로 고정(고치기 전에도 이렇게 동작한다) — 목록이 굴러갈 때마다 닫으면, 화면 아래 끝 카드의 상자를 목록을 직접 내려서 보는 길이 없어진다
    //   (d1202 혼자 정한 것 e). 상자는 카드를 따라가고, 상자 위에서 굴릴 때만 닫힌다.
    const list = scroller()
    hoverCard(card(list))
    const trigger = render().find((el) => el.type === HoverCardTrigger)!
    expect(trigger.props.onWheel).toBeUndefined()
    expect(trigger.props.onScroll).toBeUndefined()
    expect(content().props.updatePositionStrategy).toBe('always')
    expect(isOpen()).toBe(true)
    expect(list.scrolled).toEqual([])
  })
})
