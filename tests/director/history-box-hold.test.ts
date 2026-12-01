// 기록 상자는 화면 아래 끝 카드에서도 화면(스크롤 칸 · 노드 캔버스)을 옮기지 않고, 열어 두는 시간 없이 마우스가 카드와 상자를 떠나면 닫힌다 (오너 2026-12-02)
import { readFileSync } from 'node:fs'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 이 파일은 React 훅을 꾸며 두고 부품을 함수로 불러 그 안의 요소(상자 열림 · 마우스 올림 처리)를 직접 부른다 — version-history-cards 와 같은 방식.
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

import * as historyBox from '@/components/version-history/version-history-hover'
import { VersionHistoryHover } from '@/components/version-history/version-history-hover'
import * as canvasInteraction from '@/features/director/canvas-interaction'
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card'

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
let shown: Array<{ id: string; label: string; thumbUrl: null; current?: boolean }> = cards
/** 상자를 한 번 그린다(훅 자리를 처음부터). */
function render(): Element[] {
  hooks.cursor = 0
  return elements((VersionHistoryHover as unknown as (props: Record<string, unknown>) => ReactNode)({
    cards: shown, more: 0, onOpen: () => {}, onMore: () => {}, children: 'card',
  }))
}
const box = () => render().find((el) => el.type === HoverCard)!
const isOpen = () => box().props.open === true
const change = (next: boolean) => (box().props.onOpenChange as (open: boolean) => void)(next)

/** 스크롤 칸 흉내 — 더 내릴 수 있는 만큼(room)이 있고, 내린 값(scrolled)을 적는다. */
type FakeScroller = { parentElement: FakeScroller | null; overflowY: string; scrollHeight: number; clientHeight: number; scrollTop: number; scrolled: number[]; scrollBy: (options: { top?: number }) => void }
function scroller(room: number, parent: FakeScroller | null = null): FakeScroller {
  const el: FakeScroller = {
    parentElement: parent, overflowY: 'auto', scrollHeight: 1000 + room, clientHeight: 1000, scrollTop: 0, scrolled: [],
    scrollBy: ({ top }) => { el.scrolled.push(top ?? 0) },
  }
  return el
}

/** 화면 아래 끝(아래 끝 880, 창 900)에 닿은 카드 — 상자(틈 6 + 높이 107 + 화면 끝 8)가 화면 아래로 101 모자란다. */
function cardAtBottom(over: { parentElement?: FakeScroller | null; dispatchEvent?: (event: Event) => boolean } = {}) {
  return {
    getBoundingClientRect: () => ({ top: 600, bottom: 880, left: 100, width: 300 }),
    contains: () => true,
    matches: () => false,
    dispatchEvent: () => true,
    parentElement: null as FakeScroller | null,
    ...over,
  }
}
function pointerEnter(card: ReturnType<typeof cardAtBottom>) {
  const trigger = render().find((el) => el.type === HoverCardTrigger)!
  ;(trigger.props.onPointerEnter as (event: unknown) => void)({ currentTarget: card, target: card, preventDefault: () => {} })
}

beforeEach(() => {
  hooks.slots = []
  hooks.cursor = 0
  shown = cards
  vi.useFakeTimers()
  vi.stubGlobal('window', { innerWidth: 1440, innerHeight: 900, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) })
  // 스크롤 칸인지는 흉내 낸 칸의 overflowY 로 본다.
  vi.stubGlobal('getComputedStyle', (el: { overflowY?: string }) => ({ overflowY: el.overflowY ?? 'visible' }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('같이 정한 것', () => {
  it('기록 상자가 화면 아래로 모자라도 카드가 든 스크롤 칸을 내리지 않는다', () => {
    // 왜: 오너 12/02 "히스토리가 해당 부분이 화면에 없으면 자동으로 아래로 스크롤되는데 안 되게 수정해줘" — 화면 아래 끝 카드에 마우스만 올려도
    //   목록이 저절로 내려가 보던 자리를 잃었다(12/02 화면 확인: Storyboard 0 → 113, Director 스토리보드 148 → 201, Artist 200 → 321).
    const page = scroller(500)
    const list = scroller(50, page)
    pointerEnter(cardAtBottom({ parentElement: list }))
    change(true)
    expect(isOpen()).toBe(true)
    expect(list.scrolled).toEqual([])
    expect(page.scrolled).toEqual([])
  })

  it('Director 노드 캔버스도 기록 상자 때문에 옮기지 않는다', () => {
    // 왜: 노드 캔버스는 스크롤 칸이 아니라 상자가 알림을 올려 보내 캔버스를 밀었다 — 아래쪽 카드에 마우스를 올릴 때마다 캔버스가 위로 밀려
    //   보던 카드가 달아났다(12/02 화면 확인: 영상 카드에서 캔버스 세로 자리 56 → -33, 지난 Take 가 없어 상자가 안 뜨는 카드도).
    const sent: Event[] = []
    pointerEnter(cardAtBottom({ dispatchEvent: (event) => { sent.push(event); event.preventDefault?.(); return false } }))
    change(true)
    expect(isOpen()).toBe(true)
    expect(sent).toEqual([])
    // 캔버스를 미는 길 자체가 없다 — 상자는 알림을 만들지 않고, 캔버스는 듣지 않는다.
    expect('REVEAL_EVENT' in historyBox).toBe(false)
    expect('revealBelow' in historyBox).toBe(false)
    expect('revealPan' in canvasInteraction).toBe(false)
    expect(readFileSync('src/app/studio/director/page.tsx', 'utf8')).not.toMatch(/REVEAL_EVENT|revealPan|version-history-reveal/)
  })
})

describe('혼자 정한 것', () => {
  it('화면 아래 끝 카드도 열어 두는 시간 없이, 마우스가 카드와 상자를 떠나면 평소처럼 닫힌다', () => {
    // 왜: 화면을 올리는 동안 닫기를 막던 0.5초는 올리지 않으니 필요 없다 — 남겨 두면 아래 끝 카드에서만 상자가 늦게 닫힌다(d1202 혼자 정한 것 f).
    pointerEnter(cardAtBottom())
    change(true)
    expect(isOpen()).toBe(true)
    // 닫기를 미루는 시계가 없다.
    expect(vi.getTimerCount()).toBe(0)
    change(false)
    expect(isOpen()).toBe(false)
  })

  it('보일 판이 하나도 없는 카드는 마우스를 올려도 상자가 열리지 않고, 지금 판 한 칸뿐인 카드는 열린다', () => {
    // 왜: 오너 12/02 "한 번도 재생성이 안 된 카드도 히스토리 뜨게(현재 버전만)" — 그림 · 영상이 아직 없는 카드는 보일 판이 없어 띄우지 않는다
    //   (빈 칸 하나짜리 상자는 고장처럼 보인다, d1202 혼자 정한 것 d).
    shown = []
    pointerEnter(cardAtBottom())
    change(true)
    expect(isOpen()).toBe(false)
    // 그 뒤 첫 그림이 생겨도(지금 판 한 칸) 마우스를 다시 올리기 전에는 상자가 저절로 뜨지 않는다.
    shown = [cards[0]!]
    expect(isOpen()).toBe(false)

    hooks.slots = []
    pointerEnter(cardAtBottom())
    change(true)
    expect(isOpen()).toBe(true)
  })
})
