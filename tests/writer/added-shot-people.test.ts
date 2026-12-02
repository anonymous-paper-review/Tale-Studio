// 샷을 더할 때 씬 등장 목록에서 사람만 물려받고, 크기를 안 정했으면 앞뒤 샷과 다른 크기로 넣으며, 채우기는 인물 칸의 소품을 사람으로 세지 않는지(w1202 A · B4) 검사한다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Scene, Shot } from '@/types'
import type { SceneStage } from '@/lib/writer/types/pipeline'
import { readFileSync } from 'node:fs'

const db = vi.hoisted(() => ({ inserts: [] as Array<Record<string, unknown>>, rows: [] as Array<Record<string, unknown>> }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }))
vi.mock('@/lib/shots-cache', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/shots-cache')>(),
  invalidateShots: vi.fn(async () => undefined),
  loadShotsResult: vi.fn(async () => ({ data: db.rows, error: null })),
}))
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: (table: string) => {
      const query: Record<string, unknown> = {}
      query.eq = () => query
      query.in = () => query
      query.select = () => query
      query.maybeSingle = async () => ({ data: null, error: null })
      query.then = (resolve: (value: { data: unknown[]; error: null }) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve)
      return {
        insert: async (row: Record<string, unknown>) => { if (table === 'shots') db.inserts.push(row); return { error: null } },
        update: () => query,
        delete: () => query,
        select: () => query,
      }
    },
  }),
}))

import { useProjectStore as project } from '@/stores/project-store'
import { useWriterStore as writer } from '@/stores/writer-store'
import { addedShotSizeBetween } from '@/lib/writer/add-shot-defaults'
import { inheritedShotCast } from '@/lib/writer/scene-people'
import { fillAddedShot, type AddedShotRow } from '@/lib/writer/pipeline/stage/added_shot'

const scene = (sceneId: string, sortOrder: number, charactersPresent: string[]): Scene => ({
  sceneId, sortOrder, location: 'bus stop', timeOfDay: 'night', mood: '', narrativeSummary: sceneId, originalTextQuote: '', charactersPresent, estimatedDurationSeconds: 10,
})
const shot = (shotId: string, sceneId: string, sortOrder: number, shotType: Shot['shotType'] = 'MS'): Shot => ({
  shotId, sceneId, sortOrder, shotType, actionDescription: shotId, characters: ['seoyun'], durationSeconds: 5, generationMethod: 'T2V', dialogueLines: [],
  camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }, lighting: { position: 'front', brightness: 50, colorTemp: 5000 },
})
const PEOPLE = [{ characterId: 'seoyun', name: '서윤' }, { characterId: 'doshik', name: '도식' }]
const CAST = ['seoyun', 'doshik', 'black_umbrella', 'wet_backpack']
const fetchMock = vi.fn(async () => Response.json({ ok: true }))

