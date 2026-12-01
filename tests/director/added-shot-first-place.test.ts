// Storyboard · 콘티의 [+ 샷 추가]로 더한 샷 카드는 Director 노드 보기에 처음 놓일 때 그 자리 하나만 한 번 저장되어, 다시 열어도 같은 자리에 있는지 검사한다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { XYPosition } from '@xyflow/react'
import type { Scene, Shot } from '@/types'

// 자리 · 출처만 들고 있는 가짜 DB — 샷 · 씬의 canvas_position 쓰기를 적고, 다시 열 때 그 값을 읽힌다.
const db = vi.hoisted(() => ({
  shotPositions: new Map<string, { x: number; y: number }>(),
  scenePositions: new Map<string, { x: number; y: number }>(),
  positionWrites: [] as string[],
  shotRows: (() => []) as () => unknown[],
  /** 샷 자리 쓰기를 붙잡아 두는 문 — 열릴 때 'ok' 면 쓰고 'fail' 이면 요청이 실패한다. 없으면 바로 쓴다. */
  holdShotWrites: null as null | Promise<'ok' | 'fail'>,
  /** 샷 읽기를 붙잡아 두는 문 — 돌려주는 행은 붙잡기 전(부를 때)에 읽은 것이다. */
  holdReads: null as null | Promise<void>,
}))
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
            const write = () => {
              db.shotPositions.set(String(filters.shot_id), position)
              db.positionWrites.push(String(filters.shot_id))
            }
            if (db.holdShotWrites) {
              return db.holdShotWrites.then((gate) => {
                if (gate === 'fail') throw new Error('network')
                write()
                return { data: [], error: null as null }
              }).then(resolve, reject)
            }
            write()
          }
          if (op === 'update' && position && table === 'scenes') {
            db.scenePositions.set(String(filters.scene_id), position)
            db.positionWrites.push(String(filters.scene_id))
          }
          if (op === 'select' && table === 'scenes') {
            const rows = [...db.scenePositions].map(([scene_id, canvas_position]) => ({ scene_id, canvas_position, stage: null }))
            return Promise.resolve({ data: rows, error: null }).then(resolve, reject)
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject)
        },
      }
      return {
        insert: async () => ({ error: null }),
        update: (next: Record<string, unknown>) => { op = 'update'; patch = next; return query },
        delete: () => { op = 'delete'; return query },
        select: () => { op = 'select'; return query },
      }
    },
  }),
}))
vi.mock('@/lib/shots-cache', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/shots-cache')>(),
  invalidateShots: vi.fn(async () => undefined),
  loadShotsResult: vi.fn(async () => {
    const rows = db.shotRows()
    if (db.holdReads) await db.holdReads
    return { data: rows, error: null }
  }),
}))

import { useProjectStore as project } from '@/stores/project-store'
import { hasPendingDirectorPositionSaves, nextScenePosition, useDirectorCanvasStore as director } from '@/stores/director-store'
import { useWriterStore as writer } from '@/stores/writer-store'
import { useProjectFormatStore } from '@/stores/project-format-store'
import { addWriterShotNode } from '@/lib/director/writer-shot-node'
import { NODE_ROW_GAP, UNMEASURED_NODE_SIZE } from '@/features/director/canvas-layout'
import { firstPlacements } from '@/lib/director/first-placement'
import { isSceneData, isShotData } from '@/types/director'

const scene = (sceneId: string, sortOrder: number): Scene => ({
  sceneId, sortOrder, location: 'kitchen', timeOfDay: 'day', mood: 'tense', narrativeSummary: sceneId, originalTextQuote: '',
  charactersPresent: ['park_su_min'], estimatedDurationSeconds: 10,
})
const shot = (shotId: string, sceneId: string, sortOrder: number): Shot => ({
  shotId, sceneId, sortOrder, shotType: 'MS', actionDescription: shotId, characters: ['park_su_min'], durationSeconds: 5, generationMethod: 'T2V', dialogueLines: [],
  camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }, lighting: { position: 'front', brightness: 50, colorTemp: 5000 },
})
const manifest = { scenes: [scene('sc_01', 0), scene('sc_02', 1)], characters: [], locations: [] }
const SHOTS = () => [shot('sh_01_01', 'sc_01', 0), shot('sh_01_02', 'sc_01', 1), shot('sh_02_03', 'sc_02', 2)]
// [자동 정렬] 뒤처럼 촘촘하게 저장된 자리.
const SAVED: Record<string, XYPosition> = {
  sc_01: { x: 360, y: 80 }, sh_01_01: { x: 640, y: 80 }, sh_01_02: { x: 640, y: 560 },
  sc_02: { x: 1000, y: 80 }, sh_02_03: { x: 1280, y: 80 },
}
/** 사람이 더한 샷(출처 manual) — 보드 · 콘티 · 채팅 · Director [+ 샷]. */
const manual = new Set<string>()

