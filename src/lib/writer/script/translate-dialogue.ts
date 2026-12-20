// 원작 그대로 쓰는 대본의 대사 번역(2026-12-20 오너 결정 "고른 언어로 번역").
//   대본 보존(preserve.ts)은 대사를 원문 그대로 샷에 싣는다. 원고 언어(영어 웹툰)와 프로듀서의 대사 언어(한국어)가 다르면
//   목소리 · 자막이 원고 언어로 나왔다(좀비 웹툰 시험). 뜻은 그대로 두고 대사 글만 고른 언어로 옮긴다 —
//   화자 · 말하는 방식 · 샷 배치는 바꾸지 않는다. 번역이 실패하거나 줄 수가 맞지 않으면 원문 그대로(작업을 멈추지 않는다). 빈 줄로 돌아온 줄은 그 줄만 원문.
//   번역기는 주입받는다(LLM 은 pipeline/steps 가 넘긴다). 약속: tests/writer/translate-preserved-dialogue.test.ts
import { manuscriptDialogueLanguage, type DialogueLanguage } from '@/lib/writer/pipeline/util/output-language'
import type { DialogueTrack } from '@/lib/writer/types/pipeline'

export type DialogueTranslator = (lines: string[], language: DialogueLanguage) => Promise<string[]>

export async function translatePreservedDialogue(
  track: DialogueTrack,
  language: DialogueLanguage | undefined,
  translate: DialogueTranslator,
): Promise<DialogueTrack> {
  if (!language) return track
  // 해설(만화 내레이션 상자)도 함께 옮긴다 — 샷마다 대사 줄 다음에 해설 한 줄(2026-12-20).
  const lines = track.scenes.flatMap((scene) => scene.shots.flatMap((shot) => [...shot.dialogue.map((d) => d.line), ...(shot.narration ? [shot.narration] : [])]))
  if (lines.length === 0) return track
  const source = manuscriptDialogueLanguage(lines.join('\n'), language)
  if (!source || source === language) return track
  let translated: string[]
  try {
    translated = await translate(lines, language)
  } catch (error) {
    console.warn('[translate-dialogue] 번역 실패 — 원문 대사를 그대로 싣는다:', error instanceof Error ? error.message : error)
    return track
  }
  if (!Array.isArray(translated) || translated.length !== lines.length) {
    console.warn(`[translate-dialogue] 옮긴 줄 수가 맞지 않음(${Array.isArray(translated) ? translated.length : '?'}/${lines.length}) — 원문 그대로`)
    return track
  }
  let i = 0
  // 빈 줄로 돌아온 한 줄만 원문 그대로(2026-12-20 좀비 웹툰: 한 줄 때문에 82줄 전부가 원문으로 남았다).
  const take = (original: string) => {
    const line = translated[i++]
    return typeof line === 'string' && line.trim() ? line.trim() : original
  }
  return {
    ...track,
    scenes: track.scenes.map((scene) => ({
      ...scene,
      shots: scene.shots.map((shot) => ({
        ...shot,
        dialogue: shot.dialogue.map((d) => ({ ...d, line: take(d.line) })),
        narration: shot.narration ? take(shot.narration) : shot.narration,
      })),
    })),
  }
}
