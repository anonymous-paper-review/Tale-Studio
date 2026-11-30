// Director 채팅으로 샷을 만들어 달라고 하면 말한 자리(앞 · 뒤)에 Storyboard 샷으로 저장되어 뒤 번호가 밀리고, 자리를 못 찾으면 아무 데나 붙이지 않는지 검사한다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Scene, Shot } from '@/types'
import type { DirectorCanvasUpdate } from '@/stores/director-store'

const db = vi.hoisted(() => ({
  inserts: [] as Array<Record<string, unknown>>,
  orderUpdates: [] as Array<{ shotId: string; sortOrder: unknown }>,
  failInsert: false,
}))
vi.mock('@/lib/chat-persistence', () => ({ saveChatMessage: vi.fn(), saveChatTrace: vi.fn(), saveChatTracePatch: vi.fn(), loadLatestChatTrace: vi.fn() }))
// 러프 작업 기다리기 — 바로 끝난 것으로 둔다(어느 작업을 기다렸는지만 본다).
const polled = vi.hoisted(() => ({ jobIds: [] as string[] }))
vi.mock('@/lib/generation-jobs-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/generation-jobs-client')>(),
  pollGenerationJob: vi.fn(async (jobId: string) => { polled.jobIds.push(jobId); return 'https://media.test/rough.png' }),
}))
vi.mock('@/lib/shots-cache', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/shots-cache')>(), invalidateShots: vi.fn(async () => undefined) }))
// 샷 표에 쓴 것만 적어 두는 가짜 DB — 더하기(insert)와 자리 밀기(sort_order update)를 본다.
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
          if (table === 'shots' && db.failInsert) return { error: { message: 'denied' } }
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
import { useDirectorCanvasStore as director } from '@/stores/director-store'
import { useWriterStore as writer } from '@/stores/writer-store'
import { useLocaleStore } from '@/stores/locale-store'
import { boardNodeNames } from '@/features/director/node-label'
import { translate } from '@/lib/i18n/translate'
import { isShotData } from '@/types/director'

const scene = (sceneId: string, sortOrder: number): Scene => ({
  sceneId, sortOrder, location: 'kitchen', timeOfDay: 'day', mood: 'tense', narrativeSummary: sceneId, originalTextQuote: '',
  charactersPresent: ['park_su_min'], estimatedDurationSeconds: 10,
})
const shot = (shotId: string, sceneId: string, sortOrder: number): Shot => ({
  shotId, sceneId, sortOrder, shotType: 'MS', actionDescription: shotId, characters: ['park_su_min'], durationSeconds: 5, generationMethod: 'T2V', dialogueLines: [],
  camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }, lighting: { position: 'front', brightness: 50, colorTemp: 5000 },
})
// 운영 903c010a 와 같은 보드: 씬 1 = 샷 1 · 2, 씬 2 = 샷 3.
const manifest = { scenes: [scene('sc_01', 0), scene('sc_02', 1)], characters: [], locations: [] }
const SHOTS = () => [shot('sh_01_01', 'sc_01', 0), shot('sh_01_02', 'sc_01', 1), shot('sh_02_03', 'sc_02', 2)]

type FetchCall = { url: string; body: Record<string, unknown> | null }
let calls: FetchCall[] = []
let modelUpdates: unknown[] = []
const nodeIds: Record<string, string> = {}

