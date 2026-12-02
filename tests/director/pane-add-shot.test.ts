// Director 노드 보기 빈 캔버스 우클릭 메뉴의 [샷 추가]가 누른 자리에서 가장 가까운 씬 샷 줄 맨 끝에 Storyboard 샷을 넣는지(번호 · 보드 순서 · 다시 열어도 같은 자리) 검사한다
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { XYPosition } from '@xyflow/react'
import type { Scene, Shot } from '@/types'

// 샷 넣기 · 자리 쓰기만 적는 가짜 DB — 다시 열 때 저장된 자리를 읽힌다.
const db = vi.hoisted(() => ({
  inserts: [] as Array<Record<string, unknown>>,
  failInsert: false,
  /** 샷 넣기를 기다리는 사이에 일어나는 일(화면 동기화가 카드를 먼저 만드는 것 등). */
  duringInsert: null as null | (() => void),
  shotPositions: new Map<string, { x: number; y: number }>(),
  scenePositions: new Map<string, { x: number; y: number }>(),
  positionWrites: [] as string[],
  shotRows: (() => []) as () => unknown[],
  sceneIds: (() => []) as () => string[],
}))
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }))
vi.mock('sonner', () => ({ toast: toasts }))
vi.mock('@/lib/i18n', async () => {
  const { translate } = await import('@/lib/i18n/translate')
  return { translate, useLocale: () => 'ko', useT: () => (text: string, params?: Record<string, string | number>) => translate('ko', text, params) }
})
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: (table: string) => {
      let op: 'select' | 'update' | 'delete' = 'select'
      let patch: Record<string, unknown> | null = null
      const filters: Record<string, unknown> = {}
      const query = {
        eq: (key: string, value: unknown) => { filters[key] = value; return query },
        in: (key: string, value: unknown) => { filters[key] = value; return query },
        select: () => query,
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve: (value: { data: unknown; error: null }) => unknown, reject?: (reason: unknown) => unknown) => {
          const position = patch?.canvas_position as { x: number; y: number } | undefined
          if (op === 'update' && position && table === 'shots') {
            db.shotPositions.set(String(filters.shot_id), position)
            db.positionWrites.push(String(filters.shot_id))
          }
          if (op === 'update' && position && table === 'scenes') {
            db.scenePositions.set(String(filters.scene_id), position)
            db.positionWrites.push(String(filters.scene_id))
          }
          if (op === 'select' && table === 'scenes') {
            const rows = db.sceneIds().map((scene_id) => ({ scene_id, canvas_position: db.scenePositions.get(scene_id) ?? null, stage: null }))
            return Promise.resolve({ data: rows, error: null }).then(resolve, reject)
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject)
        },
      }
      return {
        insert: async (row: Record<string, unknown>) => {
          db.duringInsert?.()
          if (table === 'shots' && db.failInsert) return { error: { message: 'denied' } }
          if (table === 'shots') db.inserts.push(row)
          return { error: null }
        },
        update: (next: Record<string, unknown>) => { op = 'update'; patch = next; return query },
        delete: () => { op = 'delete'; return query },
        select: () => { op = 'select'; return query },
      }
    },
  }),
}))
const shotsCache = vi.hoisted(() => ({ invalidated: [] as string[] }))
vi.mock('@/lib/shots-cache', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/shots-cache')>(),
  invalidateShots: vi.fn(async (projectId: string) => { shotsCache.invalidated.push(projectId) }),
  loadShotsResult: vi.fn(async () => ({ data: db.shotRows(), error: null })),
}))

import { useProjectStore as project } from '@/stores/project-store'
import { nextScenePosition, useDirectorCanvasStore as director } from '@/stores/director-store'
import { useWriterStore as writer } from '@/stores/writer-store'
import { useLocaleStore } from '@/stores/locale-store'
import { boardNodeNames } from '@/features/director/node-label'
import { CanvasContextMenu } from '@/features/director/canvas-popups/CanvasContextMenu'
import { addShotNearPoint, submitDirectorShotStory, useDirectorShotStoryStore } from '@/lib/director/add-scene-shot'
import { addWriterShotNode } from '@/lib/director/writer-shot-node'
import { translate } from '@/lib/i18n/translate'
import { isSceneData, isShotData } from '@/types/director'

