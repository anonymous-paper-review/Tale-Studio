'use client'

// Artist 목록 끝 — 마지막 묶음과 다음 단계 줄(Storyboard 로 가기 등) 사이에 기록 상자가 들어갈 빈 자리를 둔다(검토 rev-director 3).
//   목록을 끝까지 내려도 마지막 줄 인물 · 배경 · 소품 카드의 기록 상자가 화면 아래로 잘렸다 — 상자는 늘 카드 아래(오너 2026-12-01)이고 화면을 저절로
//   올리지 않으니(오너 2026-12-02), 끝까지 내렸을 때 상자가 들어갈 자리가 있어야 한다.
//   빈 자리는 다음 단계 줄 위에 둔다: 줄 아래에 두면 상자가 크림색 [Storyboard로 가기] 바로 위에 놓여, 그 단추가 상자의 둥근 모서리 · 아래 끝으로
//   비쳐 밝은 곡선이 보였다(통합 QA). 위에 두면 마지막 줄 상자는 빈 자리에 떨어지고 단추는 그 아래에 그대로 보인다.
//   약속: tests/artist/history-box-room.test.ts
import type { ReactNode } from 'react'
import { HistoryBoxRoom } from '@/components/version-history/version-history-hover'

export function ArtistBoardEnd({ children }: { children: ReactNode }) {
  return (
    <>
      <HistoryBoxRoom />
      <div className="flex flex-wrap items-start justify-end gap-3" data-testid="artist-next-row">{children}</div>
    </>
  )
}