db.shotRows = () => writer.getState().shots.map((s) => ({
  shot_id: s.shotId, scene_id: s.sceneId, sort_order: s.sortOrder, source: manual.has(s.shotId) ? 'manual' : 'pipeline',
  canvas_position: db.shotPositions.get(s.shotId) ?? null, storyboard_image: null, rough_storyboard: null,
}))

function positions(): Record<string, XYPosition> {
  const out: Record<string, XYPosition> = {}
  for (const node of director.getState().nodes) {
    const key = isShotData(node.data) ? node.data.writerShotId : isSceneData(node.data) ? node.data.writerSceneId : null
    if (key) out[key] = { ...node.position }
  }
  return out
}
/** Director 화면에 들어올 때와 같은 차례 — 동기화가 카드 없는 샷의 카드를 만들고(Pass 1 · 2), 저장된 자리를 읽는다(Pass 2.5). reset 이면 다시 열기. */
async function enterDirector(opts: { reset: boolean }) {
  if (opts.reset) director.getState().reset()
  const d = director.getState()
  for (const s of manifest.scenes) {
    if (director.getState().nodes.some((n) => isSceneData(n.data) && n.data.writerSceneId === s.sceneId)) continue
    const id = d.addSceneNode(nextScenePosition(director.getState()), s.sceneId)
    d.updateNodeData<'scene'>(id, { writerSceneId: s.sceneId })
  }
  for (const s of writer.getState().shots) addWriterShotNode(s, manifest)
  await director.getState().hydrateFromDb('p-first')
}
/** 콘티 [+ 샷 추가] — 씬 1 끝(샷 2 뒤)에 이야기 없이. */
async function addOnBoard(): Promise<string> {
  const id = await writer.getState().addShot('sc_01', { afterShotId: 'sh_01_02', origin: 'board' })
  manual.add(id!)
  return id!
}
const waitForSaves = () => new Promise((resolve) => setTimeout(resolve, 700))

function seed(saved: boolean) {
  db.positionWrites.length = 0
  manual.clear()
  db.shotPositions = new Map(saved ? SHOTS().map((s) => [s.shotId, SAVED[s.shotId]]) : [])
  db.scenePositions = new Map(saved ? manifest.scenes.map((s) => [s.sceneId, SAVED[s.sceneId]]) : [])
}

