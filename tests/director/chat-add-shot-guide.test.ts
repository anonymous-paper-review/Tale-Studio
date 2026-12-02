// Director 채팅 AI 안내가 샷 더하기를 막는 말로 읽히지 않는지 — 대사 도구 안내가 "샷은 못 건드린다"로 읽히지 않고, 대사 있는 샷은 그 대사 · 크기를 샷 만들기에 같이 싣게 하는지 검사한다 (오너 2026-12-02 "director와 storyboard에서도 샷 추가 가능하게 해줘. (채팅창에서 막고 있어)")
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  llmChat: vi.fn(),
  persistTrace: vi.fn(),
  userOwnsProject: vi.fn(),
  resolveChatLocale: vi.fn(),
}))
vi.mock('@/lib/supabase/auth', () => ({ getUser: mocks.getUser }))
vi.mock('@/lib/demo/guard-server', () => ({ demoWriteBlock: () => null }))
vi.mock('@/lib/llm', () => ({ llmChat: mocks.llmChat }))
vi.mock('@/lib/chat-trace-server', () => ({ persistChatTraceBestEffort: mocks.persistTrace }))
vi.mock('@/lib/generation-jobs', () => ({ userOwnsProject: mocks.userOwnsProject }))
vi.mock('@/lib/chat-format', async (original) => ({ ...await original<object>(), resolveChatLocale: mocks.resolveChatLocale }))
vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { settings: { dialogueLanguage: 'ko' } }, error: null }) }) }) }) },
}))

import { POST } from '@/app/api/director/chat/route'

/** 앱 도구를 켠 Director 채팅 요청(화면은 프로젝트가 있으면 늘 켠다) — 모델에 보낸 AI 안내를 돌려준다. */
async function directorSystem(message: string): Promise<string> {
  await POST(new Request('http://test/api/director/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message, canvasContext: 'Scene_01 > shot-1', projectId: 'p-dir', chatTools: true, chatWorkflow: true, chatDomain: false, toolMessages: [] }),
  }))
  return mocks.llmChat.mock.calls[0]![0] as string
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getUser.mockResolvedValue({ id: 'user-1' })
  mocks.userOwnsProject.mockResolvedValue(true)
  mocks.persistTrace.mockResolvedValue(undefined)
  mocks.resolveChatLocale.mockResolvedValue({ locale: 'ko', switched: null })
  mocks.llmChat.mockResolvedValue('네.')
})

describe('혼자 정한 것', () => {
  // 왜(오너 2026-12-02 "director … 샷 추가 가능하게 해줘. (채팅창에서 막고 있어)"): 대사 도구 안내의 "the tools … never change … the shots themselves"는
  //   모델이 "이 채팅은 샷을 만들 수 없다"로 읽을 수 있다(재현 4번은 넘었지만 막는 쪽으로 읽히는 말). 샷 더하기는 도구가 아니라 addShot 이라고 적는다.
  it('Director 채팅 AI 안내는 샷 더하기를 도구가 아닌 addShot 으로 하라고 하고, 앱 도구가 샷 자체를 못 건드린다는 말을 싣지 않는다', async () => {
    const system = await directorSystem('샷 3 뒤에 여자가 휴대폰을 보는 샷 하나 추가해 줘')
    expect(system).toContain('<dialogue_tool>')
    expect(system).not.toContain('the shots themselves')
    expect(system).toContain('Adding a shot is not a tool call: use the addShot update (see <add_shot_rule>).')
    // 대사를 영상 바꿀 점 · 샷 글에 싣지 말라는 규칙은 그대로다.
    expect(system).toContain('Never put a dialogue change in updateShot, or in the "change" of generateVideos or generateImage')
  })

  // 왜(재현 3 — "대사가 있는 샷 하나 추가해 줘" · 리드 2026-12-02 "Director addShot 도 대사를 함께 받는 쪽이 좋다" · w-addshot 분석 ②): 대사 칸이 없어 모델이
  //   "그 단계는 다음에 이어서 할게요"라고 지키지 못할 약속을 했고, 크기 칸이 없어 "클로즈업으로"가 MS 가 됐다 — 이제 샷 만들기가 대사 · 크기를 받으니 같이 싣게 한다.
  //   말하는 사람은 그 씬 인물 · 내레이션, 크기는 사람이 말할 때만(안 말하면 비워 둔다). 이미 있는 샷의 대사는 지금처럼 대사 도구로만.
  //   (2026-12-02 이름 바꿈 — 같은 날 c530a48b 의 옛 이름 'Director 채팅 AI 안내는 대사 있는 샷을 더해 달라면 샷만 더하고 새 샷이 생긴 뒤 대사를 부탁하라고 말하게 하며,
  //    나중에 스스로 넣겠다고 약속하지 말라고 한다' — main 에 간 적 없음)
  it('Director 채팅 AI 안내는 대사 있는 샷을 더해 달라면 그 대사를 샷 만들기에 같이 싣게 하고(말하는 사람은 그 씬 인물 · 내레이션), 크기는 사람이 말할 때만 싣게 한다', async () => {
    const system = await directorSystem("샷 10 뒤에 '이제 내려야지'라고 혼잣말하는 대사가 있는 클로즈업 샷 하나 추가해 줘")
    expect(system).not.toContain('addShot carries no dialogue')
    expect(system).toMatch(/"dialogueLines": when the user gives a line for the new shot/)
    expect(system).toMatch(/an id from the cast line of that scene, or null for narration/)
    expect(system).toMatch(/"shotType": only when the user asks for a shot size/)
    expect(system).toMatch(/An existing storyboard shot's dialogue/)
  })
})
