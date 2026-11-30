// Director 채팅으로 넣은 샷 카드의 자리가 저장되어, 프로젝트를 다시 열어도 넣은 직후와 같은 자리에 있는지 검사한다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { XYPosition } from '@xyflow/react'
import type { Scene, Shot } from '@/types'

// 자리만 들고 있는 가짜 DB — 샷 · 씬의 canvas_position 과 샷 넣기를 적는다.
const db = vi.hoisted(() => ({
  shotPositions: new Map<string, { x: number; y: number }>(),
  scenePositions: new Map<string, { x: number; y: number }>(),
  inserts: [] as Array<Record<string, unknown>>,
  /** 다시 열 때 읽는 샷 행 — 시험 본문이 Writer 샷으로 채운다(목 공장에서 store 를 불러오면 서로 기다려 멈춘다). */
  shotRows: (() => []) as () => unknown[],
}))
vi.mock('@/lib/chat-persistence', () => ({ saveChatMessage: vi.fn(), saveChatTrace: vi.fn(), saveChatTracePatch: vi.fn(), loadLatestChatTrace: vi.fn() }))
vi.mock('@/lib/generation-jobs-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/generation-jobs-client')>(),
  pollGenerationJob: vi.fn(async () => 'https://media.test/rough.png'),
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
          if (op === 'update' && position && table === 'shots') db.shotPositions.set(String(filters.shot_id), position)
          if (op === 'update' && position && table === 'scenes') db.scenePositions.set(String(filters.scene_id), position)
          if (op === 'select' && table === 'scenes') {
            const rows = [...db.scenePositions].map(([scene_id, canvas_position]) => ({ scene_id, canvas_position, stage: null }))
            return Promise.resolve({ data: rows, error: null }).then(resolve, reject)
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject)
        },
      }
      return {
        insert: async (row: Record<string, unknown>) => { if (table === 'shots') db.inserts.push(row); return { error: null } },
        update: (next: Record<string, unknown>) => { op = 'update'; patch = next; return query },
        delete: () => { op = 'delete'; return query },
        select: () => { op = 'select'; return query },
      }
    },
  }),
}))
// 다시 열 때 읽는 샷 행 — 지금 Writer 샷과 저장된 자리(db.shotRows).
vi.mock('@/lib/shots-cache', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/shots-cache')>(),
  invalidateShots: vi.fn(async () => undefined),
  loadShotsResult: vi.fn(async () => ({ data: db.shotRows(), error: null })),
}))

import { useGlobalChatStore as chat } from '@/stores/global-chat-store'
import { useProjectStore as project } from '@/stores/project-store'
import { nextScenePosition, useDirectorCanvasStore as director } from '@/stores/director-store'
import { useWriterStore as writer } from '@/stores/writer-store'
import { useLocaleStore } from '@/stores/locale-store'
import { addWriterShotNode } from '@/lib/director/writer-shot-node'
import { isSceneData, isShotData, type DirectorNode } from '@/types/director'

const scene = (sceneId: string, sortOrder: number): Scene => ({
  sceneId, sortOrder, location: 'kitchen', timeOfDay: 'day', mood: 'tense', narrativeSummary: sceneId, originalTextQuote: '',
  charactersPresent: ['park_su_min'], estimatedDurationSeconds: 10,
})
const shot = (shotId: string, sceneId: string, sortOrder: number): Shot => ({
  shotId, sceneId, sortOrder, shotType: 'MS', actionDescription: shotId, characters: ['park_su_min'], durationSeconds: 5, generationMethod: 'T2V', dialogueLines: [],
  camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }, lighting: { position: 'front', brightness: 50, colorTemp: 5000 },
})
// 운영 903c010a 와 같은 보드(씬 1 = 샷 1 · 2, 씬 2 = 샷 3) — 저장된 자리는 [자동 정렬] 뒤처럼 촘촘하다.
const manifest = { scenes: [scene('sc_01', 0), scene('sc_02', 1)], characters: [], locations: [] }
const SHOTS = () => [shot('sh_01_01', 'sc_01', 0), shot('sh_01_02', 'sc_01', 1), shot('sh_02_03', 'sc_02', 2)]
const SAVED: Record<string, XYPosition> = {
  sc_01: { x: 360, y: 80 }, sh_01_01: { x: 640, y: 80 }, sh_01_02: { x: 640, y: 560 },
  sc_02: { x: 1000, y: 80 }, sh_02_03: { x: 1280, y: 80 },
}

/** 카드 자리 — Storyboard 샷 · 씬 id 로. */
function positions(): Record<string, XYPosition> {
  const out: Record<string, XYPosition> = {}
  for (const node of director.getState().nodes) {
    const key = isShotData(node.data) ? node.data.writerShotId : isSceneData(node.data) ? node.data.writerSceneId : null
    if (key) out[key] = { ...node.position }
  }
  return out
}

