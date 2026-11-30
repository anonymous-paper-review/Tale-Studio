// Director 채팅 서버가 샷 만들기의 넣을 자리(앞 · 뒤)와 카드 이야기를 화면에 넘기고, 모델에게 자리 쓰는 법 · 번호를 지어 말하지 않기를 알리는지 검사한다
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  llmChat: vi.fn(),
  persistTrace: vi.fn(),
  userOwnsProject: vi.fn(),
}))
vi.mock('@/lib/supabase/auth', () => ({ getUser: mocks.getUser }))
vi.mock('@/lib/demo/guard-server', () => ({ demoWriteBlock: () => null }))
vi.mock('@/lib/llm', () => ({ llmChat: mocks.llmChat }))
vi.mock('@/lib/chat-trace-server', () => ({ persistChatTraceBestEffort: mocks.persistTrace }))
vi.mock('@/lib/generation-jobs', () => ({ userOwnsProject: mocks.userOwnsProject }))

import { POST } from '@/app/api/director/chat/route'

async function updatesOf(updates: unknown[]): Promise<unknown[]> {
  mocks.llmChat.mockResolvedValue(`Okay.\n\n\`\`\`json\n${JSON.stringify({ updates })}\n\`\`\``)
  const response = await POST(new Request('http://test/api/director/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: '샷3 앞에 수민이 핸드폰을 집어드는 샷 만들어줘', canvasContext: '## Director Canvas' }),
  }))
  expect(response.status).toBe(200)
  return ((await response.json()) as { updates: unknown[] }).updates
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getUser.mockResolvedValue({ id: 'user-1' })
  mocks.userOwnsProject.mockResolvedValue(false)
  mocks.persistTrace.mockResolvedValue(undefined)
})

describe('Director 채팅 서버의 샷 만들기', () => {
  // 왜: 운영 903c010a — 샷 만들기에 넣을 자리 칸이 없어 "샷 3 앞에"가 맨 뒤로 갔다. 자리 · 이야기는 화면이 Storyboard 샷을 넣을 때 쓴다.
  it('샷 만들기의 넣을 자리(앞 · 뒤)와 카드 이야기를 화면에 그대로 넘기고, 빈 이야기는 버린다', async () => {
    expect(await updatesOf([
      { type: 'addShot', sceneId: 'dn_sc2', label: 'pick_up_phone', story: '  수민이 바닥의 휴대폰을 집어 든다.  ', beforeShotId: 'dn_sh3', tempId: 'H1' },
      { type: 'addShot', sceneId: 'dn_sc1', story: '   ', afterShotId: 'dn_sh2' },
    ])).toEqual([
      { type: 'addShot', sceneId: 'dn_sc2', label: 'pick_up_phone', story: '수민이 바닥의 휴대폰을 집어 든다.', beforeShotId: 'dn_sh3', tempId: 'H1' },
      { type: 'addShot', sceneId: 'dn_sc1', afterShotId: 'dn_sh2' },
    ])
  })

  // 왜: 앞 · 뒤를 둘 다 주면 자리가 모호하다 — 서버가 버리지 않고 넘겨야 화면이 "넣을 자리를 못 찾았어요"라고 말한다(말없이 사라지거나 맨 뒤로 가지 않게).
  it('앞 · 뒤를 둘 다 준 샷 만들기도 버리지 않고 넘긴다 — 화면이 자리를 못 찾았다고 말한다', async () => {
    expect(await updatesOf([
      { type: 'addShot', sceneId: 'dn_sc2', story: '수민이 휴대폰을 집어 든다.', beforeShotId: 'dn_sh3', afterShotId: 'dn_sh3' },
    ])).toEqual([
      { type: 'addShot', sceneId: 'dn_sc2', story: '수민이 휴대폰을 집어 든다.', beforeShotId: 'dn_sh3', afterShotId: 'dn_sh3' },
    ])
  })

  // 왜: 운영 답 "새 샷은 보드 맨 뒤 번호로 붙지만" — 모델이 번호를 지어 말했다. 자리는 앞 · 뒤 칸으로 주고, 새 번호는 앱이 말한다.
  it('모델 안내는 "앞이면 beforeShotId · 뒤면 afterShotId" 와 이야기(story)를 쓰게 하고, 새 샷 번호를 지어 말하지 말라고 한다', async () => {
    await updatesOf([])
    const system = String(mocks.llmChat.mock.calls[0][0])
    expect(system).toContain('"beforeShotId"')
    expect(system).toContain('"afterShotId"')
    expect(system).toContain('"story"')
    expect(system).toContain("Never state the new shot's number")
  })
})