const scene = (sceneId: string, sortOrder: number): Scene => ({
  sceneId, sortOrder, location: 'kitchen', timeOfDay: 'day', mood: 'tense', narrativeSummary: sceneId, originalTextQuote: '',
  charactersPresent: ['park_su_min'], estimatedDurationSeconds: 10,
})
const shot = (shotId: string, sceneId: string, sortOrder: number): Shot => ({
  shotId, sceneId, sortOrder, shotType: 'MS', actionDescription: shotId, characters: ['park_su_min'], durationSeconds: 5, generationMethod: 'T2V', dialogueLines: [],
  camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }, lighting: { position: 'front', brightness: 50, colorTemp: 5000 },
})
let manifest = { scenes: [scene('sc_01', 0), scene('sc_02', 1)], characters: [], locations: [] }
const SHOTS = () => [shot('sh_01_01', 'sc_01', 0), shot('sh_01_02', 'sc_01', 1), shot('sh_02_03', 'sc_02', 2)]
// [자동 정렬] 뒤처럼 저장된 자리: 씬 1 샷 열(x 640) · 그 영상 열(x 1016) · 씬 2 샷 열(x 1416). 씬 카드는 그리지 않는다(샷 열 왼쪽 360).
const SAVED: Record<string, XYPosition> = {
  sc_01: { x: 280, y: 80 }, sh_01_01: { x: 640, y: 80 }, sh_01_02: { x: 640, y: 616 },
  sc_02: { x: 1056, y: 80 }, sh_02_03: { x: 1416, y: 80 },
}

db.shotRows = () => writer.getState().shots.map((s) => ({
  shot_id: s.shotId, scene_id: s.sceneId, sort_order: s.sortOrder, source: SHOTS().some((p) => p.shotId === s.shotId) ? 'pipeline' : 'manual',
  canvas_position: db.shotPositions.get(s.shotId) ?? null, storyboard_image: null, rough_storyboard: null,
}))
db.sceneIds = () => (writer.getState().sceneManifest?.scenes ?? []).map((s) => s.sceneId)

function positions(): Record<string, XYPosition> {
  const out: Record<string, XYPosition> = {}
  for (const node of director.getState().nodes) {
    const key = isShotData(node.data) ? node.data.writerShotId : isSceneData(node.data) ? node.data.writerSceneId : null
    if (key) out[key] = { ...node.position }
  }
  return out
}
/** Director 화면에 들어올 때와 같은 차례 — 동기화가 씬 · 샷 카드를 만들고, 저장된 자리를 읽는다. reset 이면 다시 열기. */
async function enterDirector(opts: { reset: boolean }) {
  if (opts.reset) director.getState().reset()
  director.setState({ projectId: 'p-pane' })
  const d = director.getState()
  for (const s of manifest.scenes) {
    if (director.getState().nodes.some((n) => isSceneData(n.data) && n.data.writerSceneId === s.sceneId)) continue
    const id = d.addSceneNode(nextScenePosition(director.getState()), s.sceneId)
    d.updateNodeData<'scene'>(id, { writerSceneId: s.sceneId })
  }
  for (const s of writer.getState().shots) addWriterShotNode(s, manifest)
  await director.getState().hydrateFromDb('p-pane')
  director.setState({ historyPast: [], historyFuture: [] })
}
const waitForSaves = () => new Promise((resolve) => setTimeout(resolve, 700))
const label = (shotId: string) => boardNodeNames(writer.getState().sceneManifest, writer.getState().shots, 'ko').shots.get(shotId)?.label
const nodeOf = (shotId: string) => director.getState().nodes.find((node) => isShotData(node.data) && node.data.writerShotId === shotId)
const boardOrder = () => writer.getState().shots.map((s) => `${s.sceneId}/${s.shotId}`)

beforeEach(async () => {
  vi.clearAllMocks()
  useDirectorShotStoryStore.getState().close()
  db.inserts.length = 0
  db.positionWrites.length = 0
  db.failInsert = false
  db.duringInsert = null
  manifest ={ scenes: [scene('sc_01', 0), scene('sc_02', 1)], characters: [], locations: [] }
  db.shotPositions = new Map(SHOTS().map((s) => [s.shotId, SAVED[s.shotId]]))
  db.scenePositions = new Map(manifest.scenes.map((s) => [s.sceneId, SAVED[s.sceneId]]))
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => (String(input).startsWith('/api/director/video-takes') ? Response.json({ takes: [] }) : Response.json({ ok: true }))))
  useLocaleStore.setState({ locale: 'ko' })
  project.getState().resetProject()
  project.setState({ currentStage: 'director', reachedStage: 'director', projectId: 'p-pane' })
  writer.setState({ sceneManifest: manifest as never, shots: SHOTS(), error: null })
  await enterDirector({ reset: true })
  db.positionWrites.length = 0
  shotsCache.invalidated.length = 0
})
afterEach(() => {
  vi.unstubAllGlobals()
})

