// 기록 상자의 지난 칸에 마우스를 올리면 카드가 그 판을 미리 보이고, 지금 칸에 올리거나 상자를 떠나면 지금 판으로 돌아온다 — 올리는 것만으로는 아무것도 바뀌지 않는다 (오너 2026-12-02)
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand/vanilla'

// 이 파일은 React 훅을 꾸며 두고 부품을 함수로 불러 그 안의 요소(칸의 마우스 올림 처리 · 카드에 내려 주는 미리 보기 값)를 직접 부른다 — history-box-hold 와 같은 방식.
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

import { HistoryPreviewContext, VersionHistoryHover, VersionStrip, type VersionStripCard } from '@/components/version-history/version-history-hover'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { useLocaleStore } from '@/stores/locale-store'

type Element = ReactElement<Record<string, unknown>>
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elements(node.props.children as ReactNode)]
}

const cards: VersionStripCard[] = [
  { id: 'job-3', label: 'v3', thumbUrl: 'https://media.test/v3-s.png', current: true },
  { id: 'job-2', label: 'v2', thumbUrl: 'https://media.test/v2-s.png' },
  { id: 'job-1', label: 'v1', thumbUrl: 'https://media.test/v1-s.png' },
]
let opened: string[] = []
let more = 0
/** 카드를 감싼 기록 상자를 한 번 그린다(훅 자리를 처음부터). */
function render(): Element[] {
  hooks.cursor = 0
  return elements((VersionHistoryHover as unknown as (props: Record<string, unknown>) => ReactNode)({
    cards, more: 2, onOpen: (id: string) => opened.push(id), onMore: () => { more += 1 }, children: 'card',
  }))
}
const hover = () => render().find((el) => el.type === HoverCard)!
const isOpen = () => hover().props.open === true
const change = (next: boolean) => (hover().props.onOpenChange as (open: boolean) => void)(next)
/** 카드(그림 자리)가 받는 미리 보기 값 — 미리 보는 판, 없으면 null. */
const previewing = () => (render().find((el) => el.type === HistoryPreviewContext.Provider)!.props.value as VersionStripCard | null)?.id ?? null
/** 상자 안 칸들 — 상자가 칸 부품에 준 값으로 칸 부품을 불러 단추를 꺼낸다. */
function cells(): { buttons: Element[]; moreButton: Element | undefined } {
  const strip = render().find((el) => el.type === VersionStrip)!
  const tree = elements((VersionStrip as unknown as (props: Record<string, unknown>) => ReactNode)(strip.props))
  return {
    buttons: tree.filter((el) => el.type === 'button' && el.props['data-testid'] === 'version-strip-card'),
    moreButton: tree.find((el) => el.type === 'button' && el.props['data-testid'] === 'version-strip-more'),
  }
}
const enterCell = (index: number) => (cells().buttons[index]!.props.onPointerEnter as () => void)()
/** 카드에 마우스를 올려 상자를 연다. */
function openBox() {
  const card = { getBoundingClientRect: () => ({ top: 200, bottom: 400, left: 100, width: 300 }), contains: () => true }
  const trigger = render().find((el) => el.type === HoverCardTrigger)!
  ;(trigger.props.onPointerEnter as (event: unknown) => void)({ currentTarget: card, target: card, preventDefault: () => {} })
  change(true)
}

beforeEach(() => {
  hooks.slots = []
  hooks.cursor = 0
  opened = []
  more = 0
  useLocaleStore.setState({ locale: 'en' })
  vi.stubGlobal('window', { innerWidth: 1440, innerHeight: 900, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) })
})

describe('같이 정한 것', () => {
  it('기록 상자의 지난 칸에 마우스를 올리면 카드가 그 판을 미리 보인다', () => {
    // 왜: 오너 12/02 "히스토리 카드에 마우스 올리면 해당 내용들이 메인 카드에 보이게 해줘 (프리뷰 느낌으로)" — 칸은 64 정사각이라 작아서
    //   판끼리 무엇이 다른지 상세를 열기 전에는 알 수 없었다.
    openBox()
    expect(previewing()).toBeNull()
    enterCell(1)
    expect(previewing()).toBe('job-2')
    enterCell(2)
    expect(previewing()).toBe('job-1')
  })
})

