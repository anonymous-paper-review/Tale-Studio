// Storyboard 실사 카드가 지금 카드 모양(이름 · 길이 · 그림 · 샷 글 · 대사 · 칩) 그대로 실사 · 콘티 · 없음 그림과 카드 위 기다림, 멘션 테두리를 보이는지 검사한다
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/i18n', async () => {
  const { translate } = await import('@/lib/i18n/translate')
  return { translate, useLocale: () => 'ko', useT: () => (text: string, params?: Record<string, string | number>) => translate('ko', text, params) }
})
// Lumi 는 그림 한 장(still) — 시험에서는 그리지 않는다.
vi.mock('@/components/lumi/lumi', () => ({ Lumi: () => null }))

import { RealShotCard, type RealShotCardProps } from '@/features/storyboard/real-shot-card'
import { HistoryPreviewContext, type VersionStripCard } from '@/components/version-history/version-history-hover'
import { storyboardCardPicture } from '@/lib/storyboard/real-board'
import type { RoughStoryboardImage, Shot } from '@/types'

// 이 시험을 위해 지은 샷과 그림.
const rough: RoughStoryboardImage = {
  url: 'https://x/rough-start.png',
  status: 'completed',
  errorMessage: null,
  generatedAt: 1,
  frames: { start: 'https://x/rough-start.png', direction: 'https://x/rough-dir.png', end: 'https://x/rough-end.png' },
}
const real = { url: 'https://x/real-start.png', status: 'completed', generatedAt: 2, frames: { start: 'https://x/real-start.png', direction: 'https://x/real-dir.png', end: 'https://x/real-end.png' } }
const shot = {
  shotId: 'sh_01_02',
  sceneId: 'sc_01',
  shotType: 'MS',
  actionDescription: '미나가 정류장에서 돌아본다',
  characters: ['mina'],
  durationSeconds: 5,
  dialogueLines: [{ characterId: 'mina', text: '거기 누구야?', emotion: '', delivery: '', durationHint: 2 }],
  camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 },
  lighting: { position: 'front', brightness: 50, colorTemp: 5600 },
  generationMethod: 'I2V',
  roughStoryboard: rough,
} as unknown as Shot

/** preview = 기록 상자에서 지금 마우스를 올린 지난 칸(없으면 미리 보는 판이 없다). */
function card(patch: Partial<RealShotCardProps> = {}, preview: VersionStripCard | null = null): string {
  const props: RealShotCardProps = {
    shot,
    label: '씬 1 · 샷 2',
    picture: storyboardCardPicture(rough, null),
    wait: 'none',
    compact: false,
    announceWait: false,
    storyFontSize: '13.5px',
    locale: 'ko',
    entityNames: [],
    characterNames: new Map([['mina', '미나']]),
    mentionNames: ['미나'],
    mentionLabel: '샷 2',
    mentioned: false,
    armed: false,
    onOpen: () => {},
    ...patch,
  }
  return renderToStaticMarkup(createElement(HistoryPreviewContext.Provider, { value: preview }, createElement(RealShotCard, props)))
}

