// Director 채팅 샷 만들기가 크기 · 대사도 받는지 — 서버가 콘티 샷 더하기와 같은 크기 목록 · 같은 대사 검사(말하는 사람은 그 씬 인물 · 내레이션)로 거르는지 검사한다 (리드 2026-12-02 — Director 채팅 샷 만들기도 대사 · 크기를 받는다)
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

// 이 시험을 위해 지은 캔버스: 씬 노드 dn_scene 의 인물은 지친 여자(tired_woman) 하나.
const SCENE = 'dn_scene'
const fenced = (updates: unknown[]) => `샷을 넣을게요.\n\n\`\`\`json\n${JSON.stringify({ updates })}\n\`\`\``
async function respond(updates: unknown[]): Promise<{ reply?: string; updates?: Array<Record<string, unknown>> }> {
  mocks.llmChat.mockResolvedValue(fenced(updates))
  const res = await POST(new Request('http://test/api/director/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      message: '샷 3 뒤에 샷 하나 추가해 줘', canvasContext: 'Scene_01 > shot-1', projectId: 'p-dir',
      sceneCast: { [SCENE]: ['tired_woman'] }, castNames: { tired_woman: '지친 여자' },
    }),
  }))
  return (await res.json()) as { reply?: string; updates?: Array<Record<string, unknown>> }
}
const validated = async (updates: unknown[]) => (await respond(updates)).updates ?? []

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getUser.mockResolvedValue({ id: 'user-1' })
  mocks.userOwnsProject.mockResolvedValue(true)
  mocks.persistTrace.mockResolvedValue(undefined)
  mocks.resolveChatLocale.mockResolvedValue({ locale: 'ko', switched: null })
})

describe('Director 채팅 샷 만들기는 넣지 못한 대사 줄을 알리고 글이 빈 대사 줄은 거른다', () => {
  // 왜: 그 씬에 나오지 않는 인물의 대사 줄은 빼는데 아무 말이 없어, Lumi 답 "지수의 대사도 같이 넣었어요"가 그대로 남았다 —
  //   Storyboard 채팅처럼 뺀 인물을 답 끝에 한 줄로 알린다(Director 는 그 씬 인물 목록으로 거르므로 "그 씬에 나오지 않는 인물"이라고 말한다).
  it('Director 채팅 샷 만들기에서 그 씬 밖 화자의 대사 줄을 빼면 답 끝에 그 인물의 대사 줄은 넣지 않았다고 알린다', async () => {
    const res = await respond([{
      type: 'addShot', sceneId: SCENE, story: '지수가 인사한다.', tempId: 'H1',
      dialogueLines: [{ characterId: 'jisu', text: '안녕.' }, { characterId: 'tired_woman', text: '응.' }],
    }])
    expect(res.updates?.[0]?.dialogueLines).toEqual([{ characterId: 'tired_woman', text: '응.' }])
    expect(res.reply).toContain('(그 씬에 나오지 않는 인물 `jisu` 의 대사 줄은 넣지 않았어요.)')
  })

  // 왜: 모델이 글이 빈 대사 줄을 내면 새 샷에 빈 대사 줄이 저장됐다 — 새 샷 대사에서만 뺀다(콘티 공용 검사는 그대로). 남는 줄이 없으면 칸을 싣지 않는다.
  it('Director 채팅 샷 만들기의 대사에서 글이 빈 줄은 빼고, 남는 줄이 없으면 대사 칸을 싣지 않는다', async () => {
    const [some, none] = await validated([
      { type: 'addShot', sceneId: SCENE, story: '여자가 말한다.', tempId: 'H1', dialogueLines: [{ characterId: 'tired_woman', text: '' }, { characterId: 'tired_woman', text: '가자.' }, { characterId: null, text: '   ' }] },
      { type: 'addShot', sceneId: SCENE, story: '여자가 웃는다.', tempId: 'H2', dialogueLines: [{ characterId: 'tired_woman', text: ' ' }] },
    ])
    expect(some?.dialogueLines).toEqual([{ characterId: 'tired_woman', text: '가자.' }])
    expect(none && 'dialogueLines' in none).toBe(false)
  })
})

describe('같이 정한 것', () => {
  // 왜(리드 2026-12-02 · w-addshot 분석 ②): Director 샷 만들기에 크기 칸이 없어 "클로즈업으로 샷 추가해 줘"가 MS 가 됐다 — 콘티 샷 더하기와 같은 크기 목록 · 같은 검사로 받는다.
  //   말하지 않았으면 비워 둔다(비운 크기는 앱이 앞뒤 샷을 보고 정한다 — w-addshot). 목록 밖 값은 지어낸 것이라 버린다.
  it('Director 채팅 샷 만들기의 크기는 콘티와 같은 크기 목록 안의 것만 넘기고, 말하지 않았거나 목록 밖이면 비워 둔다', async () => {
    const updates = await validated([
      { type: 'addShot', sceneId: SCENE, story: '여자가 휴대폰을 본다.', shotType: 'CU', tempId: 'H1' },
      { type: 'addShot', sceneId: SCENE, story: '여자가 일어선다.', shotType: 'CLOSE', tempId: 'H2' },
      { type: 'addShot', sceneId: SCENE, story: '여자가 문으로 간다.', tempId: 'H3' },
    ])
    expect(updates.map((update) => update.shotType)).toEqual(['CU', undefined, undefined])
  })

  // 왜(리드 2026-12-02 "Director addShot 도 대사를 함께 받는 쪽이 좋다"): 대사 있는 샷을 더해 달라면 샷만 더하고 "다음에" 넣겠다고 했다(재현 3).
  //   같은 writer-store 저장이고 콘티 · Storyboard 샷 더하기는 대사를 받는다 — 같은 검사로 받되, 말하는 사람은 그 씬 인물(이름으로 적었으면 그 인물)과 내레이션(null)만.
  //   목록 밖 화자의 줄은 줄째 뺀다(남의 입에 대사를 넣지 않는다 — 콘티 검사와 같다).
  it('Director 채팅 샷 만들기의 대사는 그 씬 인물(이름으로 적어도 그 인물로)과 내레이션 줄만 넘기고, 목록 밖 화자의 줄은 뺀다', async () => {
    const [update] = await validated([{
      type: 'addShot', sceneId: SCENE, story: '여자가 혼잣말한다.', tempId: 'H1',
      dialogueLines: [
        { characterId: 'tired_woman', text: '이제 내려야지.', delivery: '나지막이' },
        { characterId: '지친 여자', text: '피곤해.' },
        { characterId: 'ghost', text: '거기 누구야?' },
        { characterId: null, text: '열차가 역에 들어선다.' },
      ],
    }])
    expect(update?.dialogueLines).toEqual([
      { characterId: 'tired_woman', text: '이제 내려야지.', delivery: '나지막이' },
      { characterId: 'tired_woman', text: '피곤해.' },
      { characterId: null, text: '열차가 역에 들어선다.' },
    ])
  })
})
