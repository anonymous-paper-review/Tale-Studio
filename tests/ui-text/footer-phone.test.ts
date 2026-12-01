// 사이트 바닥글의 대표자 이름·전화번호·사업자등록번호를 스위치 하나로 잠시 숨기고 다시 보일 수 있는지 검사한다 (오너 2026-12-01 "잠시 지워줘").
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/components/marketing/site-header', () => ({ SiteHeader: () => null }))
vi.mock('@/components/contact-popover', () => ({ ContactPopover: () => null }))

describe('바닥글 사업자 연락처 숨김 스위치', () => {
  // 왜: 오너가 2026-12-01 바닥글의 이름·전화·사업자번호를 잠시 내려 달라고 했다. 지금 사이트가 이 상태여야 한다.
  it('지금은 바닥글에 대표자 이름·전화번호·사업자등록번호가 보이지 않는다', async () => {
    const { LegalFooter } = await import('@/components/legal/legal-footer')
    const html = renderToStaticMarkup(createElement(LegalFooter))
    for (const part of ['Daewon Yoon', '+82-10-6766-3007', '333-27-02069']) expect(html).not.toContain(part)
  })

  // 왜: 숨겨도 상호·주소·통신판매업 번호·이메일과 약관 링크는 남아야 한다 (전자상거래법 표시·구매 전 조건 확인).
  it('숨긴 동안에도 바닥글에 상호·주소·통신판매업 번호·이메일은 보인다', async () => {
    const { LegalFooter } = await import('@/components/legal/legal-footer')
    const html = renderToStaticMarkup(createElement(LegalFooter))
    for (const part of ['Talestudio', 'Wiryeseoil-ro', '제2026-성남수정-0914호', 'support@talestudio.art', 'href="/terms"']) expect(html).toContain(part)
  })

  // 왜: 정기결제 카드사 심사 전에는 전화번호가 다시 보여야 한다 (2026-11-19 "유선번호 없음" 반려). 스위치만 켜면 돌아와야 한다.
  it('스위치를 켜면 영문 바닥글에 대표자 이름·전화번호 +82-10-6766-3007·사업자등록번호가 다시 보인다', async () => {
    const { visibleFooterMarkdown } = await import('@/components/legal/legal-footer')
    const { footerMarkdown } = await import('@/content/legal/footer')
    expect(visibleFooterMarkdown(true)).toBe(footerMarkdown)
    for (const part of ['Daewon Yoon', '+82-10-6766-3007', '333-27-02069']) expect(visibleFooterMarkdown(true)).toContain(part)
  })

  // 왜: 한국어 화면도 같은 스위치를 따라야 한다.
  it('스위치가 꺼져 있으면 한국어 바닥글에도 대표·전화·사업자등록번호가 보이지 않는다', async () => {
    const { BusinessInfoKo } = await import('@/components/legal/legal-footer')
    const html = renderToStaticMarkup(createElement(BusinessInfoKo, { showOwnerContact: false }))
    for (const part of ['윤대원', '010-6766-3007', '333-27-02069']) expect(html).not.toContain(part)
    for (const part of ['테일스튜디오', '위례서일로 46', '제2026-성남수정-0914호', 'support@talestudio.art']) expect(html).toContain(part)
  })
})
