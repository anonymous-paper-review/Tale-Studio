// 노드 보기 영상 카드 하나(오너 2026-12-01 "한 개의 실사 샷 이미지에서 여러 개가 만들어지는게 아니라 한 개만 만들어지고 마우스 호버링하면
//   히스토리 나오게") — 한 샷의 Take 들은 캔버스에 영상 카드 하나로 그린다. 나머지 Take 는 지우지 않고 숨기며(상점 · DB 그대로),
//   그 카드의 기록 상자와 상세 Take 목록에서 고른다. 순수 규칙만 둔다(화면 · 상점 의존 없음).
//   - 카드 Take: 만드는 중 > 아직 만들지 않은 새 Take > ★ > 가장 새 완성 > 가장 새 시도(nodeCardTake). ★ 다음 가장 새 완성은 스토리보드 카드 · Editor 와 같은 규칙.
//   - 숨은 Take 는 고른 채로 두지 않고(releaseHiddenSelection) 단축키도 그리는 노드에만 듣는다(canvas-interaction canvasKeyAction, 검토 rev-director 1).
//   - 카드 자리: 그 샷 Take 들 중 가장 위에 놓인 Take 자리(slot). 저장된 Take 자리는 그리기 때문에 바꾸지 않는다.
//   - 카드를 끌면 그 샷의 Take 들이 같은 만큼 같이 움직인다(stackDragChanges) — 카드가 다른 Take 자리로 튀지 않게.
//   - 샷 없이 만든 독립 영상은 Take 마다 그대로 그린다.
//   약속: tests/director/node-video-card.test.ts
import type { XYPosition } from '@xyflow/react'
import { compareDirectorVideoTakeOrder, isStoppedTake, selectLatestShotAttempt } from '@/lib/director-video-take-selection'
import { takeCountsAsVideo, takeIsRunning } from '@/lib/director/shot-state'
import { pastTakes, takeHistoryItem, type HistoryTake } from '@/lib/version-history'
import { isVideoData, type DirectorNode, type VideoNodeData } from '@/types/director'

type TakeNode = DirectorNode & { data: VideoNodeData }

export interface VideoCardStack {
  shotId: string
  /** 캔버스에 그리는 Take 노드. */
  cardId: string
  /** 그 샷의 Take 노드 모두(카드 포함, 지금 순서). */
  takeIds: string[]
  /** 카드를 그리는 자리 — Take 들 중 가장 위(같으면 왼쪽)에 놓인 Take 자리. */
  slot: XYPosition
}

const isTake = (node: DirectorNode): node is TakeNode => isVideoData(node.data)

function selectionRecord(node: TakeNode) {
  return {
    id: node.id,
    take_number: node.data.takeNumber,
    created_at: node.data.createdAt ?? null,
    status: node.data.status,
    url: node.data.videoUrl,
    last_attempt_status: node.data.lastAttemptStatus,
    last_attempt_at: node.data.lastAttemptAt,
    is_final: node.data.final,
    cancelled_at: node.data.cancelledAt ?? null,
  }
}

const newestFirst = (a: TakeNode, b: TakeNode) => compareDirectorVideoTakeOrder(selectionRecord(a), selectionRecord(b))

/** 아직 만들지 않은 Take — Lumi 가 바꾼 설정으로 더해 두었거나 이미지가 끝나면 저절로 시작할 Take(한 번도 만들지 않았고 멈춘 적도 없다). */
function neverMade(take: TakeNode): boolean {
  const url = take.data.videoUrl
  return take.data.status === 'pending' && take.data.lastAttemptStatus == null && !take.data.generationJobId &&
    take.data.cancelledAt == null && !(typeof url === 'string' && url.trim().length > 0)
}

/** 카드가 보이는 Take — 만드는 중인 Take(기다림 카드 · [멈추기]가 보이게) > 아직 만들지 않은 새 Take(그 샷에서 가장 새 Take 일 때 —
 *  "영상을 만들 수 있어요" · 바꾼 설정이 보여야 만든다, 검토 rev-director 2) > ★ Take > 가장 새 완성 Take > 가장 새로 시도한 Take. */
