// Director 스토리보드 카드 · 노드형 샷 노드 · 노드형 영상 카드는 같은 기록 상자 부품으로 감싸여, 마우스를 올리면 그 아래에 지금 판과 지난 판이 뜨고(지금 판뿐이어도 한 칸) 누르면 그 판의 상세가 열리며, 그림 자리가 미리 보는 판을 보인다 (오너 2026-11-26 D2 · 2026-12-01 · 2026-12-02)
import { readFileSync } from 'node:fs'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand/vanilla'

// 이 파일은 React 훅을 꾸며 두고 부품을 함수로 불러 그 안의 요소(지난 판 부품과 그 값)를 본다 — detail-open.test.ts 와 같은 방식.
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
    return [hooks.slots[slot], (value: unknown) => { hooks.slots[slot] = value }]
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
vi.mock('@xyflow/react', () => ({ Handle: () => null, NodeToolbar: () => null, Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' } }))
vi.mock('@/lib/billing/use-take-balance', () => ({
  useTakeBalance: () => ({ balance: 100, mode: 'shadow', loading: false, failed: false }),
}))
vi.mock('@/lib/generation-queue', async (original) => ({
  ...await original<typeof import('@/lib/generation-queue')>(),
  useActiveGenerationJobs: () => [],
  useGenerationQueueStatus: () => 'ready',
}))

import { ShotNode } from '@/features/director/canvas-nodes/ShotNode'
import { VideoNode } from '@/features/director/canvas-nodes/VideoNode'
import { HistoryBoxRoom, HistoryPreviewContext, HistoryPreviewCover, VersionHistoryHover, VersionStrip, type VersionStripCard } from '@/components/version-history/version-history-hover'
import { HoverCard } from '@/components/ui/hover-card'
import { BaseNode } from '@/features/director/canvas-nodes/BaseNode'
import { collapseVideoCards } from '@/lib/director/video-card-stack'
import { StoryboardGridView } from '@/features/director/canvas-views/StoryboardGridView'
import { withStoryboardVersion } from '@/lib/director/storyboard-image-versions'
import { useDirectorCanvasStore as director } from '@/stores/director-store'
import { useLocaleStore } from '@/stores/locale-store'
import type { StoryboardImage, VideoNodeData } from '@/types/director'

type Element = ReactElement<Record<string, unknown>>
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elements(node.props.children as ReactNode)]
}
const named = (name: string) => (node: Element) => typeof node.type === 'function' && node.type.name === name
const call = (element: Element) => elements((element.type as (props: Record<string, unknown>) => ReactNode)(element.props))

function renderShotNode(id: string): Element[] {
  hooks.cursor = 0
  const data = director.getState().nodes.find((node) => node.id === id)!.data
  const impl = (ShotNode as unknown as { type: (props: Record<string, unknown>) => ReactNode }).type
  return elements(impl({ id, data, selected: false }))
}
function renderVideoNode(id: string): Element[] {
  hooks.cursor = 0
  const data = director.getState().nodes.find((node) => node.id === id)!.data
  const impl = (VideoNode as unknown as { type: (props: Record<string, unknown>) => ReactNode }).type
  return elements(impl({ id, data, selected: false }))
}
/** 스토리보드 보기의 그 샷 카드 — 보드를 그리고 그 안의 카드 부품을 부른다. */
function renderCard(id: string): Element[] {
  hooks.cursor = 0
  const board = elements((StoryboardGridView as (props: Record<string, unknown>) => ReactNode)({ zoomLevel: 3, onZoomLevelChange: () => {} }))
  const cell = board.find((el) => named('ShotCell')(el) && (el.props.node as { id: string }).id === id)
  expect(cell, 'shot card').toBeTruthy()
  return call(cell!)
}
/** 요소 나무에서 match 에 맞는 요소를 담은 부모 요소를 찾는다(없으면 null). */
function parentOf(root: ReactNode, match: (el: Element) => boolean, parent: Element | null = null): Element | null {
  if (Array.isArray(root)) {
    for (const child of root) {
      const hit = parentOf(child, match, parent)
      if (hit) return hit
    }
    return null
  }
  if (!isValidElement<Record<string, unknown>>(root)) return null
  if (match(root)) return parent
  return parentOf(root.props.children as ReactNode, match, root)
}
/** 그림 자리 — 미리 보기 덮개를 담은 칸과, 그 칸의 자식 요소들(차례대로). */
function previewSlot(tree: Element[]): { slot: Element; kids: Element[]; at: number } {
  const hover = hoverOf(tree)
  const slot = parentOf(hover.props.children as ReactNode, (el) => el.type === HistoryPreviewCover)
  expect(slot, 'picture slot').toBeTruthy()
  const kids = (Array.isArray(slot!.props.children) ? (slot!.props.children as ReactNode[]).flat() : [slot!.props.children]).filter((kid): kid is Element => isValidElement(kid))
  return { slot: slot!, kids, at: kids.findIndex((kid) => kid.type === HistoryPreviewCover) }
}
const hoverOf = (tree: Element[]) => tree.find(named('VersionHistoryHover'))!
/** 카드를 감싼 기록 상자를 따로 그려(훅 자리는 카드와 겹치지 않는 뒤쪽 칸) 그 안의 요소를 낸다 — 상자를 열고 칸에 마우스를 올려 보려고. */
function drawBox(hover: Element): Element[] {
  hooks.cursor = 400
  return elements((VersionHistoryHover as unknown as (props: Record<string, unknown>) => ReactNode)(hover.props))
}
/** 그 상자를 열거나 닫는다(카드에 마우스를 올림 · 떠남). */
const setBoxOpen = (hover: Element, open: boolean) => (drawBox(hover).find((el) => el.type === HoverCard)!.props.onOpenChange as (open: boolean) => void)(open)
/** 열린 상자의 index 번째 칸에 마우스를 올린다. */
function enterBoxCell(hover: Element, index: number) {
  const strip = drawBox(hover).find((el) => el.type === VersionStrip)!
  hooks.cursor = 700
  const buttons = elements((VersionStrip as unknown as (props: Record<string, unknown>) => ReactNode)(strip.props)).filter((el) => el.type === 'button' && el.props['data-testid'] === 'version-strip-card')
  ;(buttons[index]!.props.onPointerEnter as () => void)()
}
/** 카드의 그림 자리가 받는 미리 보기 판(없으면 null). */
const boxPreview = (hover: Element) => (drawBox(hover).find((el) => el.type === HistoryPreviewContext.Provider)!.props.value as VersionStripCard | null)?.id ?? null
const labels = (hover: Element) => (hover.props.cards as Array<{ label: string }>).map((card) => card.label)
const currents = (hover: Element) => (hover.props.cards as Array<{ current?: boolean }>).map((card) => card.current === true)

const version = (n: number) => ({
  id: `job-${n}`,
  url: `https://media.test/v${n}-s.png`,
  frames: { start: `https://media.test/v${n}-s.png`, direction: `https://media.test/v${n}-d.png`, end: `https://media.test/v${n}-e.png` },
  generatedAt: n,
  source: 'generated' as const,
})
function made(count: number): StoryboardImage {
  let image: StoryboardImage | null = null
  for (let n = 1; n <= count; n++) image = withStoryboardVersion(image, version(n), { select: true })
  return image!
}
function done(shot: string, n: number, over: Partial<VideoNodeData> = {}): string {
  const id = director.getState().addVideoTake(shot)!
  director.getState().updateNodeData<'video'>(id, {
    takeNumber: n, status: 'completed', lastAttemptStatus: 'completed', videoUrl: `https://media.test/take-${n}.mp4`,
    createdAt: `2026-11-26T0${n}:00:00Z`, lastAttemptAt: `2026-11-26T0${n}:00:00Z`, ...over,
  })
  return id
}

let shotId: string
beforeEach(() => {
  hooks.slots = []
  hooks.cursor = 0
  director.setState({
    projectId: 'history-cards', nodes: [], edges: [], popupNodeId: null, selectedNodeId: null, detailNodeId: null, detailVersionId: null,
    videoBatchBusy: false, videoBatchProgress: null, videoBatchQueue: null, videoBatchCancelled: false, realBatchBusy: false,
    viewMode: 'storyboard', storyboardMediaMode: 'real', statusFilter: 'all', pickedShotIds: [],
  })
  shotId = director.getState().addShotNode(null, { x: 0, y: 0 })
  director.getState().updateNodeData<'shot'>(shotId, { label: 'Shot 1', writerShotId: 'w1', storyboardImage: made(7) })
  useLocaleStore.setState({ locale: 'en' })
})

describe('같이 정한 것', () => {
  it('노드형 샷 노드에 마우스를 올리면 노드 아래에 지금 판과 지난 이미지 판이 5칸까지 뜨고, 누르면 왼쪽 상세가 그 판을 먼저 보인다', () => {
    // 왜: 오너 D2 "이미지/영상 호버링하면 과거 이력 아래에 뜨기 (5개까지)" · 12/01 "지금 버전도 5개의 리스트에 포함" — 노드형에서도 지난 이미지 판은 캔버스에 보이지 않는다.
    const hover = hoverOf(renderShotNode(shotId))
    expect(labels(hover)).toEqual(['v7', 'v6', 'v5', 'v4', 'v3'])
    expect(currents(hover)).toEqual([true, false, false, false, false])
    expect(hover.props.more).toBe(2)
    ;(hover.props.onOpen as (id: string) => void)('job-2')
    expect(director.getState()).toMatchObject({ detailNodeId: shotId, detailTab: 'image', detailVersionId: 'job-2' })
    ;(hover.props.onMore as () => void)()
    expect(director.getState()).toMatchObject({ detailNodeId: shotId, detailTab: 'image', detailVersionId: null })
  })

  it('스토리보드 카드에 마우스를 올리면 카드 아래에 지금 판과 지난 이미지 판이 뜨고, 누르면 상세 팝업이 그 판을 먼저 보인다', () => {
    // 왜: 오너 D2 — 스토리보드 보기의 카드도 노드와 같은 줄 · 같은 상세다. 12/01 지금 판도 5칸에 든다.
    const hover = hoverOf(renderCard(shotId))
    expect(labels(hover)).toEqual(['v7', 'v6', 'v5', 'v4', 'v3'])
    ;(hover.props.onOpen as (id: string) => void)('job-3')
    expect(director.getState()).toMatchObject({ detailNodeId: shotId, detailTab: 'image', detailVersionId: 'job-3' })
  })

  it('영상이 있는 스토리보드 카드에 마우스를 올리면 카드가 트는 Take 를 맨 앞에, 나머지 Take 를 가장 새 것부터 보이고, 누르면 영상 탭이 그 Take 를 먼저 보인다', () => {
    // 왜: 오너 D2 "이미지/영상" — 카드가 영상을 틀면 줄도 영상(Take)이다. 12/01 카드가 트는 Take(★, 없으면 가장 새 것)도 맨 앞 칸에 든다.
    const t1 = done(shotId, 1)
    done(shotId, 2)
    done(shotId, 3)
    const hover = hoverOf(renderCard(shotId))
    expect(labels(hover)).toEqual(['Take 3', 'Take 2', 'Take 1'])
    expect((hover.props.cards as Array<{ videoUrl?: string }>)[2]!.videoUrl).toBe('https://media.test/take-1.mp4')
    ;(hover.props.onOpen as (id: string) => void)(t1)
    expect(director.getState()).toMatchObject({ detailNodeId: t1, detailTab: 'video' })
    // ★ 로 Take 1 을 채택했으면 카드는 Take 1 을 틀고 상자는 Take 1(지금) · Take 3 · Take 2.
    director.getState().updateNodeData<'video'>(t1, { final: true })
    expect(labels(hoverOf(renderCard(shotId)))).toEqual(['Take 1', 'Take 3', 'Take 2'])
  })

  it('세 탭이 같은 지난 판 부품을 쓴다 — 스토리보드 카드 · 노드형 샷 노드 · 노드형 영상 카드가 공용 부품으로 감싸여 있다', () => {
    // 왜: 리드 "세 탭이 같은 부품 · 같은 모양" — 화면마다 다른 줄을 만들면 모양이 갈린다(Artist · Storyboard 는 합친 뒤 같은 부품을 붙인다).
    for (const file of ['src/features/director/canvas-views/StoryboardGridView.tsx', 'src/features/director/canvas-nodes/ShotNode.tsx', 'src/features/director/canvas-nodes/VideoNode.tsx']) {
      expect(readFileSync(file, 'utf8'), file).toMatch(/import \{ VersionHistoryHover[^}]*\} from '@\/components\/version-history\/version-history-hover'/)
    }
  })

  it('노드 보기 영상 카드에 마우스를 올리면 그 샷의 Take 기록이 지금 Take 를 맨 앞에 두고 뜨고, 누르면 왼쪽 상세가 그 Take 를 보인다', () => {
    // 왜: 오너 12/01 "한 개만 만들어지고 마우스 호버링하면 히스토리 나오게" — 숨은 Take 는 이 상자와 상세에서 고르고, 상세의 [☆ 채택]이 카드 Take 를 바꾼다.
    const t1 = done(shotId, 1)
    done(shotId, 2)
    const t3 = done(shotId, 3)
    const hover = hoverOf(renderVideoNode(t3))
    expect(labels(hover)).toEqual(['Take 3', 'Take 2', 'Take 1'])
    expect(currents(hover)).toEqual([true, false, false])
    ;(hover.props.onOpen as (id: string) => void)(t1)
    expect(director.getState()).toMatchObject({ detailNodeId: t1, detailTab: 'video' })
  })
})

