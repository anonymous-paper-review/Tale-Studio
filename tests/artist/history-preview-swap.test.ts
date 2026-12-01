// Artist 인물 카드에서 지난 칸을 옮겨 가며 미리 볼 때, 앞 칸의 원본 그림이 새 칸의 미리 보기 위에 남지 않는다 (검토 hist2-review 2회차 F2, 2026-12-02)
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand/vanilla'

// 이 파일은 React 훅을 꾸며 두고 미리 보기 자리를 함수로 불러 그 안의 그림 요소를 직접 본다 — 칸이 바뀔 때 그림 요소를 새로 만드는지(key)는 그려진 글자에는 남지 않는다.
const preview = vi.hoisted(() => ({ card: null as unknown }))
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useCallback: (callback: unknown) => callback,
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  useDebugValue: () => {},
  // 카드가 내려받는 미리 보기 값(HistoryPreviewContext) — 시험이 고른 칸.
  useContext: () => preview.card,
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

import { ThumbImage } from '@/components/thumb-image'
import { HistoryPreviewCover, type VersionStripCard } from '@/components/version-history/version-history-hover'
import { useLocaleStore } from '@/stores/locale-store'

type Element = ReactElement<Record<string, unknown>>
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elements(node.props.children as ReactNode)]
}
/** 그 칸을 미리 보는 인물 카드의 그림 자리 — 밑에 깔린 작은 그림과 위에 겹친 원본. */
function cover(card: VersionStripCard) {
  preview.card = card
  const tree = elements((HistoryPreviewCover as unknown as (props: Record<string, unknown>) => ReactNode)({ nameless: true, original: true }))
  return { small: tree.find((el) => el.type === ThumbImage)!, original: tree.find((el) => el.type === 'img')! }
}

const older: VersionStripCard = { id: 'c1', label: '3h ago', thumbUrl: 'https://media.test/sheet-1.png' }
const newer: VersionStripCard = { id: 'c2', label: '1h ago', thumbUrl: 'https://media.test/sheet-2.png' }

beforeEach(() => useLocaleStore.setState({ locale: 'ko' }))

describe('혼자 정한 것 (리드, 검토 2회차 F2)', () => {
  it('인물 카드에서 다른 칸으로 옮기면, 앞 칸의 원본이 새 칸의 미리 보기를 덮지 않는다(새 칸 원본을 받는 동안은 새 칸 작은 그림이 보인다)', () => {
    // 왜: 원본 그림 요소를 칸이 바뀌어도 그대로 다시 쓰면, 브라우저가 새 원본을 다 받을 때까지 앞 칸 원본을 붙들고 보인다 — 운영(작은 그림 켬)에서
    //   칸 A → B 로 옮기면 B 를 받는 동안 카드에 A 가 보였다(꼬리표가 "미리보기"뿐이라 구별도 안 된다, 검토 2회차 잰 값 1.5초 지연에서 0.3초 = 앞 칸 원본).
    const first = cover(older)
    const second = cover(newer)
    // 칸마다 원본 그림 요소가 다르다(칸이 바뀌면 새로 만든다) — 앞 칸 원본은 화면에서 내려간다.
    expect(first.original.key).toBe('https://media.test/sheet-1.png')
    expect(second.original.key).toBe('https://media.test/sheet-2.png')
    expect(second.original.props.src).toBe('https://media.test/sheet-2.png')
    // 새 칸 원본을 받는 동안 밑에 보이는 것은 새 칸의 작은 그림이다.
    expect(second.small.props.src).toBe('https://media.test/sheet-2.png')
  })
})
