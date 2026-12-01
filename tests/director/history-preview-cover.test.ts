// 미리 보는 동안 카드의 그림 자리는 그 판의 그림과 어느 판인지 꼬리표("v2 미리보기" · "Take 2 미리보기", Artist 는 "미리보기")를 보이고, 영상은 멈춘 첫 장면만 보인다 (오너 2026-12-02)
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'

import { HistoryPreviewContext, HistoryPreviewCover, VersionStrip, type VersionStripCard } from '@/components/version-history/version-history-hover'
import { useLocaleStore } from '@/stores/locale-store'

function setLocale(locale: 'ko' | 'en') {
  useLocaleStore.setState({ locale })
  Object.assign(useLocaleStore.getInitialState(), useLocaleStore.getState())
}
/** 그 판을 미리 보는 카드의 그림 자리(덮개)를 그린다 — preview 가 null 이면 미리 보는 판이 없다. */
const cover = (preview: VersionStripCard | null, props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(HistoryPreviewContext.Provider, { value: preview }, createElement(HistoryPreviewCover, props)))

const image: VersionStripCard = { id: 'job-2', label: 'v2', thumbUrl: 'https://media.test/v2-s.png' }
const take: VersionStripCard = { id: 't2', label: 'Take 2', thumbUrl: null, videoUrl: 'https://media.test/t2.mp4' }
const drawing: VersionStripCard = { id: 'c1', label: '3h ago', thumbUrl: 'https://media.test/c1.png' }

beforeEach(() => setLocale('en'))

describe('혼자 정한 것', () => {
  it('미리 보는 동안 카드의 그림 자리는 그 판의 그림을 보이고 어느 판인지 꼬리표를 붙인다 — 이미지 판은 "v2 미리보기", 영상은 "Take 2 미리보기"', () => {
    // 왜: 꼬리표가 없으면 카드 그림이 바뀐 것을 그 판을 채택한 것으로 읽는다 — 지금 보이는 것이 지금 판이 아니라는 것을 글로 알린다(d1202 혼자 정한 것 a).
    const out = cover(image)
    expect(out).toContain('data-testid="history-preview"')
    expect(out).toContain('src="https://media.test/v2-s.png"')
    expect(out).toContain('>v2 preview<')
    expect(cover(take)).toContain('>Take 2 preview<')
    setLocale('ko')
    expect(cover(image)).toContain('>v2 미리보기<')
    expect(cover(take)).toContain('>Take 2 미리보기<')
  })

  it('Artist 그림은 이름이 그린 때라, 미리 보는 동안 꼬리표는 "미리보기"뿐이다', () => {
    // 왜: Artist 칸에는 판 번호가 없어 이름이 "3시간 전" 같은 그린 때다 — "3시간 전 미리보기"는 말이 되지 않는다(d1202 혼자 정한 것 a).
    const out = cover(drawing, { nameless: true })
    expect(out).toContain('src="https://media.test/c1.png"')
    expect(out).toContain('>Preview<')
    expect(out).not.toContain('3h ago')
    setLocale('ko')
    expect(cover(drawing, { nameless: true })).toContain('>미리보기<')
  })

  it('미리 보는 판이 없으면 그림 자리에 아무것도 덮지 않는다', () => {
    // 왜: 정상 경로 고정 — 마우스를 올리지 않은 카드 · 지금 칸에 올린 카드는 지금 판 그대로다(d1202 혼자 정한 것 c).
    expect(cover(null)).toBe('')
    expect(cover(null, { nameless: true })).toBe('')
  })

  it('미리 보기는 그림 자리만 덮고 마우스를 받지 않아, 카드의 글 · 칩 · 단추는 그대로다', () => {
    // 왜: 판마다 다른 것은 그림 · 영상뿐이다 — 카드 전체를 덮으면 샷 글 · 상태 · 단추까지 가려 무엇을 미리 보는지 알 수 없다(d1202 혼자 정한 것 a).
    const tag = cover(image).match(/<span[^>]*data-testid="history-preview"[^>]*>/)![0]
    expect(tag).toMatch(/class="[^"]*\bpointer-events-none\b/)
    expect(tag).toMatch(/class="[^"]*\babsolute\b[^"]*\binset-0\b/)
  })

  it('기다림 카드가 덮은 카드에서는 미리 보기를 기다림 카드 위로 올려 보인다', () => {
    // 왜: 다시 만드는 중에는 기다림 카드가 카드 전체를 덮는다 — 미리 보기가 그 밑에 깔려, 상자는 뜨는데 칸에 올려도 카드에 아무것도 안 보였다(검토 hist2-review r4).
    //   기다리는 동안에만 올린다 — 평소에는 그림 위 단추 · 상태가 미리 보기 위에 남아야 한다(d1202 혼자 정한 것 j).
    const tagOf = (html: string) => html.match(/<span[^>]*data-testid="history-preview"[^>]*>/)![0]
    expect(tagOf(cover(image, { raised: true }))).toMatch(/class="[^"]*\bz-20\b/)
    expect(tagOf(cover(image))).not.toMatch(/class="[^"]*\bz-\d/)
  })

  it('영상 Take 미리 보기는 썸네일, 없으면 영상의 첫 장면을 멈춘 채 보이고 저절로 틀지 않는다', () => {
    // 왜: 마우스를 올렸다고 영상이 저절로 틀리면 안 된다(design §10.3 마우스 올림 자동 재생 금지, d1202 혼자 정한 것 b) — 어느 Take 인지는 첫 장면으로 가린다.
    const still = cover(take)
    expect(still).toContain('src="https://media.test/t2.mp4#t=0.1"')
    expect(still).toContain('preload="metadata"')
    expect(still).not.toMatch(/autoplay|controls|loop/i)
    const withThumb = cover({ ...take, thumbUrl: 'https://media.test/t2.jpg' })
    expect(withThumb).toContain('src="https://media.test/t2.jpg"')
    expect(withThumb).not.toContain('<video')
  })

  it('미리 보기는 그 판의 칸 그림과 같은 그림을 카드에 보인다', () => {
    // 왜: 오너 12/02 "히스토리 카드에 마우스 올리면 해당 내용들이 메인 카드에 보이게" — 칸에 보이던 그림과 카드에 뜨는 그림이 다르면 무엇을 미리 보는지 헷갈린다.
    //   보통은 시작 장이고, Storyboard 에서 화살표를 고친 판은 칸도 카드도 가운데 장(연출)이다(d1202 혼자 정한 것 b, 12/02 리드 고침).
    const card = { ...image, thumbUrl: 'https://media.test/v2-d.png' }
    const src = (html: string) => html.match(/<img[^>]*src="([^"]+)"/)?.[1]
    const cell = renderToStaticMarkup(createElement(VersionStrip, { cards: [card], more: 0, onOpen: () => {}, onMore: () => {} }))
    expect(src(cell)).toBe('https://media.test/v2-d.png')
    expect(src(cover(card))).toBe(src(cell))
  })
})