// 2026-12-02(오너 Writer 잠금 · 리드 결정): 보드 씬 줄이면 [샷 추가]가 바로 더하지 않고 "이 샷에서 무슨 일이 일어나나요?" 창을 연다 —
//   아래 시험들은 창에 이야기를 적어 [샷 추가]를 누른 것(submitDirectorShotStory)까지 한 번에 한다(부르는 모양만 바뀜, 자리 · 번호 기대는 그대로).
const STORY = '수민이 창밖을 본다.'
async function addWithStory(point: { x: number; y: number }) {
  await addShotNearPoint(point, 'ko')
  return submitDirectorShotStory(STORY, 'ko')
}

describe('빈 캔버스 우클릭 [샷 추가](오너 2026-12-01 결정 13 (B))', () => {
  // 왜: 씬 카드는 8/31 부터 그리지 않아(#scene-hide) 화면에서 샷을 넣을 길이 빈 캔버스 우클릭뿐이다. 자유 이미지 노드 만들기는 다른 기능이라 그대로 둔다(혼자 정한 것 13g: 맨 위 줄).
  it('빈 캔버스 우클릭 메뉴에 [샷 추가] 한 줄이 맨 위에 더해지고, [이미지 노드 추가] · [영상 노드 추가] · [프롬프트 노드 추가]는 그대로 있다', () => {
    const html = renderToStaticMarkup(createElement(CanvasContextMenu, { state: { type: 'pane', x: 10, y: 10, flowPosition: { x: 0, y: 0 } }, onClose: () => {} }))
    const items = [...html.matchAll(/<button[^>]*role="menuitem"[^>]*>([\s\S]*?)<\/button>/g)].map((match) => match[1].replace(/<[^>]+>/g, '').trim())
    expect(items).toEqual(['샷 추가', '이미지 노드 추가', '영상 노드 추가', '프롬프트 노드 추가'])
  })

  // 왜: 예전 Director [+ 샷]은 캔버스에만 샷을 만들어 번호가 없고 다시 열면 사라졌다. 채팅 · 씬 팝업과 같은 길로 Storyboard 샷을 그 씬 맨 끝에 넣는다.
  it('우클릭 [샷 추가]는 누른 자리에서 가장 가까운 씬 샷 줄의 맨 끝에 Storyboard 샷을 넣어, 번호와 보드 순서가 맞다', async () => {
    // 씬 2 샷 열 아래 빈 곳.
    await addWithStory({ x: 1500, y: 900 })
    expect(boardOrder()).toEqual(['sc_01/sh_01_01', 'sc_01/sh_01_02', 'sc_02/sh_02_03', 'sc_02/sh_02_04'])
    expect(label('sh_02_04')).toBe('씬 2 · 샷 4')
    expect(db.inserts).toEqual([expect.objectContaining({ project_id: 'p-pane', scene_id: 'sc_02', shot_id: 'sh_02_04', sort_order: 3, source: 'manual' })])
    // 씬 1 샷 열 아래 빈 곳 — 씬 1 맨 끝(샷 2 뒤)에 들어가고 씬 2 샷 번호가 하나씩 밀린다.
    await addWithStory({ x: 700, y: 1300 })
    expect(boardOrder()).toEqual(['sc_01/sh_01_01', 'sc_01/sh_01_02', 'sc_01/sh_01_03', 'sc_02/sh_02_03', 'sc_02/sh_02_04'])
    expect(label('sh_01_03')).toBe('씬 1 · 샷 3')
    expect(label('sh_02_03')).toBe('씬 2 · 샷 4')
    // 2026-12-02 기대 바뀜(옛 기대: "… Write its story in Writer's rough storyboard to draw it." — 잠긴 콘티에서는 이야기를 적을 수 없다): 채팅과 같은 번호 줄.
    expect(toasts.success).toHaveBeenCalledWith(translate('ko', 'Added the new shot as {shot}. The shots after it each moved back one number.', { shot: '씬 1 · 샷 3' }))
  })

  // 왜(오너 2026-12-02 Writer 잠금 · 리드 결정 "[+ 샷] · 우클릭도 이야기를 받아서 더한다"): 예전에는 이야기가 빈 샷을 만들고 "Writer 콘티에서 이야기를 적으면 그려요"라고 했다 —
  //   Storyboard 가 열리면 콘티가 잠겨 이야기를 적을 곳이 없다. 보드 씬 줄이면 바로 더하지 않고 그 씬의 이야기 창을 연다.
  it('우클릭 [샷 추가]는 가장 가까운 줄이 보드 씬이면 바로 더하지 않고 그 씬의 "이 샷에서 무슨 일이 일어나나요?" 창을 연다', async () => {
    expect(await addShotNearPoint({ x: 1500, y: 900 }, 'ko')).toBeNull()
    expect(db.inserts).toEqual([])
    const sceneNode = director.getState().nodes.find((node) => node.id === useDirectorShotStoryStore.getState().sceneNodeId)
    expect(sceneNode && 'writerSceneId' in sceneNode.data ? sceneNode.data.writerSceneId : null).toBe('sc_02')
  })

  // 왜: 사람이 보는 것은 샷 카드와 그 영상 카드뿐이다 — 영상 카드를 빼고 재면 씬 1 영상 카드 바로 옆을 눌러도 씬 2 샷 카드가 더 가까워 씬 2 로 간다(혼자 정한 것 13e).
  it('가장 가까운 씬 샷 줄은 샷 카드와 그 영상 카드를 함께 잰다 — 씬 1 영상 카드 바로 옆을 누르면 씬 1 맨 끝에 넣는다', async () => {
    const shotNode = nodeOf('sh_01_01')!
    director.getState().addVideoTake(shotNode.id, { x: 1016, y: 80 })
    await addWithStory({ x: 1300, y: 200 })
    expect(db.inserts).toEqual([expect.objectContaining({ scene_id: 'sc_01', shot_id: 'sh_01_03' })])
  })

  // 왜: 오너 결정 13 (B) "다시 열어도 남고 번호 · 보드 순서가 맞음" — 카드 자리는 결정 14 와 같은 길로 그 카드 하나만 처음 놓일 때 저장한다.
  it('[샷 추가]로 넣은 카드는 그 씬 줄 맨 아래에 놓이고 그 자리 하나만 저장되어, 다시 열어도 같은 자리 · 같은 번호다', async () => {
    await addWithStory({ x: 1500, y: 900 })
    const placed = positions().sh_02_04
    // 씬 2 줄(샷 3 과 같은 x) 맨 아래 — 샷 3 보다 아래.
    expect(placed.x).toBe(SAVED.sh_02_03.x)
    expect(placed.y).toBeGreaterThan(SAVED.sh_02_03.y)
    expect(director.getState().historyPast).toEqual([])
    await waitForSaves()
    expect(db.positionWrites).toEqual(['sh_02_04'])
    await enterDirector({ reset: true })
    expect(positions().sh_02_04).toEqual(placed)
    for (const [id, position] of Object.entries(SAVED)) expect(positions()[id]).toEqual(position)
    expect(label('sh_02_04')).toBe('씬 2 · 샷 4')
  })

  // 왜: 메뉴 줄이 프로젝트마다 나타났다 사라지면 왜 없는지 모른다 — 줄은 늘 두고, 넣을 씬이 없으면 아무것도 만들지 않고 까닭을 알린다(혼자 정한 것 13f).
  //   2026-12-02 이름 · 기대 바뀜(오너 Writer 잠금 — Director 는 Storyboard 뒤라 Writer 에서 씬을 만들 수 없다): 옛 이름 '씬이 하나도 없으면 [샷 추가]는 아무것도
  //   만들지 않고 "샷을 넣을 씬이 없어요. Writer 에서 씬을 먼저 만들어 주세요."라고 알린다'
  it('씬이 하나도 없으면 [샷 추가]는 아무것도 만들지 않고 이야기 창도 열지 않으며 "샷을 넣을 씬이 없어요."라고 알린다', async () => {
    manifest = { scenes: [], characters: [], locations: [] }
    writer.setState({ sceneManifest: manifest as never, shots: [] })
    director.getState().reset()
    director.setState({ projectId: 'p-pane' })
    const before = director.getState().nodes.length
    expect(await addShotNearPoint({ x: 500, y: 500 }, 'ko')).toBeNull()
    const line = translate('ko', "There's no scene to add the shot to.")
    expect(line).toBe('샷을 넣을 씬이 없어요.')
    expect(useDirectorShotStoryStore.getState().sceneNodeId).toBeNull()
    expect(toasts.info).toHaveBeenCalledWith(line)
    expect(db.inserts).toEqual([])
    expect(director.getState().nodes).toHaveLength(before)
  })

  // 왜: 씬마다 샷이 하나도 없으면 보이는 줄이 없다 — 그때만 첫 샷이 놓일 자리로 잰다. 안 보이는 빈 씬이 보이는 줄의 자리를 빼앗지 않게(혼자 정한 것 13f).
  it('보이는 샷 줄이 하나도 없으면 첫 샷이 놓일 자리가 가장 가까운 씬에 첫 샷으로 넣는다', async () => {
    writer.setState({ shots: [] })
    db.shotPositions = new Map()
    await enterDirector({ reset: true })
    // 씬 2 첫 샷 자리(씬 오른쪽 샷 열 맨 위) 근처.
    await addWithStory({ x: 1500, y: 200 })
    expect(db.inserts).toEqual([expect.objectContaining({ scene_id: 'sc_02', sort_order: 0 })])
    expect(label(String(db.inserts[0].shot_id))).toBe('씬 2 · 샷 1')
  })

  // 왜: Director 에서 만든 씬은 보드에 없어 넣을 Storyboard 씬이 없다 — 씬 팝업 [+ 샷] · 채팅과 같게 지금처럼 캔버스 샷(혼자 정한 것 13d).
  it('가장 가까운 줄이 Director 에서 만든 씬이면 지금처럼 그 씬에 캔버스 샷을 만든다', async () => {
    const d = director.getState()
    const own = d.addSceneNode({ x: 2000, y: 80 }, 'My scene')
    d.addShotNode(own, { x: 2360, y: 80 })
    await addShotNearPoint({ x: 2400, y: 900 }, 'ko')
    expect(db.inserts).toEqual([])
    const ownShots = director.getState().nodes.filter((node) => isShotData(node.data) && node.data.parentSceneNodeId === own)
    expect(ownShots).toHaveLength(2)
    expect(ownShots.every((node) => isShotData(node.data) && node.data.writerShotId === null)).toBe(true)
  })
})

