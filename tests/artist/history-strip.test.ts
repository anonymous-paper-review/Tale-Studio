// Artist 인물 · 배경 · 소품 카드의 기록 상자는 지금 그림을 맨 앞에 두고(지금 그림뿐이어도 한 칸) 그린 때로 이름을 달며, 다른 작품 스타일 판에서 그린 그림은 흐리게 보인다 (오너 2026-11-26 A4 · 2026-12-01 · 2026-12-02)
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { VersionStrip } from '@/components/version-history/version-history-hover'
import { useArtistHistoryStrip } from '@/features/artist-room/use-history-strip'
import { useArtistVersionStore } from '@/stores/artist-version-store'
import { useLocaleStore } from '@/stores/locale-store'
import { useProducerStore } from '@/stores/producer-store'

const NOW = new Date('2026-11-26T12:00:00.000Z')
const cand = (id: string, hoursAgo: number, selected = false) => ({
  id, url: `https://media.test/${id}.png`, isSelected: selected, sourceHash: null,
  generatedAt: new Date(NOW.getTime() - hoursAgo * 3600_000).toISOString(),
})
const versionView = (n: number, styleKey: string, current: boolean, active: Array<{ from: string | null; to: string | null }>) =>
  ({ n, styleId: styleKey, styleKey, customStyle: null, current, active, createdAt: '', thumbs: [] })

/** 정적 렌더는 스토어의 처음 값을 읽는다 — 지금 값을 처음 값으로 옮겨 그린다(style-version-screen 과 같은 방법). */
function serveCurrent(...stores: Array<{ getState: () => object; getInitialState: () => object }>) {
  for (const store of stores) Object.assign(store.getInitialState(), store.getState())
}
function Probe({ candidates, shown }: { candidates: ReturnType<typeof cand>[]; shown: string | null }) {
  const strip = useArtistHistoryStrip(candidates, shown)
  return createElement(VersionStrip, { ...strip, onOpen: () => {}, onMore: () => {} })
}
const render = (candidates: ReturnType<typeof cand>[], shown: string | null) => {
  serveCurrent(useLocaleStore, useProducerStore, useArtistVersionStore)
  return renderToStaticMarkup(createElement(Probe, { candidates, shown })).replace(/&#x27;/g, "'")
}
const cardTag = (out: string, id: string) => out.match(new RegExp(`<button[^>]*data-id="${id}"[^>]*>`))?.[0] ?? ''

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  useLocaleStore.setState({ locale: 'en' })
  useProducerStore.setState({
    styleAnchorKey: 'watercolor', customStyleAnchor: null,
    styleAnchors: [
      { key: 'real', label: '실사', medium: 'photo', imageUrl: null, previewUrl: null, subtitle: null },
      { key: 'watercolor', label: '수채화', medium: 'watercolor', imageUrl: null, previewUrl: null, subtitle: null },
    ],
  } as never)
  useArtistVersionStore.setState({ versions: [] })
})
afterEach(() => vi.useRealTimers())