export function nodeCardTake(takes: readonly DirectorNode[]): DirectorNode | null {
  const list = takes.filter(isTake)
  const pick = (match: (take: TakeNode) => boolean) => list.filter(match).sort(newestFirst)[0] ?? null
  const newest = [...list].sort(newestFirst)[0] ?? null
  const chosen =
    pick((take) => takeIsRunning(take.data)) ??
    (newest && neverMade(newest) ? newest : null) ??
    pick((take) => take.data.final && takeCountsAsVideo(take.data)) ??
    pick((take) => takeCountsAsVideo(take.data))
  if (chosen) return chosen
  const latest = selectLatestShotAttempt(list.map(selectionRecord))
  return list.find((take) => take.id === latest?.id) ?? null
}

const byPlace = (a: DirectorNode, b: DirectorNode) => a.position.y - b.position.y || a.position.x - b.position.x

/** 샷마다 영상 카드 묶음(키 = 샷 노드 id). 독립 영상(샷 없음)은 묶지 않는다. */
export function videoCardStacks(nodes: readonly DirectorNode[]): Map<string, VideoCardStack> {
  const byShot = new Map<string, TakeNode[]>()
  for (const node of nodes) {
    if (!isTake(node) || node.data.parentShotNodeId === null) continue
    const list = byShot.get(node.data.parentShotNodeId) ?? []
    list.push(node)
    byShot.set(node.data.parentShotNodeId, list)
  }
  const out = new Map<string, VideoCardStack>()
  for (const [shotId, takes] of byShot) {
    const card = nodeCardTake(takes) ?? takes[0]!
    const top = [...takes].sort(byPlace)[0]!
    out.set(shotId, { shotId, cardId: card.id, takeIds: takes.map((take) => take.id), slot: { x: top.position.x, y: top.position.y } })
  }
  return out
}

/** 캔버스에서 숨기는 Take(카드가 아닌 Take). */
export function hiddenTakeIds(stacks: ReadonlyMap<string, VideoCardStack>): Set<string> {
  const hidden = new Set<string>()
  for (const stack of stacks.values()) for (const id of stack.takeIds) if (id !== stack.cardId) hidden.add(id)
  return hidden
}

/** 캔버스에 그릴 노드 — 숨은 Take 를 빼고, 카드는 그 샷의 카드 자리에 둔다. 들어온 노드(상점)는 바꾸지 않는다. */
export function collapseVideoCards(nodes: readonly DirectorNode[], stacks: ReadonlyMap<string, VideoCardStack> = videoCardStacks(nodes)): DirectorNode[] {
  const hidden = hiddenTakeIds(stacks)
  const slotOf = new Map([...stacks.values()].map((stack) => [stack.cardId, stack.slot]))
  return nodes.flatMap((node) => {
    if (hidden.has(node.id)) return []
    const slot = slotOf.get(node.id)
    return slot && (slot.x !== node.position.x || slot.y !== node.position.y) ? [{ ...node, position: { ...slot } }] : [node]
  })
}

/** 숨은 Take 는 고른 채로 두지 않는다 — 카드가 다른 Take 로 바뀌어 고른 Take 가 숨으면 고름을 보이는 카드로 옮긴다(검토 rev-director 1:
 *  숨은 Take 에 남은 고름 때문에 Backspace 가 보이지 않는 ★ Take 를 지우려 했다). 바꿀 것이 없으면 받은 목록을 그대로 돌려준다. */
export function releaseHiddenSelection(nodes: DirectorNode[], stacks: ReadonlyMap<string, VideoCardStack> = videoCardStacks(nodes)): DirectorNode[] {
  const hidden = hiddenTakeIds(stacks)
  const pickedHidden = new Set(nodes.filter((node) => node.selected && hidden.has(node.id)).map((node) => node.id))
  if (pickedHidden.size === 0) return nodes
  const cards = new Set([...stacks.values()].filter((stack) => stack.takeIds.some((id) => pickedHidden.has(id))).map((stack) => stack.cardId))
  return nodes.map((node) => {
    if (pickedHidden.has(node.id)) return { ...node, selected: false }
    if (cards.has(node.id) && !node.selected) return { ...node, selected: true }
    return node
  })
}

