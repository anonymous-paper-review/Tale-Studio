// 원작 그대로 쓰는 대본의 대사를 고른 대사 언어로 옮기는 LLM 호출(2026-12-20 오너 "고른 언어로 번역").
//   한 번에 너무 많이 보내면 답이 끊기므로 60줄씩 나눠 보낸다. 줄 수가 맞지 않으면 던진다 — 받는 쪽(translatePreservedDialogue)이
//   원문 그대로 둔다.
import { generateJson, type LlmAxisConfig } from '@/lib/writer/llm/dispatch'
import type { DialogueLanguage } from '@/lib/writer/pipeline/util/output-language'

const LANGUAGE_NAME: Record<DialogueLanguage, string> = { ko: '한국어', en: '영어(English)', ja: '일본어(日本語)', zh: '중국어(中文)' }
const LINES_PER_CALL = 60

export async function translateDialogueLines(lines: string[], language: DialogueLanguage, cfg: LlmAxisConfig): Promise<string[]> {
  const out: string[] = []
  for (let start = 0; start < lines.length; start += LINES_PER_CALL) {
    const chunk = lines.slice(start, start + LINES_PER_CALL)
    const prompt = `아래 대사 ${chunk.length}줄을 ${LANGUAGE_NAME[language]}로 옮겨라. 만화 원작의 대사다.
- 뜻 · 감정 · 말투(반말/존댓말, 장난, 겁먹음)를 그대로 살리고, 새 내용을 더하거나 빼지 않는다.
- 인물 이름 · 고유명사는 그 언어에서 읽히는 대로 쓴다.
- 외침 · 의성어(AAARGH, !!, ...)도 그 언어의 자연스러운 외침으로 옮긴다.
- 줄 수와 순서를 바꾸지 않는다. 한 줄이 한 줄이다.

${JSON.stringify(chunk)}

답은 JSON 하나: {"lines": ["옮긴 1번 줄", ...]} — 정확히 ${chunk.length}줄.`
    const raw = await generateJson<{ lines?: unknown }>(prompt, cfg, { temperature: 0.2 })
    const got = Array.isArray(raw?.lines) ? raw.lines.map((line) => (typeof line === 'string' ? line : '')) : []
    if (got.length !== chunk.length) throw new Error(`translated ${got.length}/${chunk.length} lines`)
    out.push(...got)
  }
  return out
}