beforeEach(async () => {
  db.holdShotWrites = null
  db.holdReads = null
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => (String(input).startsWith('/api/director/video-takes') ? Response.json({ takes: [] }) : Response.json({ ok: true }))))
  project.getState().resetProject()
  project.setState({ currentStage: 'director', reachedStage: 'director', projectId: 'p-first' })
  writer.setState({ sceneManifest: manifest as never, shots: SHOTS(), error: null })
  director.setState({ projectId: 'p-first', nodes: [], edges: [] })
  seed(true)
  await enterDirector({ reset: true })
  await waitForSaves()
  db.positionWrites.length = 0
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('보드 · 콘티에서 더한 샷 카드의 첫 자리(결정 14)', () => {
  // 왜: 통합 확인 place-5 · place-6 — 콘티에서 더한 샷 카드가 Director 에서 씬 1 줄 맨 아래에 놓였다가, 자리를 저장하지 않아 다시 열자 (740,1552)로 옮겨졌다.
  it('Storyboard · 콘티의 [+ 샷 추가]로 더한 샷 카드는 Director 에 처음 놓인 자리가 저장되어, 다시 열어도 같은 자리에 있다', async () => {
    const added = await addOnBoard()
    await enterDirector({ reset: false })
    const placed = positions()
    for (const [id, position] of Object.entries(SAVED)) expect(placed[id]).toEqual(position)
    await waitForSaves()
    // 그 카드 하나의 자리만 저장한다.
    expect(db.positionWrites).toEqual([added])
    await enterDirector({ reset: true })
    expect(positions()[added]).toEqual(placed[added])
    for (const [id, position] of Object.entries(SAVED)) expect(positions()[id]).toEqual(position)
  })

  // 왜: Director 를 안 거치고 프로젝트를 다시 열면 카드가 넓은 기본 간격 자리에 먼저 놓인다 — 그대로 저장하면 떨어진 자리가 굳는다(혼자 정한 것 14b).
  it('더한 샷을 Director 에서 보기 전에 다시 열어도, 그 카드는 저장된 배치의 그 씬 줄 맨 아래에 놓이고 그 자리가 저장된다', async () => {
    const added = await addOnBoard()
    await enterDirector({ reset: true })
    const placed = positions()
    // 씬 1 줄(샷 1 · 2 와 같은 x) 맨 아래 — 샷 2 보다 아래.
    expect(placed[added].x).toBe(SAVED.sh_01_02.x)
    expect(placed[added].y).toBeGreaterThan(SAVED.sh_01_02.y)
    for (const [id, position] of Object.entries(SAVED)) expect(placed[id]).toEqual(position)
    await waitForSaves()
    expect(db.positionWrites).toEqual([added])
    await enterDirector({ reset: true })
    expect(positions()[added]).toEqual(placed[added])
  })

  // 왜: 저장된 자리가 하나도 없으면 처음 정렬이 다 놓고 저장한다 — 카드 하나만 저장하면 처음 정렬이 "저장된 자리가 있다"고 보고 건너뛴다(혼자 정한 것 14a).
  it('저장된 씬 · 샷 자리가 하나도 없는 프로젝트에서는 더한 샷 카드의 자리도 저장하지 않는다', async () => {
    seed(false)
    await addOnBoard()
    await enterDirector({ reset: true })
    await waitForSaves()
    expect(db.positionWrites).toEqual([])
  })

  // 왜: 검토 rev-director-r2 2-1 — 아직 자리를 안 정한 다른 새 카드를 지금 자리로 세어, 한 씬에 새 카드가 둘이면 서로를 밀어 새 카드 수만큼 빈 줄이 생긴 채 저장됐다(혼자 정한 것 14d).
  it('한 씬에 더한 샷 카드가 둘 이상이면 그 씬 줄 맨 아래부터 보드 순서대로 빈 줄 없이 차례로 놓이고, 각 자리가 저장된다 — 다른 카드는 그대로', async () => {
    const first = await addOnBoard()
    const second = (await writer.getState().addShot('sc_01', { afterShotId: first, origin: 'board' }))!
    manual.add(second)
    await enterDirector({ reset: false })
    const placed = positions()
    // 한 줄 = 그 씬 저장된 줄 간격(샷 1 → 샷 2, 14h — 통합 확인 d-qa2 4번 전에는 넉넉한 카드 높이 + 줄 간격이었다).
    const step = SAVED.sh_01_02.y - SAVED.sh_01_01.y
    // 씬 1 줄(샷 2 와 같은 x): 샷 2 바로 밑에 첫째, 그 바로 밑에 둘째.
    expect(placed[first]).toEqual({ x: SAVED.sh_01_02.x, y: SAVED.sh_01_02.y + step })
    expect(placed[second]).toEqual({ x: SAVED.sh_01_02.x, y: SAVED.sh_01_02.y + step * 2 })
    for (const [id, position] of Object.entries(SAVED)) expect(placed[id]).toEqual(position)
    await waitForSaves()
    expect([...db.positionWrites].sort()).toEqual([first, second].sort())
    await enterDirector({ reset: true })
    expect(positions()[first]).toEqual(placed[first])
    expect(positions()[second]).toEqual(placed[second])
  })

  // 왜: 검토 rev-director-r2 3-2 — 이번 배포 전에 콘티로 더하고 영상까지 만든 샷(샷 자리는 DB 에 없고 영상 Take 자리는 있음)을 운영에서 처음 열면,
  //   첫 자리가 샷 카드만 씬 줄 맨 아래로 옮겨 저장해 영상 카드와 갈린 채 굳었다. 그런 샷은 이번 묶음 전처럼 두고 아무것도 저장하지 않는다(혼자 정한 것 14f).
  it('영상 카드가 이미 있는 사람이 더한 샷은 첫 자리를 정하거나 저장하지 않고 지금처럼 둔다', async () => {
    const added = await addOnBoard()
    const take = {
      id: 'clip-old-1', shot_id: added, take_number: 1, take_label: null, override: null, canvas_position: { x: 1016, y: 1600 },
      is_final: false, url: 'https://media.test/old-take.mp4', thumbnail_url: null, status: 'completed',
      latestJobId: null, latestJobStatus: null, latestJobError: null, latestAttemptAt: null,
      last_attempt_status: null, last_attempt_error: null, last_attempt_at: null, created_at: null, updated_at: null,
    }
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => (String(input).startsWith('/api/director/video-takes') ? Response.json({ takes: [take] }) : Response.json({ ok: true }))))
    // 다른 브라우저로 처음 연다(로컬 자리 없음) — 동기화가 카드를 놓은 뒤 저장된 자리를 읽는다.
    director.getState().reset()
    director.setState({ projectId: 'p-first' })
    const d = director.getState()
    for (const s of manifest.scenes) {
      const id = d.addSceneNode(nextScenePosition(director.getState()), s.sceneId)
      d.updateNodeData<'scene'>(id, { writerSceneId: s.sceneId })
    }
    for (const s of writer.getState().shots) addWriterShotNode(s, manifest)
    const synced = positions()[added]
    await director.getState().hydrateFromDb('p-first')
    const card = director.getState().nodes.find((node) => isShotData(node.data) && node.data.writerShotId === added)!
    const video = director.getState().nodes.find((node) => node.data.kind === 'video' && (node.data as { parentShotNodeId?: string }).parentShotNodeId === card.id)
    expect(video?.position).toEqual({ x: 1016, y: 1600 })
    expect(positions()[added]).toEqual(synced)
    await waitForSaves()
    expect(db.positionWrites).not.toContain(added)
  })

  // 왜: 검토 rev-director-r2 3-3 — 첫 자리에서 뺀 옛 샷(영상 카드 있음)이 다른 브라우저의 넓은 기본 간격 자리(먼 곳)에 있으면, 같은 씬 새 카드가 그 밑으로 가
  //   그 먼 자리가 저장됐다. 저장된 줄은 그린 카드 크기로 촘촘하고 기본 간격은 넓어, 줄이 많을수록 기본 자리가 멀어진다(혼자 정한 것 14g).
  it('첫 자리를 정할 때 DB 에 자리가 없는 샷은 높이 셈에 넣지 않고 겹침만 피한다 — 영상 있는 옛 샷이 먼 기본 자리에 있으면 새 샷은 저장된 줄 바로 밑, 바로 밑에 있으면 그 밑', async () => {
    // 씬 1 = 저장된 파이프라인 샷 넷(그린 카드 높이 300 으로 촘촘히 정렬) + 배포 전에 더해 영상까지 만든 X + 새로 더한 Y.
    const pipeline = ['sh_01_01', 'sh_01_02', 'sh_01_03', 'sh_01_04'].map((id, index) => shot(id, 'sc_01', index))
    writer.setState({ shots: [...pipeline, shot('sh_02_05', 'sc_02', 4)] })
    db.shotPositions = new Map([...pipeline.map((s, index): [string, XYPosition] => [s.shotId, { x: 640, y: 80 + index * 356 }]), ['sh_02_05', { x: 1280, y: 80 }]])
    const oldShot = (await writer.getState().addShot('sc_01', { afterShotId: 'sh_01_04', origin: 'board' }))!
    const newShot = (await writer.getState().addShot('sc_01', { afterShotId: oldShot, origin: 'board' }))!
    manual.add(oldShot)
    manual.add(newShot)
    const savedBottom = 80 + 3 * 356 + 300
    const take = {
      id: 'clip-old-x', shot_id: oldShot, take_number: 1, take_label: null, override: null, canvas_position: { x: 1016, y: savedBottom + NODE_ROW_GAP },
      is_final: false, url: 'https://media.test/old-x.mp4', thumbnail_url: null, status: 'completed',
      latestJobId: null, latestJobStatus: null, latestJobError: null, latestAttemptAt: null,
      last_attempt_status: null, last_attempt_error: null, last_attempt_at: null, created_at: null, updated_at: null,
    }
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => (String(input).startsWith('/api/director/video-takes') ? Response.json({ takes: [take] }) : Response.json({ ok: true }))))
    // 다른 브라우저로 처음 연다 — 동기화가 넓은 기본 간격으로 카드를 놓고, 화면이 그린 카드 크기를 잰 뒤, 저장된 자리를 읽는다.
    director.getState().reset()
    director.setState({ projectId: 'p-first' })
    const d = director.getState()
    for (const s of manifest.scenes) {
      const id = d.addSceneNode(nextScenePosition(director.getState()), s.sceneId)
      d.updateNodeData<'scene'>(id, { writerSceneId: s.sceneId })
    }
    for (const s of writer.getState().shots) addWriterShotNode(s, manifest)
    const pipelineIds = new Set(pipeline.map((s) => s.shotId))
    director.setState((s) => ({ nodes: s.nodes.map((node) => (isShotData(node.data) && pipelineIds.has(node.data.writerShotId ?? '') ? { ...node, measured: { width: 280, height: 300 } } : node)) }))
    const oldDefault = positions()[oldShot]
    expect(oldDefault.y).toBeGreaterThan(savedBottom + NODE_ROW_GAP + UNMEASURED_NODE_SIZE.shot.height + NODE_ROW_GAP)
    await director.getState().hydrateFromDb('p-first')
    // 먼 기본 자리의 옛 샷은 그대로(3-2), 새 샷은 저장된 줄 바로 밑.
    expect(positions()[oldShot]).toEqual(oldDefault)
    expect(positions()[newShot]).toEqual({ x: 640, y: savedBottom + NODE_ROW_GAP })
    await waitForSaves()
    expect(db.positionWrites).toEqual([newShot])

    // 같은 브라우저처럼 옛 샷이 저장된 줄 바로 밑에 있으면 — 새 샷은 겹치지 않게 그 밑.
    const nodes = director.getState().nodes.map((node) => (isShotData(node.data) && node.data.writerShotId === oldShot ? { ...node, position: { x: 640, y: savedBottom + NODE_ROW_GAP } } : node))
    const newNode = nodes.find((node) => isShotData(node.data) && node.data.writerShotId === newShot)!
    const placed = firstPlacements({
      nodes,
      anySaved: true,
      unsavedAddedShotIds: new Set([oldShot, newShot]),
      savedShotIds: new Set([...pipelineIds, 'sh_02_05']),
      order: writer.getState().shots.map((s) => s.shotId),
      skip: new Set(),
      sizing: {},
    })
    expect(placed.get(newNode.id)).toEqual({ x: 640, y: savedBottom + NODE_ROW_GAP + UNMEASURED_NODE_SIZE.shot.height + NODE_ROW_GAP })
  })

  // 왜: 자리가 저장되지 않은 옛 프로젝트의 파이프라인 카드가 한꺼번에 옮겨지거나 저장되지 않게 — 사람이 더한 샷만 맡는다(혼자 정한 것 14c).
  it('자리가 저장되지 않은 파이프라인 샷 카드는 옮기지도 저장하지도 않는다', async () => {
    db.shotPositions.delete('sh_01_02')
    await enterDirector({ reset: true })
    const before = positions().sh_01_02
    await waitForSaves()
    expect(db.positionWrites).toEqual([])
    await enterDirector({ reset: true })
    expect(positions().sh_01_02).toEqual(before)
  })
})

