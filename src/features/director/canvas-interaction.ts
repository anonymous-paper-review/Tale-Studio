// Director 노드 뷰 인터랙션의 순수 결정 로직.
//
// React 컴포넌트(BaseNode/DirectorNodePopup/page.tsx)가 이 함수들을 소비한다.
// 렌더링과 분리해 두어 node 환경 단위 테스트로 격리 검증한다.

import type { DirectorNode, DirectorNodeKind } from '@/types/director'
import { collapseVideoCards, hiddenTakeIds, videoCardStacks, visibleCanvasEdges } from '@/lib/director/video-card-stack'

export type DirectorViewMode = 'node' | 'storyboard'

/**
 * BaseNode Edit 버튼 동작 분기(#panel-unify 2026-08-31 오너 결정).
 * 노드 뷰의 편집 통로는 좌측 패널로 통일 — 모달은 캔버스를 가려 노드 이동을 막는다.
 * - shot/video/asset Image: 좌측 패널 선택(selectNode)
 * - scene: 모달(패널 미지원 — 씬 노드 자체가 정리 대상)
 * - prompt: 액션 없음
 */
export function editActionForKind(
  kind: DirectorNodeKind,
): 'popup' | 'select' | 'none' {
  if (kind === 'scene') return 'popup'
  if (kind === 'shot' || kind === 'video' || kind === 'asset') return 'select'
  return 'none'
}

/**
 * DirectorNodePopup(모달) 가시성 가드(#panel-unify 2026-08-31).
 * 노드 뷰: scene만 모달 — shot/video는 좌측 패널로 통일(캔버스 조작을 안 막는다).
 * 그리드(storyboard) 뷰: 캔버스가 없으니 기존대로 scene/shot/video 모달 허용.
 */
export function popupVisibleInView(
  viewMode: DirectorViewMode,
  kind: DirectorNodeKind,
): boolean {
  if (viewMode === 'node') return kind === 'scene'
  return kind === 'scene' || kind === 'shot' || kind === 'video'
}

/**
 * 노드 뷰 더블클릭 동작 분기(#panel-unify 2026-08-31).
 * - scene: 모달 / shot/video/asset: 좌측 패널(클릭과 동일)
 * - 그 외: no-op
 */
export function doubleClickActionForKind(
  kind: DirectorNodeKind,
): 'popup' | 'select' | 'none' {
  if (kind === 'scene') return 'popup'
  if (kind === 'shot' || kind === 'video' || kind === 'asset') return 'select'
  return 'none'
}

/**
 * 단일클릭 토글 결정: 같은 노드를 다시 클릭하면 선택 해제(패널 닫기), 아니면 선택.
 * 반환값은 새 selectedNodeId.
 */
export function clickToggleSelection(
  currentSelectedId: string | null,
  clickedId: string,
): string | null {
  return currentSelectedId === clickedId ? null : clickedId
}

/**
 * 노드 우클릭 메뉴 항목 결정(#context-menu 2026-08-31) — 좌클릭=선택, 더블클릭=편집,
 * 우클릭=이 메뉴로 인터랙션을 셋으로 가른다.
 * #node-merge: 파생 카드(shotImage/videoPlaceholder)는 캔버스에서 제거돼 분기도 사라졌다.
 * - copy-image/download-image: 대표 이미지가 있을 때만 (판정은 호출부 nodePrimaryImageUrl)
 * - delete: upstream 원본과 연결된 asset Image만 제외
 */
export type NodeMenuItem = 'edit' | 'copy-image' | 'download-image' | 'delete'

export function nodeContextMenuItems(
  kind: DirectorNodeKind,
  hasImage: boolean,
): NodeMenuItem[] {
  const items: NodeMenuItem[] = []
  if (
    kind === 'scene' ||
    kind === 'shot' ||
    kind === 'video' ||
    kind === 'asset'
  ) {
    items.push('edit')
  }
  if (hasImage) {
    items.push('copy-image', 'download-image')
  }
  if (kind !== 'asset') {
    items.push('delete')
  }
  return items
}

/**
 * onConnect 라우팅: Shot의 T 입력(targetHandle==='prompt')으로 들어오는 연결은
 * Prompt 노드 와이어링(wirePromptToShot)으로, Shot 이미지 입력은 image 와이어링으로,
 * Video 프레임 입력은 frame 와이어링으로, 이전 Video 입력은 video-chain으로,
 * 그 외는 기존 관계(RelationModal)로.
 */
export function connectRouteForTargetHandle(
  targetHandle: string | null | undefined,
): 'prompt-wire' | 'image-wire' | 'frame-wire' | 'video-chain' | 'relation' | 'ignore' {
  if (targetHandle === 'prompt') return 'prompt-wire'
  if (targetHandle === 'image-reference') return 'image-wire'
  if (targetHandle === 'frame-start' || targetHandle === 'frame-ref') return 'frame-wire'
  // 옛 끝(END) 칸은 없앴다(오너 dev 때 "Start, End 프레임 생성 방식은 일단 폐기" · 2026-11-27 N4a) — 그 칸으로 들어오는 연결은 아무 일도 하지 않는다.
  if (targetHandle === 'frame-end') return 'ignore'
  if (targetHandle === 'video-chain') return 'video-chain'
  return 'relation'
}

