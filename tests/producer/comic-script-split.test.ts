// 긴 만화 원고는 몇 쪽씩 나눠 읽어 대본을 이어 붙이고, 읽다 끊기면 완성본으로 넘기지 않고 몇 쪽까지 읽었는지 알린다 (오너 2026-12-19)
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  userOwnsProject: vi.fn(),
  transcribeComic: vi.fn(),
}))
vi.mock('@/lib/supabase/auth', () => ({ getUser: mocks.getUser }))
vi.mock('@/lib/generation-jobs', () => ({ userOwnsProject: mocks.userOwnsProject }))
vi.mock('@/lib/demo/guard-server', () => ({ demoWriteBlock: () => null }))
vi.mock('@/lib/producer/comic-script-llm', () => ({ transcribeComic: mocks.transcribeComic }))

import { comicCutNotice, extractComicScript, joinComicScripts } from '@/lib/producer/comic-script'
import { runComicScript } from '@/lib/producer/comic-script-run'
import { mediaPublicUrl } from '@/lib/storage/media-url'
import { POST } from '@/app/api/produce/comic-script/route'

// 이 시험을 위해 새로 지은 짧은 대본 조각 — 실제 만화의 글이 아니다.
const part = (n: number, place: string) => `S#1. ${place} - 낮\n소녀가 ${n}번째 묶음에서 웃는다.\n소녀: ${n}번째 말이야.`
const fenced = (text: string) => '```script\n' + text + '\n```'

const MEDIA = mediaPublicUrl('ws-1/proj-1/uploads')
const pagesOf = (count: number) => Array.from({ length: count }, (_, i) => [`${MEDIA}/p${i + 1}/s000.jpg`, `${MEDIA}/p${i + 1}/s001.jpg`])
const post = (body: unknown) => new Request('http://test/api/produce/comic-script', { method: 'POST', body: JSON.stringify(body) })

beforeEach(() => {
  mocks.getUser.mockReset().mockResolvedValue({ id: 'user-1' })
  mocks.userOwnsProject.mockReset().mockResolvedValue(true)
  mocks.transcribeComic.mockReset()
})

