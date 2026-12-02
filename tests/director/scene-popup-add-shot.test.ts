// Director 씬 팝업의 [+ 샷]이 채팅과 같은 길로 그 씬 맨 끝에 Storyboard 샷을 만드는지(번호 · 보드 순서 · 다시 열어도 남음 · 영상 보류 없음) 검사한다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Scene, Shot } from '@/types'

const db = vi.hoisted(() => ({
  inserts: [] as Array<Record<string, unknown>>,
  positionWrites: [] as string[],
  /** 있으면 샷 넣기가 이 약속이 풀릴 때까지 기다린다(저장 중에 일어나는 일을 본다). */
  gate: null as Promise<void> | null,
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
        insert: async (row: Record<string, unknown>) => { if (table === 'shots' && db.gate) await db.gate; if (table === 'shots') db.inserts.push(row); return { error: null } },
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
import { addSceneShotFromDirector, openSceneShotAdd, submitDirectorShotStory, useDirectorShotStoryStore } from '@/lib/director/add-scene-shot'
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

// 2026-12-02(오너 Writer 잠금 · 리드 결정): [+ 샷]은 이야기 창에 적은 이야기로 더한다 — 아래 시험의 addSceneShotFromDirector 는 그 이야기를 받는다(부르는 모양만 바뀜).
const STORY = '수민이 전화를 받는다.'

beforeEach(() => {
  vi.clearAllMocks()
  useDirectorShotStoryStore.getState().close()
  db.gate = null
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
    const nodeId = await addSceneShotFromDirector(nodeIds.sc_01, 'ko', STORY)
    expect(nodeId).toBeTruthy()
    expect(writer.getState().shots.map((s) => `${s.sceneId}/${s.shotId}`)).toEqual(['sc_01/sh_01_01', 'sc_01/sh_01_02', 'sc_01/sh_01_03', 'sc_02/sh_02_03'])
    expect(label('sh_01_03')).toBe('씬 1 · 샷 3')
    expect(label('sh_02_03')).toBe('씬 2 · 샷 4')
    expect(db.inserts).toEqual([expect.objectContaining({ project_id: 'p-popup', scene_id: 'sc_01', shot_id: 'sh_01_03', sort_order: 2, source: 'manual' })])
  })

  // 왜: 캔버스에만 있는 샷은 "Writer 와 연결되지 않은 샷"이라 영상이 보류되고 다시 열면 사라졌다(1차 운영 903c010a).
  it('[+ 샷]으로 만든 샷 카드는 저장된 Storyboard 샷을 가리켜, 영상이 "Writer 와 연결되지 않은 샷"으로 보류되지 않는다', async () => {
    const nodeId = await addSceneShotFromDirector(nodeIds.sc_02, 'ko', STORY)
    expect(nodeOf('sh_02_04')?.id).toBe(nodeId)
    const { skipped } = buildVideoBatchInputs('p-popup', director.getState().nodes, [nodeId!])
    expect(skipped.map((item) => item.reason)).not.toContain('missing_writer_shot_id')
  })

  // 왜(오너 2026-12-02 Writer 잠금 · 리드 결정 "[+ 샷] · 우클릭도 이야기를 받아서 더한다"): 예전 단추에는 요청 글이 없어 이야기를 비우고 "Writer 콘티에서 이야기를 적으면
  //   그려요"라고 했다(13b) — Storyboard 가 열리면 콘티가 잠겨 이야기를 적을 곳이 없다. 창에 적은 이야기로 채팅과 같은 길(저장 · 빈 칸 채우기 · 러프 바로 그리기)로 더하고
  //   채팅과 같은 번호 줄로 알린다. 인물은 채팅에서 Lumi 가 고르지 않았을 때와 같은 규칙 — 그 씬 인물(인물 표가 비면 씬 등장 목록)을 물려받는다(혼자 정한 것).
  //   (2026-12-02 이름 · 기대 바뀜 — 옛 이름 '[+ 샷]으로 만든 샷은 이야기가 비고 인물은 씬 인물을 물려받아 러프를 그리지 않고, Writer 콘티에서 이야기를 적으면 그린다고 알린다',
  //    옛 기대: 이야기 '' · 러프 요청 없음 · "새 샷을 씬 2 · 샷 4 자리에 넣었어요. Writer 콘티에서 이야기를 적으면 그려요.")
  it('[+ 샷]으로 만든 샷은 이야기 창에 적은 이야기로 저장되고 인물은 씬 인물을 물려받으며, 러프를 바로 그리기 시작하고 새 번호를 알린다', async () => {
    await addSceneShotFromDirector(nodeIds.sc_02, 'ko', STORY)
    expect(db.inserts[0]).toEqual(expect.objectContaining({ action_description: STORY, characters: ['park_su_min', 'liam'] }))
    const rough = fetchMock.mock.calls.find(([url]) => String(url).startsWith('/api/writer/rough-storyboard'))
    expect(JSON.parse(String((rough?.[1] as { body?: unknown } | undefined)?.body ?? '{}'))).toEqual({ projectId: 'p-popup', shotIds: ['sh_02_04'] })
    expect(toasts.success).toHaveBeenCalledWith(translate('ko', 'Added the new shot as {shot}.', { shot: '씬 2 · 샷 4' }))
  })

  // 왜(혼자 정한 것 — 채팅에서 Lumi 가 인물을 고르지 않았을 때와 같은 규칙 12c): 단추에는 인물을 고를 사람이 없다 — 그 씬 등장 목록 중 인물 표에 있는 사람만 물려받는다(소품 빼고).
  it('[+ 샷]으로 만든 샷의 인물은 그 씬 등장 목록 중 사람만 물려받는다 — 소품은 빼고', async () => {
    writer.setState({ sceneManifest: { ...manifest, scenes: [scene('sc_01', 0), { ...scene('sc_02', 1), charactersPresent: ['park_su_min', 'phone'] }], characters: [{ characterId: 'park_su_min', name: '박수민' }] } as never })
    await addSceneShotFromDirector(nodeIds.sc_02, 'ko', STORY)
    // (w1202 A — w-addshot 과 합침: 모습 스냅샷도 사람만 — 소품 id 가 섞이면 실사 일괄 전체가 409 로 멈췄다.)
    expect(db.inserts[0]).toEqual(expect.objectContaining({ characters: ['park_su_min'], character_appearance_keys: { park_su_min: 'current' } }))
  })

  // 왜(오너 2026-12-02 Writer 잠금 · 리드 결정): 보드 씬의 [+ 샷]은 바로 더하지 않고 "이 샷에서 무슨 일이 일어나나요?" 창을 연다 — [샷 추가]를 누르면 그 이야기로 더하고 창을 닫는다.
  it('보드 씬의 [+ 샷]은 바로 더하지 않고 이야기 창을 열며, 창의 [샷 추가]가 그 씬 맨 끝에 적은 이야기로 샷을 더하고 창을 닫는다', async () => {
    expect(await openSceneShotAdd(nodeIds.sc_01)).toBeNull()
    expect(db.inserts).toEqual([])
    expect(useDirectorShotStoryStore.getState().sceneNodeId).toBe(nodeIds.sc_01)
    expect(await submitDirectorShotStory(STORY, 'ko')).toBeTruthy()
    expect(db.inserts).toEqual([expect.objectContaining({ scene_id: 'sc_01', shot_id: 'sh_01_03', action_description: STORY })])
    expect(useDirectorShotStoryStore.getState().sceneNodeId).toBeNull()
  })

  // 왜(검토 rev-w-chat 낮음 4): 이야기 창 상태가 프로젝트를 넘어 남아, 다른 프로젝트 Director 를 열면 그 프로젝트에 없는 씬의 창이 저절로 떴다([샷 추가]를 눌러도 아무 일도 없음).
  it('Director 프로젝트가 바뀌면 열린 이야기 창을 닫는다', async () => {
    await openSceneShotAdd(nodeIds.sc_01)
    expect(useDirectorShotStoryStore.getState().sceneNodeId).toBe(nodeIds.sc_01)
    director.setState({ projectId: 'p-other' })
    expect(useDirectorShotStoryStore.getState().sceneNodeId).toBeNull()
  })

  // 왜(검토 rev-w-chat 낮음 4): 저장하는 사이(약 1초) 프로젝트가 바뀌면 샷은 원래 프로젝트에 맞게 저장되지만, 번호 알림을 바뀐 프로젝트 보드로 세어 엉뚱한 "넣었어요"가 뜰 수 있었다 —
  //   그때는 새 프로젝트 캔버스에 카드를 만들지 않고 번호도 알리지 않는다.
  it('이야기 창의 샷 저장 중에 Director 프로젝트가 바뀌면 바뀐 프로젝트 캔버스에 카드를 만들거나 번호를 알리지 않는다', async () => {
    let release = () => {}
    db.gate = new Promise<void>((resolve) => { release = resolve })
    await openSceneShotAdd(nodeIds.sc_01)
    const saving = submitDirectorShotStory(STORY, 'ko')
    await new Promise((resolve) => setTimeout(resolve, 0))
    director.setState({ projectId: 'p-other', nodes: [], edges: [] })
    release()
    expect(await saving).toBeNull()
    expect(db.inserts).toEqual([expect.objectContaining({ project_id: 'p-popup', action_description: STORY })])
    expect(director.getState().nodes).toEqual([])
    expect(toasts.success).not.toHaveBeenCalled()
  })

  // 왜(혼자 정한 것): 이야기가 없으면 러프를 그릴 수 없고 잠긴 뒤에는 적을 곳도 없다 — 빈 이야기(빈칸만)로는 더하지 않고 창을 그대로 둔다.
  it('이야기 창에 적은 것이 비어 있으면 샷을 더하지 않고 창을 그대로 둔다', async () => {
    await openSceneShotAdd(nodeIds.sc_01)
    expect(await submitDirectorShotStory('   ', 'ko')).toBeNull()
    // 창 밖에서 불러도 빈 이야기로는 더하지 않는다.
    expect(await addSceneShotFromDirector(nodeIds.sc_01, 'ko', '  ')).toBeNull()
    expect(db.inserts).toEqual([])
    expect(useDirectorShotStoryStore.getState().sceneNodeId).toBe(nodeIds.sc_01)
  })

  // 왜: 저장된 Storyboard 샷인데 되돌리기가 카드만 지우면 카드와 보드가 어긋난다. 카드 자리는 그 카드 하나만 저장해 다시 열어도 그 자리(결정 14 와 같은 길).
  it('[+ 샷]으로 만든 샷 카드는 되돌리기 기록을 남기지 않고, 그 카드 자리만 저장한다', async () => {
    await addSceneShotFromDirector(nodeIds.sc_01, 'ko', STORY)
    expect(director.getState().historyPast).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 700))
    expect(db.positionWrites).toEqual(['sh_01_03'])
  })

  // 왜: Director 에서 만든 씬은 보드에 없어 넣을 Storyboard 씬이 없다 — 지금처럼 캔버스 샷(혼자 정한 것 13d, 채팅 1차 B7 과 같음).
  it('Director 에서 만든 씬(보드에 없는 씬)의 [+ 샷]은 지금처럼 캔버스에만 샷을 만든다', async () => {
    const own = director.getState().addSceneNode({ x: 2400, y: 80 }, 'My scene')
    // 캔버스 샷은 이야기 창 없이 바로 만든다.
    const nodeId = await openSceneShotAdd(own)
    expect(useDirectorShotStoryStore.getState().sceneNodeId).toBeNull()
    expect(db.inserts).toEqual([])
    const node = director.getState().nodes.find((n) => n.id === nodeId)
    expect(node && isShotData(node.data) && node.data.parentSceneNodeId).toBe(own)
    expect(node && isShotData(node.data) && node.data.writerShotId).toBeNull()
  })
})
