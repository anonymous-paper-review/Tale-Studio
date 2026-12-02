// Storyboard 채팅으로 샷을 더해 달라고 하면 말한 자리(앞 · 뒤)에 콘티 채팅과 같은 저장 · 같은 자리 검사로 샷이 들어가고, 답 끝에 Director 채팅과 같은 번호 줄이 붙는지 검사한다 (오너 2026-12-02 "director와 storyboard에서도 샷 추가 가능하게 해줘. (채팅창에서 막고 있어)")
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Scene, Shot } from '@/types'

const db = vi.hoisted(() => ({
  inserts: [] as Array<Record<string, unknown>>,
  orderUpdates: [] as Array<{ shotId: string; sortOrder: unknown }>,
}))
vi.mock('@/lib/chat-persistence', () => ({ saveChatMessage: vi.fn(), saveChatTrace: vi.fn(), saveChatTracePatch: vi.fn(), loadLatestChatTrace: vi.fn() }))
vi.mock('@/lib/shots-cache', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/shots-cache')>(), invalidateShots: vi.fn(async () => undefined) }))
// 실사 그림 요청은 맡기기만 적는다(그림 생성 없음).
vi.mock('@/lib/storyboard/chat-images', () => ({ runStoryboardImageUpdates: vi.fn(async () => undefined) }))
// 샷 표에 쓴 것만 적어 두는 가짜 DB — 더하기(insert)와 자리 밀기(sort_order update)를 본다(Director 채팅 샷 만들기 시험과 같은 흉내).
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: (table: string) => {
      let patch: Record<string, unknown> | null = null
      const filters: Record<string, unknown> = {}
      const query = {
        eq: (key: string, value: unknown) => { filters[key] = value; return query },
        in: (key: string, value: unknown) => { filters[key] = value; return query },
        select: () => query,
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve: (value: { data: unknown[]; error: null }) => unknown, reject?: (reason: unknown) => unknown) => {
          if (table === 'shots' && patch && 'sort_order' in patch) db.orderUpdates.push({ shotId: String(filters.shot_id), sortOrder: patch.sort_order })
          return Promise.resolve({ data: [], error: null }).then(resolve, reject)
        },
      }
      return {
        insert: async (row: Record<string, unknown>) => {
          if (table === 'shots') db.inserts.push(row)
          return { error: null }
        },
        update: (next: Record<string, unknown>) => { patch = next; return query },
        delete: () => query,
        select: () => query,
      }
    },
  }),
}))

import { useGlobalChatStore as chat } from '@/stores/global-chat-store'
import { useProjectStore as project } from '@/stores/project-store'
import { useWriterStore as writer } from '@/stores/writer-store'
import { useLocaleStore } from '@/stores/locale-store'

const P = 'p-storyboard-add'
const scene = (sceneId: string, sortOrder: number): Scene => ({
  sceneId, sortOrder, location: 'subway', timeOfDay: 'night', mood: 'tired', narrativeSummary: sceneId, originalTextQuote: '',
  charactersPresent: ['park_su_min'], estimatedDurationSeconds: 15,
})
const shot = (shotId: string, sceneId: string, sortOrder: number): Shot => ({
  shotId, sceneId, sortOrder, shotType: 'MS', actionDescription: shotId, characters: ['park_su_min'], durationSeconds: 5, generationMethod: 'T2V', dialogueLines: [],
  camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }, lighting: { position: 'front', brightness: 50, colorTemp: 5000 },
})
// 이 시험을 위해 지은 보드: 씬 1 = 샷 1 · 2 · 3, 씬 2 = 샷 4.
const manifest = { scenes: [scene('sc_01', 0), scene('sc_02', 1)], characters: [{ characterId: 'park_su_min', name: '박수민' }], locations: [] }
const SHOTS = () => [shot('sh_01_01', 'sc_01', 0), shot('sh_01_02', 'sc_01', 1), shot('sh_01_03', 'sc_01', 2), shot('sh_02_04', 'sc_02', 3)]
const ADD_AFTER_SHOT_3 = { type: 'addShot', sceneId: 'sc_01', afterShotId: 'sh_01_03', actionDescription: '수민이 휴대폰 화면을 내려다본다.', characters: ['park_su_min'], tempId: 'H1' }
const NUMBER_LINE = '새 샷을 씬 1 · 샷 4 자리에 넣었어요. 뒤 샷 번호는 하나씩 밀렸어요.'

