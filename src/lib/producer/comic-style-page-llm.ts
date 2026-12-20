// 만화 그림체를 정할 쪽 고르기 — 모델 호출 한 번(2026-12-20). 지시문 · 답 읽기는 comic-style-page.ts(순수)에 있다.
//   그림은 주소로 넘긴다 — 호출부(/api/produce/comic-style-page)가 우리 저장소 주소인지 먼저 확인한다.
import { CLAUDE_MODEL, getAnthropicClient } from '@/lib/claude'
import { buildStylePagePrompt, parseStylePagePick } from './comic-style-page'

export async function pickComicStylePage(imageUrls: string[]): Promise<{ index: number | null }> {
  const started = Date.now()
  const response = await getAnthropicClient().messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 4000,
    messages: [
      {
        role: 'user',
        content: [
          ...imageUrls.map((url) => ({ type: 'image' as const, source: { type: 'url' as const, url } })),
          { type: 'text' as const, text: buildStylePagePrompt(imageUrls.length) },
        ],
      },
    ],
  })
  const answer = response.content.map((block) => (block.type === 'text' ? block.text : '')).join('').trim()
  const index = parseStylePagePick(answer, imageUrls.length)
  console.log(`[comic-style-page] model=${response.model} pages=${imageUrls.length} pick=${index ?? 'none'} ${Date.now() - started}ms`)
  return { index }
}
