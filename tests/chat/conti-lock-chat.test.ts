// Storyboard 가 열린 프로젝트의 Writer 콘티 채팅이 아무것도 바꾸지 않고 어디서 고치는지 알리는지, 다른 채팅 · 넘김은 그대로인지 검사한다(오너 2026-12-02 "storyboard 넘어오면 writer에서 수정 못 하게 막아줘")
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: () => ({
      update: () => ({ eq: async () => ({ error: null }) }),
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { current_stage: 'writer' }, error: null }) }) }),
    }),
  }),
  createCatalogClient: vi.fn(),
}))
vi.mock('@/lib/chat-persistence', () => ({ saveChatMessage: vi.fn(), saveChatTrace: vi.fn(), saveChatTracePatch: vi.fn(), loadLatestChatTrace: vi.fn() }))
const nav = vi.hoisted(() => ({ handoffToStage: vi.fn(async (stage: string) => `/studio/${stage}`) }))
vi.mock('@/lib/stage-nav', () => ({ handoffToStage: nav.handoffToStage }))

import { useGlobalChatStore } from '@/stores/global-chat-store'
import { useProjectStore } from '@/stores/project-store'
import { useProducerStore } from '@/stores/producer-store'
import { useLocaleStore } from '@/stores/locale-store'
import { useWriterStore } from '@/stores/writer-store'
import { resetActionGuard } from '@/lib/action-guard'
import { contiChatInput } from '@/lib/writer/conti-lock'
import { translate } from '@/lib/i18n/translate'
import type { ProjectSettings, Shot } from '@/types'

// 이 시험을 위해 지은 콘티 — 씬 하나 · 샷 하나.
const shot = {
  shotId: 'sh_01_01', sceneId: 'sc_01', shotType: 'MS', actionDescription: '여자가 앉는다', characters: [], durationSeconds: 3, generationMethod: 'T2V',
  dialogueLines: [], camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }, lighting: { position: 'front', brightness: 50, colorTemp: 5000 },
} as unknown as Shot
const LOCKED_REPLY = "The rough storyboard was confirmed when the project moved on to Storyboard, so I didn't change anything. Edit dialogue and add shots in Storyboard or Director."
const LOCKED_INPUT = 'The rough storyboard is confirmed. Edit dialogue and add shots in the Storyboard chat.'
let fetchMock: ReturnType<typeof vi.fn>
const userLines = () => useGlobalChatStore.getState().messages.filter((m) => m.role === 'user').map((m) => m.content)
const lastReply = () => useGlobalChatStore.getState().messages.filter((m) => m.role === 'model').at(-1)?.content ?? ''
const chatCalls = (url: string) => fetchMock.mock.calls.filter(([called]) => String(called) === url)

