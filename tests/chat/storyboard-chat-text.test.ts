// Storyboard 채팅은 실사 그림을 다시 그리고 샷 더하기와 대사(글 · 말하는 사람 · 줄 더하기 · 빼기 — 대사 도구) 고치기만 하며 기존 이야기 · 샷 글은 고치지 않고 Storyboard 로 넘어오면서 확정됐다고 안내하는지, 콘티 채팅은 지금처럼 글을 고치는지 채팅 서버로 검사한다 (오너 2026-11-27 N3 · Q1 "대사 수정 기능을 채팅창에서도" · 리드 결정 "도구 하나로" · 2026-12-02 "storyboard에서도 샷 추가 가능하게 해줘")
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ chat: vi.fn(), settings: {} as Record<string, unknown> }))
vi.mock('@/lib/supabase/auth', () => ({ getUser: async () => ({ id: 'owner', user_metadata: { locale: 'ko' } }) }))
vi.mock('@/lib/demo/guard-server', () => ({ demoWriteBlock: () => null }))
vi.mock('@/lib/generation-jobs', () => ({ userOwnsProject: async () => true }))
vi.mock('@/lib/llm', () => ({ llmChat: mocks.chat }))
vi.mock('@/lib/chat-format', () => ({
  CHAT_OUTPUT_FORMAT_GUIDE: '',
  CHAT_UPDATES_BATCH_GUIDE: '',
  resolveChatLocale: async () => ({ locale: 'ko', switched: null }),
  responseLanguageDirective: () => '',
}))
vi.mock('@/lib/chat-trace-server', () => ({ persistChatTraceBestEffort: vi.fn() }))
// 표마다 돌려줄 행 — 이 시험을 위해 지은 프로젝트(인물 하나 · 샷 둘, 하나만 실사가 있다).
vi.mock('@/lib/supabase/admin', () => {
  const rows: Record<string, unknown> = {
    characters: [{ character_id: 'mina' }],
    get projects() { return { settings: mocks.settings } },
    locations: [],
    shots: [
      { shot_id: 'sh_01_01', storyboard_image: { url: 'u', status: 'completed', generatedAt: 1 } },
      { shot_id: 'sh_01_02', storyboard_image: null },
    ],
  }
  const chain = (table: string) => {
    const c: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'in', 'is', 'not']) c[m] = () => c
    c.maybeSingle = async () => ({ data: rows[table] ?? null, error: null })
    c.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve)
    return c
  }
  return { supabaseAdmin: { from: (table: string) => chain(table) } }
})

import { POST } from '@/app/api/writer/chat/route'

const TEXT_EDIT = { type: 'updateShot', id: 'sh_01_02', patch: { dialogueLines: [{ characterId: 'mina', text: '잘 가' }] } }
const IMAGE = { type: 'generateImage', id: 'sh_01_02' }
const fenced = (reply: string, updates: unknown[]) => `${reply}\n\n\`\`\`json\n${JSON.stringify({ updates })}\n\`\`\``
const TOOLS = { chatTools: true, chatWorkflow: true, chatDomain: true, toolMessages: [] }

const STORYLESS = '이야기가 없어서 샷을 더하지 않았어요. 이 샷에서 무슨 일이 일어나는지 알려 주세요.'
const UNPLACED = "새 샷을 넣을 자리를 못 찾아서 넣지 않았어요. '샷 3 앞에'처럼 샷 번호로 말해 주세요."
async function ask(body: Record<string, unknown>) {
  const res = await POST(new Request('http://localhost/api/writer/chat', { method: 'POST', body: JSON.stringify({ message: "@샷 2 대사를 '잘 가'로 바꾸고 다시 그려 줘", projectId: 'p1', ...body }) }))
  return { status: res.status, json: (await res.json()) as { updates?: unknown[]; reply?: string; notices?: string[] } }
}
const systemOf = () => (mocks.chat.mock.calls[0] as [string])[0]
const toolsOf = () => ((mocks.chat.mock.calls[0] as unknown[])[5] as { appTools?: { tools: Array<{ name: string; input_schema?: unknown }> } }).appTools?.tools ?? []
const toolNamesOf = () => toolsOf().map((tool) => tool.name)
const workflowActionsOf = () => ((toolsOf().find((tool) => tool.name === 'project_workflow')?.input_schema as { properties: { action: { enum: string[] } } } | undefined)?.properties.action.enum ?? [])

