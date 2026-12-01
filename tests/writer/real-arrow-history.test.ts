// Storyboard 지난 판 줄에서 화살표를 고친 판(arrows-…)의 작은 그림이 가운데 장인지 — 시작 장이 밑 판과 같아 구별이 안 되므로(검토 rev-realarrow 1) — 와, 그 판을 카드에 미리 볼 때도 칸 그림과 같은 가운데 장인지를 검사한다
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { pastImageVersions } from '@/lib/version-history'
import { HistoryPreviewContext, HistoryPreviewCover, imageVersionCards, type VersionStripCard } from '@/components/version-history/version-history-hover'
import { withArrowVersion } from '@/lib/storyboard/real-arrow-edit'
import { selectStoryboardVersion, withStoryboardVersion } from '@/lib/director/storyboard-image-versions'

// 이 시험을 위해 지은 실사 시트 — v1(처음 그림) · v2(화살표를 고친 판, 시작 장은 v1 과 같다) · v3(다시 그림, 지금 그림).
const B = 'https://media.test/ws/p1/shots'
const V1 = { start: `${B}/g1_start.png`, direction: `${B}/g1_direction.png`, end: `${B}/g1_end.png` }
const EDITED = `${B}/a9_direction.png`
const V3 = { start: `${B}/g3_start.png`, direction: `${B}/g3_direction.png`, end: `${B}/g3_end.png` }
const one = withStoryboardVersion(null, { id: 'g1', url: V1.start, frames: V1, generatedAt: 10, source: 'generated' }, { select: true })
const two = withArrowVersion(one, { id: 'arrows-1', direction: EDITED, at: 20, from: V1.direction })!
const three = withStoryboardVersion(two, { id: 'g3', url: V3.start, frames: V3, generatedAt: 30, source: 'generated' }, { select: true })

describe('Storyboard 지난 판 줄의 화살표 판', () => {
  // 왜(검토 rev-realarrow 1): 화살표 판은 시작 장이 밑 판과 같다 — 시작 장을 작은 그림으로 쓰면 v1 · v2 가 같은 그림으로 보여 어느 판이 고친 것인지 모른다.
  it('Storyboard 지난 판 줄에서 화살표를 고친 판은 가운데 장을 작은 그림으로 보인다', () => {
    const past = pastImageVersions(three, { arrowMiddleThumb: true })
    expect(past.map((v) => [v.id, v.thumbUrl])).toEqual([['arrows-1', EDITED], ['g1', V1.start]])
    expect(readFileSync('src/features/storyboard/real-board-view.tsx', 'utf8')).toMatch(/pastImageVersions\(images\[shot\.shotId\] as StoryboardImage \| null, \{ arrowMiddleThumb: true \}\)/)
  })

  // 왜: 화살표 판은 시작 장이 밑 판과 같다 — 미리 볼 때 시작 장을 보이면 꼬리표만 바뀌고 그림은 안 바뀐 것처럼 보인다. 오너 12/02 "히스토리 카드에 마우스 올리면
  //   해당 내용들이 메인 카드에 보이게" — 칸에 보이는 그 그림을 카드에도 보인다(d1202 혼자 정한 것 b, 12/02 리드 고침).
  it('Storyboard 기록 상자에서 화살표를 고친 판을 미리 볼 때 카드는 칸 그림과 같은 가운데 장(연출)을 보인다', () => {
    /** 그 칸에 마우스를 올린 동안 카드의 그림 자리가 보이는 것. */
    const preview = (card: VersionStripCard) => renderToStaticMarkup(createElement(HistoryPreviewContext.Provider, { value: card }, createElement(HistoryPreviewCover)))
    const cards = imageVersionCards(pastImageVersions(three, { arrowMiddleThumb: true }), (text) => text)
    // 화살표를 고친 판: 칸 그림이 가운데 장이고 카드 미리 보기도 가운데 장이다(시작 장이 아니다).
    const arrows = cards.find((card) => card.id === 'arrows-1')!
    expect(arrows.thumbUrl).toBe(EDITED)
    expect(preview(arrows)).toContain(`src="${EDITED}"`)
    expect(preview(arrows)).not.toContain(V1.start)
    // 다른 판: 칸 그림이 시작 장이고 카드 미리 보기도 시작 장이다.
    const first = cards.find((card) => card.id === 'g1')!
    expect(first.thumbUrl).toBe(V1.start)
    expect(preview(first)).toContain(`src="${V1.start}"`)
    // Director 기록 상자는 가운데 장을 쓰지 않는다 — 화살표 판도 칸 · 미리 보기 모두 시작 장이다.
    const director = imageVersionCards(pastImageVersions(three), (text) => text).find((card) => card.id === 'arrows-1')!
    expect(director.thumbUrl).toBe(V1.start)
    expect(preview(director)).toContain(`src="${V1.start}"`)
  })

  // 왜: 정상 경로 고정 — 다른 판과 Director 지난 판 줄(그 판정은 n-video 몫)은 지금처럼 시작 그림을 보인다.
  it('다른 판과 Director 지난 판 줄은 지금처럼 시작 그림을 보인다', () => {
    expect(pastImageVersions(three).map((v) => v.thumbUrl)).toEqual([V1.start, V1.start])
    const back = selectStoryboardVersion(three, 'arrows-1')!
    expect(pastImageVersions(back, { arrowMiddleThumb: true }).map((v) => [v.id, v.thumbUrl])).toEqual([['g3', V3.start], ['g1', V1.start]])
    for (const file of ['src/features/director/canvas-views/StoryboardGridView.tsx', 'src/features/director/canvas-nodes/ShotNode.tsx']) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/arrowMiddleThumb/)
    }
  })
})
