// 대본의 "해설:" 줄(만화의 내레이션 상자)은 인물 대사가 아니라 해설로 읽고, 원작 그대로 쓰기에서 그 자리를 덮는 샷의 해설(화면 밖 목소리 · 자막)로 싣는다 (2026-12-20 오너 "오케이")
import { describe, expect, it } from 'vitest'
import { parseScript } from '@/lib/writer/script/parse'
import { dialogueTrackFromScript, scenesFromScript } from '@/lib/writer/script/preserve'
import { translatePreservedDialogue } from '@/lib/writer/script/translate-dialogue'
import type { DecoupagePlan, DecoupageShot } from '@/lib/writer/types/pipeline'

// 이 시험을 위해 새로 지은 짧은 만화 대본 — 실제 작품의 글이 아니다.
const SCRIPT = [
  'S#1. 지하실 - 밤',
  '해설: 그날 밤, 두 사람은 지하실로 내려갔다.',
  '남자가 손전등을 켠다.',
  '남자: 여기 있었네.',
  '해설: 그것이 마지막 평온이었다.',
].join('\n')

const doc = parseScript(SCRIPT, { assumeScript: true })!
const shot = (id: string, beats: number[]): DecoupageShot =>
  ({ shot_id: id, scene_id: 'scene_1', operation: 'derived', shot_function: 'action', source_beats: beats, beat_summary: '', shot_size: 'MS', intended_duration_seconds: 4, rhythm_role: 'develop', camera_intent: 'static', dramatic_purpose: '' }) as DecoupageShot
// 비트: [0]=해설 [1]=지문 [2]=남자 대사 [3]=해설
const DEC = { scenes: [{ scene_id: 'scene_1', beat_count: 4, shot_count: 2, coverage_ratio: 1, rhythm_profile: '', uncovered_beats: [], shots: [shot('shot_1', [0, 1]), shot('shot_2', [2, 3])] }] } as unknown as DecoupagePlan

describe('대본의 해설 줄', () => {
  it('"해설:" 줄은 인물 대사가 아니라 해설로 읽어 "해설"이라는 인물이 생기지 않는다', () => {
    // 왜: 만화의 내레이션 상자가 인물로 읽히면 "해설" 인물 카드 · 인물 그림이 생긴다.
    expect(doc.characters.map((c) => c.name)).toEqual(['남자'])
    const kinds = doc.scenes[0].elements.map((e) => e.type)
    expect(kinds).toEqual(['narration', 'action', 'dialogue', 'narration'])
  })

  it('해설은 씬의 흐름(비트)에 그 자리 그대로 들어가 샷 나누기가 그 자리를 덮는다', () => {
    // 왜: 해설이 흐름에서 빠지면 어느 샷에 실을지 정할 수 없다 — 2026-12-20 좀비 웹툰에서 내레이션 상자가 샷 0개에 실렸다.
    const scenes = scenesFromScript(doc)
    expect(scenes.scenes[0].scene_actions).toHaveLength(4)
    expect(scenes.scenes[0].scene_actions[0]).toContain('그날 밤, 두 사람은 지하실로 내려갔다.')
  })

  it('원작 그대로 쓰기에서 해설은 그 자리를 덮는 샷의 해설로 글자 그대로 싣는다', () => {
    // 왜: 오너 결정 — 내레이션 상자는 해설 자막(화면 밖 목소리)으로 넣는다.
    const track = dialogueTrackFromScript(doc, scenesFromScript(doc), DEC)
    const byShot = Object.fromEntries(track.scenes[0].shots.map((s) => [s.shot_id, s]))
    expect(byShot.shot_1.narration).toBe('그날 밤, 두 사람은 지하실로 내려갔다.')
    expect(byShot.shot_1.dialogue).toEqual([])
    expect(byShot.shot_2.narration).toBe('그것이 마지막 평온이었다.')
    expect(byShot.shot_2.dialogue.map((d) => d.line)).toEqual(['여기 있었네.'])
  })

  it('대사 언어를 다른 언어로 골랐으면 해설도 대사와 함께 그 언어로 옮긴다', async () => {
    // 왜: 오너 결정 "고른 언어로 번역" — 목소리 · 자막이 모두 고른 언어로 나와야 한다. 해설만 원문으로 남으면 섞인다.
    const track = dialogueTrackFromScript(doc, scenesFromScript(doc), DEC)
    const out = await translatePreservedDialogue(track, 'en', async (lines) => lines.map((_, i) => `EN ${i + 1}`))
    const shots = out.scenes[0].shots
    expect(shots.map((s) => s.narration)).toEqual(['EN 1', 'EN 3'])
    expect(shots[1].dialogue.map((d) => d.line)).toEqual(['EN 2'])
  })
})
