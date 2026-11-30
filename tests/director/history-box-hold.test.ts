// 기록 상자를 화면 아래 끝에서 열어 화면을 올리면, 올리는 동안은 닫지 않고 다 올린 뒤 마우스가 카드에도 상자에도 없을 때만 닫는다 (d-history · 검토 rev-director 10)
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

import { REVEAL_HOLD_MS, VersionHistoryHover } from '@/components/version-history/version-history-hover'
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
/** 상자를 한 번 그린다(훅 자리를 처음부터). */
function render(): Element[] {
  hooks.cursor = 0
  return elements((VersionHistoryHover as unknown as (props: Record<string, unknown>) => ReactNode)({
    cards, more: 0, onOpen: () => {}, onMore: () => {}, children: 'card',
  }))
}
const box = () => render().find((el) => el.type === HoverCard)!
const isOpen = () => box().props.open === true
const change = (next: boolean) => (box().props.onOpenChange as (open: boolean) => void)(next)

/** 화면 아래 끝(아래 끝 880, 창 900)에 닿은 카드 — 마우스가 카드 위에 있는지(hovered)는 시험이 정한다. 스크롤 칸 없음(다리 · 칸 내리기는 다른 시험). */
function cardAtBottom(state: { hovered: boolean }) {
  return {
    getBoundingClientRect: () => ({ top: 600, bottom: 880, left: 100, width: 300 }),
    contains: () => true,
    matches: (selector: string) => selector === ':hover' && state.hovered,
    dispatchEvent: () => true,
    parentElement: null,
  }
}
function pointerEnter(card: ReturnType<typeof cardAtBottom>) {
  const trigger = render().find((el) => el.type === HoverCardTrigger)!
  ;(trigger.props.onPointerEnter as (event: unknown) => void)({ currentTarget: card, target: card, preventDefault: () => {} })
}

beforeEach(() => {
  hooks.slots = []
  hooks.cursor = 0
  vi.useFakeTimers()
  vi.stubGlobal('window', { innerWidth: 1440, innerHeight: 900, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('혼자 정한 것', () => {
  it('화면을 올린 직후 브라우저가 "카드를 떠났다"고 알려도 그동안은 상자를 닫지 않는다', () => {
    // 왜: 마우스는 그대로인데 카드가 올라가 브라우저가 "떠났다"를 먼저 알려 상자가 바로 닫혔다(12/01 Artist 화면 아래 끝 카드, 브라우저 확인).
    const hover = { hovered: true }
    pointerEnter(cardAtBottom(hover))
    change(true)
    expect(isOpen()).toBe(true)
    vi.advanceTimersByTime(REVEAL_HOLD_MS - 100)
    change(false)
    expect(isOpen()).toBe(true)
  })

  it('다 올린 뒤 마우스가 카드에도 상자에도 없으면 상자를 닫고, 카드 위에 있으면 열어 두었다가 떠날 때 닫는다', () => {
    // 왜: 올리는 동안 막아 둔 닫기를 끝나고 다시 본다 — 마우스가 다른 곳에 있으면 상자가 남지 않게(검토 rev-director 10: 판단을 소스 글이 아니라 동작으로 본다).
    const away = { hovered: false }
    pointerEnter(cardAtBottom(away))
    change(true)
    vi.advanceTimersByTime(REVEAL_HOLD_MS + 50)
    expect(isOpen()).toBe(false)

    hooks.slots = []
    const over = { hovered: true }
    pointerEnter(cardAtBottom(over))
    change(true)
    vi.advanceTimersByTime(REVEAL_HOLD_MS + 50)
    expect(isOpen()).toBe(true)
    // 다 올린 뒤의 "떠났다"는 평소처럼 닫는다.
    change(false)
    expect(isOpen()).toBe(false)
  })

  it('화면을 올릴 일이 없는 카드(아래에 자리가 있음)는 열어 두는 시간 없이 평소처럼 닫힌다', () => {
    // 왜: 정상 경로 고정 — 열어 두는 시간은 화면을 올렸을 때만이다.
    const mid = { ...cardAtBottom({ hovered: false }), getBoundingClientRect: () => ({ top: 200, bottom: 400, left: 100, width: 300 }) }
    pointerEnter(mid)
    change(true)
    expect(isOpen()).toBe(true)
    change(false)
    expect(isOpen()).toBe(false)
  })
})