/**
 * 샷의 오른쪽 점을 빈 곳으로 끌어 놓았을 때(오너 2026-12-01 "영상 카드 한 개"): 그 샷에 영상 카드가 이미 있으면 새 빈 Take 를 만들지 않고
 * 그 카드를 고른다(만들어도 카드가 하나라 숨어 아무 일도 안 한 것처럼 보인다). 영상이 없는 샷은 지금처럼 새 영상 카드를 만든다.
 * 약속: tests/director/node-video-card.test.ts
 */
export function connectEndAction(
  nodes: readonly DirectorNode[],
  shotId: string,
): { kind: 'select'; nodeId: string } | { kind: 'add' } {
  const stack = videoCardStacks(nodes).get(shotId)
  return stack ? { kind: 'select', nodeId: stack.cardId } : { kind: 'add' }
}

/** 노드 보기 단축키가 할 일(page.tsx 의 keydown 이 그대로 실행한다). */
export type CanvasKeyAction =
  | { kind: 'none' }
  | { kind: 'delete-node'; nodeId: string }
  | { kind: 'delete-edges'; edgeIds: string[] }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'copy-image'; nodeId: string }

/**
 * 노드 보기 단축키 — Ctrl/Cmd+Z 되돌리기 · Ctrl/Cmd+Y · Shift+Z 다시 하기 · Del/Backspace 고른 노드 지우기 확인(없으면 고른 선 지우기) ·
 * Ctrl/Cmd+C 고른 노드 그림 복사. 입력칸에서는 듣지 않고, 지우기 확인 창이 떠 있으면 지우기를 다시 열지 않으며, 글자를 고르는 중이면 복사는 브라우저에 맡긴다.
 * 고른 노드 · 선은 캔버스에 그려지는 것만 본다 — 카드 뒤에 숨은 Take(와 그 선)는 고른 표시가 남아 있어도 대상이 아니다(검토 rev-director 1).
 * 약속: tests/director/node-video-card.test.ts
 */
export function canvasKeyAction(
  key: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; inField: boolean; textSelected: boolean },
  state: {
    nodes: readonly DirectorNode[]
    edges: readonly { id: string; source: string; target: string }[]
    /** React Flow 가 고른 선(page 가 읽는다). 그려지지 않는 선은 여기서 뺀다. */
    selectedEdgeIds: readonly string[]
    selectedEdgeId: string | null
    deleteConfirmOpen: boolean
  },
): CanvasKeyAction {
  if (key.inField) return { kind: 'none' }
  const stacks = videoCardStacks(state.nodes)
  const pickedNode = () => collapseVideoCards(state.nodes, stacks).find((node) => node.selected) ?? null
  if (key.key === 'Delete' || key.key === 'Backspace') {
    if (state.deleteConfirmOpen) return { kind: 'none' }
    const node = pickedNode()
    if (node) return { kind: 'delete-node', nodeId: node.id }
    // 약속 F1·F4(2026-09-04): 고른 선은 확인창 없이 지운다(Ctrl+Z 로 되돌림).
    const drawn = new Set(visibleCanvasEdges(state.edges, hiddenTakeIds(stacks)).map((edge) => edge.id))
    const picked = state.selectedEdgeIds.filter((id) => drawn.has(id))
    const edgeIds = picked.length ? picked : state.selectedEdgeId && drawn.has(state.selectedEdgeId) ? [state.selectedEdgeId] : []
    return edgeIds.length ? { kind: 'delete-edges', edgeIds } : { kind: 'none' }
  }
  if (!(key.ctrlKey || key.metaKey)) return { kind: 'none' }
  const k = key.key.toLowerCase()
  if (k === 'z' && !key.shiftKey) return { kind: 'undo' }
  if (k === 'y' || (k === 'z' && key.shiftKey)) return { kind: 'redo' }
  if (k === 'c') {
    if (key.textSelected) return { kind: 'none' }
    const node = pickedNode()
    return node ? { kind: 'copy-image', nodeId: node.id } : { kind: 'none' }
  }
  return { kind: 'none' }
}

/** 기록 상자 안을 누른 뒤 이 시간(ms) 안에 빈 캔버스에 떨어진 클릭 · 더블클릭은 받지 않는다. */
export const BOX_PRESS_PANE_GUARD_MS = 800

/**
 * 빈 캔버스에 떨어진 클릭 · 더블클릭을 받을까(검토 hist2-review 2회차 F1, 2026-12-02).
 * 기록 상자의 칸을 누르면 상자가 닫히며 사라진다 — 두 번 누르면(더블클릭) 둘째 클릭이 상자가 있던 자리 밑의 빈 캔버스에 떨어져,
 * 방금 연 상세가 닫히고(빈 캔버스 클릭) 새 샷이 생겼다(빈 캔버스 더블클릭). 상자 안을 누른 지 0.8초 안이면 받지 않는다 —
 * 새 샷을 더하지 않고, 연 상세를 닫지 않고, 고름 · 메뉴도 그대로 둔다. 둘째 클릭의 클릭 수는 브라우저마다 달라 클릭 수가 아니라 누른 때로 본다.
 * sinceBoxPress = 기록 상자 안을 마지막으로 누른 뒤 지난 ms(누른 적이 없으면 null — components/version-history/box-press).
 */
export function paneTakesClick(sinceBoxPress: number | null): boolean {
  return sinceBoxPress === null || sinceBoxPress < 0 || sinceBoxPress >= BOX_PRESS_PANE_GUARD_MS
}
