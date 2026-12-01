'use client'

// Artist 카드의 기록 상자(오너 2026-11-26 A4 · 2026-12-01) — 인물 · 배경 · 소품 카드를 세 탭 공용 기록 상자(components/version-history)로 감싼다.
//   카드마다 부르는 부품이라 상자 계산(useArtistHistoryStrip — 훅)을 여기서 한다. 칸은 세 탭 모두 같은 정사각형이다(그림 비율과 상관없다).
//   누르면 onOpen(후보 id) — 카드가 상세를 그 그림으로 연다. 지금 칸 · "+N" 은 onMore — 지난 그림 없이 상세(모든 그림은 상세 기록에).
//   한 번도 다시 그리지 않은 카드도 지금 그림 한 칸으로 뜨고, 지난 칸에 마우스를 올린 동안은 카드의 그림 자리가 그 그림을 미리 보인다(오너 2026-12-02).
//   약속: tests/artist/history-cards.test.ts
import type { ReactNode } from 'react'
import { VersionHistoryHover } from '@/components/version-history/version-history-hover'
import { useArtistHistoryStrip } from './use-history-strip'

export function ArtistHistoryHover({ candidates, shownUrl, onOpen, onMore, children }: {
  candidates: ReadonlyArray<{ id: string; url: string; isSelected: boolean; generatedAt: string }> | null | undefined
  /** 카드에 보이는 그림 — 지난 판이 아니다. */
  shownUrl: string | null | undefined
  onOpen: (candidateId: string) => void
  onMore: () => void
  children: ReactNode
}) {
  const strip = useArtistHistoryStrip(candidates, shownUrl)
  return (
    <VersionHistoryHover cards={strip.cards} more={strip.more} onOpen={onOpen} onMore={onMore}>
      {children}
    </VersionHistoryHover>
  )
}
