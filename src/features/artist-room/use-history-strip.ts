'use client'

// Artist 기록 상자의 작은 칸(오너 2026-11-26 A4 · 2026-12-01) — 인물 · 배경 · 소품 카드가 같이 쓴다(상자 부품은 components/version-history).
//   맨 앞 칸 = 카드에 보이는 그림(지금, 오너 12/01 "지금 버전도 5개의 리스트에 포함"), 나머지 = 칸에 남은 그림 중 카드에 보이는 그림을 뺀 것
//   가장 새 것부터(lib/version-history pastCandidates · historyStrip) — 모두 5칸까지. 지금 그림뿐이면 한 칸(오너 12/02), 그림이 아직 없으면 빈 상자.
//   Artist 칸에는 판 번호가 없어 이름은 그린 때("3시간 전")다. 다른 작품 스타일 판에서 그린 그림은 흐리게 보이고 마우스를 올리면
//   어느 판 · 스타일인지 보인다 — 상세 기록(시계)의 [불러오기]가 꺼지는 것과 같은 판정 · 같은 말(useHistoryStyle).
//   약속: tests/artist/history-strip.test.ts
import { useT } from '@/lib/i18n'
import { relativeTime } from '@/lib/i18n/relative-time'
import { historyStrip, pastCandidates } from '@/lib/version-history'
import type { VersionStripCard } from '@/components/version-history/version-history-hover'
import { useHistoryStyle } from './use-history-style'

type Candidate = { id: string; url: string; isSelected: boolean; generatedAt: string }

export function useArtistHistoryStrip(
  candidates: ReadonlyArray<Candidate> | null | undefined,
  shownUrl: string | null | undefined,
): { cards: VersionStripCard[]; more: number } {
  const t = useT()
  const style = useHistoryStyle()
  // 지금 그림 — 카드에 보이는 그림. 칸에 남은 후보면 그 후보(id · 그린 때), 아니면(시트를 따로 만든 등) 그 그림만.
  const shown = shownUrl ? (candidates ?? []).find((candidate) => candidate.url === shownUrl) ?? null : null
  const current: Candidate | null = shownUrl ? shown ?? { id: 'current', url: shownUrl, isSelected: true, generatedAt: '' } : null
  const strip = historyStrip(pastCandidates(candidates, shownUrl), current)
  return {
    cards: strip.shown.map((candidate) => {
      if (candidate === current) {
        // 그린 때를 모르는 지금 그림(시트를 따로 만든 등)은 이름을 비운다 — 그림 위 "지금" 표시와 같은 말이 두 번 보였다(검토 rev-director 11).
        return { id: candidate.id, label: candidate.generatedAt ? relativeTime(candidate.generatedAt, t) : '', thumbUrl: candidate.url, current: true }
      }
      const state = style.describe?.(candidate) ?? null
      return { id: candidate.id, label: relativeTime(candidate.generatedAt, t), thumbUrl: candidate.url, note: state?.note ?? null, dimmed: !!state?.disabled }
    }),
    more: strip.more,
  }
}
