// Director 빈 캔버스 안내가 Writer 잠금 뒤의 사실(씬은 Storyboard 에서 저절로 들어오고, 캔버스에서 바로 만들 수도 있다)을 말하는지 검사한다(오너 2026-12-02 "storyboard 넘어오면 writer에서 수정 못 하게" · w-chat 알림)
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { translate } from '@/lib/i18n/translate'

const page = readFileSync('src/app/studio/director/page.tsx', 'utf8')
const NEW_LINE = 'Scenes from Storyboard come in here automatically.'

describe('Director 빈 캔버스 안내', () => {
  // 왜: Director 는 Storyboard 다음 화면이라 이 안내가 보일 때는 늘 Writer 콘티가 잠겨 있다 — "Writer 에서 씬을 먼저 만들면"은 할 수 없는 일을 시킨다.
  it('Director 빈 캔버스 안내는 Writer 에서 씬을 만들라고 하지 않고 Storyboard 의 씬이 저절로 들어온다고 말한다', () => {
    expect(page).not.toContain('once you create them in Writer')
    expect(page).toContain(`t('${NEW_LINE}')`)
    expect(translate('ko', NEW_LINE)).toBe('Storyboard의 씬이 여기에 저절로 들어와요.')
    for (const text of [NEW_LINE, translate('ko', NEW_LINE)]) expect(text).not.toContain('—')
  })

  // 왜: 정상 경로 고정 — 캔버스를 두 번 눌러 씬을 바로 만드는 Director 기능은 잠금과 상관없이 그대로다.
  it('Director 빈 캔버스는 지금처럼 캔버스를 두 번 눌러 씬을 바로 만들 수 있다고도 알린다', () => {
    expect(page).toContain("t('Or double-click the canvas to create a Scene directly.')")
  })
})
