// 만화 원고 → 대본: 모델 호출 한 번(2026-10-09 오너). 지시문 · 확인은 comic-script.ts(순수)에 있다.
//   그림은 주소로 넘긴다(produce/chat 첨부와 같은 방식) — 호출부가 우리 저장소 주소인지 먼저 확인한다.
import { CLAUDE_MODEL, getAnthropicClient } from '@/lib/claude'

/** 8쪽 대본은 출력 3~6천 토큰 — 생각(기본)까지 넉넉히 둔다. 스트리밍 없이 받는 한도 안이다. */
const COMIC_SCRIPT_MAX_TOKENS = 16000

export interface ComicTranscription {
  text: string
  stopReason?: string | null
  usage?: { input_tokens: number; output_tokens: number }
}

export async function transcribeComic(imageUrls: string[], prompt: string): Promise<ComicTranscription> {
  const started = Date.now()
  const response = await getAnthropicClient().messages.create({
    model: CLAUDE_MODEL,
    max_tokens: COMIC_SCRIPT_MAX_TOKENS,
    // 옮겨 적기는 깊은 추론이 필요 없다 — 기본(높음) 생각이 한도를 거의 다 써서 빽빽한 3쪽 묶음이 끊겼다(2026-12-21 QA).
    output_config: { effort: 'medium' },
    messages: [
      {
        role: 'user',
        content: [
          ...imageUrls.map((url) => ({ type: 'image' as const, source: { type: 'url' as const, url } })),
          { type: 'text' as const, text: prompt },
        ],
      },
    ],
  })
  const text = response.content.map((block) => (block.type === 'text' ? block.text : '')).join('')
  console.log(
    `[comic-script] model=${response.model} img=${imageUrls.length} in=${response.usage.input_tokens} out=${response.usage.output_tokens} stop=${response.stop_reason ?? 'null'} ${Date.now() - started}ms`,
  )
  return {
    text,
    stopReason: response.stop_reason,
    usage: { input_tokens: response.usage.input_tokens, output_tokens: response.usage.output_tokens },
  }
}

/** 나눠 읽은 대본에서 같은 인물의 다른 이름을 하나로 묶는 표를 받는다(글만 — 그림 없이). 실패하면 던진다. */
export async function unifyComicSpeakers(script: string, speakers: string[], prompt: string): Promise<Record<string, string>> {
  const response = await getAnthropicClient().messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 2000,
    messages: [{ role: 'user', content: prompt }],
  })
  const text = response.content.map((block) => (block.type === 'text' ? block.text : '')).join('')
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
  const parsed = JSON.parse(json) as { rename?: Record<string, unknown> }
  const out: Record<string, string> = {}
  for (const [from, to] of Object.entries(parsed.rename ?? {})) {
    if (typeof to === 'string' && speakers.includes(from) && speakers.includes(to)) out[from] = to
  }
  console.log(`[comic-script] unify speakers=${speakers.length} rename=${Object.keys(out).length} len=${script.length}`)
  return out
}