/** 프로젝트를 다시 열 때와 같은 순서 — 캔버스를 비우고(switchProject → reset), 동기화가 씬 · 샷 카드를 처음 자리 규칙으로 만든 뒤(Pass 1 · 2), 저장된 자리를 읽는다(Pass 2.5). */
async function reopen() {
  director.getState().reset()
  const d = director.getState()
  for (const s of manifest.scenes) {
    const id = d.addSceneNode(nextScenePosition(director.getState()), s.sceneId)
    d.updateNodeData<'scene'>(id, { writerSceneId: s.sceneId })
  }
  for (const s of writer.getState().shots) addWriterShotNode(s, manifest)
  await director.getState().hydrateFromDb('p-place')
}

db.shotRows = () => writer.getState().shots.map((s) => ({
  shot_id: s.shotId, scene_id: s.sceneId, sort_order: s.sortOrder,
  canvas_position: db.shotPositions.get(s.shotId) ?? null, storyboard_image: null, rough_storyboard: null,
}))

beforeEach(() => {
  vi.clearAllMocks()
  db.inserts.length = 0
  db.shotPositions = new Map(SHOTS().map((s) => [s.shotId, SAVED[s.shotId]]))
  db.scenePositions = new Map(manifest.scenes.map((s) => [s.sceneId, SAVED[s.sceneId]]))
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: { body?: unknown }) => {
    const url = String(input)
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null
    if (url.startsWith('/api/director/chat')) {
      return Response.json({ reply: '씬 2 · 샷 3 앞에 수민이 핸드폰을 집어드는 샷을 추가했어요.', updates: [{ type: 'addShot', sceneId: nodeOf('sc_02')?.id, story: '수민이 바닥의 휴대폰을 집어 든다.', beforeShotId: nodeOf('sh_02_03')?.id }] })
    }
    if (url.startsWith('/api/writer/rough-storyboard')) return Response.json({ ok: true, data: { submitted: (body?.shotIds ?? []).map((shotId: string) => ({ shotId, jobId: `job-${shotId}` })), skipped: [] } })
    if (url.startsWith('/api/director/video-takes')) return Response.json({ takes: [] })
    return Response.json({ ok: true })
  }))
  chat.getState().reset()
  project.getState().resetProject()
  project.setState({ currentStage: 'director', reachedStage: 'director', projectId: 'p-place', projectLocale: 'ko', projectLocaleLocked: true })
  useLocaleStore.setState({ locale: 'ko' })
  writer.setState({ sceneManifest: manifest as never, shots: SHOTS(), error: null })
  // 저장된 자리 그대로 놓인 캔버스(다시 연 뒤 Pass 2.5 를 마친 모습).
  director.setState({ projectId: 'p-place', nodes: [], edges: [], selectedNodeId: null, realBatchBusy: false, videoBatchBusy: false })
  const d = director.getState()
  for (const s of manifest.scenes) {
    const id = d.addSceneNode(SAVED[s.sceneId], s.sceneId)
    d.updateNodeData<'scene'>(id, { writerSceneId: s.sceneId })
  }
  for (const s of SHOTS()) {
    const parent = nodeOf(s.sceneId)!
    const id = d.addShotNode(parent.id, SAVED[s.shotId], s.shotId)
    d.updateNodeData<'shot'>(id, { writerShotId: s.shotId })
  }
})
afterEach(() => {
  vi.unstubAllGlobals()
})

function nodeOf(writerId: string): DirectorNode | undefined {
  return director.getState().nodes.find((node) => (isShotData(node.data) && node.data.writerShotId === writerId) || (isSceneData(node.data) && node.data.writerSceneId === writerId))
}

describe('채팅으로 넣은 샷 카드의 자리(통합 QA 2026-12-01)', () => {
  // 왜: 통합 QA(개발 사본) — 넣은 직후에는 씬 2 줄 맨 아래였는데, 프로젝트 목록에서 다시 열자 같은 카드가 오른쪽 위 새 줄로 옮겨졌다.
  //   카드 자리를 저장하지 않아, 다시 열 때 동기화가 처음 자리 규칙으로 새로 놓았다(다른 카드는 저장된 자리로 돌아간다).
  it('채팅으로 넣은 샷 카드는 프로젝트를 다시 열어도 넣은 직후와 같은 자리에 있다', async () => {
    await chat.getState().sendMessage('샷3 앞에 수민이 핸드폰을 집어드는 샷 만들어줘')
    const placed = positions()
    expect(placed.sh_02_04).toBeDefined()
    // 다른 카드는 움직이지 않는다.
    for (const [id, position] of Object.entries(SAVED)) expect(placed[id]).toEqual(position)
    // 자리 저장은 끌기와 같이 잠깐 모아서 한다.
    await new Promise((resolve) => setTimeout(resolve, 700))
    await reopen()
    const reopened = positions()
    expect(reopened.sh_02_04).toEqual(placed.sh_02_04)
    for (const [id, position] of Object.entries(SAVED)) expect(reopened[id]).toEqual(position)
  })
})
