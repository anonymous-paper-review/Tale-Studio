// Storyboard 가 반복 실패로 멈춘 샷(서버가 건너뜀)을 그리는 중 · 저절로 그림이라 하지 않고 멈춘 까닭과 Writer 콘티 카드의 [패널 생성]을 알리는지 — 그리는 중 판정 · 카드 · [시작] 알림을 검사한다(검토 rev-w-lock 중간 1 · 낮음 1, 리드 2026-12-02)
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
import { roughGaveUpNotice, storyboardCardPicture, storyboardRoughDrawing, storyboardStartView } from '@/lib/storyboard/real-board'
import { translate } from '@/lib/i18n/translate'
import type { Shot } from '@/types'

// 이 시험을 위해 지은 샷 — 콘티 그림이 있는 a, 그림이 없고 이야기가 있는 n, 그림이 없고 반복 실패로 멈춘 g.
const conti = { url: 'https://x/r.png', status: 'completed', errorMessage: null, generatedAt: 1, frames: { start: 'https://x/s.png', direction: 'https://x/d.png', end: 'https://x/e.png' } }
const shots = [
  { shotId: 'a', roughStoryboard: conti, actionDescription: '미나가 돌아본다' },
  { shotId: 'n', roughStoryboard: null, actionDescription: '버스가 선다' },
  { shotId: 'g', roughStoryboard: null, actionDescription: '우산을 접는다' },
] as never as Array<{ shotId: string; roughStoryboard: never; actionDescription?: string }>
const idle = { busy: false, cancelled: false, shotIds: null }
const AUTO = 'Storyboard draws it automatically while this screen is open.'
const STOPPED_CARD = '여러 번 실패해 그리기를 멈췄어요. Writer 콘티에서 이 샷 카드의 [패널 생성]을 눌러 주세요.'
const shot = (actionDescription: string) => ({
  shotId: 'g', sceneId: 's1', shotType: 'MS', actionDescription, characters: [], durationSeconds: 4, dialogueLines: [],
  camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }, lighting: { position: 'front', brightness: 50, colorTemp: 5600 }, generationMethod: 'I2V', roughStoryboard: null,
}) as unknown as Shot
const card = (patch: Partial<RealShotCardProps>) => {
  const props: RealShotCardProps = {
    shot: shot('우산을 접는다'), label: '씬 1 · 샷 3', picture: storyboardCardPicture(null, null), wait: 'none', compact: false, announceWait: false,
    storyFontSize: '13.5px', locale: 'ko', entityNames: [], characterNames: new Map(), mentionNames: [], mentioned: false, armed: false, onOpen: () => {},
    ...patch,
  }
  return renderToStaticMarkup(createElement(HistoryPreviewContext.Provider, { value: null }, createElement(RealShotCard, props)))
}

describe('반복 실패로 멈춘 샷과 그리는 중', () => {
  // 왜(검토 rev-w-lock 중간 1): 서버는 반복 실패로 멈춘 샷을 건너뛴다 — 이어 그리기가 도는 동안 그 샷을 그리는 중으로 세면 끝내 오지 않을 그림을 기다리게 된다.
  it('이어 그리기가 도는 동안에도 반복 실패로 멈춘 샷은 그리는 중으로 세지 않는다', () => {
    expect([...storyboardRoughDrawing({ jobs: [], pending: [], fillRunning: true, shots, gaveUp: ['g'] })]).toEqual(['n'])
  })

  // 왜(혼자 정한 것): Writer 콘티 카드에서 다시 그리면 그 작업이 큐에 오른다 — 그동안은 멈춘 샷이어도 그리는 중이다(다 그리면 카드가 그 그림을 보인다).
  it('반복 실패로 멈춘 샷이라도 큐에 콘티 그림 작업이 있으면 그리는 중으로 센다', () => {
    const jobs = [{ id: 'r1', kind: 'shot_rough_storyboard', target: { writerShotIds: ['g'] } }] as never
    expect([...storyboardRoughDrawing({ jobs, pending: [], fillRunning: false, shots, gaveUp: ['g'] })]).toEqual(['g'])
  })

  // 왜(검토 rev-w-lock 낮음 1): 이야기 칸을 모르는 샷을 "이야기가 빈 샷" 판정은 이야기가 있는 샷으로 보는데, 그리는 중 판정은 빈 샷으로 봤다 — 두 판정이 같게 본다.
  it('이야기 칸을 모르는 샷은 이야기가 있는 샷처럼 이어 그리기가 도는 동안 그리는 중으로 센다', () => {
    const unknown = [{ shotId: 'u', roughStoryboard: null }]
    expect([...storyboardRoughDrawing({ jobs: [], pending: [], fillRunning: true, shots: unknown })]).toEqual(['u'])
    expect(storyboardStartView({ shots: unknown, realOf: () => null, drawing: new Set(), batch: idle }).noConti).toEqual(['u'])
  })
})