beforeEach(() => {
  db.inserts.length = 0
  vi.stubGlobal('fetch', fetchMock)
  project.getState().resetProject()
  project.setState({ currentStage: 'conti', reachedStage: 'writer', projectId: 'p-people' })
  writer.setState({
    sceneManifest: { scenes: [scene('sc_01', 0, CAST), scene('sc_02', 1, CAST)], characters: PEOPLE, locations: [] } as never,
    shots: [shot('sh_01_01', 'sc_01', 0, 'WS'), shot('sh_01_02', 'sc_01', 1, 'MS'), shot('sh_01_03', 'sc_01', 2, 'MS'), shot('sh_02_01', 'sc_02', 3, 'CU')],
    error: null,
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('더한 샷이 물려받는 인물 — 사람만', () => {
  // 왜: 재현 w1202 — 보드 [+ 샷 추가] · 씬 팝업 · 우클릭으로 더한 샷이 씬 등장 목록의 소품 id 까지 인물 칸 · 모습 스냅샷에 받아,
  //   채우기가 자리를 못 잡고 [이미지 만들기] 일괄 전체가 409 "Character appearance contract error"(영어 토스트)로 멈췄다. 운영에도 있던 고장.
  it('인물을 따로 고르지 않고 더한 샷은 씬 등장 목록 중 인물 표에 있는 사람만 인물 칸 · 모습 스냅샷에 물려받는다 — 소품은 빠진다', async () => {
    await writer.getState().addShot('sc_02', { afterShotId: 'sh_02_01', fields: { shotType: 'MS', actionDescription: '서윤이 우산을 쓴 채 바라본다' } })
    expect(db.inserts[0]).toEqual(expect.objectContaining({ characters: ['seoyun', 'doshik'], character_appearance_keys: { seoyun: 'current', doshik: 'current' } }))
  })

  // 왜(통합 확인 w-qa 찾은 것 1): 샷 더하기 창의 등장 줄과 저장이 다른 규칙이라, 창은 소품 id 까지 보이는데 저장은 사람만 했다 — 한 함수로 맞춘다.
  it('더한 샷이 물려받는 인물(창에 보이는 등장 줄 · 저장되는 인물 칸)은 한 함수로 정한다 — 인물 표가 있으면 사람만 이름과 함께, 비면 씬 등장 목록 그대로', () => {
    const manifest = { scenes: [scene('sc_01', 0, CAST)], characters: PEOPLE }
    expect(inheritedShotCast(manifest, 'sc_01')).toEqual([{ id: 'seoyun', name: '서윤' }, { id: 'doshik', name: '도식' }])
    expect(inheritedShotCast({ ...manifest, characters: [] }, 'sc_01')).toEqual(CAST.map((id) => ({ id, name: id })))
    expect(inheritedShotCast(manifest, 'sc_99')).toBeNull()
  })

  // 왜: 인물 표가 비어 있으면 누가 사람인지 가를 자료가 없다 — 지금처럼 씬 등장 목록을 물려받는다(Director 채팅 길과 같은 규칙).
  it('프로젝트 인물 표가 비어 사람을 가를 수 없으면 지금처럼 씬 등장 목록을 물려받는다', async () => {
    writer.setState({ sceneManifest: { scenes: [scene('sc_01', 0, CAST)], characters: [], locations: [] } as never })
    await writer.getState().addShot('sc_01', { afterShotId: 'sh_01_03', fields: { shotType: 'MS' } })
    expect(db.inserts[0]).toEqual(expect.objectContaining({ characters: CAST }))
  })
})

describe('크기를 안 정하고 더한 샷의 크기 — 앞뒤 샷과 다르게', () => {
  // 왜: 재현 — 단추 · Director 채팅으로 더한 샷이 모두 MS 라 씬이 MS · MS · MS 로 늘어섰다. 파이프라인 크기 문법(같은 크기 연속 금지 · 큰 점프 금지)을 따른다.
  it('크기를 정하지 않고 더한 샷은 같은 씬 앞뒤 샷과 같은 크기를 피하고, 사다리에서 두 칸 넘게 떨어지지 않는 크기로 들어간다', async () => {
    await writer.getState().addShot('sc_01', { afterShotId: 'sh_01_02', fields: { actionDescription: '도식이 돌아본다' } })
    expect(db.inserts[0]).toEqual(expect.objectContaining({ shot_type: 'MCU' }))
    expect(addedShotSizeBetween('MS', 'MS')).toBe('MCU')
    expect(addedShotSizeBetween('WS', 'CU')).toBe('MS')
    expect(addedShotSizeBetween('MFS', null)).toBe('MS')
    expect(addedShotSizeBetween(null, null)).toBe('MS')
    expect(addedShotSizeBetween('ECU', 'EWS')).toBe('MS')
  })

  // 왜: 사람이 고른 크기는 사람의 뜻이다(리드 결정) — 보드 창 · 채팅이 크기를 주면 그대로 넣는다.
  it('크기를 정해 더한 샷(보드 창 · 채팅이 준 크기)은 그 크기 그대로 들어간다', async () => {
    await writer.getState().addShot('sc_01', { afterShotId: 'sh_01_02', fields: { shotType: 'MS', actionDescription: '도식이 돌아본다' } })
    expect(db.inserts[0]).toEqual(expect.objectContaining({ shot_type: 'MS' }))
  })
})

describe('인물 칸에 소품 id 가 남은 더한 샷의 채우기', () => {
  const STAGE: SceneStage = {
    scene_id: 'scene_1', unit: 'm', landmarks: [], axis: { from: 'seoyun', to: 'doshik' }, camera_side: 'right',
    beats: [{ beat: 0, characters: [
      { character_id: 'seoyun', x: -1, y: 0, facing_deg: 90, posture: 'standing' },
      { character_id: 'doshik', x: 1, y: 0, facing_deg: 270, posture: 'standing' },
    ] }],
  }
  const added = (characters: string[]): AddedShotRow => ({
    shot_id: 'sh_01_09', scene_id: 'sc_01', source: 'manual', shot_type: 'MS', characters,
    character_appearance_keys: Object.fromEntries(characters.map((id) => [id, 'current'])),
    camera_config: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }, lighting_config: { position: 'front', brightness: 50, colorTemp: 5000 },
    static_spec: null, dynamic_spec: null, design_ref: null, action_description: '서윤이 도식을 바라본다',
  })

  // 왜: 이미 저장된 샷(보드 길은 예전부터 씬 등장 목록을 그대로 물려받았다)도 다시 그릴 때 자리를 채운다 — 소품은 무대에 없어 예전엔 사람 맞추기가 실패했다.
  //   모습 키는 지금 인물 칸과 같게 둔다 — 실사 일괄의 계약 검사가 인물 칸과 스냅샷을 짝으로 본다.
  it('인물 칸에 소품 id 가 남은 더한 샷도 채우기는 사람만으로 자리 · 카메라를 채우고, 모습 키는 지금 인물 칸과 같게 둔다', () => {
    const shotRow = added(['seoyun', 'doshik', 'black_umbrella'])
    const before = fillAddedShot({ shot: shotRow, sceneShots: [shotRow], stage: STAGE, format: 'vertical_9:16' })
    expect(before?.static_spec).toBeNull()
    const filled = fillAddedShot({ shot: shotRow, sceneShots: [shotRow], stage: STAGE, format: 'vertical_9:16', people: ['seoyun', 'doshik'] })
    const spec = filled?.static_spec as { screen_layout?: { characters: Array<{ character_id: string }> }; camera_setup?: unknown } | null
    expect(spec?.screen_layout?.characters.map((c) => c.character_id).sort()).toEqual(['doshik', 'seoyun'])
    expect(spec?.camera_setup).toBeTruthy()
    expect(filled?.character_appearance_keys).toEqual({ seoyun: 'current', doshik: 'current', black_umbrella: 'current' })
  })
})

describe('창에서 고른 앵글 · 설계 뒤 카드 칩(검토 rev-w-addshot 낮음 4 · 6)', () => {
  // 왜: 검토 낮음 4 — 창에서 일부러 고른 눈높이는 처음 값(고르지 않음)과 같아, 한 샷 설계가 하이 · 로 앵글로 덮었다. 고른 것을 샷에 남긴다.
  it('[+ 샷 추가] 창에서 앵글을 일부러 고르고 더한 샷은 사람이 고른 앵글 표시를 남기고, 고르지 않은 샷은 남기지 않는다', async () => {
    const camera = { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }
    await writer.getState().addShot('sc_01', { afterShotId: 'sh_01_02', fields: { shotType: 'MS', camera, actionDescription: '도식이 돌아본다' }, angleChosen: true })
    await writer.getState().addShot('sc_01', { afterShotId: 'sh_01_02', fields: { shotType: 'MS', camera, actionDescription: '도식이 돌아본다' } })
    expect((db.inserts[0].static_spec as { added_fill?: { height_chosen?: boolean } } | undefined)?.added_fill?.height_chosen).toBe(true)
    expect(db.inserts[1]).not.toHaveProperty('static_spec')
  })

  // 왜: 위 표시는 창이 넘긴다 — 사람이 앵글 칸을 바꿨을 때만(처음 값 그대로면 고르지 않은 것, 빛과 같은 규칙).
  it('[+ 샷 추가] 창은 앵글 칸을 사람이 바꿨을 때만 고른 앵글로 넘긴다', () => {
    const dialog = readFileSync('src/features/writer/add-item-dialog.tsx', 'utf8')
    expect(dialog).toContain('setAngleTouched(true)')
    expect(dialog).toContain('angleChosen: angleTouched')
  })

  // 왜: 검토 낮음 6 — 러프 길이 설계로 앵글을 바꿔도 카드 칩은 더한 직후 값(눈높이)으로 남았다. 러프를 다시 불러올 때 칩도 지금 칸으로 바꾼다.
  it('러프를 다시 불러올 때 더한 샷의 카드 칩(앵글 · 색온도)도 지금 설계 칸으로 바꾼다', async () => {
    const added = { ...shot('sh_01_09', 'sc_01', 3), stageDesign: { cameraAngle: 'eye_level', cameraMotion: null, colorTempK: 5000, neighborFill: true as const } }
    writer.setState({ shots: [...writer.getState().shots, added] })
    db.rows = [{ shot_id: 'sh_01_09', source: 'manual', rough_storyboard: null, previz_video: null, dynamic_spec: null,
      static_spec: { camera_angle: 'high_angle', lighting: { color_temp_kelvin: 5500 }, added_fill: { version: 1, from: null, side: null, beat: null, lighting_from: null } } }]
    await writer.getState().refreshShotMedia('p-people')
    expect(writer.getState().shots.find((s) => s.shotId === 'sh_01_09')?.stageDesign).toMatchObject({ cameraAngle: 'high_angle', colorTempK: 5500 })
  })
})
