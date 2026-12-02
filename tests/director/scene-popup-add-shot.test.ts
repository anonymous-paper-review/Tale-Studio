// Director 씬 팝업의 [+ 샷]이 채팅과 같은 길로 그 씬 맨 끝에 Storyboard 샷을 만드는지(번호 · 보드 순서 · 다시 열어도 남음 · 영상 보류 없음) 검사한다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Scene, Shot } from '@/types'

const db = vi.hoisted(() => ({
  inserts: [] as Array<Record<string, unknown>>,
  positionWrites: [] as string[],
}))
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }))
vi.mock('sonner', () => ({ toast: toasts }))
vi.mock('@/lib/shots-cache', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/shots-cache')>(), invalidateShots: vi.fn(async () => undefined) }))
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
          if (table === 'shots' && patch && 'canvas_position' in patch) db.positionWrites.push(String(filters.shot_id))
          return Promise.resolve({ data: [], error: null }).then(resolve, reject)
        },
      }
      return {
        insert: async (row: Record<string, unknown>) => { if (table === 'shots') db.inserts.push(row); return { error: null } },
        update: (next: Record<string, unknown>) => { patch = next; return query },
        delete: () => query,
        select: () => query,
      }
    },
  }),
}))

import { useProjectStore as project } from '@/stores/project-store'
import { useDirectorCanvasStore as director } from '@/stores/director-store'
import { useWriterStore as writer } from '@/stores/writer-store'
import { useLocaleStore } from '@/stores/locale-store'
import { boardNodeNames } from '@/features/director/node-label'
import { addSceneShotFromDirector } from '@/lib/director/add-scene-shot'
import { buildVideoBatchInputs } from '@/lib/director/video-batch-inputs'
import { translate } from '@/lib/i18n/translate'
import { isShotData } from '@/types/director'

const scene = (sceneId: string, sortOrder: number): Scene => ({
  sceneId, sortOrder, location: 'kitchen', timeOfDay: 'day', mood: 'tense', narrativeSummary: sceneId, originalTextQuote: '',
  charactersPresent: ['park_su_min', 'liam'], estimatedDurationSeconds: 10,
})
const shot = (shotId: string, sceneId: string, sortOrder: number): Shot => ({
  shotId, sceneId, sortOrder, shotType: 'MS', actionDescription: shotId, characters: ['park_su_min'], durationSeconds: 5, generationMethod: 'T2V', dialogueLines: [],
  camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }, lighting: { position: 'front', brightness: 50, colorTemp: 5000 },
})
const manifest = { scenes: [scene('sc_01', 0), scene('sc_02', 1)], characters: [], locations: [] }
const SHOTS = () => [shot('sh_01_01', 'sc_01', 0), shot('sh_01_02', 'sc_01', 1), shot('sh_02_03', 'sc_02', 2)]
const nodeIds: Record<string, string> = {}
const fetchMock = vi.fn(async (_input: unknown, _init?: unknown) => Response.json({ ok: true }))