describe('같이 정한 것 (오너 2026-12-02)', () => {
  it('한 번도 다시 만들지 않은 샷 노드 · 스토리보드 카드에 마우스를 올리면 기록 상자에 지금 판 한 칸만 보인다', () => {
    // 왜: 오너 12/02 "한 번도 재생성이 안 된 카드도 … 히스토리 뜨게 해줘 (현재 버전만 나오게)" — 판이 하나뿐인 샷은 마우스를 올려도 아무 일이 없어 고장처럼 보였다.
    director.getState().updateNodeData<'shot'>(shotId, { storyboardImage: made(1) })
    for (const hover of [hoverOf(renderShotNode(shotId)), hoverOf(renderCard(shotId))]) {
      expect(labels(hover)).toEqual(['v1'])
      expect(currents(hover)).toEqual([true])
      expect(hover.props.more).toBe(0)
    }
  })

  it('Take 가 하나뿐인 영상 카드 · 영상 스토리보드 카드에 마우스를 올리면 기록 상자에 그 Take 한 칸만 보인다', () => {
    // 왜: 오너 12/02 "현재 버전만 나오게" — 영상을 한 번만 만든 샷도 같은 상자가 뜬다(누르면 영상 상세).
    const t1 = done(shotId, 1)
    for (const hover of [hoverOf(renderVideoNode(t1)), hoverOf(renderCard(shotId))]) {
      expect(labels(hover)).toEqual(['Take 1'])
      expect(currents(hover)).toEqual([true])
      expect(hover.props.more).toBe(0)
    }
    ;(hoverOf(renderVideoNode(t1)).props.onMore as () => void)()
    expect(director.getState()).toMatchObject({ detailNodeId: t1, detailTab: 'video' })
  })

  it('Director 카드의 그림 자리에는 미리 보기 자리가 있다 — 스토리보드 카드 · 샷 노드 · 영상 카드', () => {
    // 왜: 오너 12/02 "히스토리 카드에 마우스 올리면 해당 내용들이 메인 카드에 보이게" — 미리 보는 판은 카드 전체가 아니라 그림 · 영상 자리에 뜬다(d1202 혼자 정한 것 a).
    const t1 = done(shotId, 1)
    for (const [where, tree] of Object.entries({ card: renderCard(shotId), video: renderVideoNode(t1), shot: renderShotNode(shotId) })) {
      const { slot } = previewSlot(tree)
      expect(slot.type, where).toBe('div')
      // 그림 자리: 덮개가 그 안에 놓이도록 기준(relative)이고 둥근 모서리 밖을 잘라 낸다.
      expect(String(slot.props.className), where).toMatch(/\brelative\b/)
      expect(String(slot.props.className), where).toMatch(/\boverflow-hidden\b/)
      expect(tree.filter((el) => el.type === HistoryPreviewCover), where).toHaveLength(1)
    }
  })
})