describe('긴 만화 원고 나눠 읽기', () => {
  it('만화 원고가 4쪽 이상이면 3쪽씩 나눠 읽고 대본을 쪽 순서대로 이어 붙인다', async () => {
    // 왜: 2026-12-19 QA — 8쪽을 한 번에 읽혔더니 글자 한도에 걸려 앞 2쪽 반만 대본이 됐다. 3쪽씩이면 한 번의 답이 한도 안에 든다.
    mocks.transcribeComic.mockImplementation(async (urls: string[], prompt: string) => {
      const first = Number(/p(\d+)\//.exec(urls[0])![1])
      return { text: fenced(part(first, `장소${first}`)), stopReason: 'end_turn', prompt }
    })
    const run = await runComicScript(pagesOf(8).flat(), { pageCount: 8, actionLanguage: 'ko', pages: pagesOf(8) })

    expect(mocks.transcribeComic).toHaveBeenCalledTimes(3)
    const calls = mocks.transcribeComic.mock.calls.map(([urls]) => (urls as string[]).length)
    expect(calls).toEqual([6, 6, 4])
    expect(run.ok).toBe(true)
    if (run.ok) {
      expect(run.script.indexOf('장소1')).toBeLessThan(run.script.indexOf('장소4'))
      expect(run.script.indexOf('장소4')).toBeLessThan(run.script.indexOf('장소7'))
      expect(run.stats.scenes).toBe(3)
    }
  })

  it('나눠 읽을 때 몇 쪽 중 몇 쪽째를 읽는지 알려 주고 그 쪽들만 옮기라고 지시한다', async () => {
    // 왜: 묶음마다 처음부터 쓰는 줄 알면 제목을 다시 쓰거나 앞 내용을 지어낸다.
    mocks.transcribeComic.mockResolvedValue({ text: fenced(part(1, '방')), stopReason: 'end_turn' })
    await runComicScript(pagesOf(5).flat(), { pageCount: 5, actionLanguage: 'ko', pages: pagesOf(5) })

    const prompts = mocks.transcribeComic.mock.calls.map(([, prompt]) => String(prompt))
    expect(prompts[0]).toContain('전체 5쪽 중 1~3쪽')
    expect(prompts[1]).toContain('전체 5쪽 중 4~5쪽')
  })

  it('나눠 읽은 대본의 장면 번호는 처음부터 끝까지 이어서 다시 매긴다', () => {
    // 왜: 묶음마다 S#1 부터 시작하면 장면 번호가 겹쳐 콘티에서 장면이 섞인다.
    const joined = joinComicScripts([`제목: 첫 만남\n\n${part(1, '방')}\n\nS#2. 마당 - 낮\n고양이가 뛴다.`, `제목: 첫 만남\n\n${part(2, '부엌')}`])

    expect(joined.match(/^S#\d+\./gm)).toEqual(['S#1.', 'S#2.', 'S#3.'])
    expect(joined).toContain('S#3. 부엌 - 낮')
    expect(joined.match(/^제목:/gm)).toHaveLength(1)
  })

  it('3쪽 이하 원고는 지금처럼 한 번에 읽는다', async () => {
    // 왜: 정상 경로 고정 — 짧은 원고는 나눌 까닭이 없다.
    mocks.transcribeComic.mockResolvedValue({ text: fenced(part(1, '방')), stopReason: 'end_turn' })
    const run = await runComicScript(pagesOf(3).flat(), { pageCount: 3, actionLanguage: 'ko', pages: pagesOf(3) })

    expect(mocks.transcribeComic).toHaveBeenCalledTimes(1)
    expect(String(mocks.transcribeComic.mock.calls[0][1])).not.toContain('전체 3쪽 중')
    expect(run.ok).toBe(true)
  })
})

describe('읽다 끊긴 답', () => {
  it('한 묶음을 읽다 글자 한도에 걸려 끊기면 그 묶음만 한 번 더 읽는다', async () => {
    // 왜: 가끔 지문을 길게 써서 한도에 걸린다 — 한 번 더 읽으면 대개 끝까지 쓴다.
    mocks.transcribeComic
      .mockResolvedValueOnce({ text: fenced(part(1, '방')), stopReason: 'end_turn' })
      .mockResolvedValueOnce({ text: '```script\n' + part(4, '마당'), stopReason: 'max_tokens' })
      .mockResolvedValueOnce({ text: fenced(part(4, '마당')), stopReason: 'end_turn' })
    mocks.transcribeComic.mockImplementation(async (urls: string[]) => {
      const first = Number(/p(\d+)\//.exec(urls[0])![1])
      return { text: fenced(part(first, `장소${first}`)), stopReason: 'end_turn' }
    })
    const run = await runComicScript(pagesOf(6).flat(), { pageCount: 6, actionLanguage: 'ko', pages: pagesOf(6) })

    expect(run.ok).toBe(true)
    expect(mocks.transcribeComic).toHaveBeenCalledTimes(3)
  })

  it('다시 읽어도 끊기면 완성본으로 넘기지 않고 몇 쪽까지 읽었는지 알린다', async () => {
    // 왜: 2026-12-19 QA — 끊긴 대본을 완성본처럼 받아 "장면 2개로 옮겼어요"라고만 했다. 사용자는 뒤 5쪽 반이 사라진 줄 몰랐다.
    mocks.transcribeComic.mockImplementation(async (urls: string[]) => {
      const first = Number(/p(\d+)\//.exec(urls[0])![1])
      return first === 4
        ? { text: '```script\n' + part(4, '마당'), stopReason: 'max_tokens' }
        : { text: fenced(part(first, `장소${first}`)), stopReason: 'end_turn' }
    })
    const run = await runComicScript(pagesOf(8).flat(), { pageCount: 8, actionLanguage: 'ko', pages: pagesOf(8) })

    expect(run).toEqual({ ok: false, reason: 'cut', pagesRead: 3, pageCount: 8 })
  })

  it('한 번에 읽는 짧은 원고도 끊기면 완성본으로 넘기지 않는다', async () => {
    // 왜: 쪽 수가 적어도 그림 속 글이 많으면 한도에 걸린다 — 같은 약속이다.
    mocks.transcribeComic.mockResolvedValue({ text: '```script\n' + part(1, '방'), stopReason: 'max_tokens' })
    const run = await runComicScript(pagesOf(2).flat(), { pageCount: 2, actionLanguage: 'ko', pages: pagesOf(2) })

    expect(run).toEqual({ ok: false, reason: 'cut', pagesRead: 0, pageCount: 2 })
  })

  it('끊긴 원고의 안내는 전체 쪽 수와 읽은 쪽 수를 말하고 다시 시도하라고 한다', () => {
    // 왜: "옮기지 못했어요"만으로는 원고가 너무 긴 건지 고장인지 알 수 없다.
    expect(comicCutNotice({ pagesRead: 3, pageCount: 8 }, 'ko')).toBe('만화 8쪽 중 3쪽까지만 읽고 끊겼어요. 잘린 대본은 쓰지 않았어요. 잠시 뒤 다시 시도해 주세요.')
    expect(comicCutNotice({ pagesRead: 0, pageCount: 2 }, 'en')).toBe('Reading stopped partway through the 2 comic pages, so I did not use the cut script. Please try again in a moment.')
  })

  it('끊겨서 닫는 표시가 없는 답에서도 대본 앞의 script 표시는 지운다', () => {
    // 왜: 2026-12-19 QA — 끊긴 답의 첫 줄 ```script 가 대본에 그대로 남아 산문 맨 위에 보였다.
    expect(extractComicScript('```script\nS#1. 방 - 낮\n소녀: 안녕')).toBe('S#1. 방 - 낮\n소녀: 안녕')
  })

  it('창구는 읽다 끊기면 전체 쪽 수와 읽은 쪽 수를 실어 실패로 답한다', async () => {
    mocks.transcribeComic.mockResolvedValue({ text: '```script\n' + part(1, '방'), stopReason: 'max_tokens' })
    const pages = pagesOf(2).map((urls, i) => ({ name: `p${i + 1}.png`, urls }))
    const res = await POST(post({ projectId: 'proj-1', pages }))

    expect(res.status).toBe(502)
    expect(await res.json()).toMatchObject({ error: 'comic_script_failed', reason: 'cut', pagesRead: 0, pageCount: 2 })
  })
})
