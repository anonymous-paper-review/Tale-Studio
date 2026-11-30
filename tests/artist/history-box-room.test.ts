// Artist 목록 끝(마지막 묶음과 다음 단계 줄 사이)에 기록 상자가 들어갈 빈 자리를 두어, 맨 끝까지 내린 마지막 줄 카드의 상자도 카드 아래에 다 보이고 [Storyboard로 가기]를 덮지 않는다 (검토 rev-director 3 · 통합 QA)
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ArtistBoardEnd } from '@/features/artist/artist-board-end'
import { HISTORY_BOX_ROOM } from '@/components/version-history/version-history-hover'

describe('혼자 정한 것', () => {
  it('Artist 목록 끝은 마지막 묶음과 다음 단계 줄 사이에 기록 상자가 들어갈 빈 자리를 둔다', () => {
    // 왜: 목록을 끝까지 내리면 마지막 줄 인물 · 배경 · 소품 카드의 상자가 화면 아래로 80px 남짓 잘렸다(검토 rev-director 3).
    //   빈 자리를 다음 단계 줄 아래에 두었더니 상자가 크림색 [Storyboard로 가기] 바로 위에 놓여 그 단추가 상자 오른쪽 아래 둥근 모서리 · 아래 끝으로
    //   비쳐 밝은 곡선이 보였다(통합 QA) — 빈 자리를 그 줄 위에 두면 상자는 빈 자리에 떨어지고 단추는 그 아래에 그대로 보인다.
    const out = renderToStaticMarkup(createElement(ArtistBoardEnd, null, createElement('button', { type: 'button' }, 'Next')))
    const row = out.indexOf('data-testid="artist-next-row"')
    const room = out.indexOf(`height:${HISTORY_BOX_ROOM}px`)
    expect(row).toBeGreaterThan(-1)
    expect(out).toContain('>Next<')
    expect(room).toBeGreaterThan(-1)
    expect(room).toBeLessThan(row)
    // Artist 화면은 목록 끝을 이 부품으로 그린다.
    expect(readFileSync('src/app/studio/artist/page.tsx', 'utf8')).toMatch(/<ArtistBoardEnd>\{nextRow\}<\/ArtistBoardEnd>/)
  })
})