// 기존 샷 · 씬 이야기를 버렸을 때의 안내 — Storyboard 로 넘어오면 Writer 콘티도 보기만 되어(w1202 Writer 잠금) 콘티로 보내지 않고 확정됐다고만 한다.
const STORY_NOTICE = 'Storyboard에서는 기존 샷 · 씬의 이야기를 바꾸지 않아요'
const DIALOGUE_NOT_SAVED = '이번 대사 고침은 저장하지 않았어요. 다시 부탁해 주세요.'

beforeEach(() => {
  mocks.settings = {}
  mocks.chat.mockReset().mockResolvedValue(fenced('샷 2 대사를 바꾸고 다시 그릴게요.', [TEXT_EDIT, IMAGE]))
})

describe('Storyboard 채팅은 실사 고치기만 한다', () => {
  // 왜(오너 N3 "추천대로" — 이야기 · 샷은 콘티 · Q1 "대사 수정 기능을 채팅창에서도" · 리드 "도구 하나로"): 콘티가 이야기 · 샷을 맡는다. Storyboard AI 가 씬 · 샷 고치기 동작을 알고 있으면
  //   Storyboard 에서 이야기 · 샷이 바뀌어 콘티와 두 곳에서 같은 글을 고치게 된다. 대사만은 여기서도 Director 채팅과 같은 대사 도구로 고친다(답의 JSON 으로는 고치지 않는다).
  //   (2026-11-27 이름 바꿈 · 오너 Q1 — 옛 이름 'Storyboard 채팅 AI 안내에는 씬 · 샷 · 대사 고치기 동작이 없고, 글을 고쳐 달라면 Writer 콘티(대사는 대사 탭에서도)로 안내하라고 한다')
  //   2026-12-02 오너 "storyboard에서도 샷 추가 가능하게 해줘. (채팅창에서 막고 있어)" — 샷 더하기(addShot)만 연다. 씬 고치기 · 기존 샷 고치기 · 지우기는 그대로 없다.
  //   같은 날 Writer 잠금(오너 "storyboard 넘어오면 writer에서 수정 못 하게 막아줘. (producer가 잠긴 것처럼)") — Storyboard 로 넘어오면 콘티도 보기만 되어
  //   "Writer 콘티에서 고쳐요"는 틀린 길이다. 기존 이야기 · 샷은 넘어오면서 확정됐다고 안내한다(w-lock 정책 말과 같게).
  //   (2026-12-02 이름 바꿈 — 옛 이름 'Storyboard 채팅 AI 안내에는 씬 · 샷 고치기 동작이 없고 대사는 대사 도구(dialogue 자원)로만 고치라고 하며, 이야기 · 샷을 고쳐 달라면 Writer 콘티로 안내하라고 한다')
  it('Storyboard 채팅 AI 안내에는 샷 더하기 동작만 있고 씬 고치기 · 기존 샷 고치기 · 지우기 동작은 없으며, 대사는 대사 도구(dialogue 자원)로만 고치라고 하고, 기존 이야기 · 샷을 고쳐 달라면 Storyboard 로 넘어오면서 확정됐다고 안내하라고 한다', async () => {
    await ask({ storyboardImages: true })
    const system = systemOf()
    for (const action of ['addScene', 'updateScene', 'updateShot', 'deleteShot', 'deleteScene', 'updateDialogue']) expect(system).not.toContain(`"type":"${action}"`)
    expect(system).toContain('"type":"addShot"')
    expect(system).toContain('<live-action-images>')
    expect(system).toContain('<dialogue-tool>')
    expect(system).toMatch(/read_project with resource "dialogue", then edit_project/)
    expect(system).toMatch(/confirmed when the project moved on to Storyboard/)
    expect(system).not.toMatch(/edited on the Writer screen's rough storyboard/)
    // 샷 이름 규칙(보드 전체 번호)은 그대로 — 그림 부탁도 "샷 8"로 온다.
    expect(system).toContain('Shot numbers count across the whole board')
  })

  // 왜(오너 N3 · Q1 · 리드 "도구 하나로"): 안내를 어기고 모델이 답의 JSON 으로 글 고치기를 내도 Storyboard 에서 글이 바뀌면 안 된다(architecture §3 받을 모양만 받는다) —
  //   대사는 대사 도구로만 고친다. 사람이 사실을 알게 답 끝에 고정 안내를 붙인다(혼자 정한 것 c).
  //   안내는 이야기 · 샷만 아니라고 한다 — 같은 답이 대사 도구로 대사를 고치거나 그림을 다시 그리면 "아무것도 고치지 않았다"는 틀린 말이다(검토 rev-flow 리드 4).
  //   (2026-11-27 이름 바꿈 · 오너 Q1 — 옛 이름 'Storyboard 채팅 답에 글 고치기가 섞여 와도 서버는 그림 요청만 화면에 넘기고, 글은 Storyboard 에서 바꾸지 않는다는 안내를 답 끝에 붙인다')
  //   2026-12-02 오너 "storyboard에서도 샷 추가 가능하게 해줘" — 섞여 온 샷 더하기는 이제 넘긴다(기대 [그림] → [샷 더하기, 그림]). 기존 샷 고치기는 그대로 버린다.
  //   (2026-12-02 이름 바꿈 — 옛 이름 'Storyboard 채팅 답에 글 고치기(JSON)가 섞여 와도 서버는 그림 요청만 화면에 넘기고, 이야기 · 샷은 Storyboard 에서 바꾸지 않는다는 안내를 답 끝에 붙인다')
  it('Storyboard 채팅 답에 글 고치기(JSON)가 섞여 와도 서버는 샷 더하기와 그림 요청만 화면에 넘기고, 기존 이야기 · 샷은 Storyboard 에서 바꾸지 않는다는 안내를 답 끝에 붙인다', async () => {
    const mixed = { type: 'updateShot', id: 'sh_01_02', patch: { actionDescription: '새 이야기', shotType: 'CU', dialogueLines: [{ characterId: 'mina', text: '잘 가' }] } }
    const added = { type: 'addShot', sceneId: 'sc_01', shotType: 'MS', actionDescription: '새 샷' }
    mocks.chat.mockResolvedValue(fenced('샷 2 대사를 바꾸고 다시 그릴게요.', [mixed, added, TEXT_EDIT, IMAGE]))
    const { status, json } = await ask({ storyboardImages: true })
    expect(status).toBe(200)
    expect(json.updates).toEqual([added, IMAGE])
    expect(json.reply).toContain('샷 2 대사를 바꾸고 다시 그릴게요.')
    expect(json.reply).toContain(STORY_NOTICE)
    // 2026-12-02 Writer 잠금 — 기대 바뀜: 콘티로 보내지 않고(옛 기대 'Writer 콘티' 를 담는다) 넘어오면서 확정됐다고 한다.
    expect(json.reply).toContain('확정')
    expect(json.reply).not.toContain('Writer 콘티')
    expect(json.reply).not.toContain('아무것도')
  })

  // 왜(오너 2026-12-02 "storyboard에서도 샷 추가 가능하게 해줘. (채팅창에서 막고 있어)"): 서버가 샷 더하기를 버려 Storyboard 채팅은 샷을 더할 수 없었다 —
  //   이제 콘티 채팅과 같은 검사(validateWriterUpdates)를 거친 샷 더하기는 자리(앞 · 뒤)와 새 샷 대사까지 화면에 넘긴다. 이야기 · 샷 안내는 붙이지 않는다(고친 것을 버리지 않았다).
  //   목록에 없는 인물은 콘티 채팅처럼 빼고 알린다(같은 검사 · 같은 알림).
  it('Storyboard 채팅 답의 JSON 샷 더하기는 자리 · 새 샷 대사와 함께 화면에 넘기고 이야기 · 샷 안내는 붙이지 않으며, 목록에 없는 인물은 빼고 콘티 채팅처럼 알린다', async () => {
    const add = { type: 'addShot', sceneId: 'sc_01', afterShotId: 'sh_01_01', actionDescription: '미나가 창밖을 본다.', characters: ['mina', 'ghost'], dialogueLines: [{ characterId: 'mina', text: '이제 내려야지.' }], tempId: 'H1' }
    mocks.chat.mockResolvedValue(fenced('샷 1 뒤에 창밖을 보는 샷을 넣을게요.', [add]))
    const { json } = await ask({ storyboardImages: true })
    expect(json.updates).toEqual([{ type: 'addShot', sceneId: 'sc_01', afterShotId: 'sh_01_01', actionDescription: '미나가 창밖을 본다.', characters: ['mina'], dialogueLines: [{ characterId: 'mina', text: '이제 내려야지.' }], tempId: 'H1' }])
    expect(json.reply).toContain('샷 1 뒤에 창밖을 보는 샷을 넣을게요.')
    expect(json.reply).not.toContain(STORY_NOTICE)
    expect(json.reply).toContain('ghost')
  })

  // 왜(리드 2026-12-02 — Director 채팅 · 단추와 같은 규칙): Storyboard 로 넘어오면 콘티가 잠겨(Writer 잠금) 이야기를 적을 곳이 없다 — 이야기 없이 더한 샷은 러프를 그릴 수 없는 채로 남는다.
  //   이야기가 빈 샷 더하기는 화면에 넘기지 않고, 무슨 일이 일어나는지 알려 달라고 한다(Director 채팅과 같은 말). 이야기가 있는 샷 더하기는 그대로 넘긴다. 이야기 · 샷 안내는 붙이지 않는다(고친 것이 아니다).
  it('Storyboard 채팅 답의 샷 더하기에 이야기가 비어 있으면 그 샷은 화면에 넘기지 않고 무슨 일이 일어나는지 알려 달라고 하며, 이야기가 있는 샷 더하기는 그대로 넘긴다', async () => {
    const storyless = { type: 'addShot', sceneId: 'sc_01', afterShotId: 'sh_01_01', tempId: 'H1' }
    const blank = { type: 'addShot', sceneId: 'sc_01', afterShotId: 'sh_01_02', actionDescription: '   ', tempId: 'H2' }
    const told = { type: 'addShot', sceneId: 'sc_01', afterShotId: 'sh_01_01', actionDescription: '미나가 창밖을 본다.', tempId: 'H3' }
    mocks.chat.mockResolvedValue(fenced('샷을 넣을게요.', [storyless, blank, told]))
    const { json } = await ask({ storyboardImages: true })
    expect(json.updates).toEqual([{ type: 'addShot', sceneId: 'sc_01', afterShotId: 'sh_01_01', actionDescription: '미나가 창밖을 본다.', tempId: 'H3' }])
    expect(json.reply).toContain('이야기가 없어서 샷을 더하지 않았어요. 이 샷에서 무슨 일이 일어나는지 알려 주세요.')
    expect(json.reply).not.toContain(STORY_NOTICE)
  })

  // 왜(검토 rev-w-chat 낮음 1): 앞 · 뒤를 둘 다 주거나 씬을 빼 검사를 못 넘은 샷 더하기는 말없이 사라지고 모델 답 "넣었어요"만 남았다 —
  //   Director 채팅처럼 넣을 자리를 못 찾아 넣지 않았다고 알린다(같은 말). 이야기 · 샷 안내는 붙이지 않는다(고친 것을 버린 것이 아니다).
  it('Storyboard 채팅 답의 샷 더하기가 자리 검사를 못 넘으면(앞 · 뒤 둘 다 · 씬 없음) 그 샷은 넘기지 않고, 넣을 자리를 못 찾아 넣지 않았다고 알린다', async () => {
    const both = { type: 'addShot', sceneId: 'sc_01', beforeShotId: 'sh_01_02', afterShotId: 'sh_01_01', actionDescription: '미나가 앉는다.' }
    const noScene = { type: 'addShot', actionDescription: '미나가 일어선다.' }
    mocks.chat.mockResolvedValue(fenced('샷을 넣었어요.', [both, noScene]))
    const { json } = await ask({ storyboardImages: true })
    expect(json.updates).toEqual([])
    expect(json.reply).toContain("새 샷을 넣을 자리를 못 찾아서 넣지 않았어요. '샷 3 앞에'처럼 샷 번호로 말해 주세요.")
    expect(json.reply).not.toContain(STORY_NOTICE)
  })

  // 왜(검토 rev-w-chat 낮음 3): 모델이 글이 빈 대사 줄을 내면 새 샷에 빈 대사 줄이 저장됐다 — 새 샷 대사에서만 뺀다(콘티 공용 검사는 그대로).
  //   남는 줄이 없으면 대사 칸을 싣지 않는다.
  it('Storyboard 채팅 답의 샷 더하기에서 글이 빈 대사 줄은 빼고, 남는 줄이 없으면 대사 칸을 싣지 않는다', async () => {
    const some = { type: 'addShot', sceneId: 'sc_01', afterShotId: 'sh_01_01', actionDescription: '미나가 말한다.', dialogueLines: [{ characterId: 'mina', text: '' }, { characterId: 'mina', text: '가자.' }, { characterId: null, text: '  ' }], tempId: 'H1' }
    const none = { type: 'addShot', sceneId: 'sc_01', afterShotId: 'sh_01_02', actionDescription: '미나가 웃는다.', dialogueLines: [{ characterId: 'mina', text: ' ' }], tempId: 'H2' }
    mocks.chat.mockResolvedValue(fenced('샷을 넣을게요.', [some, none]))
    const { json } = await ask({ storyboardImages: true })
    expect(json.updates).toEqual([
      { type: 'addShot', sceneId: 'sc_01', afterShotId: 'sh_01_01', actionDescription: '미나가 말한다.', dialogueLines: [{ characterId: 'mina', text: '가자.' }], tempId: 'H1' },
      { type: 'addShot', sceneId: 'sc_01', afterShotId: 'sh_01_02', actionDescription: '미나가 웃는다.', tempId: 'H2' },
    ])
  })

  // 왜(검토 rev-w-chat 낮음 7): 이야기 없는 샷(H1)과 그 뒤에 이어 붙인 샷(afterShotId 'H1')을 같이 내면 H1 만 빼고 H2 를 넘겨, 화면이 'H1' 자리를 못 찾았다 —
  //   답 전체가 내부 이름 'H1' 이 보이는 실행 결과로 바뀌고 "이야기가 없어서…" 안내도 사라졌다. 뺀 샷의 임시 이름에 이어 붙인 샷도 같은 까닭으로 빼고 그 안내로 알린다.
  //   자리를 못 찾아 뺀 샷에 이어 붙인 샷도 같다. 안내 줄은 답과 따로도 돌려준다(화면이 답을 실행 결과로 바꿔도 남기게).
  it('Storyboard 채팅 답에서 이야기가 없거나 자리를 못 찾아 뺀 샷에 이어 붙인 샷도 같은 까닭으로 빼고 그 안내로 알리며, 사람에게 임시 이름을 보이지 않는다', async () => {
    const h1 = { type: 'addShot', sceneId: 'sc_01', afterShotId: 'sh_01_01', tempId: 'H1' }
    const h2 = { type: 'addShot', sceneId: 'sc_01', afterShotId: 'H1', actionDescription: '미나가 웃는다.', tempId: 'H2' }
    mocks.chat.mockResolvedValue(fenced('샷 둘을 넣었어요.', [h1, h2]))
    const first = (await ask({ storyboardImages: true })).json
    expect(first.updates).toEqual([])
    expect(first.reply).toContain(STORYLESS)
    expect(first.reply).not.toMatch(/H1|H2/)
    expect(first.notices).toEqual([STORYLESS])
    const u1 = { type: 'addShot', sceneId: 'sc_01', beforeShotId: 'sh_01_02', afterShotId: 'sh_01_01', actionDescription: '미나가 앉는다.', tempId: 'U1' }
    const u2 = { type: 'addShot', sceneId: 'sc_01', beforeShotId: 'U1', actionDescription: '미나가 선다.', tempId: 'U2' }
    mocks.chat.mockResolvedValue(fenced('샷 둘을 넣었어요.', [u1, u2]))
    const second = (await ask({ storyboardImages: true })).json
    expect(second.updates).toEqual([])
    expect(second.reply).toContain(UNPLACED)
    expect(second.reply).not.toMatch(/U1|U2/)
  })

  // 왜(검토 rev-w-chat 낮음 8): 이야기 없는 샷이 하나뿐인 답도 안내가 붙어야 한다 — 앞 시험들은 둘 이상을 내서, 조건을 "1개 넘게"로 잘못 바꿔도 못 잡았다.
  it('Storyboard 채팅 답에 이야기 없는 샷 더하기가 하나뿐이어도 그 샷은 넘기지 않고 무슨 일이 일어나는지 알려 달라고 한다', async () => {
    mocks.chat.mockResolvedValue(fenced('샷을 넣었어요.', [{ type: 'addShot', sceneId: 'sc_01', afterShotId: 'sh_01_01' }]))
    const { json } = await ask({ storyboardImages: true })
    expect(json.updates).toEqual([])
    expect(json.reply).toContain(STORYLESS)
  })

  // 왜(리드 2026-12-02): 모델이 이야기 없이 샷을 더하려 하면 위처럼 버려진다 — 처음부터 무슨 일이 일어나는지 모르는 샷은 더하지 말고 먼저 물어보게 한다.
  it('Storyboard 채팅 AI 안내는 무슨 일이 일어나는지 모르는 샷은 더하지 말고 먼저 물어보라고 한다', async () => {
    await ask({ storyboardImages: true })
    expect(systemOf()).toMatch(/Never add a shot without an actionDescription\. If the user did not say what happens in the new shot, ask what happens in it instead of adding it\./)
  })

  // 왜(혼자 정한 것 — Storyboard 채팅은 씬을 더하지 않는다): 같은 답에서 새 씬을 만들고 그 씬에 샷을 넣으려 하면, 씬은 버리는데 샷만 들어가 씬 없는 샷이 생긴다 —
  //   그 샷도 버리고 이야기 · 샷 안내를 붙인다.
  it('Storyboard 채팅 답이 새 씬과 그 씬에 넣을 샷을 함께 내면 둘 다 화면에 넘기지 않고 이야기 · 샷 안내를 붙인다', async () => {
    const newScene = { type: 'addScene', location: '승강장', timeOfDay: 'night', mood: 'quiet', narrativeSummary: '내린다', charactersPresent: ['mina'], tempId: 'S1' }
    const intoNewScene = { type: 'addShot', sceneId: 'S1', actionDescription: '미나가 내린다.', tempId: 'H1' }
    mocks.chat.mockResolvedValue(fenced('새 씬을 만들고 샷을 넣을게요.', [newScene, intoNewScene, IMAGE]))
    const { json } = await ask({ storyboardImages: true })
    expect(json.updates).toEqual([IMAGE])
    expect(json.reply).toContain(STORY_NOTICE)
  })

  // 왜(혼자 정한 것 — 자리 규칙은 콘티 채팅 그대로 · 번호는 앱이 센다): 모델이 자리를 몰래 정하거나 번호를 세면 번호가 밀린 뒤 틀린다(Director 채팅 샷 만들기와 같은 규칙).
  //   새 샷의 실사는 러프가 먼저라 같은 답에서 맡기지 않는다. 새 샷은 대사를 addShot 에 같이 실을 수 있고, 기존 샷 대사는 대사 도구로만 고친다.
  it('Storyboard 채팅 AI 안내는 샷을 말한 자리에 더하는 규칙(앞 · 뒤 하나 · 같은 씬 · 못 찾으면 되묻기)을 주고, 새 샷 번호는 앱이 알린다며 모델이 말하지 말라고 하며, 새 샷 실사는 같은 답에서 맡기지 말라고 한다', async () => {
    await ask({ storyboardImages: true })
    const system = systemOf()
    expect(system).toContain('<add-shot>')
    expect(system).toMatch(/"beforeShotId"/)
    expect(system).toMatch(/"afterShotId"/)
    expect(system).toMatch(/Give only one of the two/)
    expect(system).toMatch(/same scene as the new shot/)
    expect(system).toMatch(/emit clarify alone; never add the shot somewhere else/)
    expect(system).toMatch(/Never state the new shot's number/)
    expect(system).toMatch(/Do not emit generateImage for the new shot/)
    expect(system).toMatch(/An existing shot's dialogue .*is changed only with the app tools/)
  })

  // 왜(정상 경로 고정): 어느 샷을 다시 그릴지 모를 때 되묻는 것은 글 고치기가 아니다 — 질문은 그대로 넘기고 안내는 붙이지 않는다.
  it('Storyboard 채팅이 어느 샷인지 되물으면 그 질문은 그대로 화면에 넘긴다', async () => {
    const clarify = { type: 'clarify', question: '어느 샷을 다시 그릴까요?', candidates: ['샷 1', '샷 2'] }
    mocks.chat.mockResolvedValue(fenced('어느 샷인지 알려 주세요.', [clarify]))
    const { json } = await ask({ storyboardImages: true })
    expect(json.updates).toEqual([clarify])
    expect(json.reply).not.toContain(STORY_NOTICE)
  })

  // 왜(오너 N3 · Q1 · 리드 "도구 하나로"): 고치기 도구가 씬 · 샷까지 고칠 수 있으면 Storyboard 에서 이야기 · 샷이 바뀐다 — 고치기 도구는 대사 자원만 고친다(Director 채팅과 같다).
  //   묻는 말에 답하는 도구 · 화면 열기는 그대로 둔다.
  //   (2026-11-27 이름 바꿈 · 오너 Q1 — 옛 이름 'Storyboard 채팅에는 고치기 도구(edit_project)를 주지 않고 AI 안내에도 싣지 않는다 — 묻는 말에 답하는 도구 · 화면 열기는 그대로')
  it('Storyboard 채팅에는 고치기 도구(edit_project)를 대사 자원(dialogue)만 고치게 준다 — 묻는 말에 답하는 도구 · 화면 열기는 그대로', async () => {
    await ask({ storyboardImages: true, ...TOOLS })
    const names = toolNamesOf()
    expect(names).toContain('read_project')
    expect(names).toContain('project_workflow')
    expect(names).toContain('edit_project')
    const editResources = (toolsOf().find((tool) => tool.name === 'edit_project')?.input_schema as { properties: { resource: { enum: string[] } } }).properties.resource.enum
    expect(editResources).toEqual(['dialogue'])
  })

  // 왜(검토 rev-flow 리드 7 · 오너 N3 "실사 고치기만"): 씬 · 샷을 다시 나누는 Writer 실행 다시 돌리기는 콘티의 일이다.
  it('Storyboard 채팅 요청의 화면 도구에는 Writer 실행 다시 돌리기(resume)가 없고, 콘티 채팅 요청에는 지금처럼 있다', async () => {
    await ask({ storyboardImages: true, ...TOOLS })
    expect(workflowActionsOf()).not.toContain('resume')
    mocks.chat.mockClear()
    await ask({ ...TOOLS })
    expect(workflowActionsOf()).toContain('resume')
  })

  // 왜(검토 rev-flow 리드 6): 글 부탁에 "Writer 콘티에서 고쳐요"라고 안내한다 — 사람이 가자고 하면 채팅이 그 화면을 연다는 것을 AI 가 알아야 한다.
  it('Storyboard 채팅 AI 안내는 사람이 부탁하면 Writer 콘티 화면을 열 수 있다고 한다', async () => {
    await ask({ storyboardImages: true })
    expect(systemOf()).toMatch(/targetStage "?conti"?/)
  })

  // 왜(검토 rev-flow 리드 2 · architecture §3 모델 출력 무검증 실행 금지 · 오너 Q1): 모델이 대사 말고 다른 자원을 고치는 호출을 내면 서버가 거절 목록에 담는다 — 화면은 그 호출을 실행하지 않는다.
  //   대사 자원 고치기 호출은 넘긴다(대사 도구로 고친다).
  //   (2026-11-27 이름 바꿈 · 오너 Q1 — 옛 이름 'Storyboard 채팅 모델이 주지 않은 고치기 도구를 부르면 서버는 그 호출을 거절 목록에 담아 넘긴다')
  it('Storyboard 채팅 모델이 대사 말고 다른 자원(샷 · 씬)을 고치는 도구 호출을 내면 서버는 그 호출을 거절 목록에 담아 넘기고, 대사 고치기 호출은 넘긴다', async () => {
    mocks.chat.mockImplementation(async (...args: unknown[]) => {
      const opts = args[5] as { appTools?: { turn?: unknown } }
      if (opts.appTools) opts.appTools.turn = { stopReason: 'tool_use', content: [
        { type: 'tool_use', id: 'edit-1', name: 'edit_project', input: { resource: 'dialogue', id: 'sh_01_02', revision: 'r', patch: {} } },
        { type: 'tool_use', id: 'edit-2', name: 'edit_project', input: { resource: 'shots', id: 'sh_01_02', revision: 'r', patch: { actionDescription: 'x' } } },
        { type: 'tool_use', id: 'read-1', name: 'read_project', input: { resource: 'shots' } },
      ] }
      return ''
    })
    const res = await POST(new Request('http://localhost/api/writer/chat', { method: 'POST', body: JSON.stringify({ message: "@샷 2 대사를 '잘 가'로 바꿔 줘", projectId: 'p1', storyboardImages: true, ...TOOLS }) }))
    const json = (await res.json()) as { toolTurn?: unknown; rejectedToolCalls?: string[] }
    expect(json.toolTurn).toBeDefined()
    expect(json.rejectedToolCalls).toEqual(['edit-2'])
  })
})

describe('콘티 채팅은 그대로 글을 고친다', () => {
  // 왜(정상 경로 고정 — 오너 N3 "콘티 채팅은 지금 그대로"): 글 고치기는 콘티로 옮겨 간 것이지 없어진 것이 아니다.
  it('콘티 채팅은 지금처럼 씬 · 샷 · 대사 고치기 동작과 고치기 도구를 받고, 글 고치기 답을 화면에 넘긴다', async () => {
    mocks.chat.mockResolvedValue(fenced('샷 2 대사를 바꿨어요.', [TEXT_EDIT]))
    const { json } = await ask({ ...TOOLS })
    expect(systemOf()).toContain('"type":"updateShot"')
    expect(systemOf()).not.toContain('<live-action-images>')
    expect(toolNamesOf()).toContain('edit_project')
    expect(json.updates).toEqual([TEXT_EDIT])
    expect(json.reply).not.toContain(STORY_NOTICE)
  })
})

describe('Storyboard 채팅은 대사를 고친다', () => {
  // 왜(재검토 71db3c21 낮음 · 리드 "같은 차례에 대사 도구 저장이 이미 있었으면 붙이지 않는다"): 모델이 대사 도구로 고친 뒤 끝 답 JSON 에 같은 고침을 되풀이하면
  //   한 답에 "저장 확인"과 "이번 대사 고침은 저장하지 않았어요"가 같이 떠 서로 어긋났다 — 다시 부탁하면 같은 대사를 또 고친다. 그 샷의 결과는 화면의 실행 결과가 알린다.
  //   도구로 고치지 않은 다른 샷의 대사 고침이 버려졌으면 지금처럼 알린다(혼자 정한 것 — 샷마다 가른다).
  it('Storyboard 채팅 모델이 이번 차례에 대사 도구로 고친 샷의 대사 고침을 답의 JSON 에 되풀이하면 저장하지 않았다는 안내를 붙이지 않고, 도구로 고치지 않은 샷이면 지금처럼 붙인다', async () => {
    // 샷 1 은 대사 도구가 아니라 거절된 샷 고치기 호출만 있었다 — 대사는 고친 적이 없다.
    const toolMessages = [
      { role: 'assistant', content: [
        { type: 'tool_use', id: 'edit-1', name: 'edit_project', input: { resource: 'dialogue', id: 'sh_01_02', revision: 'r1', patch: { dialogueLines: [{ characterId: 'mina', text: '잘 가' }] } } },
        { type: 'tool_use', id: 'edit-2', name: 'edit_project', input: { resource: 'shots', id: 'sh_01_01', revision: 'r1', patch: { dialogueLines: [{ characterId: 'mina', text: '안녕' }] } } },
      ] },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'edit-1', content: JSON.stringify({ status: 'ok' }) },
        { type: 'tool_result', tool_use_id: 'edit-2', content: JSON.stringify({ status: 'unsupported' }), is_error: true },
      ] },
    ]
    mocks.chat.mockResolvedValue(fenced('샷 2 대사를 바꿨어요.', [TEXT_EDIT]))
    const repeated = (await ask({ storyboardImages: true, ...TOOLS, toolMessages })).json
    expect(repeated.updates).toEqual([])
    expect(repeated.reply).toContain('샷 2 대사를 바꿨어요.')
    expect(repeated.reply).not.toContain(DIALOGUE_NOT_SAVED)
    const other = { type: 'updateShot', id: 'sh_01_01', patch: { dialogueLines: [{ characterId: 'mina', text: '안녕' }] } }
    mocks.chat.mockResolvedValue(fenced('샷 1 · 2 대사를 바꿨어요.', [TEXT_EDIT, other]))
    const elsewhere = (await ask({ storyboardImages: true, ...TOOLS, toolMessages })).json
    expect(elsewhere.reply).toContain(DIALOGUE_NOT_SAVED)
  })

  // 왜(검토 rev-flow-2-4 낮음 4): 모델이 대사 고침을 대사 도구 대신 답의 JSON 으로 내면 서버가 버린다 — "이야기 · 샷은 바꾸지 않아요"만으로는
  //   모델 답이 "대사를 바꿨어요"라고 해도 대사가 저장되지 않은 줄 모른다. 버린 고침에 대사가 있으면 그 말을 하고, 이야기 · 샷이 섞였으면 둘 다 말한다.
  it('Storyboard 채팅 답의 JSON 에 대사 고침이 섞여 와 버려지면 대사는 저장하지 않았다고 답 끝에 알리고, 이야기 · 샷 고침도 섞였으면 그 안내도 함께 붙인다', async () => {
    mocks.chat.mockResolvedValue(fenced('샷 2 대사를 바꿨어요.', [TEXT_EDIT]))
    const only = (await ask({ storyboardImages: true })).json
    expect(only.updates).toEqual([])
    expect(only.reply).toContain(DIALOGUE_NOT_SAVED)
    expect(only.reply).not.toContain(STORY_NOTICE)
    const mixed = { type: 'updateShot', id: 'sh_01_02', patch: { actionDescription: '새 이야기', dialogueLines: [{ characterId: 'mina', text: '잘 가' }] } }
    mocks.chat.mockResolvedValue(fenced('샷 2 이야기와 대사를 바꿨어요.', [mixed]))
    const both = (await ask({ storyboardImages: true })).json
    expect(both.reply).toContain(DIALOGUE_NOT_SAVED)
    expect(both.reply).toContain(STORY_NOTICE)
  })

  // 왜(#dialogue-language-chat): 콘티 채팅처럼 프로젝트 대사 언어로 대사를 쓴다 — 사람이 그 메시지에서 다른 말을 요구할 때만 그 말로.
  it('Storyboard 채팅 AI 안내도 프로젝트 대사 언어로 대사를 쓰라고 한다', async () => {
    mocks.settings = { dialogueLanguage: 'ko' }
    await ask({ storyboardImages: true })
    expect(systemOf()).toContain('[대사 언어]')
  })
})
