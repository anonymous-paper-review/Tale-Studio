// 사람이 더한 샷 카드의 첫 자리(오너 2026-12-01 결정 14) — Storyboard · 콘티의 [+ 샷 추가](와 채팅 · Director [+ 샷])로 더한 샷은
//   Director 노드 보기에 처음 놓일 때 그 카드 하나의 자리만 한 번 저장한다. 예전에는 저장하지 않아 다시 열면 넓은 기본 간격 자리로 옮겨졌다(통합 확인 place-5 · 6).
//   - 자리는 저장된 배치의 그 씬 줄 맨 아래(새 카드를 놓는 규칙 newShotPosition, 자리를 정할 카드는 모두 빼고 센다). 다시 열어 기본 간격 자리에 먼저 놓였어도 그 자리를 굳히지 않는다.
//     한 씬에 새 카드가 여럿이면 보드 순서대로 빈 줄 없이 차례로 쌓는다(검토 rev-director-r2 2-1).
//   - 저장된 씬 · 샷 자리가 하나도 없으면(Director 를 한 번도 안 연 프로젝트) 아무것도 하지 않는다 — 처음 정렬이 다 놓고 저장한다.
//   - 대상은 DB 자리가 없는 사람이 더한 샷(source manual)뿐. 파이프라인 샷 · 다른 카드는 옮기지도 저장하지도 않는다.
//   - 영상 카드(Take)가 이미 있는 샷은 뺀다 — 샷 카드만 옮기면 영상 카드와 갈린 채 자리가 저장된다(배포 전에 콘티로 더해 영상까지 만든 샷,
//     검토 rev-director-r2 3-2). 그 샷은 이번 묶음 전처럼 놓이고 아무것도 저장하지 않는다.
//   - 시작 높이는 DB 자리가 있는 샷과 이미 정한 카드로만 센다. DB 자리가 없는 샷(뺀 샷 · 자리 없는 샷)과는 겹치지만 않게 한다 —
//     다른 브라우저로 처음 열면 그런 샷은 넓은 기본 간격 자리(먼 곳)에 있어, 세면 새 카드가 그 밑 먼 자리로 저장됐다(검토 rev-director-r2 3-3).
//   - 카드 높이는 그 씬 저장된 줄 간격으로 센다(줄이 하나뿐이면 그 화면 비율의 보통 카드 크기, canvas-layout shotRowPitch) — Director 를 새로 열면
//     카드가 그려지기 전에 정해, 넉넉한 크기(9:16 샷 680)로 세면 새 카드가 샷 6 밑 351 · 새 카드끼리 618 떨어져 저장됐다(통합 확인 d-qa2 4번).
//     저장된 줄 카드는 이미 그려져 더 크면 그 크기로, 새 카드는 늘 한 줄 높이로 센다 — 새 카드는 러프 · 실사 그림이 오면 그 높이로 커진다.
//   - 사람이 막 옮겨 저장을 기다리는 카드 · 다시 읽는 사이 옮긴 카드는 건너뛴다(부르는 쪽이 skip 으로 준다).
//   순수 함수 — 저장은 부르는 쪽(director-store hydrateFromDb)이 한다. 약속: tests/director/added-shot-first-place.test.ts
import type { XYPosition } from '@xyflow/react'
import { generousCardSize, newShotPosition, NODE_ROW_GAP, shotRowPitch, type CardSizing } from '@/features/director/canvas-layout'
import { videoCardStacks } from '@/lib/director/video-card-stack'
import { isShotData, type DirectorNode } from '@/types/director'

export interface FirstPlacementInput {
  nodes: readonly DirectorNode[]
  /** 저장된 씬 · 샷 자리가 하나라도 있는가. */
  anySaved: boolean
  /** DB 에 자리가 없는 사람이 더한 샷(Storyboard 샷 id). */
  unsavedAddedShotIds: ReadonlySet<string>
  /** DB 에 자리가 있는 샷(Storyboard 샷 id) — 새 카드의 시작 높이는 이 샷들과 이미 정한 카드로만 센다. */
  savedShotIds: ReadonlySet<string>
  /** 보드 순서(sort_order)의 Storyboard 샷 id — 같은 씬에 여럿이면 이 차례로 아래로 쌓는다. */
  order: readonly string[]
  /** 건너뛸 카드(노드 id). */
  skip: ReadonlySet<string>
  sizing?: CardSizing
}

/** 첫 자리를 정할 카드(노드 id → 자리). 없으면 빈 지도. */
export function firstPlacements(input: FirstPlacementInput): Map<string, XYPosition> {
  const placed = new Map<string, XYPosition>()
  if (!input.anySaved || input.unsavedAddedShotIds.size === 0) return placed
  const rank = new Map(input.order.map((shotId, index) => [shotId, index]))
  const withVideoCard = videoCardStacks(input.nodes)
  const candidates = input.nodes
    .filter((node) =>
      isShotData(node.data) &&
      !!node.data.writerShotId &&
      !!node.data.parentSceneNodeId &&
      input.unsavedAddedShotIds.has(node.data.writerShotId) &&
      !withVideoCard.has(node.id) &&
      !input.skip.has(node.id))
    .sort((a, b) => {
      const ra = isShotData(a.data) ? rank.get(a.data.writerShotId ?? '') ?? Number.MAX_SAFE_INTEGER : 0
      const rb = isShotData(b.data) ? rank.get(b.data.writerShotId ?? '') ?? Number.MAX_SAFE_INTEGER : 0
      return ra - rb
    })
  // 후보 카드는 모두 먼저 빼고 센다 — 아직 자리를 안 정한 다른 새 카드를 지금(동기화가 놓은) 자리로 세면, 한 씬에 새 카드가 둘 이상일 때
  //   서로를 밀어 새 카드 수만큼 빈 줄이 생긴 채 저장됐다(검토 rev-director-r2 2-1). 하나를 정할 때마다 그 카드만 정한 자리로 되넣는다.
  const candidateIds = new Set(candidates.map((card) => card.id))
  let working = input.nodes.filter((node) => !candidateIds.has(node.id))
  const isSaved = (shot: DirectorNode) => isShotData(shot.data) && !!shot.data.writerShotId && input.savedShotIds.has(shot.data.writerShotId)
  const countsForRow = (shot: DirectorNode) => placed.has(shot.id) || isSaved(shot)
  const sizing = input.sizing ?? {}
  // 이미 그려진(또는 잰) 카드의 높이 — 모르면 0.
  const drawnHeight = (node: DirectorNode) => sizing.fresh?.get(node.id)?.height ?? node.measured?.height ?? 0
  for (const card of candidates) {
    if (!isShotData(card.data) || !card.data.parentSceneNodeId) continue
    const sceneId = card.data.parentSceneNodeId
    const savedRows = working.filter((node) => isShotData(node.data) && node.data.parentSceneNodeId === sceneId && isSaved(node))
    const rowHeight = shotRowPitch(savedRows, sizing.tall) - NODE_ROW_GAP
    const position = newShotPosition(working, sceneId, sizing, {
      countsForRow,
      rowHeight: (shot) => Math.max(rowHeight, placed.has(shot.id) ? 0 : drawnHeight(shot)),
      newCardSize: { width: generousCardSize('shot', sizing.tall).width, height: rowHeight },
    })
    if (!position) continue
    placed.set(card.id, position)
    working = [...working, { ...card, position }]
  }
  return placed
}