beforeEach(() => {
  vi.clearAllMocks()
  db.inserts.length = 0
  db.positionWrites.length = 0
  vi.stubGlobal('fetch', fetchMock)
  useLocaleStore.setState({ locale: 'ko' })
  project.getState().resetProject()
  project.setState({ currentStage: 'director', reachedStage: 'director', projectId: 'p-popup' })
  writer.setState({ sceneManifest: manifest as never, shots: SHOTS(), error: null })
  director.setState({ projectId: 'p-popup', nodes: [], edges: [], historyPast: [], historyFuture: [] })
  const d = director.getState()
  for (const [i, s] of manifest.scenes.entries()) {
    const id = d.addSceneNode({ x: 360 + i * 640, y: 80 }, s.sceneId)
    d.updateNodeData<'scene'>(id, { writerSceneId: s.sceneId })
    nodeIds[s.sceneId] = id
  }
  for (const s of SHOTS()) {
    const id = d.addShotNode(nodeIds[s.sceneId], { x: s.sceneId === 'sc_01' ? 640 : 1280, y: 80 + (s.sortOrder ?? 0) * 480 }, s.shotId)
    d.updateNodeData<'shot'>(id, { writerShotId: s.shotId })
    nodeIds[s.shotId] = id
  }
  director.setState({ historyPast: [], historyFuture: [] })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

const label = (shotId: string) => boardNodeNames(writer.getState().sceneManifest, writer.getState().shots, 'ko').shots.get(shotId)?.label
const nodeOf = (shotId: string) => director.getState().nodes.find((node) => isShotData(node.data) && node.data.writerShotId === shotId)

describe('Director 씬 팝업의 [+ 샷](결정 13)', () => {
  // 왜: 예전에는 [+ 샷]이 캔버스에만 샷을 만들어 번호가 없고(보드 맨 뒤) 다시 열면 사라졌다 — 채팅과 같은 길로 Storyboard 샷을 만든다.
  it('Director 씬 팝업의 [+ 샷]은 그 씬 맨 끝에 Storyboard 샷을 만들어, 번호와 보드 순서가 맞다', async () => {
    const nodeId = await addSceneShotFromDirector(nodeIds.sc_01, 'ko')
    expect(nodeId).toBeTruthy()
    expect(writer.getState().shots.map((s) => `${s.sceneId}/${s.shotId}`)).toEqual(['sc_01/sh_01_01', 'sc_01/sh_01_02', 'sc_01/sh_01_03', 'sc_02/sh_02_03'])
    expect(label('sh_01_03')).toBe('씬 1 · 샷 3')
    expect(label('sh_02_03')).toBe('씬 2 · 샷 4')
    expect(db.inserts).toEqual([expect.objectContaining({ project_id: 'p-popup', scene_id: 'sc_01', shot_id: 'sh_01_03', sort_order: 2, source: 'manual' })])
  })

  // 왜: 캔버스에만 있는 샷은 "Writer 와 연결되지 않은 샷"이라 영상이 보류되고 다시 열면 사라졌다(1차 운영 903c010a).
  it('[+ 샷]으로 만든 샷 카드는 저장된 Storyboard 샷을 가리켜, 영상이 "Writer 와 연결되지 않은 샷"으로 보류되지 않는다', async () => {
    const nodeId = await addSceneShotFromDirector(nodeIds.sc_02, 'ko')
    expect(nodeOf('sh_02_04')?.id).toBe(nodeId)
    const { skipped } = buildVideoBatchInputs('p-popup', director.getState().nodes, [nodeId!])
    expect(skipped.map((item) => item.reason)).not.toContain('missing_writer_shot_id')
  })

  // 왜: 단추에는 요청 글이 없다 — 보드 [+ 샷 추가]처럼 이야기는 비우고 인물은 씬 인물을 물려받는다. 빈 이야기는 러프를 그릴 근거가 없어 그 까닭을 알린다(혼자 정한 것 13a · 13b).
  it('[+ 샷]으로 만든 샷은 이야기가 비고 인물은 씬 인물 중 사람만(소품 빼고) 물려받아 러프를 그리지 않고, Writer 콘티에서 이야기를 적으면 그린다고 알린다', async () => {
    // (w1202 A: 씬 등장 목록에 섞인 소품을 인물 칸에 받으면 실사 일괄 전체가 409 로 멈췄다 — 인물 표에 있는 사람만 물려받는다.)
    writer.setState({ sceneManifest: { ...manifest, scenes: manifest.scenes.map((s) => ({ ...s, charactersPresent: [...s.charactersPresent, 'phone'] })), characters: [{ characterId: 'park_su_min', name: '박수민' }, { characterId: 'liam', name: 'Liam' }] } as never })
    await addSceneShotFromDirector(nodeIds.sc_02, 'ko')
    expect(db.inserts[0]).toEqual(expect.objectContaining({ action_description: '', characters: ['park_su_min', 'liam'], character_appearance_keys: { park_su_min: 'current', liam: 'current' } }))
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/writer/rough-storyboard'))).toBe(false)
    const line = translate('ko', "Added the new shot as {shot}. Write its story in Writer's rough storyboard to draw it.", { shot: '씬 2 · 샷 4' })
    expect(line).toBe('새 샷을 씬 2 · 샷 4 자리에 넣었어요. Writer 콘티에서 이야기를 적으면 그려요.')
    expect(toasts.success).toHaveBeenCalledWith(line)
  })

  // 왜: 저장된 Storyboard 샷인데 되돌리기가 카드만 지우면 카드와 보드가 어긋난다. 카드 자리는 그 카드 하나만 저장해 다시 열어도 그 자리(결정 14 와 같은 길).
  it('[+ 샷]으로 만든 샷 카드는 되돌리기 기록을 남기지 않고, 그 카드 자리만 저장한다', async () => {
    await addSceneShotFromDirector(nodeIds.sc_01, 'ko')
    expect(director.getState().historyPast).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(db.positionWrites).toEqual(['sh_01_03'])
  })

  // 왜: Director 에서 만든 씬은 보드에 없어 넣을 Storyboard 씬이 없다 — 지금처럼 캔버스 샷(혼자 정한 것 13d, 채팅 1차 B7 과 같음).
  it('Director 에서 만든 씬(보드에 없는 씬)의 [+ 샷]은 지금처럼 캔버스에만 샷을 만든다', async () => {
    const own = director.getState().addSceneNode({ x: 2400, y: 80 }, 'My scene')
    const nodeId = await addSceneShotFromDirector(own, 'ko')
    expect(db.inserts).toEqual([])
    const node = director.getState().nodes.find((n) => n.id === nodeId)
    expect(node && isShotData(node.data) && node.data.parentSceneNodeId).toBe(own)
    expect(node && isShotData(node.data) && node.data.writerShotId).toBeNull()
  })
})
