// Director 노드 보기는 실사 샷 하나에 영상 카드를 하나만 그리고, 나머지 Take 는 지우지 않고 그 카드의 기록 상자에 둔다 (오너 2026-12-01)
import { beforeEach, describe, expect, it } from 'vitest'
import {
  collapseVideoCards,
  hiddenTakeIds,
  nodeCardTake,
  releaseHiddenSelection,
  remakeFailedAfter,
  stackDragChanges,
  videoCardStacks,
  visibleCanvasEdges,
} from '@/lib/director/video-card-stack'
import { arrangeDirectorCanvas, newTakePosition } from '@/features/director/canvas-layout'
import { canvasKeyAction, connectEndAction } from '@/features/director/canvas-interaction'
import { directorCanvasMeta } from '@/features/director/canvas-meta'
import { useDirectorCanvasStore } from '@/stores/director-store'
import { useProjectFormatStore } from '@/stores/project-format-store'
import { useAssetStorageStore } from '@/stores/asset-storage-store'
import type { NodeChange } from '@xyflow/react'
import type { DirectorEdge, DirectorNode } from '@/types/director'

const SHOT = { width: 280, height: 300 }
const TAKE = { width: 240, height: 200 }

function node(id: string, data: Record<string, unknown>, at: { x: number; y: number }, size?: { width: number; height: number }): DirectorNode {
  return { id, type: String(data.kind), position: at, data, ...(size ? { measured: size } : {}) } as unknown as DirectorNode
}
const scene = (id: string) => node(id, { kind: 'scene', label: id }, { x: 0, y: 0 })
const shot = (id: string, y = 0, sceneId: string | null = 'S') => node(id, { kind: 'shot', label: id, parentSceneNodeId: sceneId }, { x: 0, y }, SHOT)
/** Take 하나 — n 은 Take 번호(만든 차례), over 로 상태를 준다. 기본은 다 만든 Take. */
function take(id: string, shotId: string | null, n: number, at: { x: number; y: number }, over: Record<string, unknown> = {}): DirectorNode {
  return node(id, {
    kind: 'video', label: `take_v${n}`, parentShotNodeId: shotId, standaloneVideoKey: shotId ? null : 'standalone-1', takeNumber: n,
    createdAt: `2026-12-01T0${n}:00:00Z`, lastAttemptAt: `2026-12-01T0${n}:00:00Z`, status: 'completed', lastAttemptStatus: 'completed',
    videoUrl: `https://media.test/${id}.mp4`, thumbnailUrl: null, final: false, cancelledAt: null, ...over,
  }, at, TAKE)
}
const running = { status: 'generating', lastAttemptStatus: 'generating', videoUrl: null }
const failed = { status: 'failed', lastAttemptStatus: 'failed', videoUrl: null }
/** 아직 만들지 않은 Take — Lumi 가 바꾼 설정으로 더해 두었거나, 이미지가 끝나면 저절로 시작할 Take(한 번도 만들지 않음). */
const draft = { status: 'pending', lastAttemptStatus: null, lastAttemptAt: null, videoUrl: null }

/** 예전 화면에서 Take 가 샷 오른쪽 열에 세로로 쌓여 있던 판: 샷 A(Take 3개) · 샷 B(Take 1개). */
function stacked(): DirectorNode[] {
  return [
    scene('S'),
    shot('A', 0), take('A1', 'A', 1, { x: 376, y: 0 }), take('A2', 'A', 2, { x: 376, y: 256 }), take('A3', 'A', 3, { x: 376, y: 512 }),
    shot('B', 800), take('B1', 'B', 1, { x: 376, y: 800 }),
  ]
}
const videoIds = (nodes: readonly DirectorNode[]) => nodes.filter((n) => n.data.kind === 'video').map((n) => n.id)
const takesOf = (list: DirectorNode[]) => list as Parameters<typeof nodeCardTake>[0]

describe('같이 정한 것', () => {
  it('노드 보기에서 한 샷에 Take 가 여럿이면 영상 카드는 하나만 그리고 나머지 Take 는 그리지 않는다', () => {
    // 왜: 오너 12/01 "한 개의 실사 샷 이미지에서 여러 개가 만들어지는게 아니라 한 개만 만들어지고" — 다시 만들 때마다 카드가 늘어 다른 샷 줄까지 내려갔다.
    expect(videoIds(collapseVideoCards(stacked()))).toEqual(['A3', 'B1'])
  })
})

