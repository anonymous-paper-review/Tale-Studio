'use client'

// Artist 목록 끝 — 다음 단계 줄(Storyboard 로 가기 등) 아래에 기록 상자가 들어갈 빈 자리를 둔다(검토 rev-director 3).
//   목록을 끝까지 내리면 마지막 줄 인물 · 배경 · 소품 카드의 기록 상자가 화면 아래로 잘렸다 — 상자는 늘 카드 아래(오너 2026-12-01)라 올려 보일 자리가 있어야 한다.
//   약속: tests/artist/history-box-room.test.ts
import type { ReactNode } from 'react'
import { HistoryBoxRoom } from '@/components/version-history/version-history-hover'

export function ArtistBoardEnd({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="flex flex-wrap items-start justify-end gap-3" data-testid="artist-next-row">{children}</div>
      <HistoryBoxRoom />
    </>
  )
}
