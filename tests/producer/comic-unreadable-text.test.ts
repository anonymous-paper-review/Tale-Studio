// 만화를 옮긴 대본에서 읽을 수 없는 그림 속 글자([판독 불가])는 빼고, 내레이션 상자는 "해설:"로 쓰게 한다 (2026-12-20 오너 "오케이")
import { describe, expect, it } from 'vitest'
import { buildComicScriptPrompt, dropUnreadableScreenText } from '@/lib/producer/comic-script'

describe('만화 대본의 글자 처리', () => {
  it('만화 지시문은 내레이션 상자를 "해설: 글자"로 쓰라고 한다', () => {
    // 왜: "자막:"은 대본에서 화면에 뜨는 글자로 읽혀 영상에 실리지 않았다(2026-12-20 좀비 웹툰 — 내레이션 상자가 샷 0개).
    const prompt = buildComicScriptPrompt({ pageCount: 3 })
    expect(prompt).toMatch(/내레이션 상자는 `해설: 글자`/)
  })

  it('그림 속 글자가 [판독 불가]인 줄은 대본에서 뺀다', () => {
    // 왜: 읽지 못한 글자를 화면 문자로 남기면 그림에 "[판독 불가]"가 그려지거나 뜻 없는 글자가 된다.
    const script = 'S#1. 거리 - 밤\n남자가 걷는다.\n화면 문자: [판독 불가]\n화면 문자: OPEN [판독 불가]\n화면 문자: NEWS'
    expect(dropUnreadableScreenText(script)).toBe('S#1. 거리 - 밤\n남자가 걷는다.\n화면 문자: NEWS')
  })

  it('대사 · 지문 · 해설은 [판독 불가]가 있어도 그대로 둔다', () => {
    // 왜: 오너가 정한 것은 그림 속 글자만이다 — 말풍선 대사를 지우면 이야기가 빠진다.
    const script = 'S#1. 거리 - 밤\n남자: 저기 [판독 불가] 보여?\n해설: [판독 불가]\n간판에 [판독 불가]라고 적혀 있다.'
    expect(dropUnreadableScreenText(script)).toBe(script)
  })
})
