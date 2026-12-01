// Artist 인물 카드의 미리 보기는 카드가 지금 그림을 보이는 것과 같은 화질(원본)로 보이고, 그 밖의 카드는 지금 그림처럼 작은 그림(썸네일)을 쓴다 (검토 hist2-review r5, 2026-12-02)
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// 작은 그림(썸네일) 스위치가 켜진 운영과 같은 조건 — 썸네일 주소는 원본 이름 뒤에 _thumb.webp 가 붙는다.
vi.mock('@/lib/image-url', async (original) => ({
  ...await original<typeof import('@/lib/image-url')>(),
  thumbUrl: (url: string | null | undefined) => (url ? url.replace(/\.png$/, '_thumb.webp') : undefined),
}))

import { HistoryPreviewContext, HistoryPreviewCover, type VersionStripCard } from '@/components/version-history/version-history-hover'

const ORIGINAL = 'https://media.test/sheet-old.png'
const SMALL = 'https://media.test/sheet-old_thumb.webp'
const sheet: VersionStripCard = { id: 'c1', label: '3h ago', thumbUrl: ORIGINAL }
const cover = (props: Record<string, unknown>) =>
  renderToStaticMarkup(createElement(HistoryPreviewContext.Provider, { value: sheet }, createElement(HistoryPreviewCover, props)))
/** 미리 보기 자리에 놓인 그림 주소들 — 밑에서 위로 쌓인 차례. */
const pictures = (html: string) => [...html.matchAll(/<img[^>]*src="([^"]+)"/g)].map((match) => match[1])

describe('혼자 정한 것 (리드, 검토 r5)', () => {
  it('Artist 인물 카드의 미리 보기는 카드가 지금 그림을 보이는 것과 같은 화질(원본)로 보인다', () => {
    // 왜: 인물 시트는 카드가 원본을 보인다 — 미리 보기만 작은 그림이면, 지난 칸에 마우스를 올릴 때 시트가 흐릿해져 판끼리 견줄 수 없다(운영은 작은 그림 스위치가 켜져 있다).
    expect(pictures(cover({ nameless: true, original: true })).at(-1)).toBe(ORIGINAL)
  })

  it('그 밖의 카드 미리 보기는 카드의 지금 그림처럼 작은 그림을 쓴다', () => {
    // 왜: 정상 경로 고정 — 배경 · 소품 · Storyboard · Director 카드는 지금 그림도 작은 그림이라, 미리 보기만 원본이면 느리게 뜨고 화질이 튄다.
    expect(pictures(cover({ nameless: true }))).toEqual([SMALL])
    expect(pictures(cover({}))).toEqual([SMALL])
  })
})

describe('혼자 정한 것 (hist2)', () => {
  it('인물 카드의 미리 보기는 원본을 받는 동안 작은 그림을 먼저 보이고, 다 받으면 원본이 그 위를 덮는다', () => {
    // 왜: 원본 시트는 크다 — 원본만 두면 지난 칸에 처음 올릴 때 받는 동안 카드 그림 자리가 빈 칸으로 번쩍인다. 작은 그림은 상자 칸이 이미 받아 두어 바로 보인다.
    const html = cover({ nameless: true, original: true })
    expect(pictures(html)).toEqual([SMALL, ORIGINAL])
    // 원본은 작은 그림과 같은 자리에 겹쳐 놓인다.
    expect(html).toMatch(new RegExp(`<img[^>]*src="${ORIGINAL.replace(/[.]/g, '\\.')}"[^>]*class="[^"]*\\babsolute\\b[^"]*\\binset-0\\b`))
  })
})
