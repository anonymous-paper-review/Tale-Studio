// 원작 그대로 쓰는 대본의 대사가 고른 대사 언어와 다른 언어면, 뜻은 그대로 두고 고른 언어로 옮겨 샷에 싣는다
import { describe, expect, it, vi } from 'vitest'
import { translatePreservedDialogue } from '@/lib/writer/script/translate-dialogue'
import type { DialogueTrack } from '@/lib/writer/types/pipeline'

const englishTrack = (): DialogueTrack => ({
  profiles: [],
  scenes: [
    {
      scene_id: 'scene_1',
      shots: [
        { shot_id: 'sh_1', dialogue: [{ character_id: 'julie', line: "WELL I'M GOING TO TRY AND GET SOME SLEEP...", delivery: '하품하며' }], narration: null },
        { shot_id: 'sh_2', dialogue: [], narration: null },
        { shot_id: 'sh_3', dialogue: [{ character_id: 'todd', line: 'ALRIGHT, MAX AND I WILL BE ON THE LOOKOUT.' }, { character_id: 'julie', line: "DON'T STAY UP TOO LATE." }], narration: null },
      ],
    },
  ],
})

const fakeKorean = vi.fn(async (lines: string[]) => lines.map((_, i) => `한국어 대사 ${i + 1}`))

describe('원작 대사를 고른 대사 언어로 옮기기', () => {
  it('원작 대사가 영어인데 대사 언어를 한국어로 골랐으면, 대사를 한국어로 옮겨 같은 샷 · 같은 순서로 싣는다', async () => {
    // 왜: 2026-12-20 오너 결정 "고른 언어로 번역" — 좀비 웹툰(영어)을 한국어 대사로 골랐는데 대사 · 자막이 영어로 나왔다.
    const out = await translatePreservedDialogue(englishTrack(), 'ko', fakeKorean)
    const lines = out.scenes[0].shots.flatMap((s) => s.dialogue.map((d) => d.line))
    expect(lines).toEqual(['한국어 대사 1', '한국어 대사 2', '한국어 대사 3'])
    expect(out.scenes[0].shots.map((s) => s.dialogue.length)).toEqual([1, 0, 2])
  })

  it('대사를 옮겨도 말하는 사람과 말하는 방식은 바꾸지 않는다', async () => {
    // 왜: 번역은 대사 글만 바꾼다 — 화자가 바뀌면 다른 인물의 목소리로 나온다.
    const out = await translatePreservedDialogue(englishTrack(), 'ko', fakeKorean)
    const first = out.scenes[0].shots[0].dialogue[0]
    expect(first.character_id).toBe('julie')
    expect(first.delivery).toBe('하품하며')
  })

  it('원작 대사 언어와 고른 대사 언어가 같으면 옮기지 않고 원문 그대로 싣는다', async () => {
    // 왜: 정상 경로 고정 — 영어 원고 · 영어 대사는 번역 비용 없이 그대로.
    const translate = vi.fn(async (lines: string[]) => lines.map(() => '한국어'))
    const out = await translatePreservedDialogue(englishTrack(), 'en', translate)
    expect(translate).not.toHaveBeenCalled()
    expect(out).toEqual(englishTrack())
  })

  it('대사 언어를 고르지 않았으면 원문 그대로 싣는다', async () => {
    // 왜: 예전 프로젝트(대사 언어 없음)는 지금처럼.
    const translate = vi.fn(async (lines: string[]) => lines.map(() => '한국어'))
    const out = await translatePreservedDialogue(englishTrack(), undefined, translate)
    expect(translate).not.toHaveBeenCalled()
    expect(out).toEqual(englishTrack())
  })

  it('번역이 실패하거나 옮긴 줄 수가 맞지 않으면 원문 그대로 싣고 작업을 멈추지 않는다', async () => {
    // 왜: 번역이 한 번 실패했다고 씬 · 샷 나누기 전체가 멈추면 안 된다 — 최악은 지금과 같은 "원문 대사".
    const failing = vi.fn(async () => { throw new Error('llm down') })
    expect(await translatePreservedDialogue(englishTrack(), 'ko', failing)).toEqual(englishTrack())
    const short = vi.fn(async (lines: string[]) => lines.slice(1))
    expect(await translatePreservedDialogue(englishTrack(), 'ko', short)).toEqual(englishTrack())
  })

  it('옮긴 줄 가운데 빈 줄이 있으면 그 줄만 원문으로 싣고 나머지는 옮긴 대로 싣는다', async () => {
    // 왜: 2026-12-20 좀비 웹툰 — 82줄 중 한 줄이 비어 돌아와 82줄 전부가 영어로 남았다. 한 줄 때문에 전부 버리지 않는다.
    const oneBlank = vi.fn(async (lines: string[]) => lines.map((_, i) => (i === 1 ? '  ' : `한국어 대사 ${i + 1}`)))
    const out = await translatePreservedDialogue(englishTrack(), 'ko', oneBlank)
    const lines = out.scenes[0].shots.flatMap((shot) => shot.dialogue.map((d) => d.line))
    expect(lines).toEqual(['한국어 대사 1', 'ALRIGHT, MAX AND I WILL BE ON THE LOOKOUT.', '한국어 대사 3'])
  })
})