beforeEach(() => {
  resetActionGuard()
  nav.handoffToStage.mockClear()
  useLocaleStore.setState({ locale: 'ko' })
  useGlobalChatStore.getState().reset()
  useProjectStore.getState().resetProject()
  useProjectStore.setState({ projectId: 'proj-1', currentStage: 'conti', reachedStage: 'writer', producerLocked: true, projectLocale: 'ko' })
  useWriterStore.setState({ sceneManifest: { scenes: [{ sceneId: 'sc_01' }], characters: [], locations: [] } as never, shots: [shot] })
  fetchMock = vi.fn(async () => Response.json({ reply: '바꿨어요.' }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  useLocaleStore.setState({ locale: 'en' })
})

describe('잠긴 콘티 채팅', () => {
  // 왜(오너 "writer에서 수정 못 하게"): 채팅으로 돌아가는 구멍을 막는다 — 모델이 "바꿨어요"라고 답할 틈도 없게 보내지 않고, 고칠 곳을 알린다.
  it('Storyboard 가 열린 프로젝트의 콘티 채팅은 말을 모델로 보내지 않고 Storyboard 에서 고치라고 답한다', async () => {
    await useGlobalChatStore.getState().sendMessage('샷 1 대사를 바꿔줘')
    expect(chatCalls('/api/writer/chat')).toEqual([])
    expect(userLines()).toEqual(['샷 1 대사를 바꿔줘'])
    expect(lastReply()).toBe(translate('ko', LOCKED_REPLY))
    expect(translate('ko', LOCKED_REPLY)).not.toBe(LOCKED_REPLY)
  })

  // 왜(산문 잠금의 채팅 칸과 같은 모양): 입력부터 잠가 왜 못 쓰는지와 어디서 하는지를 자리 글로 알린다.
  it('Storyboard 가 열린 프로젝트의 콘티 채팅 입력은 잠기고 Storyboard 채팅에서 하라는 자리 글을 보인다', () => {
    expect(contiChatInput('conti', 'writer')).toEqual({ locked: true, placeholder: LOCKED_INPUT })
    expect(contiChatInput('conti', 'director')).toEqual({ locked: true, placeholder: LOCKED_INPUT })
    expect(translate('ko', LOCKED_INPUT)).not.toBe(LOCKED_INPUT)
    for (const text of [LOCKED_INPUT, translate('ko', LOCKED_INPUT), LOCKED_REPLY, translate('ko', LOCKED_REPLY)]) expect(text).not.toContain('—')
  })

  // 왜: 정상 경로 고정 — 아직 Storyboard 가 열리지 않은 콘티 채팅 · Storyboard 채팅(대사는 계속 여기서 고친다)은 잠기지 않는다.
  it('아직 Storyboard 가 열리지 않은 콘티 채팅과 Storyboard 채팅의 입력은 잠기지 않는다', () => {
    expect(contiChatInput('conti', 'artist')).toEqual({ locked: false, placeholder: null })
    expect(contiChatInput('writer', 'writer')).toEqual({ locked: false, placeholder: null })
    expect(contiChatInput('director', 'director')).toEqual({ locked: false, placeholder: null })
  })

  // 왜: 정상 경로 고정 — Storyboard 가 아직 열리지 않은 콘티 채팅은 지금처럼 모델에게 보낸다.
  it('아직 Storyboard 가 열리지 않은 콘티 채팅은 지금처럼 모델에게 보낸다', async () => {
    useProjectStore.setState({ reachedStage: 'artist' })
    await useGlobalChatStore.getState().sendMessage('샷 1 대사를 바꿔줘')
    expect(chatCalls('/api/writer/chat')).toHaveLength(1)
  })

  // 왜: 정상 경로 고정 — 대사는 Storyboard 채팅에서 계속 고친다(오너 11/27). 같은 프로젝트의 Storyboard 채팅은 잠기지 않는다.
  it('Storyboard 채팅은 Storyboard 가 열린 프로젝트에서도 지금처럼 모델에게 보낸다', async () => {
    useProjectStore.setState({ currentStage: 'writer' })
    await useGlobalChatStore.getState().sendMessage('샷 1 대사를 바꿔줘')
    expect(chatCalls('/api/writer/chat')).toHaveLength(1)
  })

  // 왜: 정상 경로 고정 — 잠긴 콘티 머리의 [Artist로 가기]는 고치기가 아니라 화면 옮기기다.
  it('Storyboard 가 열린 프로젝트의 콘티 [Artist로 가기]는 지금처럼 Artist 로 간다', async () => {
    await useGlobalChatStore.getState().requestNextStep()
    expect(nav.handoffToStage).toHaveBeenCalledWith('artist')
    expect(useGlobalChatStore.getState().pendingNavigatePath).toBe('/studio/artist')
  })
})

describe('Writer 콘티가 잠긴 뒤 잠긴 Producer 채팅의 답', () => {
  const settings: ProjectSettings = { playtime: 30, genre: 'SF 스릴러', subGenre: '사이버펑크', format: 'horizontal_16:9', tone: ['dark'], targetEmotion: [], dialogueLanguage: 'ko' }
  beforeEach(() => {
    useProjectStore.setState({ currentStage: 'producer', producerLocked: true, treatmentDraft: false })
    useProducerStore.getState().reset()
    useProducerStore.setState({ storyText: '스토리', storyReady: true, styleAnchorKey: 'style_a', projectSettings: settings })
    fetchMock.mockImplementation(async () => Response.json({ reply: '장르를 코미디로 바꿨어요.', extractedSettings: { genre: '코미디' } }))
  })

  // 왜: 잠긴 Producer 답은 "장면과 대사는 Writer 에서 고칠 수 있어요"라고 했다 — Storyboard 가 열린 뒤에는 거짓이다.
  it('Writer 콘티가 잠긴 뒤 잠긴 Producer 를 바꿔 달라고 하면 대사는 Storyboard · Director 에서 고칠 수 있다고 답한다', async () => {
    await useGlobalChatStore.getState().sendMessage('장르를 코미디로 바꿔줘')
    expect(lastReply()).toContain('Producer는 Writer로 넘기면서 확정돼서 바꾸지 않았어요.')
    expect(lastReply()).toContain('대사는 Storyboard와 Director에서')
    expect(lastReply()).not.toContain('장면과 대사는 Writer에서')
  })

  // 왜: 정상 경로 고정 — Storyboard 가 열리기 전에는 장면 · 대사를 Writer 에서 고칠 수 있다는 지금 답이 참이다.
  it('아직 Writer 콘티가 잠기지 않았으면 잠긴 Producer 답은 지금처럼 장면과 대사는 Writer 에서 고칠 수 있다고 한다', async () => {
    useProjectStore.setState({ reachedStage: 'artist' })
    await useGlobalChatStore.getState().sendMessage('장르를 코미디로 바꿔줘')
    expect(lastReply()).toContain('장면과 대사는 Writer에서')
  })
})
