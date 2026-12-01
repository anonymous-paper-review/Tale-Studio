// Writer는 트리트먼트 탭을 숨기고 남은 화면만 키보드로 순환한다.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  activeTab: 'storyboard',
  setActiveTab: vi.fn(),
  cycle: vi.fn(),
}))

vi.mock('@/stores/writer-ui-store', () => ({
  useWriterUiStore: (select: (value: typeof state) => unknown) => select(state),
}))
vi.mock('@/lib/i18n', () => ({ useT: () => (text: string) => text }))
vi.mock('@/lib/use-alt-arrow-cycle', () => ({ useAltArrowCycle: state.cycle }))

import { WriterTabs } from '@/features/writer/writer-tabs'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('Writer 탭', () => {
  it('Writer를 열면 트리트먼트 탭을 표시하지 않는다', () => {
    const html = renderToStaticMarkup(createElement(WriterTabs))
    expect(html).not.toContain('Treatment')
    expect(html.match(/role="tab"/g)).toHaveLength(2)
    expect(html).toContain('Rough storyboard')
    expect(html).toContain('Dialogue')
    // 2026-10-20 오너 "storyboard 탭에서 마스터시트 지워주고 export로 기능 빼줘" — 마스터 시트는 [내보내기] 메뉴에 있다.
    expect(html).not.toContain('Master sheet')
  })

  it('Writer에서 탭을 순환하면 러프 스토리보드·대사만 이동한다', () => {
    renderToStaticMarkup(createElement(WriterTabs))
    expect(state.cycle).toHaveBeenLastCalledWith(
      ['storyboard', 'dialogue'],
      'storyboard',
      state.setActiveTab,
    )
    // V2 탭(예전 V2 실행 프로젝트의 맨 앞 탭)은 2026-12-01 오너 결정 1 로 V2 엔진과 함께 없앴다.
  })
})
