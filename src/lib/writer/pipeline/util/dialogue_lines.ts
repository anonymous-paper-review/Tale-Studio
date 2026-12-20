// 샷 대사 트랙 한 칸 → shots.dialogue_lines (#offscreen-speaker 2026-10-27).
//   파이프라인 저장(persist_manifest)과 [대사 다시 만들기](api/writer/dialogue)가 같은 대사 줄 규칙을 쓴다.
//   대사 단계는 등장인물 목록에 없는 화자(음성 메시지 속 병원 직원 등)를 지어낼 수 있다 — 그 화자는 그림 · 모습이
//   없어 샷 인물이 될 수 없다(운영 3945d1e6: 모습을 찾다 샷 저장이 세 번 다 실패해 샷 0개로 끝났다).
//   그 줄은 화자 없는 화면 밖 목소리(characterId null)로 남기고 말투 설명은 그대로 둔다 —
//   영상 프롬프트는 화자 없는 줄을 입 모양 없는 목소리로 다룬다(director/video-prompt dialogueClause).
import { speechSecondsForText } from '@/lib/writer/pipeline/util/duration_reallocation'
import type { ShotDialogue } from '@/lib/writer/types/pipeline'
import type { DialogueLine } from '@/types'

/**
 * 대사 화자 id → 등장인물 id. 대사 단계가 흔히 붙이는 어긋남(앞뒤 공백 · `_v1` 같은 버전 꼬리 — asset_refs 와 같은
 * 규칙 — 와 대소문자)은 맞춰 주고, 그래도 목록에 없으면 null(화면 밖 목소리).
 */
export function castSpeakerId(raw: unknown, cast: ReadonlySet<string>): string | null {
  if (typeof raw !== 'string') return null
  const id = raw.trim()
  if (!id) return null
  if (cast.has(id)) return id
  const base = id.replace(/_v\d+$/i, '')
  if (cast.has(base)) return base
  const lower = base.toLowerCase()
  for (const castId of cast) if (castId.toLowerCase() === lower) return castId
  return null
}

export function shotDialogueLines(shotDialogue: ShotDialogue | null | undefined, cast: ReadonlySet<string>): DialogueLine[] {
  if (!shotDialogue) return []
  const durationHint = (text: string) => Math.round(speechSecondsForText(text) * 10) / 10 // #d6 실발화 초
  return [
    ...shotDialogue.dialogue.map((l) => {
      const characterId = castSpeakerId(l.character_id, cast)
      if (characterId === null && typeof l.character_id === 'string' && l.character_id.trim()) {
        console.warn(`[dialogue] 등장인물 목록에 없는 화자 "${l.character_id}" → 화면 밖 목소리로 저장 (shot ${shotDialogue.shot_id})`)
      }
      return {
        characterId,
        text: l.line,
        emotion: '',
        delivery: l.delivery ?? '',
        durationHint: durationHint(l.line),
      }
    }),
    // 내레이션(V.O.)도 화자 없는 줄 — 뷰가 'V.O.'로 표기한다.
    ...(shotDialogue.narration
      ? [{ characterId: null, text: shotDialogue.narration, emotion: '', delivery: 'V.O.', durationHint: durationHint(shotDialogue.narration) }]
      : []),
  ]
}

/** 샷 대사 트랙 한 칸의 소리 메모(만화 효과음) → shots.sound_cues. 빈 글은 뺀다 — 없으면 빈 목록(2026-12-20 오너: 영상 지시문 · Editor 메모). */
export function shotSoundCues(shotDialogue: ShotDialogue | null | undefined): string[] {
  return (shotDialogue?.sound ?? []).map((text) => (typeof text === 'string' ? text.trim() : '')).filter(Boolean)
}

/** 한 번에 넣는 샷들의 효과음 칸 — 하나라도 효과음이 있으면 모든 샷에 칸을 싣는다(없는 샷은 빈 목록).
 *  일부만 실으면 묶음 저장이 나머지 샷의 칸을 빈 값(null)으로 채워 "빈 값 금지"에 걸린다(2026-12-21 QA).
 *  하나도 없으면 싣지 않는다 — 칸을 아직 안 만든 DB 에서도 보통 작품이 저장된다. 약속: tests/writer/sound-save.test.ts */
export function shotSoundCueFields(shotDialogues: Array<ShotDialogue | null | undefined>): Array<{ sound_cues?: string[] }> {
  const cues = shotDialogues.map(shotSoundCues)
  return cues.some((list) => list.length) ? cues.map((list) => ({ sound_cues: list })) : cues.map(() => ({}))
}