/** 숨은 Take 에 붙은 선도 고른 채로 두지 않는다(그리지 않는 선이라 사람이 풀 수 없다). 바꿀 것이 없으면 그대로 돌려준다. */
export function releaseHiddenEdgeSelection<E extends { source: string; target: string; selected?: boolean }>(edges: E[], hidden: ReadonlySet<string>): E[] {
  const stale = (edge: E) => edge.selected === true && (hidden.has(edge.source) || hidden.has(edge.target))
  if (!edges.some(stale)) return edges
  return edges.map((edge) => (stale(edge) ? { ...edge, selected: false } : edge))
}

/** 그릴 선 — 숨은 Take 에 붙은 선은 그리지 않는다(카드로 옮겨 그리면 다른 Take 의 연결로 읽힌다). */
export function visibleCanvasEdges<E extends { source: string; target: string }>(edges: readonly E[], hidden: ReadonlySet<string>): E[] {
  return edges.filter((edge) => !hidden.has(edge.source) && !hidden.has(edge.target))
}

/** 캔버스가 낸 노드 바뀜 — 카드를 끈 자리 바뀜은 그 샷의 Take 모두에게 같은 만큼 준다(저장도 Take 마다). 다른 바뀜은 그대로. */
export function stackDragChanges<C extends { type: string }>(
  changes: readonly C[],
  nodes: readonly DirectorNode[],
  stacks: ReadonlyMap<string, VideoCardStack> = videoCardStacks(nodes),
): C[] {
  const stackOfCard = new Map([...stacks.values()].map((stack) => [stack.cardId, stack]))
  const at = new Map(nodes.map((node) => [node.id, node.position]))
  return changes.flatMap((change) => {
    if (change.type !== 'position') return [change]
    const move = change as unknown as { id: string; position?: XYPosition }
    const stack = move.position ? stackOfCard.get(move.id) : undefined
    if (!stack || !move.position) return [change]
    const dx = move.position.x - stack.slot.x
    const dy = move.position.y - stack.slot.y
    return stack.takeIds.map((id) => {
      const from = at.get(id) ?? stack.slot
      return { ...change, id, position: { x: from.x + dx, y: from.y + dy } } as C
    })
  })
}

/** 그 카드의 기록 상자 — 지금 Take(카드) + 다 만든 지난 Take(가장 새 것부터). 카드가 아니면 null. */
export function videoCardHistory(nodes: readonly DirectorNode[], cardId: string): { current: HistoryTake; past: HistoryTake[] } | null {
  const card = nodes.find((node) => node.id === cardId)
  if (!card || !isTake(card) || card.data.parentShotNodeId === null) return null
  const shotId = card.data.parentShotNodeId
  const takes = nodes.filter((node): node is TakeNode => isTake(node) && node.data.parentShotNodeId === shotId)
  const input = (take: TakeNode) => ({
    id: take.id,
    takeNumber: take.data.takeNumber,
    createdAt: take.data.createdAt ?? null,
    status: take.data.status,
    videoUrl: take.data.videoUrl,
    thumbnailUrl: take.data.thumbnailUrl,
    cancelledAt: take.data.cancelledAt ?? null,
  })
  return { current: takeHistoryItem(input(card)), past: pastTakes(takes.map(input), card.id) }
}

/** 카드가 완성 Take 를 보이는데 그 샷의 가장 새 시도가 그 뒤 실패한 다른 Take 다 — 카드 꼬리에 "다시 만들기 실패".
 *  멈춘 Take 가 뒤에서 실패한 것은 실패가 아니다(오너 2026-11-14 7번 · 샷 상태와 같은 가장 새 시도 규칙). */
export function remakeFailedAfter(nodes: readonly DirectorNode[], cardId: string): boolean {
  const card = nodes.find((node) => node.id === cardId)
  if (!card || !isTake(card) || card.data.parentShotNodeId === null || !takeCountsAsVideo(card.data)) return false
  const shotId = card.data.parentShotNodeId
  const records = nodes.filter((node): node is TakeNode => isTake(node) && node.data.parentShotNodeId === shotId).map(selectionRecord)
  const latest = selectLatestShotAttempt(records)
  if (!latest || latest.id === cardId || isStoppedTake(latest)) return false
  return latest.last_attempt_status === 'failed' || (latest.last_attempt_status == null && latest.status === 'failed')
}
