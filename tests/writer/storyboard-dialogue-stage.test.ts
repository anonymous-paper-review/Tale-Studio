// Storyboard 작업 공간이 대사 칸에 단계를 정해 넘겨, 콘티 대사 탭에서 바로 와도 Storyboard 대사 탭이 잠긴 모습으로 깜빡이지 않는지 검사한다(검토 rev-w-lock 낮음 4)
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({ stages: [] as unknown[] }))
vi.mock('@/stores/writer-ui-store', () => ({ useWriterUiStore: (select: (s: unknown) => unknown) => select({ activeTab: 'dialogue' }) }))
vi.mock('@/features/storyboard/real-board-view', () => ({ RealBoardView: () => null }))
// 대사 칸이 받은 단계를 적어 둔다 — 잠금 여부는 그 단계로 정해진다(tests/writer/conti-lock.test.ts).
vi.mock('@/features/writer/dialogue-view', () => ({
  DialogueView: (props: { stage?: unknown }) => {
    seen.stages.push(props.stage)
    return null
  },
}))
vi.mock('@/features/storyboard/storyboard-header', () => ({ STORYBOARD_TABS: ['storyboard', 'dialogue'] }))
vi.mock('@/hooks/use-stage-wait', () => ({ useStoryboardWait: () => false }))
vi.mock('@/components/feedback/stage-wait', () => ({ StageWaitCard: () => null }))

import { StoryboardWorkspace } from '@/features/storyboard/storyboard-workspace'

describe('Storyboard 대사 칸의 단계', () => {
  // 왜(검토 rev-w-lock 낮음 4): 대사 칸이 단계를 받지 않으면 지금 단계 값으로 정한다 — 콘티 대사 탭에서 레일로 Storyboard 를 누른 첫 그림에서는
  //   그 값이 아직 'conti' 라 "확정됨" · 잠금 안내 · 고치기 없는 대사 탭이 한 번 깜빡였다. 콘티 작업 공간처럼 화면이 단계를 정해 넘긴다.
  it('Storyboard 대사 칸은 지금 단계 값을 기다리지 않고 Storyboard 단계로 그려진다', () => {
    seen.stages = []
    renderToStaticMarkup(createElement(StoryboardWorkspace))
    expect(seen.stages).toEqual(['writer'])
  })
})