function buildCanvas() {
  director.setState({ projectId: 'p-add', nodes: [], edges: [], selectedNodeId: null, realBatchBusy: false, videoBatchBusy: false })
  const d = director.getState()
  for (const s of manifest.scenes) {
    const id = d.addSceneNode({ x: 0, y: 0 }, s.sceneId)
    d.updateNodeData<'scene'>(id, { writerSceneId: s.sceneId })
    nodeIds[s.sceneId] = id
  }
  for (const s of SHOTS()) {
    const id = d.addShotNode(nodeIds[s.sceneId], { x: 0, y: 0 }, s.shotId)
    d.updateNodeData<'shot'>(id, { writerShotId: s.shotId })
    nodeIds[s.shotId] = id
  }
}
const boardOrder = () => writer.getState().shots.map((s) => `${s.sceneId}/${s.shotId}`)
const boardLabel = (shotId: string) => boardNodeNames(writer.getState().sceneManifest, writer.getState().shots, 'ko').shots.get(shotId)?.label
const saidAll = () => chat.getState().messages.filter((m) => m.role === 'model').map((m) => m.content).join('\n')
const roughCalls = () => calls.filter((c) => c.url.startsWith('/api/writer/rough-storyboard'))
async function ask(text: string, updates: unknown[]) {
  modelUpdates = updates
  await chat.getState().sendMessage(text)
  // 저장 뒤에 거는 일(러프 요청 · 빈 칸 채우기)이 끝날 때까지 한 번 돌린다.
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  vi.clearAllMocks()
  db.inserts.length = 0
  db.orderUpdates.length = 0
  db.failInsert = false
  polled.jobIds.length = 0
  calls = []
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: { body?: unknown }) => {
    const url = String(input)
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
    calls.push({ url, body })
    if (url.startsWith('/api/director/chat')) return Response.json({ reply: '씬 2에 새 샷을 넣을게요.', updates: modelUpdates })
    if (url.startsWith('/api/writer/rough-storyboard')) {
      return Response.json({ ok: true, data: { submitted: (body?.shotIds ?? []).map((shotId: string) => ({ shotId, jobId: `job-rough-${shotId}` })), skipped: [] } })
    }
    return Response.json({ ok: true })
  }))
  chat.getState().reset()
  project.getState().resetProject()
  project.setState({ currentStage: 'director', reachedStage: 'director', projectId: 'p-add', projectLocale: 'ko', projectLocaleLocked: true })
  useLocaleStore.setState({ locale: 'ko' })
  writer.setState({ sceneManifest: manifest as never, shots: SHOTS(), error: null })
  buildCanvas()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Director 채팅으로 샷 만들기 — 말한 자리에 넣고 번호를 민다(오너 2026-12-01)', () => {
  // 왜: 운영 903c010a 12/1 01:39 — "샷3 앞에 … 샷 만들어줘"가 Director 캔버스에만 있는 샷을 보드 맨 뒤 번호로 만들었다. 번호도 안 밀렸다.
  it('Director 채팅에 "샷 3 앞에 만들어줘"라고 하면 새 샷이 샷 3 자리에 들어가 샷 3 이 되고, 원래 샷 3 은 샷 4 가 된다', async () => {
    await ask('샷3 앞에 수민이 핸드폰을 집어드는 샷 만들어줘', [
      { type: 'addShot', sceneId: nodeIds.sc_02, label: 'pick_up_phone', story: '수민이 바닥의 휴대폰을 집어 든다.', beforeShotId: nodeIds.sh_02_03, tempId: 'H1' },
    ])
    expect(boardOrder()).toEqual(['sc_01/sh_01_01', 'sc_01/sh_01_02', 'sc_02/sh_02_04', 'sc_02/sh_02_03'])
    expect(boardLabel('sh_02_04')).toBe('씬 2 · 샷 3')
    expect(boardLabel('sh_02_03')).toBe('씬 2 · 샷 4')
    expect(db.inserts).toEqual([expect.objectContaining({ project_id: 'p-add', scene_id: 'sc_02', shot_id: 'sh_02_04', sort_order: 2, action_description: '수민이 바닥의 휴대폰을 집어 든다.' })])
    expect(db.orderUpdates).toEqual([{ shotId: 'sh_02_03', sortOrder: 3 }])
  })

  // 왜: "앞"과 같은 규칙으로 "뒤"도 — 그 샷 바로 뒤에 들어가고 그 뒤 샷이 하나씩 밀린다.
  it('"샷 2 뒤에"라고 하면 샷 2 바로 뒤에 들어가 샷 3 이 되고, 그 뒤 샷 번호가 하나씩 밀린다', async () => {
    await ask('샷 2 뒤에 리암이 문을 닫는 샷 만들어줘', [
      { type: 'addShot', sceneId: nodeIds.sc_01, story: '리암이 냉장고 문을 닫는다.', afterShotId: nodeIds.sh_01_02 },
    ])
    expect(boardOrder()).toEqual(['sc_01/sh_01_01', 'sc_01/sh_01_02', 'sc_01/sh_01_03', 'sc_02/sh_02_03'])
    expect(boardLabel('sh_01_03')).toBe('씬 1 · 샷 3')
    expect(boardLabel('sh_02_03')).toBe('씬 2 · 샷 4')
  })

  // 왜: 자리를 말하지 않으면 콘티 · 보드의 [+ 샷 추가]처럼 그 씬 끝 — 저장된 순서(sort_order)도 보드 순서와 같아야 다른 화면이 같은 차례로 읽는다.
  it('자리를 말하지 않으면 그 씬의 맨 끝에 들어가고, 저장된 순서도 보드 순서와 같다', async () => {
    await ask('씬 1에 샷 하나 더 만들어줘', [{ type: 'addShot', sceneId: nodeIds.sc_01, story: '수민이 숨을 고른다.' }])
    expect(boardOrder()).toEqual(['sc_01/sh_01_01', 'sc_01/sh_01_02', 'sc_01/sh_01_03', 'sc_02/sh_02_03'])
    expect(db.inserts[0]).toEqual(expect.objectContaining({ shot_id: 'sh_01_03', sort_order: 2 }))
    expect(db.orderUpdates).toEqual([{ shotId: 'sh_02_03', sortOrder: 3 }])
  })

  // 왜: 운영에서 새 샷은 이 브라우저 캔버스에만 있어 01:45 프로젝트를 다시 열 때 사라졌다("샷 생성 실패"). 샷 표에 저장돼야 다시 열어도 남고 영상도 만든다.
  it('Director 채팅으로 만든 샷은 Storyboard 샷 표에 저장되고, 캔버스의 새 샷 카드는 그 저장된 샷을 가리킨다', async () => {
    await ask('샷3 앞에 샷 만들어줘', [{ type: 'addShot', sceneId: nodeIds.sc_02, story: '수민이 휴대폰을 집어 든다.', beforeShotId: nodeIds.sh_02_03 }])
    expect(db.inserts).toHaveLength(1)
    const added = director.getState().nodes.filter((node) => isShotData(node.data) && node.data.writerShotId === 'sh_02_04')
    expect(added).toHaveLength(1)
    expect(isShotData(added[0].data) && added[0].data.parentSceneNodeId).toBe(nodeIds.sc_02)
    // 캔버스에만 있는 샷(writerShotId 없음)은 만들지 않는다.
    expect(director.getState().nodes.filter((node) => isShotData(node.data) && !node.data.writerShotId)).toEqual([])
  })

  // 왜: 실사 그림은 러프가 있어야 만든다. Director 에는 러프를 그리는 보드가 없어, 안 그리면 "이미지 만들어줘"가 러프를 20분 기다리다 멈춘다.
  it('Director 채팅으로 만든 샷은 저장되자마자 러프 그림을 그리기 시작한다', async () => {
    await ask('샷3 앞에 샷 만들어줘', [{ type: 'addShot', sceneId: nodeIds.sc_02, story: '수민이 휴대폰을 집어 든다.', beforeShotId: nodeIds.sh_02_03 }])
    expect(roughCalls()).toHaveLength(1)
    expect(roughCalls()[0].body).toEqual({ projectId: 'p-add', shotIds: ['sh_02_04'] })
  })

  // 왜: 웹훅이 늦거나 닿지 않아도(개발 서버 재현 2026-12-01 — 러프 작업이 queued 로 남았다) 보드의 러프 그리기처럼 그 작업을 직접 지켜보고,
  //   끝나면 그 샷의 러프를 다시 읽어 카드에 바로 보인다.
  it('Director 채팅으로 만든 샷의 러프 작업을 끝까지 지켜보고, 끝나면 그 샷 러프를 다시 읽어 카드에 보인다', async () => {
    const refresh = vi.fn(async () => undefined)
    const original = writer.getState().refreshShotMedia
    writer.setState({ refreshShotMedia: refresh })
    try {
      await ask('샷3 앞에 샷 만들어줘', [{ type: 'addShot', sceneId: nodeIds.sc_02, story: '수민이 휴대폰을 집어 든다.', beforeShotId: nodeIds.sh_02_03 }])
      await new Promise((resolve) => setTimeout(resolve, 0))
    } finally {
      writer.setState({ refreshShotMedia: original })
    }
    expect(polled.jobIds).toEqual(['job-rough-sh_02_04'])
    expect(refresh).toHaveBeenCalledWith('p-add')
  })

  // 왜: 운영 답 "pick_up_phone의 실사 이미지를…" — 모델이 지은 영어 이름이 보였고, 모델이 "보드 맨 뒤 번호"라고 번호를 지어 말했다. 번호는 앱이 센 것만 말한다.
  it('새 샷을 넣으면 앱이 보드 번호로 "새 샷을 씬 2 · 샷 3 자리에 넣었어요. 뒤 샷 번호는 하나씩 밀렸어요."라고 말하고, 모델이 지은 이름은 쓰지 않는다', async () => {
    await ask('샷3 앞에 샷 만들어줘', [{ type: 'addShot', sceneId: nodeIds.sc_02, label: 'pick_up_phone', story: '수민이 휴대폰을 집어 든다.', beforeShotId: nodeIds.sh_02_03 }])
    const line = translate('ko', 'Added the new shot as {shot}. The shots after it each moved back one number.', { shot: '씬 2 · 샷 3' })
    expect(line).toBe('새 샷을 씬 2 · 샷 3 자리에 넣었어요. 뒤 샷 번호는 하나씩 밀렸어요.')
    expect(saidAll()).toContain(line)
    const added = director.getState().nodes.find((node) => isShotData(node.data) && node.data.writerShotId === 'sh_02_04')
    expect(added?.data.label).toBe('sh_02_04')
  })

  // 왜: 맨 끝에 넣어 뒤에 밀린 샷이 없으면 "밀렸어요"라고 하지 않는다.
  it('보드 맨 끝에 넣어 뒤에 샷이 없으면 "새 샷을 씬 2 · 샷 4 자리에 넣었어요."까지만 말한다', async () => {
    await ask('샷 3 뒤에 샷 만들어줘', [{ type: 'addShot', sceneId: nodeIds.sc_02, story: '수민이 통화를 끊는다.', afterShotId: nodeIds.sh_02_03 }])
    expect(saidAll()).toContain(translate('ko', 'Added the new shot as {shot}.', { shot: '씬 2 · 샷 4' }))
    expect(translate('ko', 'Added the new shot as {shot}.', { shot: '씬 2 · 샷 4' })).toBe('새 샷을 씬 2 · 샷 4 자리에 넣었어요.')
    expect(saidAll()).not.toContain('밀렸어요')
  })

  // 왜: 잘못된 자리 방지(콘티 채팅과 같은 규칙) — 못 찾은 자리를 맨 뒤 추가로 바꾸면 운영처럼 엉뚱한 번호에 붙는다.
  it('넣을 자리로 댄 샷을 못 찾거나 앞 · 뒤를 둘 다 주면 맨 뒤에 붙이지 않고, 넣지 않았다고 샷 번호로 다시 말해 달라고 한다', async () => {
    await ask('샷 9 앞에 샷 만들어줘', [{ type: 'addShot', sceneId: nodeIds.sc_02, story: '수민이 휴대폰을 집어 든다.', beforeShotId: 'dn_missing' }])
    await ask('샷 3 앞뒤에 샷 만들어줘', [{ type: 'addShot', sceneId: nodeIds.sc_02, story: '수민이 휴대폰을 집어 든다.', beforeShotId: nodeIds.sh_02_03, afterShotId: nodeIds.sh_02_03 }])
    expect(db.inserts).toEqual([])
    expect(boardOrder()).toEqual(['sc_01/sh_01_01', 'sc_01/sh_01_02', 'sc_02/sh_02_03'])
    expect(director.getState().nodes.filter((node) => isShotData(node.data))).toHaveLength(3)
    const line = translate('ko', "I couldn't find where to put the new shot, so I didn't add it. Tell me the shot number, like 'before shot 3'.")
    expect(line).toBe("새 샷을 넣을 자리를 못 찾아서 넣지 않았어요. '샷 3 앞에'처럼 샷 번호로 말해 주세요.")
    expect(saidAll().split(line).length - 1).toBe(2)
  })

  // 왜: "샷 3 앞에"(씬 2 첫 샷)는 씬 1 끝일 수도 있다 — 모델이 씬 1 을 골랐으면 씬 1 끝에 넣는다. 번호는 어느 쪽이든 샷 3 이다.
  it('씬 첫 샷 앞에 넣으라는데 모델이 바로 앞 씬을 골랐으면 그 씬 끝에 넣고, 번호는 같은 샷 3 이 된다', async () => {
    await ask('샷 3 앞에 샷 만들어줘', [{ type: 'addShot', sceneId: nodeIds.sc_01, story: '수민이 뒤돌아 뛴다.', beforeShotId: nodeIds.sh_02_03 }])
    expect(boardOrder()).toEqual(['sc_01/sh_01_01', 'sc_01/sh_01_02', 'sc_01/sh_01_03', 'sc_02/sh_02_03'])
    expect(boardLabel('sh_01_03')).toBe('씬 1 · 샷 3')
  })

  // 왜: 사람이 번호로 댄 샷이 자리의 기준이다 — 모델이 씬을 잘못 골라도 그 샷 바로 앞 · 뒤에 넣는다(아무 데나 붙이지 않는다).
  it('자리로 댄 샷이 모델이 고른 씬과 떨어진 다른 씬이면 댄 샷의 씬에서 그 샷 바로 뒤에 넣는다', async () => {
    await ask('샷 3 뒤에 샷 만들어줘', [{ type: 'addShot', sceneId: nodeIds.sc_01, story: '수민이 통화를 끊는다.', afterShotId: nodeIds.sh_02_03 }])
    expect(boardOrder()).toEqual(['sc_01/sh_01_01', 'sc_01/sh_01_02', 'sc_02/sh_02_03', 'sc_02/sh_02_04'])
  })

  // 왜: Director 에서 만든 씬은 보드에 없다 — 넣을 Storyboard 씬이 없으니 지금처럼 캔버스 샷으로 만든다.
  it('Storyboard 에 없는 씬(Director 에서 만든 씬)에 더한 샷은 지금처럼 캔버스에만 만들고 샷 표에는 쓰지 않는다', async () => {
    const own = director.getState().addSceneNode({ x: 900, y: 0 }, 'My scene')
    await ask('내 씬에 샷 만들어줘', [{ type: 'addShot', sceneId: own, label: 'river_gaze', prompt: 'protagonist looking at the river' }])
    expect(db.inserts).toEqual([])
    const added = director.getState().nodes.filter((node) => isShotData(node.data) && node.data.parentSceneNodeId === own)
    expect(added).toHaveLength(1)
    expect(isShotData(added[0].data) && added[0].data.writerShotId).toBeNull()
  })

  // 왜: 저장이 실패하면 Storyboard 쪽 목록은 되돌려지지만, 저장을 기다리는 사이 동기화가 화면에 넣은 샷으로 캔버스 카드를 만들었을 수 있다 —
  //   "넣었어요"처럼 남지 않게 넣지 못했다고 말하고, 저장된 보드(DB)로 다시 읽어 그 카드를 치운다. 러프도 그리지 않는다.
  it('새 샷 저장이 실패하면 넣지 못했다고 말하고, 저장된 보드로 다시 읽어 그 샷 카드를 남기지 않으며 러프도 그리지 않는다', async () => {
    db.failInsert = true
    const hydrate = vi.fn(async () => undefined)
    const original = director.getState().hydrateFromDb
    director.setState({ hydrateFromDb: hydrate })
    try {
      await ask('샷3 앞에 샷 만들어줘', [{ type: 'addShot', sceneId: nodeIds.sc_02, story: '수민이 휴대폰을 집어 든다.', beforeShotId: nodeIds.sh_02_03 }])
    } finally {
      director.setState({ hydrateFromDb: original })
    }
    expect(boardOrder()).toEqual(['sc_01/sh_01_01', 'sc_01/sh_01_02', 'sc_02/sh_02_03'])
    expect(saidAll()).toContain(translate('ko', "Couldn't add the shot. The change was rolled back."))
    expect(saidAll()).not.toContain('자리에 넣었어요')
    expect(hydrate).toHaveBeenCalledWith('p-add')
    expect(roughCalls()).toEqual([])
  })

  // 왜: 같은 답에서 새 샷을 임시 id 로 가리키는 다음 고침(그림 만들기 등)이 그 새 샷에 걸려야 한다.
  it('같은 답의 다음 고침이 새 샷을 임시 id 로 가리키면 그 새 샷에 적용된다', async () => {
    const generate = vi.fn().mockResolvedValue(null)
    const original = director.getState().generateStoryboardImage
    director.setState({ generateStoryboardImage: generate })
    try {
      await ask('샷3 앞에 샷 만들고 이미지도 만들어줘', [
        { type: 'addShot', sceneId: nodeIds.sc_02, story: '수민이 휴대폰을 집어 든다.', beforeShotId: nodeIds.sh_02_03, tempId: 'H1' },
        { type: 'generateImage', id: 'H1' },
      ] satisfies Array<Record<string, unknown>> as unknown as DirectorCanvasUpdate[])
    } finally {
      director.setState({ generateStoryboardImage: original })
    }
    const added = director.getState().nodes.find((node) => isShotData(node.data) && node.data.writerShotId === 'sh_02_04')
    expect(generate).toHaveBeenCalledWith(added?.id, expect.any(Object))
  })
})
