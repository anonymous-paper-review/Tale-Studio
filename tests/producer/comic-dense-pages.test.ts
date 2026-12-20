// 글이 빽빽한 만화 쪽도 끝까지 대본으로 옮긴다 — 묶음이 두 번 끊기면 한 쪽씩 다시 읽고, 읽을 때 생각을 줄여 글자 한도를 아낀다 (2026-12-21 QA)
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  transcribeComic: vi.fn(),
  create: vi.fn(),
}))

// 이 시험을 위해 새로 지은 짧은 대본 조각 — 실제 만화의 글이 아니다.
const part = (n: number) => `S#1. 장소${n} - 낮\n소녀가 ${n}쪽에서 웃는다.\n소녀: ${n}쪽 말이야.`
const fenced = (text: string) => '```script\n' + text + '\n```'
const pagesOf = (count: number) => Array.from({ length: count }, (_, i) => [`https://m.test/p${i + 1}/s000.jpg`])
const firstPage = (urls: string[]) => Number(/p(\d+)\//.exec(urls[0])![1])

describe('빽빽한 쪽 나눠 읽기', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.doMock('@/lib/producer/comic-script-llm', () => ({ transcribeComic: mocks.transcribeComic, unifyComicSpeakers: async () => ({}) }))
    mocks.transcribeComic.mockReset()
  })

  it('여러 쪽 묶음이 두 번 다 끊기면 그 묶음을 한 쪽씩 다시 읽어 대본을 쪽 순서대로 잇는다', async () => {
    // 왜: 2026-12-21 QA — 한 쪽에 칸이 열 개 넘고 말이 빽빽한 일본어판 만화(NASA First Woman)는 3쪽 묶음이 두 번 다 글자 한도에 걸려
    //   12쪽 중 3쪽에서 멈췄다. 한 쪽씩이면 한 번의 답이 한도 안에 든다.
    mocks.transcribeComic.mockImplementation(async (urls: string[]) => {
      const first = firstPage(urls)
      if (urls.length > 1 && first === 4) return { text: '```script\n' + part(4), stopReason: 'max_tokens' }
      return { text: fenced(part(first)), stopReason: 'end_turn' }
    })
    const { runComicScript } = await import('@/lib/producer/comic-script-run')
    const run = await runComicScript(pagesOf(6).flat(), { pageCount: 6, actionLanguage: 'ko', pages: pagesOf(6) })

    expect(run.ok).toBe(true)
    if (run.ok) {
      expect(run.script.indexOf('장소1')).toBeLessThan(run.script.indexOf('장소4'))
      expect(run.script.indexOf('장소4')).toBeLessThan(run.script.indexOf('장소5'))
      expect(run.script.indexOf('장소5')).toBeLessThan(run.script.indexOf('장소6'))
    }
    const single = mocks.transcribeComic.mock.calls.filter(([urls]) => (urls as string[]).length === 1).map(([urls]) => firstPage(urls as string[]))
    expect(single).toEqual([4, 5, 6])
  })

  it('한 쪽씩 다시 읽을 때도 몇 쪽 중 몇 쪽째인지 알려 준다', async () => {
    // 왜: 한 쪽만 받은 모델이 그 쪽을 처음부터인 줄 알면 제목을 다시 쓰거나 앞 내용을 지어낸다.
    mocks.transcribeComic.mockImplementation(async (urls: string[]) => {
      if (urls.length > 1 && firstPage(urls) === 4) return { text: '```script\n' + part(4), stopReason: 'max_tokens' }
      return { text: fenced(part(firstPage(urls))), stopReason: 'end_turn' }
    })
    const { runComicScript } = await import('@/lib/producer/comic-script-run')
    await runComicScript(pagesOf(6).flat(), { pageCount: 6, actionLanguage: 'ko', pages: pagesOf(6) })

    const prompts = mocks.transcribeComic.mock.calls.filter(([urls]) => (urls as string[]).length === 1).map(([, prompt]) => String(prompt))
    expect(prompts[0]).toContain('전체 6쪽 중 4~4쪽')
    expect(prompts[2]).toContain('전체 6쪽 중 6~6쪽')
  })

  it('한 쪽씩 읽어도 끊기면 그 쪽 앞까지 읽었다고 알린다', async () => {
    // 왜: 끊긴 쪽 뒤를 지어내지 않는다 — 사용자는 몇 쪽에서 멈췄는지 알아야 원고를 나눠 올릴 수 있다.
    mocks.transcribeComic.mockImplementation(async (urls: string[]) => {
      const first = firstPage(urls)
      if ((urls.length > 1 && first === 4) || (urls.length === 1 && first === 5)) return { text: '```script\n' + part(first), stopReason: 'max_tokens' }
      return { text: fenced(part(first)), stopReason: 'end_turn' }
    })
    const { runComicScript } = await import('@/lib/producer/comic-script-run')
    const run = await runComicScript(pagesOf(6).flat(), { pageCount: 6, actionLanguage: 'ko', pages: pagesOf(6) })

    expect(run).toEqual({ ok: false, reason: 'cut', pagesRead: 4, pageCount: 6 })
  })
})

describe('만화 읽기의 생각 정도', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.doUnmock('@/lib/producer/comic-script-llm')
    vi.doMock('@/lib/claude', () => ({ CLAUDE_MODEL: 'test-model', getAnthropicClient: () => ({ messages: { create: mocks.create } }) }))
    mocks.create.mockReset().mockResolvedValue({ content: [{ type: 'text', text: 'ok' }], model: 'test-model', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } })
  })

  it('만화 원고를 대본으로 옮길 때는 생각을 보통 수준으로 줄여 답이 글자 한도 안에 들게 한다', async () => {
    // 왜: 2026-12-21 QA — 기본(높음) 생각이 한도 16,000 의 대부분을 써서 3쪽 묶음이 대본을 다 쓰기 전에 끊겼다. 옮겨 적기는 깊은 추론이 필요 없다.
    const { transcribeComic } = await import('@/lib/producer/comic-script-llm')
    await transcribeComic(['https://m.test/p1/s000.jpg'], '지시')

    expect(mocks.create.mock.calls[0][0]).toMatchObject({ output_config: { effort: 'medium' } })
  })
})
