// Storyboard 가 콘티 그림 없는 샷을 그리러 Writer 로 보내지 않고 그리는 중 · 저절로 그림 · 이야기 없음을 사실대로 말하는지 — 카드 · [시작] 알림 · 이어 그리기 판정을 검사한다(w-live 찾은 것 1 · 리드 2026-12-02)
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/i18n', async () => {
  const { translate } = await import('@/lib/i18n/translate')
  return { translate, useLocale: () => 'ko', useT: () => (text: string, params?: Record<string, string | number>) => translate('ko', text, params) }
})
vi.mock('@/components/lumi/lumi', () => ({ Lumi: () => null }))

import { RealShotCard, type RealShotCardProps } from '@/features/storyboard/real-shot-card'
import { HistoryPreviewContext } from '@/components/version-history/version-history-hover'
import { noContiNotice, noStoryNotice, storyboardCardPicture, storyboardRoughDrawing, storyboardStartView } from '@/lib/storyboard/real-board'
import { translate } from '@/lib/i18n/translate'
import type { Shot } from '@/types'

// 이 시험을 위해 지은 샷 — 콘티 그림이 있는 a, 그림이 없고 이야기가 있는 n, 그림도 이야기도 없는 e.
const conti = { url: 'https://x/r.png', status: 'completed', errorMessage: null, generatedAt: 1, frames: { start: 'https://x/s.png', direction: 'https://x/d.png', end: 'https://x/e.png' } }
const shots = [
  { shotId: 'a', roughStoryboard: conti, actionDescription: '미나가 돌아본다' },
  { shotId: 'n', roughStoryboard: null, actionDescription: '버스가 선다' },
  { shotId: 'e', roughStoryboard: null, actionDescription: '  ' },
] as never as Array<{ shotId: string; roughStoryboard: never; actionDescription: string }>
const idle = { busy: false, cancelled: false, shotIds: null }
const WRITER_WORDS = /Writer|콘티에서 그린/
const shot = (actionDescription: string) => ({
  shotId: 'n', sceneId: 's1', shotType: 'MS', actionDescription, characters: [], durationSeconds: 4, dialogueLines: [],
  camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }, lighting: { position: 'front', brightness: 50, colorTemp: 5600 }, generationMethod: 'I2V', roughStoryboard: null,
}) as unknown as Shot
const card = (patch: Partial<RealShotCardProps>) => {
  const props: RealShotCardProps = {
    shot: shot('버스가 선다'), label: '씬 1 · 샷 3', picture: storyboardCardPicture(null, null), wait: 'none', compact: false, announceWait: false,
    storyFontSize: '13.5px', locale: 'ko', entityNames: [], characterNames: new Map(), mentionNames: [], mentioned: false, armed: false, onOpen: () => {},
    ...patch,
  }
  return renderToStaticMarkup(createElement(HistoryPreviewContext.Provider, { value: null }, createElement(RealShotCard, props)))
}

describe('콘티 그림을 그리는 중인가', () => {
  // 왜(w-live 찾은 것 1): 채팅으로 더한 샷은 서버가 고르고 설계하는 10초 남짓 동안 작업이 큐에 없어, 카드가 "콘티 그림이 없어요"와 Writer 안내를 보이고
  //   보드 머리는 "만드는 중 0"이었다. 이어 그리기가 도는 동안 그 샷(그림 없음 · 이야기 있음)은 그리는 중으로 센다.
  it('이어 그리기가 도는 동안 콘티 그림이 없고 이야기가 있는 샷은 그리는 중으로 센다 — 작업이 아직 큐에 오르기 전에도', () => {
    expect([...storyboardRoughDrawing({ jobs: [], pending: [], fillRunning: true, shots })]).toEqual(['n'])
  })

  // 왜: 정상 경로 고정 — 이어 그리기가 돌지 않으면 큐의 러프 작업 · 보낸 샷만 그리는 중이다(지금 규칙).
  it('이어 그리기가 돌지 않으면 큐의 콘티 그림 작업과 이어 그리기가 보낸 샷만 그리는 중으로 센다', () => {
    const jobs = [{ id: 'r1', kind: 'shot_rough_storyboard', target: { writerShotIds: ['a'] } }] as never
    expect([...storyboardRoughDrawing({ jobs, pending: ['x'], fillRunning: false, shots })].sort()).toEqual(['a', 'x'])
  })
})

describe('콘티 그림이 없는 Storyboard 카드', () => {
  // 왜(리드 2026-12-02): Storyboard 화면이 있으면 Writer 콘티는 늘 잠겨 있다 — 그리러 Writer 로 보내지 않고, 이 화면이 열려 있으면 저절로 그린다는 사실을 말한다.
  it('이야기가 있는 샷의 콘티 그림 없는 카드는 Writer 로 보내지 않고 이 화면을 열어 두면 저절로 그린다고 말한다', () => {
    const html = card({})
    expect(html).toContain(translate('ko', 'Storyboard draws it automatically while this screen is open.'))
    expect(html).not.toMatch(WRITER_WORDS)
  })

  // 왜: 이야기가 빈 샷은 콘티 그림을 그리지 못한다(서버가 건너뛴다) — 잠긴 콘티 카드와 같은 말로 그릴 수 없다고만 한다.
  it('이야기가 빈 샷의 콘티 그림 없는 카드는 그릴 수 없다고 말한다', () => {
    const html = card({ shot: shot('  ') })
    expect(html).toContain('이야기가 없는 샷이라 그릴 수 없어요.')
    expect(html).not.toContain(translate('ko', 'Storyboard draws it automatically while this screen is open.'))
  })
})

describe('[시작]이 빼는 샷 알림', () => {
  // 왜(리드 — [시작] 안내도 같은 사실로): 이야기가 빈 샷은 "그려지면 다시 누르라"가 거짓이다 — 따로 세고 그릴 수 없어 뺀다고 알린다.
  it('[시작]은 이야기가 빈 샷을 콘티 그림 없음과 따로 세고, 그릴 수 없어 뺀다고 알린다', () => {
    const view = storyboardStartView({ shots, realOf: () => null, drawing: new Set(), batch: idle })
    expect(view.noConti).toEqual(['n'])
    expect(view.noStory).toEqual(['e'])
    expect(noStoryNotice('ko', ['샷 3'])).toBe('이야기가 없는 샷 3은(는) 그릴 수 없어 빼고 만들어요.')
    expect(noStoryNotice('en', ['Shot 3'])).toBe("Shot 3 has no story, so it can't be drawn and is left out.")
    expect(noStoryNotice('ko', [])).toBeNull()
    const many = noStoryNotice('ko', Array.from({ length: 12 }, (_, i) => `샷 ${i + 1}`)) ?? ''
    expect(many).toContain('샷 10 외 2컷')
    for (const text of [noContiNotice('ko', ['샷 3']), noContiNotice('en', ['Shot 3']), noStoryNotice('ko', ['샷 3'])]) {
      expect(text).not.toMatch(WRITER_WORDS)
      expect(text).not.toContain('—')
    }
  })

  // 왜: [시작]을 누르면 이야기가 빈 샷도 먼저 알린다 — 그리는 중 · 콘티 없음 알림과 같은 자리(누를 때).
  it('[시작]을 누르면 이야기가 빈 샷이 있으면 그 이름을 먼저 알린다', () => {
    const src = readFileSync('src/features/storyboard/header-actions.tsx', 'utf8')
    expect(src).toMatch(/const storyNotice = noStoryNotice\(locale, view\.noStory\.map\(nameOf\)\)\s*if \(storyNotice\) toast\.info\(storyNotice\)/)
  })
})
