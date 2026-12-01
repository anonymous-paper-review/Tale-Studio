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

describe('Director 채팅 서버의 새 샷 인물(결정 12)', () => {
  async function addShotWith(characters: unknown, sceneCast: Record<string, string[]> | undefined, castNames?: Record<string, string>): Promise<Record<string, unknown>> {
    mocks.llmChat.mockResolvedValue(`Okay.\n\n\`\`\`json\n${JSON.stringify({ updates: [{ type: 'addShot', sceneId: 'dn_sc2', story: '수민이 휴대폰을 집어 든다.', beforeShotId: 'dn_sh3', characters }] })}\n\`\`\``)
    const response = await POST(new Request('http://test/api/director/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '샷3 앞에 수민이 핸드폰을 집어드는 샷 만들어줘', canvasContext: '## Director Canvas', ...(sceneCast ? { sceneCast } : {}), ...(castNames ? { castNames } : {}) }),
    }))
    return ((await response.json()) as { updates: Array<Record<string, unknown>> }).updates[0]
  }
  const CAST = { dn_sc2: ['park_su_min', 'dispatcher'] }

  // 왜: 오너 결정 12 — Lumi 가 지은 이름이 그대로 저장되면 그림의 인물 시트가 끊긴다. 그 씬 인물 목록 밖 이름은 서버가 거른다.
  it('새 샷 인물 중 그 씬 인물 목록 밖 이름은 서버가 거른다', async () => {
    expect((await addShotWith(['park_su_min', 'ghost_girl'], CAST)).characters).toEqual(['park_su_min'])
  })

  // 왜: 이름이 모두 틀렸으면 고른 것이 없는 것과 같다 — 칸을 빼서 보드 [+ 샷 추가]처럼 씬 인물을 물려받게 한다. 빈 목록은 "사람 없는 샷"이라는 뜻이라 그대로 넘긴다(혼자 정한 것 12c, #w-b).
  it('Lumi 가 준 인물이 모두 목록 밖이면 인물 칸을 빼고, 빈 목록을 주면 사람 없는 샷으로 그대로 넘긴다', async () => {
    expect(await addShotWith(['ghost_girl'], CAST)).not.toHaveProperty('characters')
    expect((await addShotWith([], CAST)).characters).toEqual([])
  })

  // 왜: 운영 사례에서 전화 목소리(상담원)까지 새 샷 러프에 그려졌다 — 화면에 보이는 사람만 고르게 알린다(혼자 정한 것 12b).
  it('모델 안내는 새 샷의 인물로 그 씬 인물 목록에서 화면에 보이는 사람만 고르고, 목소리만 들리는 사람과 물건은 빼라고 한다', async () => {
    await addShotWith(['park_su_min'], CAST)
    const system = String(mocks.llmChat.mock.calls[0][0])
    expect(system).toContain('"characters"')
    expect(system).toContain('seen on screen')
    expect(system).toContain('voices heard off-screen')
  })

  // 왜: 검토 rev-director-r2 2-2 — 맥락 줄은 "id (이름)"이라 모델이 이름("박수민")을 쓰면 모두 목록 밖이 되어 Lumi 가 고른 사람이 버려졌다.
  //   같은 이름이 둘이면 누구인지 알 수 없어 맞추지 않는다(혼자 정한 것 12d).
  it('Lumi 가 새 샷 인물을 id 대신 보이는 이름("박수민")으로 주면 그 씬 목록에서 이름이 같은 사람으로 맞추고, 그 씬에 같은 이름이 둘이면 맞추지 않는다', async () => {
    const NAMES = { park_su_min: '박수민', dispatcher: '911 상담원' }
    expect((await addShotWith(['박수민'], CAST, NAMES)).characters).toEqual(['park_su_min'])
    expect((await addShotWith([' 박수민 ', 'dispatcher', '911 상담원'], CAST, NAMES)).characters).toEqual(['park_su_min', 'dispatcher'])
    const twins = { dn_sc2: ['park_su_min', 'park_su_min_2'] }
    expect(await addShotWith(['박수민'], twins, { park_su_min: '박수민', park_su_min_2: '박수민' })).not.toHaveProperty('characters')
  })

  // 왜: 검토 rev-director-r2 2-2 — 안내 예시의 샷 만들기에 인물 칸이 없어 모델이 칸을 빠뜨리기 쉬웠다(혼자 정한 것 12e).
  it('채팅 안내의 샷 만들기 예시에도 인물 칸(characters)이 있다', async () => {
    await addShotWith(['park_su_min'], CAST)
    const system = String(mocks.llmChat.mock.calls[0][0])
    const example = system.split('\n').find((line) => line.includes('"type":"addShot","sceneId":"dn_xxx"'))
    expect(example).toBeDefined()
    expect(example).toContain('"characters":[')
  })
})