describe('Artist 지난 그림 줄', () => {
  it('인물 · 배경 · 소품 카드의 기록 상자는 카드에 보이는 그림을 맨 앞(지금)에 두고, 지난 그림을 가장 새 것부터 4개까지 그린 때("3시간 전")로 이름 붙여 보인다', () => {
    // 왜: 오너 A4 "과거 이력 아래에 뜨기 (5개까지 작은 카드 형태로)" · 12/01 "지금 버전도 5개의 리스트에 포함" — Artist 칸에는 판 번호가 없어 언제 그린 그림인지로 가린다(m1126 o).
    const candidates = [cand('a', 50), cand('b', 30), cand('c', 3), cand('d', 2), cand('e', 1), cand('f', 0.5), cand('now', 0, true)]
    const out = render(candidates, 'https://media.test/now.png')
    expect([...out.matchAll(/data-id="([a-z]+)"/g)].map((m) => m[1])).toEqual(['now', 'f', 'e', 'd', 'c'])
    expect(cardTag(out, 'now')).toContain('aria-current="true"')
    expect(out).toContain('>Just now<')
    expect(out).toContain('>30m ago<')
    expect(out).toContain('>3h ago<')
    expect(out).toContain('>+2<')
    useLocaleStore.setState({ locale: 'ko' })
    expect(render(candidates, 'https://media.test/now.png')).toContain('>3시간 전<')
  })

  it('한 번도 다시 그리지 않은 카드(지금 그림뿐)의 기록 상자에는 지금 그림 한 칸만 보인다', () => {
    // 왜: 오너 12/02 "한 번도 재생성이 안 된 카드도 … 히스토리 뜨게 해줘 (현재 버전만 나오게)" — 처음 그린 그림만 있는 인물 · 배경 · 소품 카드는 마우스를 올려도 아무 일이 없었다.
    const out = render([cand('now', 2, true)], 'https://media.test/now.png')
    expect([...out.matchAll(/data-id="([a-z]+)"/g)].map((m) => m[1])).toEqual(['now'])
    expect(cardTag(out, 'now')).toContain('aria-current="true"')
    expect(out).toContain('>2h ago<')
    expect(out).not.toContain('data-testid="version-strip-more"')
    // 남은 후보가 없는 그림(시트를 따로 만든 경우)도 지금 그림 한 칸이다.
    const sheet = render([], 'https://media.test/sheet.png')
    expect([...sheet.matchAll(/data-id="([a-z]+)"/g)].map((m) => m[1])).toEqual(['current'])
  })

  it('그림이 아직 없는 카드는 보일 그림이 없어 기록 상자가 뜨지 않는다', () => {
    // 왜: 빈 칸 하나짜리 상자는 고장처럼 보인다(d1202 혼자 정한 것 d) — 처음 그리는 중이거나 아직 그리지 않은 카드.
    const out = render([], null)
    expect(out).not.toContain('data-testid="version-strip-card"')
    expect(out).not.toContain('data-testid="version-strip-more"')
  })

  it('카드 그림이 남은 후보에 없으면(시트를 따로 만든 경우) 지금 칸은 이름 없이 "지금" 표시만 보인다', () => {
    // 왜: 이름도 "지금", 그림 위 표시도 "지금"이라 같은 말이 두 번 보였다(검토 rev-director 11).
    const out = render([cand('a', 5), cand('b', 3)], 'https://media.test/sheet.png')
    expect([...out.matchAll(/data-id="([a-z]+)"/g)].map((m) => m[1])).toEqual(['current', 'b', 'a'])
    expect(out.match(/>Current</g)).toHaveLength(1)
    expect(cardTag(out, 'current')).toContain('title="Current"')
  })

  it('다른 작품 스타일 판에서 그린 지난 그림은 흐리게 보이고, 마우스를 올리면 어느 판 · 스타일인지 보인다', () => {
    // 왜: 작품 스타일은 하나라 다른 스타일 그림은 채택할 수 없다(10/28 오너) — 상세 기록의 [불러오기]가 꺼지는 것과 같은 판정 · 같은 말.
    const switchedAt = new Date(NOW.getTime() - 10 * 3600_000).toISOString()
    useArtistVersionStore.setState({ versions: [versionView(1, 'real', false, [{ from: null, to: switchedAt }]), versionView(2, 'watercolor', true, [{ from: switchedAt, to: null }])] as never })
    const out = render([cand('old', 20), cand('new', 2), cand('now', 0, true)], 'https://media.test/now.png')
    expect(cardTag(out, 'old')).toContain('opacity-50')
    expect(cardTag(out, 'old')).toContain('title="20h ago · v1 · Live Action · another style"')
    expect(cardTag(out, 'new')).not.toContain('opacity-50')
    expect(cardTag(out, 'new')).toContain('title="2h ago"')
  })
})