let modelReply = ''
let modelUpdates: unknown[] = []
/** 서버가 답 끝에 붙여 따로도 돌려주는 안내 줄. */
let modelNotices: string[] = []
/** stage: writer = Storyboard 화면 채팅, conti = Writer 콘티 채팅(Storyboard 가 열리기 전). */
async function ask(stage: 'writer' | 'conti', text: string, reply: string, updates: unknown[]) {
  project.setState({ currentStage: stage, reachedStage: stage === 'conti' ? 'conti' : 'writer' })
  modelReply = reply
  modelUpdates = updates
  await chat.getState().sendMessage(text)
  // 저장 뒤에 거는 일(빈 칸 채우기 요청)이 끝날 때까지 한 번 돌린다.
  await new Promise((resolve) => setTimeout(resolve, 0))
}
const boardOrder = () => writer.getState().shots.map((s) => `${s.sceneId}/${s.shotId}`)
const lastReply = () => chat.getState().messages.filter((m) => m.role === 'model').at(-1)?.content ?? ''

beforeEach(() => {
  vi.clearAllMocks()
  db.inserts.length = 0
  db.orderUpdates.length = 0
  modelNotices = []
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = String(input)
    if (url === '/api/writer/chat') return Response.json({ reply: modelReply, updates: modelUpdates, notices: modelNotices })
    return Response.json({ ok: true })
  }))
  chat.getState().reset()
  project.getState().resetProject()
  project.setState({ projectId: P, currentStage: 'writer', reachedStage: 'writer', projectLocale: 'ko', projectLocaleLocked: true })
  useLocaleStore.setState({ locale: 'ko' })
  writer.setState({ sceneManifest: manifest as never, shots: SHOTS(), error: null })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('같이 정한 것', () => {
  // 왜(오너 2026-12-02 "storyboard에서도 샷 추가 가능하게 해줘. (채팅창에서 막고 있어)"): Storyboard 채팅은 샷 더하기를 Writer 콘티로 돌려보냈다 —
  //   이제 콘티 채팅 · Director 채팅과 같은 저장(writer-store addShot)으로 말한 자리에 더하고, 뒤 샷 번호가 밀렸다는 것을 Director 채팅과 같은 줄로 알린다.
  it('Storyboard 채팅이 "샷 3 뒤에" 샷을 더하면 새 샷이 씬 1 샷 3 바로 뒤에 저장되고, 답 끝에 새 번호와 뒤 샷 번호가 밀렸다는 줄이 붙는다', async () => {
    await ask('writer', '샷 3 뒤에 수민이 휴대폰을 보는 샷 하나 추가해 줘', '샷 3 뒤에 휴대폰을 보는 샷을 넣을게요.', [ADD_AFTER_SHOT_3])
    expect(boardOrder()).toEqual(['sc_01/sh_01_01', 'sc_01/sh_01_02', 'sc_01/sh_01_03', 'sc_01/sh_01_04', 'sc_02/sh_02_04'])
    expect(db.inserts).toEqual([expect.objectContaining({ project_id: P, scene_id: 'sc_01', shot_id: 'sh_01_04', sort_order: 3, action_description: '수민이 휴대폰 화면을 내려다본다.' })])
    expect(db.orderUpdates).toEqual([{ shotId: 'sh_02_04', sortOrder: 4 }])
    expect(lastReply()).toContain('샷 3 뒤에 휴대폰을 보는 샷을 넣을게요.')
    expect(lastReply()).toContain(NUMBER_LINE)
  })
})