describe('Storyboard 실사 카드', () => {
  // 왜(오너 S1 "현재 UI 그대로"): 카드는 지금 Storyboard 카드처럼 보드 전체 번호 이름 · 길이 · 샷 글 · 대사 한 줄 · 샷 크기 칩을 보인다.
  it('카드는 지금 Storyboard 카드처럼 이름 · 길이 · 샷 글 · 대사 한 줄 · 샷 크기 칩을 보인다', () => {
    const html = card()
    expect(html).toContain('씬 1 · 샷 2')
    expect(html).toContain('5초')
    expect(html).toContain('정류장에서 돌아본다')
    expect(html).toContain('미나 “거기 누구야?”')
    expect(html).toContain('>MS<')
  })

  // 왜(오너 S2 "콘티인 상태로 시작"): 실사가 없을 때는 Writer 콘티 그림을 보이되, 실사가 아니라는 것을 꼬리표로 알린다(혼자 정한 것 m).
  it('실사가 없는 카드는 콘티 그림에 "콘티" 꼬리표를 붙여 보인다', () => {
    const html = card({ picture: storyboardCardPicture(rough, null) })
    expect(html).toContain('https://x/rough-start.png')
    expect(html).toContain('>콘티<')
    expect(html).toContain('data-picture="conti"')
  })

  // 왜(오너 S2 "(현재)디렉터의 스토리보드 상태"): 실사가 생기면 콘티 대신 실사 시작 · 연출 · 끝을 보이고 꼬리표는 없다.
  it('실사가 있는 카드는 실사 그림을 보이고 "콘티" 꼬리표가 없다', () => {
    const html = card({ picture: storyboardCardPicture(rough, real) })
    expect(html).toContain('https://x/real-start.png')
    expect(html).not.toContain('https://x/rough-start.png')
    expect(html).not.toContain('>콘티<')
  })

  // 왜: 오너 12/02 "히스토리 카드에 마우스 올리면 해당 내용들이 메인 카드에 보이게 해줘 (프리뷰 느낌으로)" — 판마다 다른 것은 그림이라
  //   그림 자리만 그 판으로 바꾸고 꼬리표로 알린다. 샷 글 · 대사 · 칩은 판과 상관없어 그대로다(d1202 혼자 정한 것 a).
  it('기록 상자의 지난 칸에 마우스를 올린 동안 카드의 그림 자리는 그 판의 그림과 "v2 미리보기" 꼬리표를 보이고, 샷 글 · 대사 · 칩은 그대로다', () => {
    const html = card({ picture: storyboardCardPicture(rough, real) }, { id: 'job-2', label: 'v2', thumbUrl: 'https://x/v2-start.png' })
    expect(html).toContain('data-testid="history-preview"')
    expect(html).toContain('src="https://x/v2-start.png"')
    expect(html).toContain('>v2 미리보기<')
    // 그림 자리 안에 놓인다 — 지금 그림 뒤, 샷 글 앞.
    const at = html.indexOf('data-testid="history-preview"')
    expect(at).toBeGreaterThan(html.indexOf('https://x/real-start.png'))
    expect(at).toBeLessThan(html.indexOf('정류장에서 돌아본다'))
    expect(html).toContain('거기 누구야?')
    expect(html).toContain('>MS<')
    // 미리 보는 판이 없으면 지금 그림 그대로다.
    const plain = card({ picture: storyboardCardPicture(rough, real) })
    expect(plain).not.toContain('data-testid="history-preview"')
    expect(plain).toContain('https://x/real-start.png')
  })

  // 왜: 실사를 다시 그리는 동안 기다림 카드가 카드 전체를 덮어, 기록 상자의 칸에 올려도 미리 보기가 그 밑에 깔려 안 보였다(검토 hist2-review r4).
  //   기다리는 동안에만 미리 보기를 기다림 카드 위로 올린다.
  it('다시 그리는 중이라 기다림 카드가 덮은 카드도, 칸에 마우스를 올리면 그 판을 그림 자리에 미리 보인다', () => {
    const preview = { id: 'job-2', label: 'v2', thumbUrl: 'https://x/v2-start.png' }
    const tagOf = (html: string) => html.match(/<span[^>]*data-testid="history-preview"[^>]*>/)![0]
    const waiting = card({ picture: storyboardCardPicture(rough, real), wait: 'drawing' }, preview)
    expect(waiting).toContain('이미지를 그리고 있어요')
    expect(waiting).toContain('src="https://x/v2-start.png"')
    expect(tagOf(waiting)).toMatch(/class="[^"]*\bz-20\b/)
    // 기다림이 없을 때는 올리지 않는다.
    expect(tagOf(card({ picture: storyboardCardPicture(rough, real) }, preview))).not.toMatch(/class="[^"]*\bz-\d/)
  })

  // 왜(혼자 정한 것 f): 콘티 그림이 없으면 실사도 못 만든다 — 빈 칸이 고장처럼 보이지 않게 어떻게 그려지는지 알린다.
  //   2026-12-02 이름 · 기대 바꿈(w-live 찾은 것 1 · 리드 — Storyboard 화면이 있으면 Writer 콘티는 잠겨 있어 그리러 Writer 로 보내지 않는다).
  //   (옛 이름 '콘티 그림도 없는 카드는 "콘티 그림이 없어요"와 Writer 에서 그린 뒤 [시작]을 누르라는 안내를 보인다', 옛 기대 'Writer 콘티에서 그린 뒤 [시작]을 눌러 주세요.')
  it('콘티 그림도 없는 카드는 "콘티 그림이 없어요"와 이 화면을 열어 두면 저절로 그린다는 안내를 보이고 Writer 로 보내지 않는다', () => {
    const html = card({ picture: storyboardCardPicture(null, null) })
    expect(html).toContain('콘티 그림이 없어요')
    expect(html).toContain('Storyboard 화면을 열어 두면 저절로 그려요.')
    expect(html).not.toContain('Writer 콘티에서 그린 뒤')
  })

  // 왜(오너 S5 · O7 "카드에 로딩창"): 실사를 그리는 동안 화면을 막지 않고 그 카드만 덮는다.
  it('실사를 그리는 카드는 카드 전체를 덮는 기다림 카드로 "이미지를 그리고 있어요"와 샷 이름을 보인다', () => {
    const html = card({ wait: 'drawing', announceWait: true })
    expect(html).toContain('이미지를 그리고 있어요')
    expect(html).toContain('씬 1 · 샷 2 · 5초')
    expect(html).toContain('role="status"')
  })

  // 왜(혼자 정한 것 — Director 카드와 같은 말): [시작]이 맡았지만 아직 보내지 않은 샷은 "곧 그린다"를 보여야 다시 누르지 않는다.
  it('[시작] 차례를 기다리는 카드는 "이미지 생성 대기 중" 기다림 카드를 보인다', () => {
    expect(card({ wait: 'queued' })).toContain('이미지 생성 대기 중')
  })

  // 왜(리드 2026-11-26 — Storyboard 가 빠진 콘티 그림을 이어 그린다): 그리는 동안 "콘티 그림이 없어요"가 보이면 고장으로 읽힌다 — 그 카드만 덮어 지금 그린다고 보인다.
  it('콘티 그림을 그리는 중인 카드는 카드를 덮는 기다림 카드로 "콘티 그림을 그리고 있어요"를 보인다', () => {
    const html = card({ picture: storyboardCardPicture(null, null), wait: 'rough' })
    expect(html).toContain('콘티 그림을 그리고 있어요')
    expect(html).toContain('data-wait="rough"')
  })

  // 왜(11/9 실측): 축척 5 · 6열 카드에는 설명까지 들어가지 않는다 — 제목만 남긴다(지금 보드와 같은 규칙).
  it('좁은 카드의 기다림에는 설명 없이 제목만 보인다', () => {
    const html = card({ wait: 'drawing', compact: true })
    expect(html).toContain('이미지를 그리고 있어요')
    expect(html).not.toContain('씬 1 · 샷 2 · 5초')
  })

  // 왜(정상 경로 고정): 기다림이 없으면 카드를 덮지 않는다.
  it('기다림이 없는 카드는 기다림 카드를 덮지 않는다', () => {
    const html = card()
    expect(html).not.toContain('이미지를 그리고 있어요')
    expect(html).not.toContain('이미지 생성 대기 중')
  })

  // 왜(G3 · Producer · Artist 카드와 같은 모양): 입력에 "@샷 N"이 붙은 카드는 하늘색 테두리로 어느 카드가 붙었는지 보인다.
  it('채팅 입력에 "@샷 N"이 붙은 카드는 하늘색 테두리로 보인다', () => {
    expect(card({ mentioned: true })).toContain('ring-sky-400/70')
    expect(card({ mentioned: false })).not.toContain('ring-sky-400/70')
  })
})
