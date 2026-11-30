// 샷을 끼워 넣을 때 뒤 샷 자리 밀기가 다 저장된 뒤에만 새 샷을 넣고, 어느 한쪽이 실패하면 되돌려 같은 순서 값이 둘 생기지 않는지 검사한다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Scene, Shot } from '@/types'

const db = vi.hoisted(() => ({
  ops: [] as string[],
  orders: new Map<string, number>(),
  failUpdate: null as null | { shotId: string; order: number },
  failInsert: false,
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/shots-cache', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/shots-cache')>(), invalidateShots: vi.fn(async () => undefined) }))
// 샷 표의 순서 값만 들고 있는 가짜 DB — 밀기(update sort_order)와 넣기(insert)의 차례를 적는다.
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: (table: string) => {
      let patch: Record<string, unknown> | null = null
      const filters: Record<string, unknown> = {}
      const query = {
        eq: (key: string, value: unknown) => { filters[key] = value; return query },
        in: (key: string, value: unknown) => { filters[key] = value; return query },
        select: () => query,
        then: (resolve: (value: { data: null; error: { message: string } | null }) => unknown, reject?: (reason: unknown) => unknown) => {
          if (table === 'shots' && patch && 'sort_order' in patch) {
            const shotId = String(filters.shot_id)
            const order = Number(patch.sort_order)
            if (db.failUpdate && db.failUpdate.shotId === shotId && db.failUpdate.order === order) {
              return Promise.resolve({ data: null, error: { message: 'denied' } }).then(resolve, reject)
            }
            db.ops.push(`update ${shotId}→${order}`)
            db.orders.set(shotId, order)
          }
          return Promise.resolve({ data: null, error: null }).then(resolve, reject)
        },
      }
      return {
        insert: async (row: Record<string, unknown>) => {
          if (table !== 'shots') return { error: null }
          if (db.failInsert) return { error: { message: 'denied' } }
          db.ops.push(`insert ${String(row.shot_id)}@${String(row.sort_order)}`)
          db.orders.set(String(row.shot_id), Number(row.sort_order))
          return { error: null }
        },
        update: (next: Record<string, unknown>) => { patch = next; return query },
        delete: () => query,
        select: () => query,
      }
    },
  }),
}))

import { toast } from 'sonner'
import { useWriterStore } from '@/stores/writer-store'
import { useProjectStore } from '@/stores/project-store'
import { useLocaleStore } from '@/stores/locale-store'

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
const savedOrders = () => Object.fromEntries([...db.orders].sort(([a], [b]) => a.localeCompare(b)))
const ORIGINAL = { sh_01_01: 0, sh_01_02: 1, sh_02_03: 2, sh_02_04: 3 }

beforeEach(() => {
  vi.clearAllMocks()
  db.ops.length = 0
  db.orders = new Map(Object.entries(ORIGINAL))
  db.failUpdate = null
  db.failInsert = false
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true })))
  useLocaleStore.setState({ locale: 'en' })
  useProjectStore.setState({ projectId: 'p-shift', currentStage: 'writer' })
  useWriterStore.setState({ sceneManifest: manifest as never, shots: SHOTS(), error: null })
})
afterEach(() => {
  useWriterStore.getState().reset()
  vi.unstubAllGlobals()
})

describe('샷 끼워 넣기의 자리 밀기 저장(검토 rev-director 9)', () => {
  // 왜: 정상 경로 고정 — 밀기를 먼저 다 저장하고 넣으면, 어느 순간에도 새 샷과 원래 샷이 같은 순서 값을 갖지 않는다.
  it('뒤 샷 자리를 다 민 뒤에 새 샷을 넣어, 저장된 순서 값이 겹치지 않는다', async () => {
    const added = await useWriterStore.getState().addShot('sc_02', { afterShotId: null })
    expect(added).toBe('sh_02_05')
    expect(db.ops.at(-1)).toBe('insert sh_02_05@2')
    expect(db.ops.slice(0, 2).sort()).toEqual(['update sh_02_03→3', 'update sh_02_04→4'])
    const values = Object.values(savedOrders())
    expect(new Set(values).size).toBe(values.length)
  })

  // 왜: 예전에는 넣은 뒤 밀기 결과를 보지 않아, 밀기가 하나라도 실패하면 새 샷과 원래 샷이 같은 순서 값을 가진 채 성공으로 알렸다
  //   — 다시 열면 동점이라 새 샷이 원래 샷 뒤로 가 말한 번호와 달라질 수 있었다(검토 9, 권한 · 네트워크 거절 때).
  it('뒤 샷 자리 밀기가 하나라도 저장되지 못하면 새 샷을 넣지 않고, 민 샷은 되돌리고 되돌렸다고 알린다', async () => {
    db.failUpdate = { shotId: 'sh_02_04', order: 4 }
    const added = await useWriterStore.getState().addShot('sc_02', { afterShotId: null })
    expect(added).toBeNull()
    expect(db.ops.some((op) => op.startsWith('insert'))).toBe(false)
    expect(savedOrders()).toEqual(ORIGINAL)
    expect(useWriterStore.getState().shots.map((s) => s.shotId)).toEqual(['sh_01_01', 'sh_01_02', 'sh_02_03', 'sh_02_04'])
    expect(toast.error).toHaveBeenCalledWith("Couldn't add the shot. The change was rolled back.", expect.anything())
  })

  // 왜: 밀기는 저장됐는데 넣기가 거절되면 뒤 샷이 한 칸씩 밀린 채 빈 자리가 남는다 — 되돌려 원래 순서로 둔다.
  it('새 샷 저장이 실패하면 먼저 민 뒤 샷 자리를 되돌린다', async () => {
    db.failInsert = true
    const added = await useWriterStore.getState().addShot('sc_02', { afterShotId: null })
    expect(added).toBeNull()
    expect(savedOrders()).toEqual(ORIGINAL)
    expect(useWriterStore.getState().shots.map((s) => s.shotId)).toEqual(['sh_01_01', 'sh_01_02', 'sh_02_03', 'sh_02_04'])
  })
})