describe('혼자 정한 것', () => {
  // 왜(혼자 정한 것 — 자리 규칙은 콘티 채팅 그대로): 댄 샷이 새 샷과 다른 씬에 있으면 어디에 넣을지 모른다 — 맨 뒤 등 아무 데나 붙이지 않고 못 더했다고 보인다.
  it('Storyboard 채팅이 댄 샷이 새 샷과 다른 씬에 있으면 샷을 더하지 않고, 답에 번호 줄 대신 못 더했다는 실행 결과를 보인다', async () => {
    await ask('writer', '샷 4 뒤에 수민이 휴대폰을 보는 샷 하나 추가해 줘', '샷 4 뒤에 휴대폰을 보는 샷을 넣었어요.', [{ ...ADD_AFTER_SHOT_3, afterShotId: 'sh_02_04' }])
    expect(db.inserts).toEqual([])
    expect(boardOrder()).toEqual(SHOTS().map((s) => `${s.sceneId}/${s.shotId}`))
    expect(lastReply()).not.toContain('자리에 넣었어요')
    expect(lastReply()).toContain('새 샷')
    expect(lastReply()).not.toContain('넣었어요.')
  })

  // 왜(검토 rev-w-chat 낮음 7 덧붙임): 실행 결과(못 한 것)가 답 전체를 바꾸면 서버가 붙인 안내(이야기 없음 · 확정 · 등장인물 아님 등)도 모델 답과 같이 사라졌다 —
  //   답을 실행 결과로 바꿀 때도 서버 안내 줄은 그 아래에 남긴다. 바뀌지 않은 답에는 이미 있으니 두 번 붙이지 않는다.
  it('Storyboard 채팅 답이 실행 결과로 바뀌어도 서버가 붙인 안내 줄은 그 아래에 남고, 바뀌지 않은 답에는 두 번 붙지 않는다', async () => {
    const notice = '이야기가 없어서 샷을 더하지 않았어요. 이 샷에서 무슨 일이 일어나는지 알려 주세요.'
    modelNotices = [notice]
    await ask('writer', '샷 4 뒤에 수민이 휴대폰을 보는 샷 하나 추가해 줘', `샷 4 뒤에 넣었어요.\n\n${notice}`, [{ ...ADD_AFTER_SHOT_3, afterShotId: 'sh_02_04' }])
    expect(db.inserts).toEqual([])
    expect(lastReply()).not.toContain('샷 4 뒤에 넣었어요.')
    expect(lastReply()).toContain(notice)
    await ask('writer', '샷 3 뒤에 수민이 휴대폰을 보는 샷 하나 추가해 줘', `샷 3 뒤에 넣을게요.\n\n${notice}`, [ADD_AFTER_SHOT_3])
    expect(lastReply().split(notice)).toHaveLength(2)
  })

  // 왜(혼자 정한 것 — 번호 줄은 Storyboard 채팅에만): 콘티 채팅 답은 지금 그대로 둔다 — 이번 요청은 Storyboard · Director 에서 샷 더하기다.
  it('콘티 채팅으로 샷을 더하면 지금처럼 같은 자리에 저장하고 답에 번호 줄은 붙이지 않는다', async () => {
    await ask('conti', '샷 3 뒤에 수민이 휴대폰을 보는 샷 하나 추가해 줘', '샷 3 뒤에 휴대폰을 보는 샷을 넣었어요.', [ADD_AFTER_SHOT_3])
    expect(db.inserts).toEqual([expect.objectContaining({ scene_id: 'sc_01', shot_id: 'sh_01_04', sort_order: 3 })])
    expect(lastReply()).toContain('샷 3 뒤에 휴대폰을 보는 샷을 넣었어요.')
    expect(lastReply()).not.toContain(NUMBER_LINE)
  })
})
