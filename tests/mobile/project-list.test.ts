// 휴대폰에서 프로젝트 목록의 단추를 손가락으로 누를 수 있는지 검사한다 (모바일 시안 v0.8 · 2026-12-02)
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const page = readFileSync('src/app/projects/page.tsx', 'utf8')

describe('휴대폰 프로젝트 목록', () => {
  it('휴대폰에서는 이름 바꾸기 · 지우기 단추가 늘 보이고, PC는 마우스를 올릴 때만 보인다', () => {
    // 왜: 두 단추가 마우스를 올려야 나타나서, 마우스가 없는 휴대폰에서는 프로젝트 이름을 바꾸거나 지울 길이 없었다.
    for (const label of ["aria-label={t('Rename project')}", "aria-label={t('Delete project')}"]) {
      const at = page.indexOf(label)
      expect(at).toBeGreaterThan(-1)
      const cls = page.slice(at, page.indexOf('>', at))
      expect(cls).toContain('group-hover:opacity-100')
      expect(cls).toContain('[@media(hover:none)]:opacity-100')
    }
  })

  it('휴대폰에서는 위 막대의 탭이 두 줄로 꺾이지 않고 한 줄로 서서 옆으로 밀어 본다', () => {
    // 왜: 390 폭 휴대폰에서 탭 다섯 개가 두 줄로 꺾여 막대가 화면 위 3분의 1을 차지했다(2026-12-02 스크린샷).
    const header = readFileSync('src/components/dashboard/dashboard-header.tsx', 'utf8')
    const nav = header.slice(header.indexOf('<nav'), header.indexOf('>', header.indexOf('<nav')))
    expect(nav).toContain('max-sm:flex-nowrap')
    expect(nav).toContain('max-sm:overflow-x-auto')
    expect(nav).toContain('max-sm:order-last')
  })
})