describe('반복 실패로 멈춘 샷의 Storyboard 카드', () => {
  // 왜(검토 rev-w-lock 중간 1): 멈춘 샷은 이 화면이 저절로 그리지 않는다 — "저절로 그려요" 대신 멈춘 까닭과 다시 그리는 곳을 알린다.
  //   다시 그리는 곳은 Writer 콘티의 그 카드다. 잠긴 콘티에서 그 카드는 [패널 생성](사람이 누른 그리기 — 반복 실패 멈춤을 넘는다)을 보인다.
  it('반복 실패로 멈춘 샷의 콘티 그림 없는 카드는 저절로 그린다고 하지 않고 멈춘 까닭과 Writer 콘티 카드의 [패널 생성]을 알린다', () => {
    const html = card({ roughGaveUp: true })
    expect(html).toContain(STOPPED_CARD)
    expect(html).not.toContain(translate('ko', AUTO))
    expect(html).not.toContain('—')
  })

  // 왜(리드 — 다시 그려 그림이 생기면 풀린다): Writer 콘티에서 다시 그려 그림이 생기면 샷을 다시 읽을 때 카드가 그 그림을 보이고, 다음 [시작]이 그 샷도 넣는다.
  it('반복 실패로 멈췄던 샷도 콘티 그림이 생기면 카드는 멈춤 안내 없이 그 그림을 보이고 [시작]이 그 샷을 넣는다', () => {
    expect(card({ roughGaveUp: true, picture: storyboardCardPicture(conti as never, null) })).not.toContain('여러 번 실패해')
    const drawn = [{ shotId: 'g', roughStoryboard: conti as never, actionDescription: '우산을 접는다' }]
    const view = storyboardStartView({ shots: drawn, realOf: () => null, drawing: new Set(), batch: idle, gaveUp: new Set(['g']) })
    expect(view.targets).toEqual(['g'])
    expect(view.gaveUp).toEqual([])
  })
})

describe('[시작]이 빼는 반복 실패로 멈춘 샷', () => {
  // 왜(리드 — [시작] 알림도 같은 사실): 멈춘 샷에 "콘티 그림이 그려지면 다시 누르라"는 거짓이다 — 따로 세고, 멈춘 까닭과 다시 그리는 곳을 알린다.
  it('[시작]은 반복 실패로 멈춘 샷을 따로 세고, 멈춘 까닭과 Writer 콘티 카드의 [패널 생성]을 알린다', () => {
    const view = storyboardStartView({ shots, realOf: () => null, drawing: new Set(), batch: idle, gaveUp: new Set(['g']) })
    expect(view.gaveUp).toEqual(['g'])
    expect(view.noConti).toEqual(['n'])
    expect(view.targets).toEqual(['a'])
    expect(roughGaveUpNotice('ko', ['샷 3'])).toBe('콘티 그림이 여러 번 실패해 멈춘 샷 3은(는) 빼고 만들어요. Writer 콘티에서 그 카드의 [패널 생성]을 눌러 주세요.')
    expect(roughGaveUpNotice('en', ['Shot 3'])).toBe("Drawing the rough storyboard for Shot 3 stopped after repeated failures, so it is left out. Press Generate panel on its card in Writer's rough storyboard.")
    expect(roughGaveUpNotice('en', ['Shot 3', 'Shot 7'])).toBe("Drawing the rough storyboards for Shot 3, Shot 7 stopped after repeated failures, so they are left out. Press Generate panel on their cards in Writer's rough storyboard.")
    expect(roughGaveUpNotice('ko', [])).toBeNull()
    const many = roughGaveUpNotice('ko', Array.from({ length: 12 }, (_, i) => `샷 ${i + 1}`)) ?? ''
    expect(many).toBe('콘티 그림이 여러 번 실패해 멈춘 샷 1, 샷 2, 샷 3, 샷 4, 샷 5, 샷 6, 샷 7, 샷 8, 샷 9, 샷 10 외 2컷은(는) 빼고 만들어요. Writer 콘티에서 그 카드의 [패널 생성]을 눌러 주세요.')
    for (const text of [roughGaveUpNotice('en', ['Shot 3']), roughGaveUpNotice('en', Array.from({ length: 12 }, (_, i) => `Shot ${i + 1}`))]) {
      expect(text).not.toContain('—')
      expect(text).not.toMatch(/[가-힣]/)
    }
  })

  // 왜: [시작]을 누를 때 알린다 — 이야기 없음 · 그리는 중 · 콘티 없음 알림과 같은 자리.
  it('[시작]을 누르면 반복 실패로 멈춘 샷이 있으면 그 이름을 알린다', () => {
    const src = readFileSync('src/features/storyboard/header-actions.tsx', 'utf8')
    expect(src).toMatch(/const gaveUpNotice = roughGaveUpNotice\(locale, view\.gaveUp\.map\(nameOf\)\)\s*if \(gaveUpNotice\) toast\.info\(gaveUpNotice\)/)
  })
})
