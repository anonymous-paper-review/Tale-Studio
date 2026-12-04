// 휴대폰에서 스튜디오 틀(단계 진행 줄 · 화면 폭 · 채팅 창)이 어떻게 바뀌는지 검사한다 (모바일 시안 v0.8 · 2026-12-02)
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PHONE_BAR_HEIGHT, PHONE_MAX_WIDTH, phoneChatStartsCollapsed, studioShellInsets } from '@/lib/studio-frame'
import { SHELL_INSET, SHELL_RAIL_WIDTH } from '@/lib/constants'

const read = (file: string) => readFileSync(file, 'utf8')
const railCss = read('src/components/layout/sidebar-responsive.css')
const layout = read('src/app/studio/layout.tsx')
const chat = read('src/components/layout/global-chat.tsx')

const pcArtist = {
  phone: false,
  onEntry: false,
  stage: 'artist' as const,
  chatCollapsed: false,
  narrowScreen: false,
  editorChatOverlay: false,
  chatWidth: 420,
}

describe('스튜디오 휴대폰 틀 · 같이 정한 것', () => {
  it('휴대폰에서는 왼쪽 단계 막대 대신 위에 6단계 진행 줄을 보인다', () => {
    // 왜: 왼쪽 막대가 휴대폰 화면 폭의 4분의 1을 차지해 카드 글자가 잘렸다(오너 2026-12-02 스크린샷).
    expect(railCss).toContain(`@media (max-width: ${PHONE_MAX_WIDTH}px)`)
    const phoneBlock = railCss.slice(railCss.indexOf(`@media (max-width: ${PHONE_MAX_WIDTH}px)`))
    expect(phoneBlock).toMatch(/\.studio-sidebar\s*\{[^}]*flex-direction:\s*row/)
    expect(phoneBlock).toMatch(/\.sidebar-stage-nav\s*\{[^}]*flex-direction:\s*row/)
    expect(studioShellInsets({ ...pcArtist, phone: true }).top).toBe(PHONE_BAR_HEIGHT)
  })

  it('진행 줄에서 아직 못 가는 단계는 흐리게 보이고 눌리지 않는다', () => {
    // 왜: 진행 줄은 PC 단계 막대와 같은 단추를 휴대폰 모양으로만 바꾼 것이라, 잠금 · AI 작업 중 막힘 규칙이 그대로 따라온다.
    expect(layout).toMatch(/<Sidebar \/>/)
    expect(read('src/components/layout/sidebar.tsx')).toMatch(/disabled=\{isDisabled\}/)
  })

  it('휴대폰에서 채팅은 처음에 닫혀 있다', () => {
    // 왜: 채팅이 화면을 덮은 채 시작하면 단계 화면을 볼 수 없다. PC는 지난번 상태 그대로.
    expect(phoneChatStartsCollapsed(true)).toBe(true)
    expect(phoneChatStartsCollapsed(false)).toBe(false)
  })

  it('휴대폰에서 오른쪽 아래 Lumi 단추를 누르면 채팅이 아래에서 올라오는 창으로 열린다', () => {
    // 왜: 오른쪽 가장자리 세로 막대는 휴대폰 폭을 또 줄인다. 엄지가 닿는 오른쪽 아래에 둔다.
    expect(chat).toMatch(/data-testid="phone-chat-launcher"/)
    expect(chat).toMatch(/phone && collapsed && 'translate-y-full'/)
  })

  it('채팅 창이 열린 채 키보드가 올라와도 입력창은 키보드 위에 보인다', () => {
    // 왜: 안드로이드 크롬은 기본으로 키보드가 화면 아래를 덮어, 바닥에 붙은 입력창이 가려진다.
    expect(read('src/app/layout.tsx')).toMatch(/interactiveWidget: 'resizes-content'/)
  })

  it('휴대폰에서 단계 화면은 화면 폭 전체를 쓴다', () => {
    // 왜: 왼쪽 막대 · 오른쪽 채팅 자리를 비워 두면 휴대폰 폭이 반 가까이 사라진다.
    const insets = studioShellInsets({ ...pcArtist, phone: true })
    expect(insets.left).toBe(0)
    expect(insets.right).toBe(0)
  })
})

describe('스튜디오 휴대폰 틀 · 혼자 정한 것', () => {
  it('화면 폭이 768보다 좁으면 휴대폰으로 본다. 태블릿과 PC는 지금 그대로다', () => {
    // 왜: 태블릿 세로(768 이상)는 왼쪽 막대와 채팅을 둘 폭이 있다. 정상 경로 고정.
    expect(PHONE_MAX_WIDTH).toBe(767)
    expect(read('src/hooks/use-phone-screen.ts')).toContain(`(max-width: ${PHONE_MAX_WIDTH}px)`)
    const pc = studioShellInsets(pcArtist)
    expect(pc).toEqual({ left: SHELL_INSET * 2 + SHELL_RAIL_WIDTH, right: SHELL_INSET + 420, top: 0 })
  })

  it('왼쪽 막대 아래 단추는 위 막대 오른쪽 메뉴 하나로 모은다', () => {
    // 왜: 진행 줄 한 줄에 Take · 공유 · 내보내기 · 도움말까지 넣을 자리가 없다. 메뉴를 열면 아래로 펼친다.
    const phoneBlock = railCss.slice(railCss.indexOf(`@media (max-width: ${PHONE_MAX_WIDTH}px)`))
    expect(phoneBlock).toMatch(/\.sidebar-actions-panel\s*\{[^}]*top:/)
  })

  it('휴대폰 채팅 창은 바깥을 누르면 닫힌다', () => {
    // 왜: 올라온 창 위쪽에 보이는 단계 화면을 누르면 닫혀야 한다. 닫기 단추는 창 머리에 그대로 있다.
    expect(chat).toMatch(/data-testid="phone-chat-backdrop"[\s\S]{0,200}onClick=\{toggleCollapsed\}/)
  })
})
