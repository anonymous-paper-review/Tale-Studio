// Director 러프 보기의 [연출 편집] 말풍선이 Writer 잠금 뒤의 사실(그 창이 하는 일)만 말하고 Writer 탭 카드를 가리키지 않는지 검사한다(검토 rev-w-lock 낮음 7)
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { translate } from '@/lib/i18n/translate'

const grid = readFileSync('src/features/director/canvas-views/StoryboardGridView.tsx', 'utf8')
const TITLE = 'Draw or erase arrows on the directing frame, or redraw one frame at a time.'

describe('Director 러프 보기의 [연출 편집] 말풍선', () => {
  // 왜(검토 rev-w-lock 낮음 7): "Writer 탭 카드와 같은 팝업"은 잠금 뒤에 거짓이다 — Storyboard 가 열리면 Writer 카드는 보기만 되는 창을 연다.
  //   Director 는 Storyboard 다음이라 이 말풍선이 보일 때는 늘 잠겨 있다. 그 창이 무엇을 하는지만 말한다.
  it('Director 러프 보기의 [연출 편집] 말풍선은 Writer 탭 카드를 가리키지 않고 그 창이 하는 일을 말한다', () => {
    expect(grid).not.toContain('the same popup as the Writer tab card')
    expect(grid).toContain(`t('${TITLE}')`)
    expect(translate('ko', TITLE)).toBe('연출 장에 화살표를 그리거나 지우고, 한 장씩 다시 그려요.')
    for (const text of [TITLE, translate('ko', TITLE)]) expect(text).not.toContain('—')
  })
})
