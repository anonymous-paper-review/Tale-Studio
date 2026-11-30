// Director 에서 Storyboard 샷을 지우면 보드 번호가 바로 당겨지고, 지운 샷 번호(id)를 새 샷에 다시 주지 않는지 검사한다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Scene, Shot } from '@/types'

const db = vi.hoisted(() => ({ deletedShots: [] as string[], failDelete: false, hold: null as null | Promise<void> }))
vi.mock('@/lib/shots-cache', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/shots-cache')>(), invalidateShots: vi.fn(async () => undefined) }))
// 샷 표 지우기만 적어 두는 가짜 DB — failDelete 면 지우기가 거절된다.
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: (table: string) => {
      let deleting = false
      const filters: Record<string, unknown> = {}
      const query = {
        eq: (key: string, value: unknown) => { filters[key] = value; return query },
        in: (key: string, value: unknown) => { filters[key] = value; return query },
        select: () => query,
        then: (resolve: (value: { data: unknown[]; error: { message: string } | null }) => unknown, reject?: (reason: unknown) => unknown) => {
          if (deleting && table === 'shots') {
            if (db.failDelete) return Promise.resolve({ data: [], error: { message: 'denied' } }).then(resolve, reject)
            // hold 가 있으면 지우기 저장이 그것이 풀릴 때까지 끝나지 않는다(지우는 동안의 틈을 본다).
            if (db.hold) return db.hold.then(() => { db.deletedShots.push(...(filters.shot_id as string[])); return { data: [], error: null } }).then(resolve, reject)
            db.deletedShots.push(...(filters.shot_id as string[]))
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject)
        },
      }
      return {
        insert: async () => ({ error: null }),
        update: () => query,
        delete: () => { deleting = true; return query },
        select: () => query,
      }
    },
  }),
}))

import { useProjectStore as project } from '@/stores/project-store'
import { useDirectorCanvasStore as director } from '@/stores/director-store'
import { useWriterStore as writer } from '@/stores/writer-store'
import { boardNodeNames } from '@/features/director/node-label'
import { addWriterShotNode } from '@/lib/director/writer-shot-node'
import { isShotData } from '@/types/director'

const scene = (sceneId: string, sortOrder: number): Scene => ({
  sceneId, sortOrder, location: 'kitchen', timeOfDay: 'day', mood: 'tense', narrativeSummary: sceneId, originalTextQuote: '',
  charactersPresent: [], estimatedDurationSeconds: 10,
})
const shot = (shotId: string, sceneId: string, sortOrder: number): Shot => ({
  shotId, sceneId, sortOrder, shotType: 'MS', actionDescription: shotId, characters: [], durationSeconds: 5, generationMethod: 'T2V', dialogueLines: [],
  camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }, lighting: { position: 'front', brightness: 50, colorTemp: 5000 },
})
// 씬 1 = 샷 1 · 2, 씬 2 = 샷 3 · 4.
const manifest = { scenes: [scene('sc_01', 0), scene('sc_02', 1)], characters: [], locations: [] }
const SHOTS = () => [shot('sh_01_01', 'sc_01', 0), shot('sh_01_02', 'sc_01', 1), shot('sh_02_03', 'sc_02', 2), shot('sh_02_04', 'sc_02', 3)]
const nodeIds: Record<string, string> = {}

beforeEach(() => {
  db.deletedShots.length = 0
  db.failDelete = false
  db.hold = null
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true })))
  project.getState().resetProject()
  project.setState({ currentStage: 'director', reachedStage: 'director', projectId: 'p-del' })
  writer.setState({ sceneManifest: manifest as never, shots: SHOTS(), error: null })
  director.setState({ projectId: 'p-del', nodes: [], edges: [] })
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
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const label = (shotId: string) => boardNodeNames(writer.getState().sceneManifest, writer.getState().shots, 'ko').shots.get(shotId)?.label

describe('Director 에서 샷 지우기 — 번호 당기기(오너 2026-12-01 "밀거나 땡기기")', () => {
  // 왜: Director 지우기는 샷 표 행만 지우고 Writer 쪽 샷 목록을 두어, 보드 번호(그 목록으로 센다)가 다시 읽기 전까지 안 당겨졌다.
  it('Director 에서 샷 2 를 지우면 원래 샷 3 이 바로 샷 2 가 된다', async () => {
    expect(label('sh_02_03')).toBe('씬 2 · 샷 3')
    await director.getState().deleteNode(nodeIds.sh_01_02)
    expect(db.deletedShots).toEqual(['sh_01_02'])
    expect(writer.getState().shots.map((s) => s.shotId)).toEqual(['sh_01_01', 'sh_02_03', 'sh_02_04'])
    expect(label('sh_02_03')).toBe('씬 2 · 샷 2')
    expect(label('sh_02_04')).toBe('씬 2 · 샷 3')
  })

  // 왜: 지운 샷의 러프 작업이 아직 돌면 완료가 그 번호(id)로 써진다 — 같은 id 의 새 샷에 지운 샷 그림이 앉는다(2026-11-02 리뷰 R1, Writer 지우기와 같은 규칙).
  it('Director 에서 지운 샷 번호(id)는 그 씬에 새로 더하는 샷에 다시 주지 않는다', async () => {
    await director.getState().deleteNode(nodeIds.sh_02_04)
    const added = await writer.getState().addShot('sc_02', { afterShotId: 'sh_02_03' })
    expect(added).not.toBe('sh_02_04')
    expect(added).toBe('sh_02_05')
  })

  // 왜: 카드는 먼저 지우고 Writer 쪽 목록은 지우기가 저장된 뒤에 빼는데, 그 사이 동기화가 다시 돌면 "카드 없는 Writer 샷"으로 보고
  //   카드를 다시 만들어 지운 샷 카드가 남았다(검토 6 — 예: Take 가 여럿인 샷을 지우는 동안 다른 샷 러프가 끝나 목록이 바뀔 때).
  it('Director 에서 샷을 지우는 동안 동기화가 다시 돌아도 지운 샷 카드를 다시 만들지 않는다', async () => {
    let release!: () => void
    db.hold = new Promise<void>((resolve) => { release = resolve })
    const pending = director.getState().deleteNode(nodeIds.sh_01_02)
    await new Promise((resolve) => setTimeout(resolve, 0))
    // 동기화(Pass 2)가 그 사이 도는 것과 같다 — Writer 목록에는 아직 sh_01_02 가 있고 카드는 없다.
    const shot = writer.getState().shots.find((s) => s.shotId === 'sh_01_02')!
    expect(addWriterShotNode(shot, manifest)).toBeNull()
    release()
    await pending
    expect(director.getState().nodes.some((node) => isShotData(node.data) && node.data.writerShotId === 'sh_01_02')).toBe(false)
    expect(writer.getState().shots.map((s) => s.shotId)).toEqual(['sh_01_01', 'sh_02_03', 'sh_02_04'])
  })

  // 왜: 지우기가 저장되지 못했으면 샷은 그대로 있다 — 목록에서만 빼면 번호가 실제와 어긋난다.
  it('지우기가 저장되지 못하면 Writer 쪽 샷 목록과 번호도 그대로 둔다', async () => {
    db.failDelete = true
    await expect(director.getState().deleteNode(nodeIds.sh_01_02)).rejects.toBeTruthy()
    expect(writer.getState().shots.map((s) => s.shotId)).toEqual(['sh_01_01', 'sh_01_02', 'sh_02_03', 'sh_02_04'])
    expect(label('sh_02_03')).toBe('씬 2 · 샷 3')
  })
})
