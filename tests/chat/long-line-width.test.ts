// 채팅 칸에 끊을 곳 없는 긴 줄이 와도 칸이 넓어지지 않고 그 줄만 칸 안에서 줄바꿈하는지 검사한다 (실제 폭은 브라우저에서 잰다 — d-history-r2.md)
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// 모든 단계(Producer · Writer · Artist · Storyboard · Director · Editor)의 옆 채팅은 이 한 칸이다(studio/layout.tsx 의 GlobalChat).
const panel = readFileSync('src/components/layout/global-chat.tsx', 'utf8')
/** 말 목록 틀 — 채팅 스크롤 칸(ScrollArea) 바로 안의 첫 div 의 class. */
function messageListClasses(): string[] {
  const found = panel.match(/<ScrollArea\b[^>]*>(?:\s*\{\/\*[\s\S]*?\*\/\})*\s*<div className="([^"]*)"/)
  return found ? found[1].split(/\s+/) : []
}

describe('혼자 정한 것', () => {
  it('Director 채팅에 끊을 곳 없는 긴 샷 목록이 와도 채팅 칸은 넓어지지 않고 그 줄만 칸 안에서 줄바꿈한다', () => {
    // 왜: 12/1 d-history 화면 확인 — "샷 3·4·7·…·25"(가운뎃점이라 끊을 곳이 없다, 304px)가 한 번 오면 스크롤 칸 안쪽 틀
    //   (Radix ScrollArea 의 display: table)이 그 줄만큼 넓어져(320 → 396px) 채팅 전체가 오른쪽에서 잘리고, 짧은 내 말풍선("아니")은
    //   통째로 안 보였다. 그 말이 기록에 남아 있는 동안 계속된다. 운영에도 있다(채팅 칸 파일이 origin/main 과 같다).
    const classes = messageListClasses()
    expect(classes.length).toBeGreaterThan(0)
    expect(classes).toContain('[contain:inline-size]') // 목록이 안쪽 틀을 넓히지 않는다(11/3 보드 고침 1cdf190f 와 같은 가두기)
    expect(classes).toContain('wrap-anywhere') // 끊을 곳 없는 줄도 칸 폭에서 줄을 바꾼다 — 내 말풍선 · Lumi 말풍선 모두(물려받는 값)
  })
})