describe('카드가 그려지기 전에 정하는 첫 자리(통합 확인 d-qa2 4번)', () => {
  /** 저장된 자리로 씬 · 샷을 깔고, 콘티에서 더한 샷을 넣은 뒤 Director 를 새로 연다(카드가 아직 그려지지 않았다 — 크기를 모른다). */
  async function openFresh(format: 'vertical_9:16' | 'horizontal_16:9', rows: Record<string, { scene: string; at: XYPosition }>, scenes: Record<string, XYPosition>, adds: Array<{ scene: string; after: string }>) {
    useProjectFormatStore.setState({ format })
    writer.setState({ shots: Object.entries(rows).map(([shotId, row], index) => shot(shotId, row.scene, index)) })
    db.shotPositions = new Map(Object.entries(rows).map(([shotId, row]) => [shotId, row.at]))
    db.scenePositions = new Map(Object.entries(scenes))
    const added: string[] = []
    for (const add of adds) {
      const id = (await writer.getState().addShot(add.scene, { afterShotId: add.after === '$prev' ? added.at(-1)! : add.after, origin: 'board' }))!
      manual.add(id)
      added.push(id)
    }
    db.positionWrites.length = 0
    await enterDirector({ reset: true })
    return added
  }
  afterEach(() => {
    useProjectFormatStore.setState({ format: null })
  })

  // 왜: 통합 확인 4번(9:16 사본 f11cc19a) — 씬 2 샷 4 · 5 · 6 이 80 · 520 · 960 인데 콘티에서 더한 샷 7 · 8 이 1696 · 2432 에 저장됐다.
  //   Director 를 새로 열면 카드가 그려지기 전에 첫 자리를 정해 모든 카드를 넉넉한 크기(9:16 샷 680)로 셌다(혼자 정한 것 14h).
  it('Director 를 새로 열어 카드가 그려지기 전에도, 콘티에서 더한 샷은 그 씬 저장된 줄 간격대로 빈 칸 없이 마지막 줄 다음 줄들에 놓이고 저장된다 — 세로 9:16', async () => {
    const [seven, eight] = await openFresh(
      'vertical_9:16',
      {
        sh_01_01: { scene: 'sc_01', at: { x: 436, y: 80 } }, sh_01_02: { scene: 'sc_01', at: { x: 436, y: 520 } }, sh_01_03: { scene: 'sc_01', at: { x: 436, y: 960 } },
        sh_02_04: { scene: 'sc_02', at: { x: 1212, y: 80 } }, sh_02_05: { scene: 'sc_02', at: { x: 1212, y: 520 } }, sh_02_06: { scene: 'sc_02', at: { x: 1212, y: 960 } },
      },
      { sc_01: { x: 76, y: 80 }, sc_02: { x: 852, y: 80 } },
      [{ scene: 'sc_02', after: 'sh_02_06' }, { scene: 'sc_02', after: '$prev' }],
    )
    expect(positions()[seven]).toEqual({ x: 1212, y: 1400 })
    expect(positions()[eight]).toEqual({ x: 1212, y: 1840 })
    await waitForSaves()
    expect([...db.positionWrites].sort()).toEqual([seven, eight].sort())
    await enterDirector({ reset: true })
    expect(positions()[seven]).toEqual({ x: 1212, y: 1400 })
    expect(positions()[eight]).toEqual({ x: 1212, y: 1840 })
  })

  // 왜: 가로 16:9 도 넉넉한 높이(480)로 세면 빈 칸이 생긴다. 저장된 줄이 하나뿐인 씬은 간격을 잴 수 없어 그 화면 비율의 보통 카드 크기로 센다(혼자 정한 것 14h).
  it('가로 16:9 도 그 씬 저장된 줄 간격대로 놓고, 저장된 줄이 하나뿐인 씬은 그 화면 비율의 보통 카드 크기로 센다', async () => {
    const [inFirst, inSecond] = await openFresh(
      'horizontal_16:9',
      {
        sh_01_01: { scene: 'sc_01', at: { x: 640, y: 80 } }, sh_01_02: { scene: 'sc_01', at: { x: 640, y: 423 } }, sh_01_03: { scene: 'sc_01', at: { x: 640, y: 766 } },
        sh_02_04: { scene: 'sc_02', at: { x: 1280, y: 80 } },
      },
      { sc_01: { x: 280, y: 80 }, sc_02: { x: 920, y: 80 } },
      [{ scene: 'sc_01', after: 'sh_01_03' }, { scene: 'sc_02', after: 'sh_02_04' }],
    )
    expect(positions()[inFirst]).toEqual({ x: 640, y: 766 + 343 })
    expect(positions()[inSecond]).toEqual({ x: 1280, y: 80 + 343 })
  })
})