describe('혼자 정한 것', () => {
  it('영상 카드는 만드는 중인 Take, 없으면 아직 만들지 않은 새 Take, 없으면 ★ Take, 없으면 가장 새 완성 Take, 그것도 없으면 가장 새로 시도한 Take 를 보인다', () => {
    // 왜: ★ 다음 가장 새 완성은 스토리보드 카드 · Editor 로 가는 Take 와 같은 규칙이다(m1126 f). 만드는 중을 먼저 보여야 그 카드에 기다림 · [멈추기]가 보인다.
    //   아직 만들지 않은 새 Take 는 아래 따로(검토 rev-director 2).
    const at = { x: 0, y: 0 }
    expect(nodeCardTake(takesOf([take('t1', 'A', 1, at), take('t2', 'A', 2, at)]))?.id).toBe('t2')
    expect(nodeCardTake(takesOf([take('t1', 'A', 1, at, { final: true }), take('t2', 'A', 2, at)]))?.id).toBe('t1')
    expect(nodeCardTake(takesOf([take('t1', 'A', 1, at, { final: true }), take('t2', 'A', 2, at), take('t3', 'A', 3, at, running)]))?.id).toBe('t3')
    expect(nodeCardTake(takesOf([take('t1', 'A', 1, at, failed), take('t2', 'A', 2, at, failed)]))?.id).toBe('t2')
    // 화면에서 멈춘 Take 는 ★ 가 아니면 뒤늦게 끝나도 카드 영상이 아니다(오너 11/14 7번 규칙 그대로).
    expect(nodeCardTake(takesOf([take('t1', 'A', 1, at), take('t2', 'A', 2, at, { cancelledAt: '2026-12-01T03:00:00Z' })]))?.id).toBe('t1')
    expect(nodeCardTake([])).toBeNull()
  })

  it('아직 만들지 않은 새 Take(그 샷에서 가장 새로 더했고 한 번도 만들지 않음)는 영상 카드가 되고, 그보다 새 Take 가 생기면 다시 숨는다', () => {
    // 왜: Lumi 가 바꾼 설정으로 더해 둔 Take · 이미지가 끝나면 저절로 시작할 Take 는 완성 Take 뒤에 숨으면 어디에도 안 보여 만들 수 없었다(검토 rev-director 2).
    //   카드가 되면 예전 새 카드처럼 "영상을 만들 수 있어요" · 바꾼 설정 칩 · [영상 리테이크]가 보인다. 만드는 중인 Take 가 있으면 그것이 먼저다.
    const at = { x: 0, y: 0 }
    expect(nodeCardTake(takesOf([take('t1', 'A', 1, at), take('t2', 'A', 2, at, draft)]))?.id).toBe('t2')
    expect(nodeCardTake(takesOf([take('t1', 'A', 1, at, { final: true }), take('t2', 'A', 2, at, draft)]))?.id).toBe('t2')
    expect(nodeCardTake(takesOf([take('t1', 'A', 1, at), take('t2', 'A', 2, at, draft), take('t3', 'A', 3, at, running)]))?.id).toBe('t3')
    // 그 뒤에 다른 Take 를 만들었으면 옛 빈 Take 는 숨는다(새 Take 가 카드).
    expect(nodeCardTake(takesOf([take('t1', 'A', 1, at, draft), take('t2', 'A', 2, at)]))?.id).toBe('t2')
    // 한 번 만들다 실패 · 멈춘 Take 는 아직 만들지 않은 Take 가 아니다.
    expect(nodeCardTake(takesOf([take('t1', 'A', 1, at), take('t2', 'A', 2, at, { ...draft, cancelledAt: '2026-12-01T03:00:00Z' })]))?.id).toBe('t1')
  })

  it('나머지 Take 는 지우지 않고 캔버스에서만 숨긴다', () => {
    // 왜: 지난 Take 는 기록 상자와 상세 Take 목록에서 고른다. Take 기록 · Editor 로 가는 Take 는 그대로여야 한다.
    const nodes = stacked()
    const drawn = collapseVideoCards(nodes)
    expect(videoIds(nodes)).toEqual(['A1', 'A2', 'A3', 'B1'])
    expect(drawn).not.toBe(nodes)
    expect([...hiddenTakeIds(videoCardStacks(nodes))].sort()).toEqual(['A1', 'A2'])
  })

  it('숨은 Take 에 붙은 선은 그리지 않고 카드에 보이는 Take 의 선만 그린다', () => {
    // 왜: 숨은 Take 의 선을 카드에 옮겨 그리면 다른 Take 의 연결(이전 영상 · 시작 그림)로 읽힌다.
    const edge = (id: string, source: string, target: string) => ({ id, source, target, data: { category: 'parent', relationText: '' } }) as unknown as DirectorEdge
    const edges = [edge('a-a1', 'A', 'A1'), edge('a-a3', 'A', 'A3'), edge('a1-b1', 'A1', 'B1'), edge('b-b1', 'B', 'B1')]
    const hidden = hiddenTakeIds(videoCardStacks(stacked()))
    expect(visibleCanvasEdges(edges, hidden).map((e) => e.id)).toEqual(['a-a3', 'b-b1'])
  })

  it('영상 카드는 그 샷 Take 들 중 가장 위에 놓인 Take 자리에 그리고, 저장된 Take 자리는 바꾸지 않는다', () => {
    // 왜: 예전 화면에서 첫 영상 카드가 있던 곳(샷과 같은 줄)이다. 가장 새 Take 자리는 맨 아래로 내려가 있다.
    const nodes = stacked()
    const card = collapseVideoCards(nodes).find((n) => n.id === 'A3')!
    expect(card.position).toEqual({ x: 376, y: 0 })
    expect(nodes.find((n) => n.id === 'A3')!.position).toEqual({ x: 376, y: 512 })
    expect(videoCardStacks(nodes).get('A')).toMatchObject({ cardId: 'A3', takeIds: ['A1', 'A2', 'A3'], slot: { x: 376, y: 0 } })
  })

  it('영상 카드를 끌면 그 샷의 Take 들이 같은 만큼 같이 움직인다', () => {
    // 왜: 보이는 Take 만 옮기면 다른 Take 가 "가장 위"가 되어 카드가 그 자리로 튄다. 같이 옮기면 놓은 자리에 그대로 있다.
    const nodes = stacked()
    const changes: NodeChange[] = [
      { id: 'A3', type: 'position', position: { x: 476, y: 100 }, dragging: false },
      { id: 'B', type: 'select', selected: true },
    ]
    const moved = stackDragChanges(changes, nodes)
    expect(moved.flatMap((c) => (c.type === 'position' ? [[c.id, c.position, c.dragging]] : []))).toEqual([
      ['A1', { x: 476, y: 100 }, false],
      ['A2', { x: 476, y: 356 }, false],
      ['A3', { x: 476, y: 612 }, false],
    ])
    expect(moved.find((c) => c.type === 'select')).toEqual({ id: 'B', type: 'select', selected: true })
    // 옮긴 뒤에도 카드는 놓은 자리에 그려진다.
    const after = nodes.map((n) => {
      const change = moved.find((c) => c.type === 'position' && c.id === n.id)
      return change?.type === 'position' && change.position ? { ...n, position: change.position } : n
    })
    expect(collapseVideoCards(after).find((n) => n.id === 'A3')!.position).toEqual({ x: 476, y: 100 })
  })

  it('자동 정렬은 샷 줄마다 영상 카드 하나 크기로 놓고, 그 샷의 Take 를 모두 카드 자리로 모은다', () => {
    // 왜: 숨은 Take 까지 세로로 쌓아 세면 카드 하나뿐인 줄 아래에 빈 칸이 크게 생긴다.
    const placed = arrangeDirectorCanvas(stacked())
    const a = placed.get('A')!
    const card = placed.get('A3')!
    expect(placed.get('A1')).toEqual(card)
    expect(placed.get('A2')).toEqual(card)
    expect(card).toEqual({ x: a.x + SHOT.width + 96, y: a.y })
    expect(placed.get('B')!.y - (a.y + SHOT.height)).toBe(56)
  })

  it('새 Take 자리를 셀 때 숨은 Take 는 다른 카드로 세지 않는다', () => {
    // 왜: 예전 화면에서 아래로 쌓인 숨은 Take 가 다음 샷 줄 자리를 막아 그 샷의 첫 영상 카드가 엉뚱하게 아래로 밀렸다.
    const nodes = [
      scene('S'),
      shot('A', 0), take('A1', 'A', 1, { x: 376, y: 0 }), take('A2', 'A', 2, { x: 376, y: 356 }),
      shot('B', 356),
    ]
    expect(newTakePosition(nodes, 'B')).toEqual({ x: 376, y: 356 })
  })

  it('샷의 점을 빈 곳으로 끌어 놓을 때 이미 영상 카드가 있는 샷은 새 Take 를 만들지 않고 그 카드를 고른다', () => {
    // 왜: 영상 카드는 샷마다 하나라 놓은 자리에 새 카드가 생기지 않는다 — 잘못 끌어 놓은 한 번이 보이는 영상을 빈 카드로 바꾸지 않게 하고,
    //   새 Take 는 카드의 [영상 리테이크]로 만든다(검토 rev-director 2 뒤 까닭 고침). 영상이 없는 샷은 지금처럼 새 영상 카드를 만든다.
    const nodes = [...stacked(), shot('C', 1200)]
    expect(connectEndAction(nodes, 'A')).toEqual({ kind: 'select', nodeId: 'A3' })
    expect(connectEndAction(nodes, 'C')).toEqual({ kind: 'add' })
  })

  it('카드가 완성 Take 를 보이는데 그 뒤 다시 만들기가 실패했으면 카드는 "다시 만들기 실패"를 알린다', () => {
    // 왜: 실패한 Take 는 카드에 안 보이고 기록 상자에도 없다(다 만든 Take 만) — 알리지 않으면 다시 만들기가 그냥 사라진 것처럼 보인다.
    const at = { x: 0, y: 0 }
    const done = take('t1', 'A', 1, at)
    expect(remakeFailedAfter([shot('A'), done, take('t2', 'A', 2, at, failed)], 't1')).toBe(true)
    expect(remakeFailedAfter([shot('A'), take('t1', 'A', 1, at, failed), take('t2', 'A', 2, at)], 't2')).toBe(false)
    // 멈춘 Take 가 뒤에서 실패한 것은 실패가 아니다(오너 11/14 7번).
    expect(remakeFailedAfter([shot('A'), done, take('t2', 'A', 2, at, { ...failed, cancelledAt: '2026-12-01T03:00:00Z' })], 't1')).toBe(false)
  })

  it('노드 보기 머리의 노드 수는 화면에 그려진 노드만 센다', () => {
    // 왜: 한 샷의 Take 들은 영상 카드 하나로 그린다 — 숨은 Take 까지 세면 머리 숫자가 화면과 달랐다(통합 QA 사본 A: 그려진 노드 26 · 머리 "노드 28").
    const t = (text: string, params?: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_, k: string) => String(params?.[k] ?? ''))
    // 씬(그리지 않음) · 샷 A(Take 셋 → 카드 하나) · 샷 B(Take 하나) — 그려지는 노드는 샷 둘 · 영상 카드 둘.
    expect(directorCanvasMeta(stacked(), t)).toBe('4 nodes · 2 shots')
  })

  it('샷 없이 만든 독립 영상 노드는 Take 마다 그대로 그린다', () => {
    // 왜: 오너 문장은 실사 샷에서 나온 영상이다. 독립 영상은 샷 이미지가 없어 묶을 카드가 없다.
    const nodes = [take('V1', null, 1, { x: 0, y: 0 }), take('V2', null, 2, { x: 0, y: 300 })]
    expect(videoIds(collapseVideoCards(nodes))).toEqual(['V1', 'V2'])
  })
})

