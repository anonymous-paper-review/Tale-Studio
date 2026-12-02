'use client'

import { DeleteConfirmModal } from '@/features/director/canvas-popups/DeleteConfirmModal'
import { DirectorNodePopup } from '@/features/director/canvas-popups/DirectorNodePopup'
import { AddShotStoryDialog } from '@/features/director/canvas-popups/AddShotStoryDialog'

/**
 * 스토리보드 보기에서도 노드 편집 팝업(더블클릭)과 지우기 확인 창(Lumi 의 지우기 부탁 포함)을 붙인다.
 * 노드 보기는 캔버스(CanvasInner) 안의 같은 창을 쓰므로 여기서는 붙이지 않는다 — 한 번에 하나만.
 * 예전에는 확인 창이 캔버스 안에만 있어, 스토리보드 보기에서 Lumi 가 "확인 창에서 승인하면 지워져요"라고 해도 창이 뜨지 않았다(2026-12-01 재현).
 */
export function StoryboardViewPopups({ viewMode }: { viewMode: 'node' | 'storyboard' }) {
  if (viewMode !== 'storyboard') return null
  return (
    <>
      <DirectorNodePopup />
      <DeleteConfirmModal />
      {/* 씬 팝업 [+ 샷]의 이야기 창(2026-12-02) — 노드 보기는 캔버스 안의 같은 창을 쓴다. */}
      <AddShotStoryDialog />
    </>
  )
}