describe('끌어 놓은 카드의 자리 저장을 기다리는 사이의 다시 읽기(검토 rev-director-r2 2-3)', () => {
  /** 콘티에서 더한 샷의 카드를 동기화처럼 만든다 — 자리는 아직 DB 에 없다. */
  async function unsavedAddedCard(): Promise<{ shotId: string; nodeId: string }> {
    const shotId = await addOnBoard()
    const nodeId = addWriterShotNode(writer.getState().shots.find((s) => s.shotId === shotId)!, manifest)!
    return { shotId, nodeId }
  }
  /** 사람이 카드를 끌어 놓는다(놓을 때 자리 저장을 건다 — 화면의 끌기 끝과 같은 길). */
  function drop(nodeId: string, position: XYPosition) {
    director.setState((s) => ({ nodes: s.nodes.map((node) => (node.id === nodeId ? { ...node, position } : node)) }))
    director.getState().persistNodePosition(nodeId)
  }
  const DROPPED: XYPosition = { x: 1640, y: 1200 }

  // 왜: "저장을 기다리는 카드" 표시를 저장 요청 전에 지워, 요청이 오가는 사이 다른 일(생성 작업 끝 등)로 다시 읽으면 카드가 씬 줄 맨 아래로 튀고
  //   그 자리로 덮어 저장됐다(혼자 정한 것 14e).
  it('Director 에서 끌어 놓은 더한 샷 카드는, 자리 저장 요청이 오가는 사이 다시 읽어도 첫 자리로 되돌아가지 않고 놓은 자리가 저장된다', async () => {
    const { shotId, nodeId } = await unsavedAddedCard()
    let openWrite!: (gate: 'ok' | 'fail') => void
    db.holdShotWrites = new Promise((resolve) => { openWrite = resolve })
    drop(nodeId, DROPPED)
    await new Promise((resolve) => setTimeout(resolve, 600))
    await director.getState().hydrateFromDb('p-first')
    expect(positions()[shotId]).toEqual(DROPPED)
    openWrite('ok')
    db.holdShotWrites = null
    await waitForSaves()
    expect(db.shotPositions.get(shotId)).toEqual(DROPPED)
    expect(db.positionWrites).toEqual([shotId])
  })

  // 왜: 놓은 직후 시작한 다시 읽기가 아직 자리 없는 행을 읽고, 그 자리 저장이 끝난 뒤에야 끝날 수 있다 — 그때는 표시가 이미 풀려 있어 카드를 첫 자리로 옮겼다(혼자 정한 것 14e).
  it('놓기 직후 시작한 다시 읽기가 그 자리 저장보다 늦게 끝나도, 끌어 놓은 더한 샷 카드를 첫 자리로 되돌리지 않는다', async () => {
    const { shotId, nodeId } = await unsavedAddedCard()
    drop(nodeId, DROPPED)
    let openReads!: () => void
    db.holdReads = new Promise((resolve) => { openReads = resolve })
    const slowRead = director.getState().hydrateFromDb('p-first')
    db.holdReads = null
    await waitForSaves()
    expect(db.shotPositions.get(shotId)).toEqual(DROPPED)
    openReads()
    await slowRead
    expect(positions()[shotId]).toEqual(DROPPED)
    await waitForSaves()
    expect(db.shotPositions.get(shotId)).toEqual(DROPPED)
    expect(db.positionWrites).toEqual([shotId])
  })

  // 왜: 앞선 끌기의 저장이 끝날 때 표시를 지우면, 그 뒤에 다시 끈 자리가 아직 저장 전인데도 처음 정렬 · 첫 자리가 덮을 수 있다. 실패한 저장이 표시를 남기면 처음 정렬이 계속 막힌다(혼자 정한 것 14e).
  it('"저장을 기다리는 카드" 표시는 그 카드를 마지막으로 끈 자리의 저장 요청이 끝나야(실패해도) 풀린다 — 앞선 저장이 끝나도 남는다', async () => {
    const { nodeId } = await unsavedAddedCard()
    let openFirst!: (gate: 'ok' | 'fail') => void
    db.holdShotWrites = new Promise((resolve) => { openFirst = resolve })
    drop(nodeId, DROPPED)
    await new Promise((resolve) => setTimeout(resolve, 600))
    let openSecond!: (gate: 'ok' | 'fail') => void
    db.holdShotWrites = new Promise((resolve) => { openSecond = resolve })
    drop(nodeId, { x: 1640, y: 1800 })
    openFirst('ok')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(hasPendingDirectorPositionSaves()).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(hasPendingDirectorPositionSaves()).toBe(true)
    openSecond('fail')
    db.holdShotWrites = null
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(hasPendingDirectorPositionSaves()).toBe(false)
  })
})
