// 나눠 읽은 만화 대본에서 같은 인물이 묶음마다 다른 이름으로 적히면, 대본 전체에서 대사의 말하는 사람 이름을 하나로 맞춘다
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ transcribeComic: vi.fn(), unifyComicSpeakers: vi.fn() }))
vi.mock('@/lib/producer/comic-script-llm', () => ({ transcribeComic: mocks.transcribeComic, unifyComicSpeakers: mocks.unifyComicSpeakers }))

import { renameComicSpeakers } from '@/lib/producer/comic-script'
import { runComicScript } from '@/lib/producer/comic-script-run'

// 이 시험을 위해 새로 지은 짧은 대본 조각 — 실제 만화의 글이 아니다.
const SCRIPT = [
  'S#1. 거실 - 밤',
  '소파에 남자와 여자가 앉아 있다. 남자가 하품한다.',
  '남자: 먼저 자.',
  '여자: 너무 늦게 자지 마.',
  '',
  'S#2. 거실 - 밤',
  '토드가 리모컨을 든다.',
  '줄리 (V.O.): 토드, 무슨 일이야?',
  '토드: 별일 아니야.',
].join('\n')

describe('만화 대본의 인물 이름 맞추기', () => {
  it('같은 인물로 묶은 이름은 대사 줄의 말하는 사람 이름만 바꾸고, 대사 글과 지문은 그대로 둔다', () => {
    // 왜: 2026-12-20 좀비 웹툰 — 앞 묶음은 "남자/여자", 뒤 묶음은 "토드/줄리"로 적혀 같은 사람의 인물 그림이 둘씩 생겼다.
    const out = renameComicSpeakers(SCRIPT, { 남자: '토드', 여자: '줄리' })
    expect(out).toContain('토드: 먼저 자.')
    expect(out).toContain('줄리: 너무 늦게 자지 마.')
    expect(out).toContain('소파에 남자와 여자가 앉아 있다. 남자가 하품한다.')
    expect(out).toContain('줄리 (V.O.): 토드, 무슨 일이야?')
  })

  it('속마음 줄(이름 (V.O.))의 말하는 사람 이름도 같이 맞춘다', () => {
    // 왜: 같은 인물의 혼잣말만 다른 이름으로 남으면 목소리가 다른 인물로 나뉜다.
    const out = renameComicSpeakers('S#1. 방 - 밤\n여자 (V.O.): 무서워.\n줄리: 괜찮아.', { 여자: '줄리' })
    expect(out).toContain('줄리 (V.O.): 무서워.')
  })

  it('대본에 말하는 사람으로 나온 적 없는 이름으로는 바꾸지 않는다', () => {
    // 왜: 이름을 지어내 바꾸면 원작에 없는 인물이 생긴다 — 대본에 실제로 말한 이름으로만 맞춘다.
    const out = renameComicSpeakers(SCRIPT, { 남자: '마이클' })
    expect(out).toBe(SCRIPT)
  })
})

describe('나눠 읽은 뒤 이름 맞추기', () => {
  const MEDIA = 'https://pbiumddivadgbzxuymak.supabase.co/storage/v1/object/public/media/ws/proj/uploads'
  const pages = Array.from({ length: 6 }, (_, i) => [`${MEDIA}/p${i + 1}.jpg`])
  const fenced = (text: string) => '```script\n' + text + '\n```'

  beforeEach(() => {
    mocks.transcribeComic.mockReset().mockImplementation(async (urls: string[]) => {
      const first = Number(/p(\d+)\.jpg/.exec(urls[0])![1])
      return first === 1
        ? { text: fenced('S#1. 거실 - 밤\n남자가 앉아 있다.\n남자: 먼저 자.'), stopReason: 'end_turn' }
        : { text: fenced('S#1. 거실 - 밤\n토드가 일어선다.\n줄리: 토드!\n토드: 왜?'), stopReason: 'end_turn' }
    })
    mocks.unifyComicSpeakers.mockReset()
  })

  it('나눠 읽은 만화는 이어 붙인 뒤 같은 인물의 이름을 하나로 맞춘 대본을 돌려준다', async () => {
    // 왜: 묶음마다 따로 읽어 이름이 갈리는 것은 나눠 읽기 때문이다 — 이어 붙인 뒤 한 번 맞춘다.
    mocks.unifyComicSpeakers.mockResolvedValue({ 남자: '토드' })
    const run = await runComicScript(pages.flat(), { pageCount: 6, actionLanguage: 'ko', pages })
    expect(run.ok).toBe(true)
    if (!run.ok) return
    expect(run.script).toContain('토드: 먼저 자.')
    expect(run.script).not.toMatch(/^남자:/m)
  })

  it('이름 맞추기가 실패하면 나눠 읽은 대본을 그대로 쓴다', async () => {
    // 왜: 이름 맞추기는 다듬기다 — 실패했다고 원고 옮기기 전체를 실패로 만들지 않는다.
    mocks.unifyComicSpeakers.mockRejectedValue(new Error('llm down'))
    const run = await runComicScript(pages.flat(), { pageCount: 6, actionLanguage: 'ko', pages })
    expect(run.ok).toBe(true)
    if (!run.ok) return
    expect(run.script).toContain('남자: 먼저 자.')
  })

  it('3쪽 이하라 한 번에 읽은 원고는 이름 맞추기를 따로 하지 않는다', async () => {
    // 왜: 한 번에 읽으면 모델이 처음부터 끝까지 같은 이름을 쓴다(지시문 규칙 4) — 부르지 않아 시간 · 비용을 아낀다.
    const three = pages.slice(0, 3)
    await runComicScript(three.flat(), { pageCount: 3, actionLanguage: 'ko', pages: three })
    expect(mocks.unifyComicSpeakers).not.toHaveBeenCalled()
  })
})
