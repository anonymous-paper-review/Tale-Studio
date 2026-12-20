// 만화 그림체를 정할 쪽은 첫 쪽이 아니라 인물이 가장 잘 보이는 쪽을 모델이 골라 쓰고, 고르지 못하면 첫 쪽을 쓴다 (2026-12-20)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), userOwnsProject: vi.fn(), pickComicStylePage: vi.fn() }))
vi.mock('@/lib/supabase/auth', () => ({ getUser: mocks.getUser }))
vi.mock('@/lib/generation-jobs', () => ({ userOwnsProject: mocks.userOwnsProject }))
vi.mock('@/lib/demo/guard-server', () => ({ demoWriteBlock: () => null }))
vi.mock('@/lib/producer/comic-style-page-llm', () => ({ pickComicStylePage: mocks.pickComicStylePage }))

import { buildStylePagePrompt, parseStylePagePick, MAX_STYLE_PAGE_CANDIDATES } from '@/lib/producer/comic-style-page'
import { POST } from '@/app/api/produce/comic-style-page/route'
import { mediaPublicUrl } from '@/lib/storage/media-url'

const url = (n: number) => mediaPublicUrl(`ws-1/proj-1/uploads/p${n}/original.webp`)
const post = (body: unknown) => new Request('http://test/api/produce/comic-style-page', { method: 'POST', body: JSON.stringify(body) })

describe('그림체 기준 쪽 고르기', () => {
  it('모델에게 쪽 수를 알려 주고 인물이 가장 잘 보이는 쪽 번호 하나만 답하게 한다', () => {
    // 왜: 2026-12-20 좀비 웹툰 — 첫 쪽이 사람 없는 거리 그림이라 그림체 설명에 사람 그리는 법이 없었고, 인물 그림이 애니풍으로 나왔다.
    const prompt = buildStylePagePrompt(5)
    expect(prompt).toContain('5')
    expect(prompt).toMatch(/인물/)
  })

  it('모델 답에서 1부터 쪽 수 사이의 번호 하나를 받아 0부터 세는 순서로 돌려준다', () => {
    // 정상 경로 고정 — "3", "3쪽", "Page 3." 모두 세 번째 쪽으로 읽는다.
    expect(parseStylePagePick('3', 5)).toBe(2)
    expect(parseStylePagePick('3쪽', 5)).toBe(2)
    expect(parseStylePagePick('Page 3.', 5)).toBe(2)
  })

  it('모델 답이 쪽 수 밖이거나 번호가 둘 이상이거나 없으면 받지 않는다', () => {
    // 왜: 없는 쪽이나 어느 쪽인지 모를 답으로 그림체를 정하면 엉뚱한 그림이 기준이 된다 — 첫 쪽으로 돌아간다.
    expect(parseStylePagePick('9', 5)).toBeNull()
    expect(parseStylePagePick('0', 5)).toBeNull()
    expect(parseStylePagePick('2 또는 4', 5)).toBeNull()
    expect(parseStylePagePick('잘 모르겠어요', 5)).toBeNull()
  })
})

describe('그림체 기준 쪽 고르기 창구', () => {
  beforeEach(() => {
    mocks.getUser.mockResolvedValue({ id: 'user-1' })
    mocks.userOwnsProject.mockResolvedValue(true)
    mocks.pickComicStylePage.mockReset()
  })
  afterEach(() => vi.clearAllMocks())

  it('우리 저장소에 올린 쪽들 가운데 모델이 고른 쪽의 순서를 돌려준다', async () => {
    // 정상 경로 고정.
    mocks.pickComicStylePage.mockResolvedValue({ index: 2 })
    const res = await POST(post({ projectId: 'proj-1', imageUrls: [url(1), url(2), url(3)], consent: 'comic-choice-v1' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ index: 2 })
  })

  it('쪽이 많으면 앞에서부터 정해진 수까지만 모델에게 보인다', async () => {
    // 왜: 쪽마다 그림 값이 든다 — 인물이 처음 나오는 앞쪽 몇 장이면 고를 수 있다.
    mocks.pickComicStylePage.mockResolvedValue({ index: 0 })
    const many = Array.from({ length: MAX_STYLE_PAGE_CANDIDATES + 4 }, (_, i) => url(i + 1))
    await POST(post({ projectId: 'proj-1', imageUrls: many, consent: 'comic-choice-v1' }))
    expect(mocks.pickComicStylePage.mock.calls[0][0]).toHaveLength(MAX_STYLE_PAGE_CANDIDATES)
  })

  it('우리 저장소 밖 그림 주소나 분석 동의가 없으면 모델을 부르지 않고 거절한다', async () => {
    // 왜: 남의 그림 주소나 동의 없는 그림을 분석 모델에 보내지 않는다(anchor-medium 과 같은 규칙).
    const outside = await POST(post({ projectId: 'proj-1', imageUrls: ['https://evil.example/p.jpg'], consent: 'comic-choice-v1' }))
    const noConsent = await POST(post({ projectId: 'proj-1', imageUrls: [url(1)] }))
    expect(outside.status).toBe(400)
    expect(noConsent.status).toBe(400)
    expect(mocks.pickComicStylePage).not.toHaveBeenCalled()
  })

  it('모델이 쪽을 고르지 못하면 실패로 돌려준다', async () => {
    // 왜: 호출하는 쪽(채팅)이 실패를 보고 첫 쪽으로 그림체를 정한다.
    mocks.pickComicStylePage.mockResolvedValue({ index: null })
    const res = await POST(post({ projectId: 'proj-1', imageUrls: [url(1), url(2)], consent: 'comic-choice-v1' }))
    expect(res.status).toBe(502)
  })
})
