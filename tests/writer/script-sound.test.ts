// 원작 그대로 쓰는 대본의 "효과음:" 줄(만화의 의성어 · 효과음)을 그 자리를 덮는 샷의 소리 메모로 싣는다 (2026-12-20 오너 "효과음은 영상 프롬프트로 · Editor 메모로")
import { describe, expect, it } from 'vitest'
import { parseScript } from '@/lib/writer/script/parse'
import { dialogueTrackFromScript, scenesFromScript } from '@/lib/writer/script/preserve'
import { translatePreservedDialogue } from '@/lib/writer/script/translate-dialogue'
import { shotSoundCues } from '@/lib/writer/pipeline/util/dialogue_lines'
import type { DecoupagePlan, DecoupageShot } from '@/lib/writer/types/pipeline'

// 이 시험을 위해 새로 지은 짧은 만화 대본 — 실제 작품의 글이 아니다.
const SCRIPT = [
  'S#1. 지하실 - 밤',
  '효과음: 쾅',
  '남자가 손전등을 켠다.',
  '효과음: 끼익',
  '남자: 여기 있었네.',
  '효과음: 쿵',
].join('\n')

const doc = parseScript(SCRIPT, { assumeScript: true })!
const shot = (id: string, beats: number[]): DecoupageShot =>
  ({ shot_id: id, scene_id: 'scene_1', operation: 'derived', shot_function: 'action', source_beats: beats, beat_summary: '', shot_size: 'MS', intended_duration_seconds: 4, rhythm_role: 'develop', camera_intent: 'static', dramatic_purpose: '' }) as DecoupageShot
// 비트: [0]=지문 [1]=남자 대사 — 효과음은 비트가 아니다
const DEC = { scenes: [{ scene_id: 'scene_1', beat_count: 2, shot_count: 2, coverage_ratio: 1, rhythm_profile: '', uncovered_beats: [], shots: [shot('shot_1', [0]), shot('shot_2', [1])] }] } as unknown as DecoupagePlan
const byShot = () => Object.fromEntries(dialogueTrackFromScript(doc, scenesFromScript(doc), DEC).scenes[0].shots.map((s) => [s.shot_id, s]))

describe('대본의 효과음 줄', () => {
  it('원작 그대로 쓰는 대본의 효과음은 바로 앞 장면 줄을 덮는 샷의 소리 메모로 싣는다', () => {
    // 왜: 만화의 의성어가 씬 메모에만 남아 영상 · Editor 어디에도 안 보였다(2026-12-20 좀비 웹툰).
    expect(byShot().shot_2.sound).toEqual(['쿵'])
  })

  it('씬의 첫 장면 줄보다 앞에 나온 효과음은 씬 첫 장면 줄을 덮는 샷에 싣는다', () => {
    // 왜: 만화 칸은 의성어가 그림보다 먼저 읽히는 일이 흔하다 — 앞 줄이 없다고 버리면 안 된다.
    expect(byShot().shot_1.sound?.[0]).toBe('쾅')
  })

  it('한 샷에 효과음이 여럿이면 대본 순서대로 모두 싣는다', () => {
    // 왜: 한 칸에 의성어가 둘 이상인 경우(쾅 · 끼익) 하나만 남으면 소리가 빠진다.
    expect(byShot().shot_1.sound).toEqual(['쾅', '끼익'])
  })

  it('효과음은 대사 언어를 골라도 옮기지 않고 글자 그대로 싣는다', async () => {
    // 왜: 효과음은 말이 아니라 소리 지시라 영상 모델이 원문 그대로 읽는다 — 대사만 고른 언어로 옮긴다.
    const track = dialogueTrackFromScript(doc, scenesFromScript(doc), DEC)
    const out = await translatePreservedDialogue(track, 'en', async (lines) => lines.map((_, i) => `EN ${i + 1}`))
    expect(out.scenes[0].shots[1].dialogue.map((d) => d.line)).toEqual(['EN 1'])
    expect(out.scenes[0].shots.map((s) => s.sound)).toEqual([['쾅', '끼익'], ['쿵']])
  })

  it('샷을 저장할 때 소리 메모는 빈 글을 빼고 그대로 저장 칸으로 옮긴다', () => {
    // 왜: 정상 경로 고정 — 저장 칸이 비면 영상 프롬프트 · Editor 메모가 모두 비어 보인다.
    expect(shotSoundCues({ shot_id: 'shot_1', dialogue: [], narration: null, sound: ['쾅', ' ', '끼익'] })).toEqual(['쾅', '끼익'])
  })

  it('효과음이 없는 샷은 소리 메모를 빈 목록으로 저장한다', () => {
    // 왜: 원작 그대로가 아닌 작품(대사를 지은 작품)은 소리 메모가 없다 — 저장이 막히면 안 된다.
    expect(shotSoundCues({ shot_id: 'shot_1', dialogue: [], narration: null })).toEqual([])
    expect(shotSoundCues(undefined)).toEqual([])
  })
})