describe('혼자 정한 것', () => {
  it('지금 칸에 마우스를 올리면 카드는 지금 판으로 돌아온다', () => {
    // 왜: 지금 칸은 카드가 원래 보이던 판이다 — 그 위에서도 지난 판이 남아 있으면 어느 것이 지금 판인지 헷갈린다(d1202 혼자 정한 것 c).
    openBox()
    enterCell(1)
    expect(previewing()).toBe('job-2')
    enterCell(0)
    expect(previewing()).toBeNull()
  })

  it('마우스가 상자를 떠나거나 상자가 닫히면 카드는 지금 판으로 돌아온다', () => {
    // 왜: 미리 보기는 마우스를 올린 동안만이다 — 떠난 뒤에도 지난 판이 남으면 그 판을 채택한 것으로 읽힌다(d1202 혼자 정한 것 c · g).
    openBox()
    enterCell(1)
    const content = render().find((el) => el.type === HoverCardContent)!
    ;(content.props.onPointerLeave as () => void)()
    expect(previewing()).toBeNull()
    // 상자가 닫힐 때도(마우스가 카드와 상자 밖으로).
    enterCell(2)
    expect(previewing()).toBe('job-1')
    change(false)
    expect(isOpen()).toBe(false)
    expect(previewing()).toBeNull()
    // 다시 열었을 때 예전에 보던 판이 남아 있지 않다.
    openBox()
    expect(previewing()).toBeNull()
  })

  it('칸 사이 틈이나 상자 빈 곳, +N 위에서는 마지막으로 올린 판을 그대로 미리 보인다', () => {
    // 왜: 칸 사이 6px 틈을 지날 때마다 지금 판으로 돌아갔다 오면 카드 그림이 깜박인다(d1202 혼자 정한 것 c).
    openBox()
    enterCell(1)
    const { buttons, moreButton } = cells()
    // 칸을 떠나는 것만으로는 바뀌지 않는다(칸에는 떠날 때 하는 일이 없다).
    expect(buttons[1]!.props.onPointerLeave).toBeUndefined()
    expect(moreButton).toBeTruthy()
    expect(moreButton!.props.onPointerEnter).toBeUndefined()
    expect(previewing()).toBe('job-2')
  })

  it('칸에 마우스를 올리는 것만으로는 상세가 열리거나 판이 바뀌지 않고, 누르면 지금처럼 그 판의 상세가 열린다', () => {
    // 왜: 오너 "프리뷰 느낌" — 채택은 상세의 [채택]이 한다. 마우스가 지나간 것만으로 판이 바뀌면 되돌릴 길을 모른 채 지금 그림이 바뀐다(d1202 혼자 정한 것 g).
    openBox()
    enterCell(1)
    enterCell(2)
    expect(opened).toEqual([])
    expect(more).toBe(0)
    expect(isOpen()).toBe(true)
    ;(cells().buttons[2]!.props.onClick as () => void)()
    expect(opened).toEqual(['job-1'])
    // 상세를 열면 상자가 닫히고 카드는 지금 판으로 돌아온다.
    expect(isOpen()).toBe(false)
    expect(previewing()).toBeNull()
  })

  it('상자가 닫히는 동안 스친 칸은 다음에 상자를 열 때 미리 보이지 않는다', () => {
    // 왜: 칸을 눌러 상세를 열거나 상자가 닫힐 때, 상자는 0.15초 동안 화면에 남아 칸이 마우스를 받는다 — 그때 스친 칸이 남아 있다가, 다음에 카드에
    //   마우스를 올리면 칸에 올리지도 않았는데 카드가 지난 판을 보였다(검토 hist2-review r2).
    openBox()
    enterCell(1)
    ;(cells().buttons[1]!.props.onClick as () => void)()
    expect(isOpen()).toBe(false)
    // 닫히는 동안 다른 칸을 스친다 — 닫힌 상자의 칸은 미리 보기를 바꾸지 않는다.
    enterCell(2)
    expect(previewing()).toBeNull()
    openBox()
    expect(isOpen()).toBe(true)
    expect(previewing()).toBeNull()
    // 마우스가 떠나 닫히는 동안 스친 칸도 같다.
    enterCell(1)
    expect(previewing()).toBe('job-2')
    change(false)
    enterCell(2)
    openBox()
    expect(previewing()).toBeNull()
    // 열려 있는 동안에는 지금처럼 칸에 올리면 미리 보인다.
    enterCell(2)
    expect(previewing()).toBe('job-1')
  })

  it('카드를 누르면(끌기 · 고르기) 상자가 닫히고 미리 보기도 끝난다', () => {
    // 왜: 정상 경로 고정 — 카드를 누르면 상자를 닫는 지금 동작에서, 미리 보던 판이 카드에 남지 않아야 한다.
    openBox()
    enterCell(1)
    const trigger = render().find((el) => el.type === HoverCardTrigger)!
    ;(trigger.props.onPointerDown as () => void)()
    expect(isOpen()).toBe(false)
    expect(previewing()).toBeNull()
  })
})
