// 샷의 소리 메모(만화 효과음)를 영상 만들기 지시문에 소리 지시로 싣는다 (2026-12-20 오너 "효과음은 영상 생성할 때 프롬프트로 들어가야")
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildVideoPrompt } from '@/lib/director/video-prompt'

const base = { prompt: 'A man switches on a flashlight in a dark basement', generationMethod: 'I2V' as const, modelKey: 'seedance' as const, durationSeconds: 5 }

describe('영상 지시문의 소리 메모', () => {
  it('샷의 소리 메모는 영상 지시문에 소리 지시로 들어간다', () => {
    // 왜: 오너 결정 — 만화 의성어(쾅 · 끼익)가 영상 소리로 나오게. 소리를 만드는 모델은 지시문을 읽는다.
    const { fullPrompt, prompt_parts } = buildVideoPrompt({ ...base, soundCues: ['쾅', '끼익'] })
    expect(fullPrompt).toContain('Sound effects: "쾅", "끼익"')
    expect(prompt_parts.sound).toBe('Sound effects: "쾅", "끼익".')
  })

  it('소리 메모가 없는 샷의 영상 지시문은 지금과 글자까지 같다', () => {
    // 왜: 정상 경로 고정 — 효과음이 없는 작품(대부분)의 영상이 바뀌면 안 된다.
    expect(buildVideoPrompt({ ...base, soundCues: [] }).fullPrompt).toBe(buildVideoPrompt(base).fullPrompt)
  })

  it('영상을 만들 때 샷에 저장된 소리 메모를 읽어 지시문에 넘긴다', () => {
    // 왜: 지시문이 소리를 받을 수 있어도 영상 만들기가 저장 칸을 안 읽으면 소리가 빠진다(대사가 한때 그랬다, #g7).
    const src = readFileSync('src/lib/director/video-submit.ts', 'utf8')
    expect(src).toMatch(/sound_cues/)
    expect(src).toMatch(/\.\.\.\(soundCues\?\.length \? \{ soundCues \} : \{\}\)/)
  })
})