describe('혼자 정한 것 — 숨은 Take 와 고르기 · 단축키(검토 rev-director 1)', () => {
  const selected = (nodes: DirectorNode[], id: string) => nodes.find((n) => n.id === id)!.selected === true
  const pick = (nodes: DirectorNode[], ...ids: string[]) => nodes.map((n) => (ids.includes(n.id) ? { ...n, selected: true } : n))
  const key = (name: string, over: Partial<Parameters<typeof canvasKeyAction>[0]> = {}) =>
    ({ key: name, ctrlKey: false, metaKey: false, shiftKey: false, inField: false, textSelected: false, ...over })
  const edge = (id: string, source: string, target: string, picked = false) =>
    ({ id, source, target, ...(picked ? { selected: true } : {}), data: { category: 'parent', relationText: '' } }) as unknown as DirectorEdge

  it('카드가 다른 Take 로 바뀌어 고른 Take 가 숨으면 그 Take 는 골라진 채로 남지 않고, 고름은 보이는 카드로 옮긴다', () => {
    // 왜: 숨은 Take 에 고름이 남아 Backspace 가 보이지 않는 ★ Take 를 지우려 했다(Enter 면 지워져 Editor 로 가는 Take 가 바뀐다, 검토 rev-director 1).
    const nodes = pick(stacked(), 'A1')
    const released = releaseHiddenSelection(nodes)
    expect(selected(released, 'A1')).toBe(false)
    expect(selected(released, 'A3')).toBe(true)
    // 숨은 Take 에 고름이 없으면 그대로 돌려준다(다시 그리지 않게).
    const plain = stacked()
    expect(releaseHiddenSelection(plain)).toBe(plain)
  })

  it('지우기 · 그림 복사 단축키는 캔버스에 보이는 노드 · 선에만 듣는다 — 숨은 Take 는 고른 표시가 남아 있어도 지우거나 복사하지 않는다', () => {
    // 왜: 단축키가 숨은 Take 를 지우면 사람이 보지 못한 Take 가 사라진다(검토 rev-director 1). 보이는 카드를 골랐으면 그 카드가 대상이다.
    const hiddenPicked = pick(stacked(), 'A1')
    const state = (nodes: DirectorNode[], edges: DirectorEdge[] = [], selectedEdgeId: string | null = null) =>
      ({ nodes, edges, selectedEdgeIds: edges.filter((e) => e.selected).map((e) => e.id), selectedEdgeId, deleteConfirmOpen: false })
    expect(canvasKeyAction(key('Backspace'), state(hiddenPicked))).toEqual({ kind: 'none' })
    expect(canvasKeyAction(key('Delete'), state(hiddenPicked))).toEqual({ kind: 'none' })
    expect(canvasKeyAction(key('c', { metaKey: true }), state(hiddenPicked))).toEqual({ kind: 'none' })
    // 숨은 Take 에 붙은 선도 고른 표시가 남아 있으면 단축키가 지우지 않는다. 보이는 선은 지운다.
    const edges = [edge('a-a1', 'A', 'A1', true), edge('b-b1', 'B', 'B1', true)]
    expect(canvasKeyAction(key('Backspace'), state(stacked(), edges))).toEqual({ kind: 'delete-edges', edgeIds: ['b-b1'] })
    expect(canvasKeyAction(key('Backspace'), state(stacked(), [edge('a-a1', 'A', 'A1')], 'a-a1'))).toEqual({ kind: 'none' })
    expect(canvasKeyAction(key('Backspace'), state(stacked(), [edge('b-b1', 'B', 'B1')], 'b-b1'))).toEqual({ kind: 'delete-edges', edgeIds: ['b-b1'] })
    // 보이는 카드를 골랐으면 그 카드가 대상이다.
    const cardPicked = pick(stacked(), 'A3')
    expect(canvasKeyAction(key('Backspace'), state(cardPicked))).toEqual({ kind: 'delete-node', nodeId: 'A3' })
    expect(canvasKeyAction(key('c', { ctrlKey: true }), state(cardPicked))).toEqual({ kind: 'copy-image', nodeId: 'A3' })
  })

  it('단축키는 지금처럼 입력칸 · 지우기 확인 창 · 글자 고름 중에는 듣지 않고, 되돌리기 · 다시 하기는 그대로다', () => {
    // 왜: 정상 경로 고정 — 단축키 판단을 한 곳(canvasKeyAction)으로 옮겨도 예전 동작이 그대로여야 한다.
    const cardPicked = { nodes: pick(stacked(), 'A3'), edges: [], selectedEdgeIds: [], selectedEdgeId: null, deleteConfirmOpen: false }
    expect(canvasKeyAction(key('Backspace', { inField: true }), cardPicked)).toEqual({ kind: 'none' })
    expect(canvasKeyAction(key('Backspace'), { ...cardPicked, deleteConfirmOpen: true })).toEqual({ kind: 'none' })
    expect(canvasKeyAction(key('c', { ctrlKey: true, textSelected: true }), cardPicked)).toEqual({ kind: 'none' })
    expect(canvasKeyAction(key('z', { ctrlKey: true }), cardPicked)).toEqual({ kind: 'undo' })
    expect(canvasKeyAction(key('Z', { metaKey: true, shiftKey: true }), cardPicked)).toEqual({ kind: 'redo' })
    expect(canvasKeyAction(key('y', { ctrlKey: true }), cardPicked)).toEqual({ kind: 'redo' })
    expect(canvasKeyAction(key('x'), cardPicked)).toEqual({ kind: 'none' })
  })
})

describe('혼자 정한 것 — 새 Take', () => {
  const api = () => useDirectorCanvasStore.getState()
  beforeEach(() => {
    api().reset()
    useAssetStorageStore.getState().reset()
    useProjectFormatStore.setState({ format: 'horizontal_16:9' })
    api().setProjectId('stack-project')
  })

  it('새 Take 는 그 샷 영상 카드 자리에 만든다', () => {
    // 왜: 카드가 하나라 맨 아래 Take 밑으로 쌓을 까닭이 없다 — 예전에는 다시 만든 Take 가 다른 샷 줄 아래에 생겼다(12/01 화면 확인).
    const S = api().addSceneNode({ x: 0, y: 0 }, 'S')
    const A = api().addShotNode(S, { x: 360, y: 0 }, 'ShotA')
    const first = api().addVideoTake(A)!
    const second = api().addVideoTake(A)!
    const find = (id: string) => api().nodes.find((n) => n.id === id)!
    expect(find(second).position).toEqual(find(first).position)
  })
})
