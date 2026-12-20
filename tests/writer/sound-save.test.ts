// 샷을 저장할 때 효과음 칸은 작품 안 모든 샷이 같은 모양으로 싣는다 — 일부 샷만 효과음이 있어도 저장이 막히지 않는다 (2026-12-21 QA)
import { describe, expect, it } from 'vitest'
import { shotSoundCueFields } from '@/lib/writer/pipeline/util/dialogue_lines'
import type { ShotDialogue } from '@/lib/writer/types/pipeline'

const shot = (id: string, sound?: string[]): ShotDialogue => ({ shot_id: id, dialogue: [], narration: null, ...(sound ? { sound } : {}) })

describe('효과음 칸 저장 모양', () => {
  it('샷 중 일부만 효과음이 있으면 효과음 없는 샷도 빈 효과음 칸으로 함께 저장한다', () => {
    // 왜: 2026-12-21 QA(NASA First Woman) — 효과음 있는 샷만 칸을 실었더니 한 번에 넣는 저장에서 나머지 샷의 칸이 빈 값(null)이 되어
    //   "빈 값 금지"에 걸려 샷 101개 저장이 세 번 다 실패했다. 콘티가 "아직 생성된 씬·샷이 없어요"로 끝났다.
    expect(shotSoundCueFields([shot('shot_1', ['쾅']), shot('shot_2'), shot('shot_3', [' '])])).toEqual([
      { sound_cues: ['쾅'] },
      { sound_cues: [] },
      { sound_cues: [] },
    ])
  })

  it('효과음이 하나도 없는 작품은 효과음 칸을 싣지 않는다', () => {
    // 왜: 정상 경로 고정 — 칸을 아직 안 만든 DB(마이그레이션 전 운영)에서도 보통 작품의 저장이 막히지 않게.
    expect(shotSoundCueFields([shot('shot_1'), shot('shot_2', [])])).toEqual([{}, {}])
  })
})