describe('혼자 정한 것', () => {
  it('처음 만드는 중이거나 실패해 영상이 없는 첫 Take 뿐인 영상 카드는 기록 상자가 뜨지 않는다', () => {
    // 왜: 영상이 아직 없는 Take 한 칸뿐인 상자는 빈 칸이라 고장처럼 보인다(d1202 혼자 정한 것 d) — 첫 영상이 나오면 그때부터 뜬다.
    const first = director.getState().addVideoTake(shotId)!
    director.getState().updateNodeData<'video'>(first, { takeNumber: 1, status: 'generating', lastAttemptStatus: 'generating', videoUrl: null, createdAt: '2026-11-26T01:00:00Z' })
    expect(hoverOf(renderVideoNode(first)).props.cards).toEqual([])
    director.getState().updateNodeData<'video'>(first, { status: 'failed', lastAttemptStatus: 'failed' })
    expect(hoverOf(renderVideoNode(first)).props.cards).toEqual([])
    director.getState().updateNodeData<'video'>(first, { status: 'completed', lastAttemptStatus: 'completed', videoUrl: 'https://media.test/take-1.mp4' })
    expect(labels(hoverOf(renderVideoNode(first)))).toEqual(['Take 1'])
  })

  it('영상을 트는 중에 지난 Take 칸에 마우스를 올리면 트던 영상은 멈추고, 카드는 그 Take 를 미리 보인다', () => {
    // 왜: 노드 보기 영상 카드에서 영상을 틀어 둔 채 지난 Take 칸에 올리면, 카드에는 "Take 1 미리보기"가 보이는데 소리는 트던 Take 2 가 났다(검토 hist2-review r3).
    const t1 = done(shotId, 1)
    const t2 = done(shotId, 2)
    director.getState().setPlayingNode(t2)
    expect(renderVideoNode(t2).some((el) => el.type === 'video')).toBe(true)
    const box = () => hoverOf(renderVideoNode(t2))
    setBoxOpen(box(), true)
    // 지금 칸(트는 Take)에 올리는 것은 멈추지 않는다.
    enterBoxCell(box(), 0)
    expect(director.getState().playingNodeId).toBe(t2)
    enterBoxCell(box(), 1)
    expect(director.getState().playingNodeId).toBeNull()
    expect(renderVideoNode(t2).some((el) => el.type === 'video')).toBe(false)
    expect(boxPreview(box())).toBe(t1)
    // 다른 카드가 트는 영상은 건드리지 않는다.
    const other = director.getState().addShotNode(null, { x: 0, y: 600 })
    const playing = done(other, 1)
    director.getState().setPlayingNode(playing)
    enterBoxCell(box(), 1)
    expect(director.getState().playingNodeId).toBe(playing)
  })

  it('다시 만드는 중이라 기다림 카드가 덮은 샷 노드 · 영상 카드도, 칸에 마우스를 올리면 그 판을 그림 자리에 미리 보인다', () => {
    // 왜: 기다림 카드는 노드 전체를 덮는다 — 미리 보기가 그 밑에 깔려, 다시 만드는 동안에는 상자는 뜨는데 칸에 올려도 아무것도 안 보였다(검토 hist2-review r4).
    //   기다리는 동안에만 미리 보기를 기다림 카드 위로 올린다. 평소에는 그림 위 꼬리표 · 단추가 미리 보기 위에 남는다(d1202 혼자 정한 것 j).
    const coverOf = (tree: Element[]) => tree.find((el) => el.type === HistoryPreviewCover)!
    // 샷 노드: 평소 → 다시 그리는 중.
    expect(coverOf(renderShotNode(shotId)).props.raised).toBeFalsy()
    director.getState().updateNodeData<'shot'>(shotId, { storyboardImage: { ...made(2), status: 'generating' } })
    const drawing = renderShotNode(shotId)
    expect(drawing.some(named('NodeWaitCard'))).toBe(true)
    expect(labels(hoverOf(drawing))).toEqual(['v2', 'v1'])
    expect(coverOf(drawing).props.raised).toBe(true)
    // 영상 카드: 다 만든 Take → 다시 만드는 중인 Take.
    const t1 = done(shotId, 1)
    expect(coverOf(renderVideoNode(t1)).props.raised).toBeFalsy()
    const remaking = director.getState().addVideoTake(shotId)!
    director.getState().updateNodeData<'video'>(remaking, { takeNumber: 2, status: 'generating', lastAttemptStatus: 'generating', videoUrl: null, createdAt: '2026-11-26T02:00:00Z' })
    const making = renderVideoNode(remaking)
    expect(making.some(named('NodeWaitCard'))).toBe(true)
    expect(labels(hoverOf(making))).toEqual(['Take 2', 'Take 1'])
    expect(coverOf(making).props.raised).toBe(true)
  })

  it('미리 보는 동안에도 스토리보드 카드의 상세 단추 · 샷 노드의 "실사" 꼬리표는 그림 위에 그대로 남는다', () => {
    // 왜: 미리 보기는 그림만 바꾼다 — 그림 위 단추 · 꼬리표까지 덮으면 카드의 글 · 칩 · 단추가 그대로라는 약속이 깨진다(d1202 혼자 정한 것 a). 뒤에 그린 것이 위에 놓인다.
    const card = previewSlot(renderCard(shotId))
    const details = card.kids.findIndex((kid) => kid.type === 'button' && kid.props['aria-label'] === 'Open details')
    expect(card.at).toBeGreaterThan(-1)
    expect(details).toBeGreaterThan(card.at)
    const shot = previewSlot(renderShotNode(shotId))
    const liveTag = shot.kids.findIndex((kid) => kid.type === 'span' && kid.props.children === 'Live-action')
    expect(liveTag).toBeGreaterThan(shot.at)
  })

  it('스토리보드 보기 목록 끝에 기록 상자가 들어갈 빈 자리를 두어, 맨 끝까지 내린 마지막 줄 카드의 상자도 카드 아래에 다 보인다', () => {
    // 왜: 목록을 끝까지 내렸거나 샷이 적으면 마지막 줄 카드의 상자가 화면 아래로 잘렸다(검토 rev-director 3).
    hooks.cursor = 0
    const board = elements((StoryboardGridView as (props: Record<string, unknown>) => ReactNode)({ zoomLevel: 3, onZoomLevelChange: () => {} }))
    expect(board.filter((el) => el.type === HistoryBoxRoom)).toHaveLength(1)
  })

  it('아직 만들지 않은 새 Take 가 카드가 되면 기록 상자는 그 Take 를 지금 칸으로 두고 다 만든 Take 를 그 뒤에 보인다', () => {
    // 왜: Lumi 가 더해 둔 Take 가 카드가 되어도 지난 영상은 상자에서 보고 고른다(검토 rev-director 2).
    done(shotId, 1)
    done(shotId, 2)
    const pending = director.getState().addVideoTake(shotId)!
    director.getState().updateNodeData<'video'>(pending, { takeNumber: 3, createdAt: '2026-11-26T03:00:00Z' })
    const drawn = collapseVideoCards(director.getState().nodes).filter((n) => n.data.kind === 'video')
    expect(drawn.map((n) => n.id)).toEqual([pending])
    const hover = hoverOf(renderVideoNode(pending))
    expect(labels(hover)).toEqual(['Take 3', 'Take 2', 'Take 1'])
    expect(currents(hover)).toEqual([true, false, false])
  })

  it('러프만 있는 노드는 판 기록이 없어 줄이 뜨지 않는다', () => {
    // 왜: 러프(콘티)는 다시 그리면 덮어써 지난 판이 없다(혼자 정한 것 l).
    //   리드 통합(2026-11-26): "러프 보기 카드" 경우는 D1(스토리보드 보기는 늘 실사, 저장된 러프 값을 읽지 않음)로 없어져 뺐다.
    director.getState().updateNodeData<'shot'>(shotId, { storyboardImage: null })
    expect(renderShotNode(shotId).find(named('VersionHistoryHover'))).toBeUndefined()
  })

  it('노드 보기에서는 기록 상자가 노드 전체를 감싸 상자가 노드 아래에 뜬다 — 샷 노드 · 영상 카드 모두', () => {
    // 왜: 그림만 감싸면 상자가 노드 가운데(그림 밑)에 떠 노드 아래쪽 꼬리를 덮는다 — 오너 12/01 "카드 위에 박스가 나와"(d-history 혼자 정한 것 l).
    const take = done(shotId, 1)
    done(shotId, 2)
    for (const tree of [renderShotNode(shotId), renderVideoNode(take)]) {
      const hover = hoverOf(tree)
      expect(elements(hover.props.children as ReactNode).some((el) => el.type === BaseNode)).toBe(true)
    }
  })

  it('기록 상자의 지금 칸을 누르면 지난 판 없이 상세를 연다', () => {
    // 왜: 지금 판을 "보는 판"으로 열면 [채택]이 뜻 없이 켜진다 — 지금 판 그대로의 상세를 연다(d-history 혼자 정한 것 o).
    const opened: string[] = []
    let more = 0
    hooks.cursor = 0
    const tree = elements((VersionStrip as unknown as (props: Record<string, unknown>) => ReactNode)({
      cards: [{ id: 'now', label: 'v7', thumbUrl: null, current: true }, { id: 'job-6', label: 'v6', thumbUrl: null }],
      more: 0, onOpen: (id: string) => opened.push(id), onMore: () => { more += 1 },
    }))
    const buttons = tree.filter((el) => el.type === 'button' && el.props['data-testid'] === 'version-strip-card')
    ;(buttons[0]!.props.onClick as () => void)()
    expect(more).toBe(1)
    expect(opened).toEqual([])
    ;(buttons[1]!.props.onClick as () => void)()
    expect(opened).toEqual(['job-6'])
  })

  it('영상 카드가 완성 Take 를 보이는데 그 뒤 다시 만들기가 실패했으면 카드 꼬리가 "다시 만들기 실패"다', () => {
    // 왜: 실패한 Take 는 카드로 그리지 않아(카드 = Editor 로 가는 Take) 꼬리로 알린다 — design §2.5 "옛 영상이 남으면 꼬리만 다시 만들기 실패"와 같은 꼴(d-history 혼자 정한 것 j).
    const card = done(shotId, 1)
    const retry = director.getState().addVideoTake(shotId)!
    director.getState().updateNodeData<'video'>(retry, { takeNumber: 2, status: 'failed', lastAttemptStatus: 'failed', videoUrl: null, createdAt: '2026-11-26T02:00:00Z', lastAttemptAt: '2026-11-26T02:00:00Z' })
    const tree = renderVideoNode(card)
    expect(tree.find(named('StateTailLine'))?.props.label).toBe('Remake failed')
    expect(tree.find(named('DoneBadge'))).toBeUndefined()
  })
})
