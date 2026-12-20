// 만화 그림체로 고정하면 채팅은 모델이 고른 쪽(인물이 가장 잘 보이는 쪽)으로 그림체를 정하고, 고르지 못하면 첫 쪽으로 정한다 (2026-12-20)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: () => ({
      update: () => ({ eq: async () => ({ error: null }) }),
    }),
  }),
}))

import { useGlobalChatStore } from '@/stores/global-chat-store'
import { useProducerStore } from '@/stores/producer-store'
import { useProjectStore } from '@/stores/project-store'
import { useLocaleStore } from '@/stores/locale-store'
import { useChatUiStore } from '@/stores/chat-ui-store'
import {
  MAX_COMIC_PAGES,
  imageBatchQuestion,
  matchBatchImageAnswer,
  matchComicAnswer,
  matchComicIntentInText,
  sortComicPages,
} from '@/lib/producer/comic-intake'

const MEDIA = 'https://example.supabase.co/storage/v1/object/public/media/ws-1/proj-1/uploads'
const page = (n: number) => ({ id: `att-${n}`, name: `comic_${n}.webp`, thumbUrl: `${MEDIA}/p${n}/original.webp`, sliceUrls: [`${MEDIA}/p${n}/s000.jpg`] })
const p1 = page(1)
const p2 = page(2)
const p10 = page(10)
const SCRIPT = 'S#1. 원룸 - 낮\n남자가 노트북 앞에서 기지개를 켠다.\n남자: 오늘은 진짜 끝낸다.\n\n소녀가 턱을 괴고 남자를 본다.\n소녀: 정말?'

type Routes = Record<string, (body: Record<string, unknown>) => Response | Promise<Response>>
function mockApi(routes: Routes) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    const handler = routes[url]
    return handler ? handler(body) : new Response(JSON.stringify({ reply: '알겠어요.' }), { status: 200 })
  })
}
const calls = (spy: { mock: { calls: ReadonlyArray<ReadonlyArray<unknown>> } }, url: string) =>
  spy.mock.calls.filter((c) => c[0] === url).map((c) => JSON.parse(String((c[1] as RequestInit | undefined)?.body ?? '{}')))
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
// 만화를 고르면 그림체를 묻는다(2026-10-09 오너 "그림체로 고정할지 실사와 같은 각색을 할지 물어봐줘") — 답을 보낸다.
const answerStyle = (mode: 'lock' | 'adapt') => useGlobalChatStore.getState().sendMessage(mode === 'lock' ? '만화 그림체 그대로 고정해 줘' : '실사 같은 다른 스타일로 각색해 줘')
const comicRoutes = (over: Partial<Routes> = {}): Routes => ({
  '/api/produce/comic-script': () => json({ script: SCRIPT, stats: { scenes: 1, dialogue_lines: 2, action_blocks: 2, characters: 2 } }),
  '/api/produce/anchor-medium': () => json({ medium: '2d_anime' }),
  // 실제 창구처럼 매체가 허용 목록에 없으면 거절한다(10/9 로컬 시험: 매체 없이 보내 400 으로 그림체가 안 정해졌다).
  '/api/produce/style-anchor': (b) =>
    typeof b.medium === 'string' && b.medium ? json({ key: 'custom_abc', imageUrl: b.imageUrl, label: b.label, medium: b.medium, ...(b.lock === true ? { locked: true } : {}) }) : json({ error: 'Unsupported medium' }, 400),
  '/api/produce/style-facets': () => json({ ok: true, facets: true, figure: true }),
  '/api/produce/chat': () => json({ reply: '카드를 채웠어요.' }),
  ...over,
})

beforeEach(() => {
  useGlobalChatStore.getState().reset()
  useProducerStore.getState().reset()
  useProjectStore.getState().resetProject()
  useProjectStore.setState({ projectId: 'proj-1', currentStage: 'producer' })
  // 채팅 문구는 화면 언어를 따른다(잠기지 않은 프로젝트) — 한국어 문장으로 확인한다.
  useLocaleStore.setState({ locale: 'ko' })
})
afterEach(() => vi.restoreAllMocks())

describe('그림체 기준 쪽', () => {
  it('여러 쪽을 만화 그림체로 고정하면 모델이 고른 쪽으로 매체와 그림체를 정한다', async () => {
    // 왜: 2026-12-20 좀비 웹툰 — 첫 쪽(사람 없는 거리)으로 정해 인물 그림이 원작과 다른 애니풍이 됐다.
    const spy = mockApi(comicRoutes({ '/api/produce/comic-style-page': () => json({ index: 1 }) }))
    useGlobalChatStore.getState().offerImageRoles([p1, p2], { typed: '내 만화를 영상화해 줘', msg: '내 만화를 영상화해 줘' })
    await answerStyle('lock')
    await vi.waitFor(() => expect(calls(spy, '/api/produce/style-anchor')).toHaveLength(1))
    expect(calls(spy, '/api/produce/comic-style-page')[0]).toEqual({ projectId: 'proj-1', imageUrls: [p1.thumbUrl, p2.thumbUrl], consent: 'comic-choice-v1' })
    expect(calls(spy, '/api/produce/anchor-medium')[0].imageUrl).toBe(p2.thumbUrl)
    expect(calls(spy, '/api/produce/style-anchor')[0].imageUrl).toBe(p2.thumbUrl)
  })

  it('쪽 고르기가 실패하면 첫 쪽으로 그림체를 정한다', async () => {
    // 왜: 쪽 고르기는 다듬기다 — 실패했다고 그림체 고정 자체를 빠뜨리지 않는다.
    const spy = mockApi(comicRoutes({ '/api/produce/comic-style-page': () => json({ error: 'page_pick_failed' }, 502) }))
    useGlobalChatStore.getState().offerImageRoles([p1, p2], { typed: '내 만화를 영상화해 줘', msg: '내 만화를 영상화해 줘' })
    await answerStyle('lock')
    await vi.waitFor(() => expect(calls(spy, '/api/produce/style-anchor')).toHaveLength(1))
    expect(calls(spy, '/api/produce/style-anchor')[0].imageUrl).toBe(p1.thumbUrl)
  })

  it('한 쪽뿐이면 쪽 고르기를 부르지 않는다', async () => {
    // 왜: 고를 것이 없으면 모델 값만 든다.
    const spy = mockApi(comicRoutes())
    useGlobalChatStore.getState().offerImageRoles([p1], { typed: '내 만화를 영상화해 줘', msg: '내 만화를 영상화해 줘' })
    await answerStyle('lock')
    await vi.waitFor(() => expect(calls(spy, '/api/produce/style-anchor')).toHaveLength(1))
    expect(calls(spy, '/api/produce/comic-style-page')).toHaveLength(0)
  })
})