describe('Director 에서 더한 샷의 저장이 실패할 때(검토 rev-director-r2 2-4)', () => {
  // 왜(검토 rev-w-chat 낮음 6): 저장이 실패했는데 창이 닫히면 적은 이야기가 사라진다 — 창을 그대로 둬 같은 이야기로 다시 누를 수 있게 한다.
  it('이야기 창의 [샷 추가] 저장이 실패하면 창을 닫지 않아 적은 이야기로 다시 누를 수 있다', async () => {
    db.failInsert = true
    expect(await addWithStory({ x: 1500, y: 900 })).toBeNull()
    const open = useDirectorShotStoryStore.getState().sceneNodeId
    const sceneNode = director.getState().nodes.find((node) => node.id === open)
    expect(sceneNode && 'writerSceneId' in sceneNode.data ? sceneNode.data.writerSceneId : null).toBe('sc_02')
  })

  // 왜: 저장을 기다리는 사이 화면 동기화가 화면에 먼저 넣은 샷으로 카드를 만들 수 있다 — 실패하면 번호 없는 그 카드가 다음 다시 읽기까지 남았다. 채팅 길처럼 저장된 보드로 다시 읽는다(혼자 정한 것 13h).
  it('[+ 샷] · 우클릭 [샷 추가]의 저장이 실패하면 넣지 못했다고 알리고, 저장된 보드로 다시 읽어 그 사이 생긴 카드를 남기지 않는다', async () => {
    db.failInsert = true
    db.duringInsert = () => {
      const pending = writer.getState().shots.find((s) => s.shotId === 'sh_02_04')
      if (pending) addWriterShotNode(pending, manifest)
    }
    expect(await addWithStory({ x: 1500, y: 900 })).toBeNull()
    expect(boardOrder()).toEqual(['sc_01/sh_01_01', 'sc_01/sh_01_02', 'sc_02/sh_02_03'])
    expect(toasts.error).toHaveBeenCalledWith(translate('ko', "Couldn't add the shot. The change was rolled back."), expect.anything())
    expect(toasts.success).not.toHaveBeenCalled()
    expect(shotsCache.invalidated).toContain('p-pane')
    expect(nodeOf('sh_02_04')).toBeUndefined()
  })
})
