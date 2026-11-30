// Artist 목록 끝(다음 단계 줄 아래)에 기록 상자가 들어갈 빈 자리를 두어, 맨 끝까지 내린 마지막 줄 카드의 상자도 카드 아래에 다 보인다 (검토 rev-director 3)
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ArtistBoardEnd } from '@/features/artist/artist-board-end'
import { HISTORY_BOX_ROOM } from '@/components/version-history/version-history-hover'

describe('혼자 정한 것', () => {
  it('Artist 목록 끝은 다음 단계 줄 아래에 기록 상자가 들어갈 빈 자리를 둔다', () => {
    // 왜: 목록을 끝까지 내리면 마지막 줄 인물 · 배경 · 소품 카드의 상자가 화면 아래로 80px 남짓 잘렸다(검토 rev-director 3).
    const out = renderToStaticMarkup(createElement(ArtistBoardEnd, null, createElement('button', { type: 'button' }, 'Next')))
    const row = out.indexOf('data-testid="artist-next-row"')
    const room = out.indexOf(`height:${HISTORY_BOX_ROOM}px`)
    expect(row).toBeGreaterThan(-1)
    expect(out).toContain('>Next<')
    expect(room).toBeGreaterThan(row)
    // Artist 화면은 목록 끝을 이 부품으로 그린다.
    expect(readFileSync('src/app/studio/artist/page.tsx', 'utf8')).toMatch(/<ArtistBoardEnd>\{nextRow\}<\/ArtistBoardEnd>/)
  })
})
