// 나중에 더한 샷 하나를 같은 씬 앞뒤 샷 · 씬 무대를 읽고 글 모델로 설계하는지(오너 2026-12-02 "주변 shot 참조 등등 필요한 부분만" · w1202 B) 검사한다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CompassDir, SceneStage, StagePosture } from '@/lib/writer/types/pipeline'

const llm = vi.hoisted(() => ({
  calls: [] as Array<{ prompt: string; cfg: { provider?: string; model?: string }; system?: string }>,
  reply: null as unknown,
  mode: 'ok' as 'ok' | 'fail' | 'hang',
  flushed: [] as string[],
}))
vi.mock('@/lib/writer/llm/dispatch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/writer/llm/dispatch')>()),
  generateJson: async (prompt: string, cfg: { provider?: string; model?: string }, opts?: { systemInstruction?: string }) => {
    llm.calls.push({ prompt, cfg, system: opts?.systemInstruction })
    if (llm.mode === 'fail') throw new Error('model down')
    if (llm.mode === 'hang') return new Promise(() => undefined)
    return structuredClone(llm.reply)
  },
}))
vi.mock('@/lib/writer/i18n/derive-en', () => ({
  deriveEnBatch: async () => new Map(),
  deriveNativeBatch: async () => new Map(),
}))

const db = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  updates: [] as Array<{ table: string; patch: Record<string, unknown> }>,
}))
vi.mock('@/lib/supabase/admin', () => {
  const from = (table: string) => {
    const eqs: Array<[string, unknown]> = []
    const ins: Array<[string, unknown[]]> = []
    let patch: Record<string, unknown> | null = null
    const rows = () => (db.tables[table] ?? []).filter((row) => eqs.every(([k, v]) => row[k] === v) && ins.every(([k, vs]) => vs.includes(row[k])))
    const q: Record<string, unknown> = {}
    q.select = q.order = q.limit = q.is = q.or = () => q
    q.eq = (k: string, v: unknown) => { eqs.push([k, v]); return q }
    q.in = (k: string, vs: unknown[]) => { ins.push([k, vs]); return q }
    q.update = (p: Record<string, unknown>) => { patch = p; return q }
    q.insert = async () => ({ error: null })
    q.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null })
    q.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
      if (patch) {
        const hit = rows()
        db.updates.push({ table, patch })
        for (const row of hit) Object.assign(row, patch)
        return Promise.resolve({ data: hit.map((row) => ({ shot_id: row.shot_id })), error: null }).then(resolve, reject)
      }
      return Promise.resolve({ data: rows(), error: null }).then(resolve, reject)
    }
    return q
  }
  return { supabaseAdmin: { from } }
})

import { PipelineLogger } from '@/lib/writer/logger'
import { DEFAULT_MODELS } from '@/lib/writer/llm/dispatch'
import { fillAddedShot, type AddedShotRow } from '@/lib/writer/pipeline/stage/added_shot'
import { refillAddedShots } from '@/lib/writer/pipeline/util/added_shot_persist'
import { addedDesignRoughSpec } from '@/lib/writer/pipeline/stage/added_fill_mark'
import { buildRoughGridCell } from '@/lib/writer/rough-storyboard-grid'
import { roughIsStaticHold } from '@/lib/director/still-prompt'
import { addedShotNeedsDesign } from '@/lib/writer/pipeline/stage/added_shot'
import { ADDED_DESIGN_RETRY_AFTER_MS, addedShotDesignTimeoutMs, type StoredAddedDesign } from '@/lib/writer/pipeline/stage/added_shot_design'
import type { RoughStoryboardSpec } from '@/lib/writer/rough-storyboard'

const PROJECT = 'p-design'
// 씬 무대: 축은 서윤(서) → 도식(동), 카메라는 그 오른쪽(남쪽). 비트 0 끝에 도식이 동쪽으로 걸어간다.
const STAGE: SceneStage = {
  scene_id: 'scene_1', unit: 'm', landmarks: [{ id: 'bus_stop', label: 'bus stop sign', x: 0, y: 3 }],
  axis: { from: 'seoyun', to: 'doshik' }, camera_side: 'right',
  beats: [
    {
      beat: 0, summary: 'he hands her the umbrella',
      characters: [
        { character_id: 'seoyun', x: -1.5, y: 0, facing_deg: 90, posture: 'standing' },
        { character_id: 'doshik', x: 1.5, y: 0, facing_deg: 270, posture: 'standing' },
      ],
      end_characters: [
        { character_id: 'seoyun', x: -1.5, y: 0, facing_deg: 90, posture: 'standing' },
        { character_id: 'doshik', x: 4, y: 0, facing_deg: 90, posture: 'walking' },
      ],
    },
  ],
  version: 2,
}
const CAMERA = { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }
const LIGHTING = { position: 'front', brightness: 50, colorTemp: 5000 }
const LIGHT = { key_fill_ratio: '3:1', color_temp_kelvin: 5500, quality: 'soft', key_direction: 'top_left' }
const place = (x: number, posture: StagePosture, facing = 'three_quarter_front_right') => ({
  in_frame: true, screen_x: x, screen_y: -0.5, distance_m: 4, apparent_height: 0.5, position_in_frame: x < 0 ? 'left_third' : 'right_third', depth_band: 'midground', facing, posture,
})

function pipelineShot(shot_id: string, o: { type: string; from: CompassDir; lens: number; first: string; motion: string; chars: Record<string, [number, StagePosture]> }): AddedShotRow {
  const ids = Object.keys(o.chars)
  return {
    shot_id, scene_id: 'sc_01', source: 'pipeline', shot_type: o.type, characters: ids, design_ref: `design_${shot_id}`,
    character_appearance_keys: Object.fromEntries(ids.map((id) => [id, 'current'])), camera_config: CAMERA, lighting_config: LIGHTING,
    action_description: o.first,
    static_spec: {
      shot_id, shot_type: o.type, lens_mm: o.lens, camera_angle: 'eye_level', depth_of_field: 'medium',
      framing: { rule: 'thirds', layers: { background: 'rainy road' }, focal_point: 'the umbrella' }, lighting: LIGHT,
      character_blocking: ids.map((id) => ({ character_id: id, position_in_frame: 'center', pose: o.chars[id][1], gaze: 'toward_camera', asset_version: 'v1' })),
      prop_placement: [{ prop: 'black_umbrella', position_in_frame: 'center' }], palette_emphasis: [], texture_notes: '', color_grading_intent: '',
      first_frame_prompt: o.first,
      camera_setup: { subject: 'group', from_direction: o.from, height: 'eye', lens_mm: o.lens, over_shoulder_of: null, axis_cross: 'none', end: null, pov_of: null },
      screen_layout: {
        beat: 0, camera: { x: 0, y: -5, z: 1.5, look_at: { x: 0, y: 0, z: 1.2 }, lens_mm: o.lens, hfov_deg: 54 },
        characters: ids.map((id) => ({ character_id: id, start: place(o.chars[id][0], o.chars[id][1]) })), issues: [],
      },
    },
    dynamic_spec: { shot_id, camera_motion: { type: 'static', speed: 'slow', magnitude: 'minimal' }, character_motion: [], motion_prompt: o.motion },
  }
}
const P1 = pipelineShot('sh_01_01', { type: 'WS', from: 'S', lens: 35, first: 'Wide view of the rainy bus stop', motion: 'rain keeps falling', chars: { seoyun: [-0.6, 'standing'], doshik: [0.6, 'standing'] } })
const P2 = pipelineShot('sh_01_02', { type: 'MS', from: 'S', lens: 35, first: 'Doshik holds out a black umbrella to Seoyun', motion: 'Doshik extends the umbrella', chars: { seoyun: [-0.7, 'standing'], doshik: [0.7, 'standing'] } })
const P3 = pipelineShot('sh_01_03', { type: 'MCU', from: 'SW', lens: 85, first: 'Close on Seoyun clutching her bag', motion: 'she lowers her eyes', chars: { seoyun: [0, 'standing'] } })
const P0 = pipelineShot('sh_01_00', { type: 'EWS', from: 'S', lens: 35, first: 'FAR-AWAY ESTABLISHING SHOT', motion: '', chars: { seoyun: [0, 'standing'] } })

function addedShot(shot_id: string, story: string, extra: Partial<AddedShotRow> = {}): AddedShotRow {
  return {
    shot_id, scene_id: 'sc_01', source: 'manual', shot_type: 'MS', characters: ['seoyun', 'doshik'],
    character_appearance_keys: { seoyun: 'current', doshik: 'current' }, camera_config: CAMERA, lighting_config: LIGHTING,
    static_spec: null, dynamic_spec: null, design_ref: null, action_description: story, action_description_native: story, ...extra,
  }
}
const STORY = '서윤과 도식이 검은 우산 하나를 같이 쓰고 나란히 선다. 도식이 카메라 쪽으로 돌아선다.'
/** 모델 답 — 둘이 붙어 서고(0.6m), 끝에 도식이 남쪽(카메라 쪽)으로 돌아선다. */
const REPLY = {
  camera: { subject: ['seoyun', 'doshik'], from_direction: 'S', height: 'eye', lens_mm: 50, over_shoulder_of: null, pov_of: null },
  start: [
    { character_id: 'seoyun', x: 0.2, y: 0, facing_deg: 90, posture: 'standing', note: 'sharing one umbrella with Doshik' },
    { character_id: 'doshik', x: 0.8, y: 0, facing_deg: 270, posture: 'standing', note: 'holding the umbrella over both' },
  ],
  end: [{ character_id: 'doshik', x: 0.8, y: 0, facing_deg: 180, posture: 'standing', note: 'turned toward the camera' }],
  framing: { rule: 'center', layers: { foreground: 'rain streaks', midground: 'two people under one umbrella', background: 'the bus stop sign' }, focal_point: 'the shared umbrella' },
  depth_of_field: 'shallow',
  props: [{ prop: 'black_umbrella', position_in_frame: 'above both heads' }, { prop: 'phone', position_in_frame: 'in hand' }],
  first_frame: 'Seoyun and Doshik stand side by side under one black umbrella.',
  motion: 'Doshik turns to face the camera.',
}

const NAMES = [{ project_id: PROJECT, character_id: 'seoyun', name: '서윤' }, { project_id: PROJECT, character_id: 'doshik', name: '도식' }]
const PROPS = [{ project_id: PROJECT, prop_id: 'black_umbrella', name: '검은 우산' }, { project_id: PROJECT, prop_id: 'wet_backpack', name: '젖은 가방' }]
const row = (r: AddedShotRow, sort_order: number) => ({ project_id: PROJECT, sort_order, ...structuredClone(r) }) as unknown as Record<string, unknown>
function seed(added: AddedShotRow, others: Array<[AddedShotRow, number]> = [[P0, 0], [P1, 1], [P2, 2], [P3, 4]], addedAt = 3) {
  db.tables = {
    shots: [...others.map(([r, i]) => row(r, i)), row(added, addedAt)],
    scenes: [{ project_id: PROJECT, scene_id: 'sc_01', stage: STAGE }],
    projects: [{ id: PROJECT, settings: { format: 'vertical_9:16' } }],
    characters: NAMES,
    props: PROPS,
    writer_runs: [],
  }
}
const stored = (id: string) => db.tables.shots.find((r) => r.shot_id === id)!
type Spec = {
  shot_type: string
  framing?: { rule: string; layers: Record<string, string>; focal_point: string }
  depth_of_field?: string
  prop_placement?: Array<{ prop: string }>
  first_frame_prompt?: string
  lighting?: Record<string, unknown>
  camera_setup: { from_direction: string; height: string; lens_mm: number }
  screen_layout: { axis_corrected?: boolean; camera: { y: number }; characters: Array<{ character_id: string; start: { screen_x: number; posture?: string; facing?: string }; end?: { facing?: string } }> }
  character_blocking: Array<{ character_id: string; pose: string }>
  added_fill: { from: string | null; design?: { key: string; model: string; out: typeof REPLY } }
}
const DESIGN = { design: { timeoutMs: 2_000 } }

beforeEach(() => {
  llm.calls.length = 0
  llm.flushed.length = 0
  llm.reply = structuredClone(REPLY)
  llm.mode = 'ok'
  db.updates.length = 0
  vi.spyOn(PipelineLogger.prototype, 'flushRawLlm').mockImplementation(async (label: string) => { llm.flushed.push(label); return 0 })
})
afterEach(() => {
  db.tables = {}
  vi.restoreAllMocks()
})

describe('더한 샷 한 샷 설계 — 부르기', () => {
  // 왜: 오너 2026-12-02 "나중에 추가한 샷이 주변 shot 들과 너무 안 맞는다" — 채우기는 앞(뒤) 샷 하나의 자리를 베껴 이야기와 반대인 그림이 났다(나란히 → 양 끝).
  //   파이프라인처럼 그 샷을 설계하되 그 샷 하나만 — 모델은 파이프라인 V 축과 같은 모델이고, 부른 기록은 다른 서버 부름과 같은 llm_calls 길로 남는다.
  it('이야기가 있는 더한 샷은 러프를 그리기 전에 글 모델을 한 번 불러 그 샷 하나만 설계하고, 부른 기록은 llm_calls 길로 남긴다', async () => {
    seed(addedShot('sh_01_09', STORY))
    const out = await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    expect(llm.calls).toHaveLength(1)
    expect(llm.calls[0].cfg).toMatchObject({ provider: DEFAULT_MODELS.V.provider, model: DEFAULT_MODELS.V.model })
    expect(llm.flushed).toEqual(['addedShotDesign'])
    const spec = out.get('sh_01_09')?.static_spec as Spec
    expect(spec.added_fill.design?.out.first_frame).toBe(REPLY.first_frame)
    expect(stored('sh_01_09').static_spec).toEqual(spec)
  })

  // 왜: "같은 모델" — 프로젝트의 Writer 실행이 V 축 모델을 따로 정했으면 그 모델로 부른다(파이프라인 resolveModels 와 같은 규칙).
  it('프로젝트 Writer 실행이 V 축 모델을 정했으면 그 모델로 부른다', async () => {
    seed(addedShot('sh_01_09', STORY))
    db.tables.writer_runs = [{ project_id: PROJECT, input: { models: { V: { provider: 'claude', model: 'claude-test-v' } } }, cine: null }]
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    expect(llm.calls[0].cfg).toMatchObject({ provider: 'claude', model: 'claude-test-v' })
  })

  // 왜: 이야기가 비면 설계할 근거가 없다(단추로 더한 빈 샷 — 러프도 안 그린다). 모델을 부르지 않고 지금 채우기만 한다.
  it('이야기가 빈 더한 샷은 글 모델을 부르지 않는다', async () => {
    seed(addedShot('sh_01_09', ''))
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    expect(llm.calls).toEqual([])
  })

  // 왜: 다시 그릴 때마다 부르면 같은 샷에 돈 · 시간이 계속 든다. 그림에 들어가는 것(이야기 · 인물 · 크기 · 앵글)이 바뀌었을 때만 다시 설계한다.
  it('이야기 · 인물 · 크기 · 앵글이 그대로면 다시 그려도 글 모델을 다시 부르지 않고 저장된 설계로 그리며, 이야기를 고치면 다시 설계한다', async () => {
    seed(addedShot('sh_01_09', STORY))
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    expect(llm.calls).toHaveLength(1)
    stored('sh_01_09').action_description_native = '도식이 우산을 접는다'
    stored('sh_01_09').action_description = '도식이 우산을 접는다'
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    expect(llm.calls).toHaveLength(2)
  })

  // 왜: 샷을 더한 직후의 채우기(카드 칩용)는 모델 없이 빠르게 돈다 — 그 채우기가 러프 길이 막 저장한 설계를 옛 칸으로 덮으면 러프와 실사가 갈라진다.
  it('샷을 더한 직후의 채우기는 글 모델을 부르지 않고, 저장된 설계를 지우지 않는다', async () => {
    seed(addedShot('sh_01_09', STORY))
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    const designed = structuredClone(stored('sh_01_09').static_spec)
    db.updates.length = 0
    await refillAddedShots(PROJECT, ['sh_01_09'])
    expect(llm.calls).toHaveLength(1)
    expect(db.updates).toEqual([])
    expect(stored('sh_01_09').static_spec).toEqual(designed)
  })

  // 왜: 모델이 죽거나 늦으면 더하기 · 러프가 멈추면 안 된다 — 지금 채우기(앞뒤 샷 복사)로 그린다(리드 결정 B6).
  it('글 모델이 실패하거나 시간 안에 답하지 않으면 지금 채우기(앞뒤 샷 복사)로 그린다', async () => {
    const added = addedShot('sh_01_09', STORY)
    const plain = fillAddedShot({ shot: added, sceneShots: [P0, P1, P2, added, P3], stage: STAGE, format: 'vertical_9:16' })!.static_spec
    for (const mode of ['fail', 'hang'] as const) {
      seed(added)
      llm.mode = mode
      const out = await refillAddedShots(PROJECT, ['sh_01_09'], undefined, { design: { timeoutMs: 50 } })
      // 칸(자리 · 카메라 · 빛)은 지금 채우기와 같다. 표시에는 답이 없던 열쇠가 남는다(검토 rev-w-addshot 낮음 1 — 그릴 때마다 다시 기다리지 않게).
      const { added_fill: mark, ...rest } = out.get('sh_01_09')?.static_spec as Record<string, unknown> & { added_fill: Record<string, unknown> }
      const { added_fill: plainMark, ...plainRest } = plain as Record<string, unknown> & { added_fill: Record<string, unknown> }
      expect(rest).toEqual(plainRest)
      const { design_failed: failed, ...markRest } = mark
      expect(markRest).toEqual(plainMark)
      expect(failed).toMatchObject({ reason: 'no_answer' })
    }
  })

  // 왜: 설계는 그림(러프 · 실사)을 맞추는 일이다 — 영상 움직임 칸을 쓰면 영상 길 · 화살표 · 정지 판정이 함께 바뀐다(이번 범위 밖, 영상은 지금처럼).
  it('설계해도 영상 움직임 칸(dynamic_spec)은 쓰지 않는다', async () => {
    seed(addedShot('sh_01_09', STORY))
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    expect(db.updates.length).toBeGreaterThan(0)
    for (const u of db.updates) expect(u.patch).not.toHaveProperty('dynamic_spec')
    expect(stored('sh_01_09').dynamic_spec).toBeNull()
  })
})

describe('더한 샷 한 샷 설계 — 지시문', () => {
  // 왜: 파이프라인 v4 가 샷마다 보는 것 중 한 샷에 필요한 것만 — 무대 · 180° 축 · 앞 2샷과 뒤 1샷 · 이야기 · 인물 · 소품. 먼 샷(앞 3번째)은 싣지 않는다.
  it('설계 지시문에는 씬 무대(좌표 · 180° 축 · 비트 상태) · 같은 씬 앞 2샷과 뒤 1샷의 크기 · 카메라 · 첫 프레임 · 움직임 · 이 샷의 이야기와 인물 · 프로젝트 소품 목록이 실린다', async () => {
    seed(addedShot('sh_01_09', STORY))
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    const { prompt } = llm.calls[0]
    for (const text of ['180°', 'seoyun → doshik', 'camera_side=right', 'bus_stop', 'beat 0']) expect(prompt).toContain(text)
    for (const text of ['sh_01_01', 'Wide view of the rainy bus stop', 'sh_01_02', 'Doshik extends the umbrella', 'sh_01_03', 'Close on Seoyun clutching her bag', '[MCU]']) expect(prompt).toContain(text)
    expect(prompt).not.toContain('FAR-AWAY ESTABLISHING SHOT')
    for (const text of [STORY, 'seoyun(서윤)', 'doshik(도식)', 'black_umbrella(검은 우산)', 'wet_backpack(젖은 가방)']) expect(prompt).toContain(text)
  })

  // 왜: 파이프라인 연속성 계약 — 앞 샷이 끝난 상태에서 이어 시작하되 같은 구도를 베끼지 않는다(재현: 더한 샷이 바로 옆 샷 구도를 되풀이했다).
  it('설계 지시문은 앞 샷이 끝난 상태에서 이어 시작하되, 바로 앞 · 뒤 샷과 같은 크기 · 같은 방향 구도를 되풀이하지 말고 이야기의 동작을 따르라고 말한다', async () => {
    seed(addedShot('sh_01_09', STORY))
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    const { prompt } = llm.calls[0]
    expect(prompt).toContain('sh_01_02 가 끝난 순간')
    expect(prompt).toContain('동일 구도 복제 금지')
    expect(prompt).toContain('이야기가 이긴다')
  })
})

describe('더한 샷 한 샷 설계 — 코드가 계산하는 것', () => {
  const design = async (added = addedShot('sh_01_09', STORY)) => {
    seed(added)
    const out = await refillAddedShots(PROJECT, [added.shot_id], undefined, DESIGN)
    return out.get(added.shot_id)?.static_spec as Spec
  }

  // 왜: 재현 sh_01_04 — "둘이 우산 하나를 같이 쓰고 나란히"인데 앞 샷 끝 자리를 베껴 화면 양 끝에 섰다. 모델이 이야기대로 정한 상태로 화면 자리를 코드가 계산한다.
  it('모델이 정한 인물 시작 · 끝 자리 · 향 · 자세로 화면 자리를 코드가 계산해, 이야기의 동작이 앞 샷에서 빌린 간격보다 앞선다', async () => {
    const added = addedShot('sh_01_09', STORY)
    const copied = fillAddedShot({ shot: added, sceneShots: [P0, P1, P2, added, P3], stage: STAGE, format: 'vertical_9:16' })!.static_spec as unknown as Spec
    const spec = await design(added)
    const gap = (s: Spec) => {
      const xs = s.screen_layout.characters.map((c) => c.start.screen_x)
      return Math.abs(xs[0] - xs[1])
    }
    expect(gap(spec)).toBeLessThan(gap(copied))
    const doshik = spec.screen_layout.characters.find((c) => c.character_id === 'doshik')!
    expect(doshik.end).toBeTruthy()
    expect(spec.character_blocking.find((b) => b.character_id === 'doshik')?.pose).toContain('holding the umbrella over both')
  })

  // 왜: 180° 축은 파이프라인처럼 코드가 지킨다 — 모델이 축 반대편(북쪽)을 고르면 관객의 좌우가 뒤집힌다.
  it('모델이 180° 축 반대편 카메라를 고르면 코드가 축 안쪽으로 되돌린다', async () => {
    llm.reply = { ...structuredClone(REPLY), camera: { ...REPLY.camera, from_direction: 'N' } }
    const spec = await design()
    expect(spec.screen_layout.axis_corrected).toBe(true)
    expect(spec.screen_layout.camera.y).toBeLessThan(0)
  })

  // 왜: 사람이 고른 것은 사람의 뜻이다(리드 결정) — 크기는 설계가 바꾸지 않고, 창에서 고른 앵글 · 빛도 그대로 둔다.
  it('사람이 고른 크기 · 앵글 · 빛은 설계가 바꾸지 않는다', async () => {
    llm.reply = { ...structuredClone(REPLY), shot_type: 'WS', camera: { ...REPLY.camera, height: 'high' } }
    const spec = await design(addedShot('sh_01_09', STORY, {
      shot_type: 'CU', camera_config: { ...CAMERA, pan: 15 }, lighting_config: { position: 'left', brightness: 70, colorTemp: 3200 },
    }))
    expect(spec.shot_type).toBe('CU')
    expect(stored('sh_01_09').shot_type).toBe('CU')
    expect(spec.camera_setup.height).toBe('low')
    expect(spec).not.toHaveProperty('lighting')
  })

  // 왜: 재현 sh_02_03 — 이야기의 우산이 실사에서 사라졌다(소품 칸이 비어 소품 참고 그림 · 줄이 없었다). 설계가 소품 칸 · 배경 겹 · 초점을 채운다.
  //   프로젝트 소품 표에 없는 것은 넣지 않는다 — 참고 그림이 없는 이름만 실리면 모델이 지어낸다.
  it('설계가 정한 배경 겹 · 초점 · 소품 자리가 칸에 실리고, 프로젝트 소품 표에 없는 소품은 넣지 않는다', async () => {
    const spec = await design()
    expect(spec.framing).toEqual({ rule: 'center', layers: REPLY.framing.layers, focal_point: 'the shared umbrella' })
    expect(spec.depth_of_field).toBe('shallow')
    expect(spec.prop_placement).toEqual([{ prop: 'black_umbrella', position_in_frame: 'above both heads' }])
    expect(spec.first_frame_prompt).toBe(REPLY.first_frame)
  })

  // 왜: 고친 판 확인(사본 sh_02_04) — 이야기에 없는 서윤의 젖은 가방을 모델이 도식에게 메게 해 러프에 가방이 그려졌다.
  //   이야기가 말하는 소품(이름 · 이름 끝 낱말)이나 바로 앞 · 뒤 샷이 든 소품(이어짐)만 넣는다.
  it('이야기에도 바로 앞뒤 샷에도 없는 소품은 설계가 골라도 소품 칸에 넣지 않는다', async () => {
    llm.reply = { ...structuredClone(REPLY), props: [{ prop: 'black_umbrella', position_in_frame: 'held by Doshik' }, { prop: 'wet_backpack', position_in_frame: 'on his shoulder' }] }
    const spec = await design(addedShot('sh_01_09', '도식이 걸음을 멈추고 뒤돌아본다'))
    expect(spec.prop_placement?.map((p) => p.prop)).toEqual(['black_umbrella'])
    llm.reply = { ...structuredClone(REPLY), props: [{ prop: 'wet_backpack', position_in_frame: 'in her arms' }] }
    const told = await design(addedShot('sh_01_09', '서윤이 젖은 가방을 꼭 끌어안는다'))
    expect(told.prop_placement?.map((p) => p.prop)).toEqual(['wet_backpack'])
  })

  // 왜: 고친 판 확인(사본 sh_02_04, MCU) — "멈추고 돌아본다"인데 모델이 끝 자리를 1m 넘게 옮겨 끝 장에서 도식이 화면 밖으로 반쯤 나갔다.
  //   멈춘 카메라에서 이야기의 인물이 끝에 화면 밖으로 나가면 자리는 시작 자리에 두고 향 · 자세만 바꾼다(제자리에서 돌아선다).
  it('끝 자리 때문에 그 샷 인물이 끝 장에서 화면 밖으로 나가면, 자리는 시작 자리에 두고 향 · 자세만 바꾼다', async () => {
    llm.reply = { ...structuredClone(REPLY), end: [{ character_id: 'doshik', x: 6.5, y: 0, facing_deg: 180, posture: 'standing' }] }
    const spec = await design(addedShot('sh_01_09', STORY, { shot_type: 'MCU' }))
    const doshik = spec.screen_layout.characters.find((c) => c.character_id === 'doshik')!
    expect(doshik.end).toBeTruthy()
    const end = doshik.end as { screen_x: number; in_frame?: boolean; facing?: string }
    expect(end.in_frame).not.toBe(false)
    expect(end.screen_x).toBeCloseTo(doshik.start.screen_x, 1)
    expect(end.facing).not.toBe(doshik.start.facing)
  })

  // 왜: 모델 답이 무대 밖으로 터무니없으면(수백 m) 화면 계산이 무너진다 — 그 인물만 빌린 자리(지금 채우기)로 둔다.
  it('모델 답의 인물 자리가 무대에서 터무니없이 멀면 그 인물은 앞 샷에서 빌린 자리로 둔다', async () => {
    const added = addedShot('sh_01_09', STORY)
    const copied = fillAddedShot({ shot: added, sceneShots: [P0, P1, P2, added, P3], stage: STAGE, format: 'vertical_9:16' })!.static_spec as unknown as Spec
    llm.reply = { ...structuredClone(REPLY), start: [{ ...REPLY.start[0], x: 900, y: -700 }, REPLY.start[1]], end: [] }
    const spec = await design(added)
    const seoyun = spec.screen_layout.characters.find((c) => c.character_id === 'seoyun')!
    expect(seoyun.start.posture).toBe(copied.screen_layout.characters.find((c) => c.character_id === 'seoyun')!.start.posture)
    expect(spec.added_fill.design?.out.start.map((s) => s.character_id)).toEqual(['doshik'])
  })
})

describe('설계한 더한 샷의 러프 칸', () => {
  // 왜: 채운 더한 샷의 러프 끝 장은 "시작과 거의 같은 멈춘 그림"이었다 — 설계한 움직임(돌아섬)과 끝 자리를 끝 장에 싣는다. 영상 칸은 쓰지 않는다.
  it('설계한 더한 샷의 러프 칸은 끝 장에 설계한 움직임과 끝 자리를 싣는다', async () => {
    seed(addedShot('sh_01_09', STORY))
    const out = await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    const staticSpec = out.get('sh_01_09')?.static_spec as RoughStoryboardSpec['staticSpec']
    const cell = buildRoughGridCell(
      { shotType: 'MS', actionDescription: STORY, characterNames: ['Seoyun', 'Doshik'], characterNameById: new Map([['seoyun', 'Seoyun'], ['doshik', 'Doshik']]), spec: addedDesignRoughSpec(staticSpec, null as RoughStoryboardSpec['dynamicSpec'] | null) },
      'sh_01_09',
    )
    expect(cell.end).toContain('Doshik turns to face the camera.')
    expect(cell.end).not.toContain('nearly identical to START')
    expect(addedDesignRoughSpec(P2.static_spec as RoughStoryboardSpec['staticSpec'], P2.dynamic_spec as RoughStoryboardSpec['dynamicSpec'])).toEqual({ staticSpec: P2.static_spec, dynamicSpec: P2.dynamic_spec })
  })
})

// ── 검토 rev-w-addshot 고침(H1 · M1 · 낮음 1 · 3 · 4 · 7) ─────────────────────────────────────────────
// 세 사람 무대: 서윤 · 도식은 가까이, 김 씨는 멀리(이 샷 인물 아님) — 검토자 탐침과 같은 모양.
const STAGE3 = (kimAt = 14): SceneStage => ({
  scene_id: 'scene_1', unit: 'm', landmarks: [{ id: 'bus_stop', label: 'bus stop sign', x: 0, y: 3 }],
  axis: { from: 'seoyun', to: 'doshik' }, camera_side: 'right',
  beats: [{ beat: 0, characters: [
    { character_id: 'seoyun', x: -1, y: 0, facing_deg: 90, posture: 'standing' },
    { character_id: 'doshik', x: 1, y: 0, facing_deg: 270, posture: 'standing' },
    { character_id: 'kim', x: kimAt, y: kimAt, facing_deg: 180, posture: 'standing' },
  ] }],
  version: 2,
})
const Q1 = pipelineShot('sh_01_01', { type: 'MS', from: 'S', lens: 35, first: 'Seoyun and Doshik at the stop', motion: '', chars: { seoyun: [-0.4, 'standing'], doshik: [0.4, 'standing'] } })
const BASE_OUT = {
  camera: { subject: ['seoyun', 'doshik'] as string[] | 'group', from_direction: 'S' as CompassDir, height: 'eye' as const, lens_mm: 50, over_shoulder_of: null as string | null, pov_of: null as string | null },
  start: [] as Array<Record<string, unknown>>, end: [] as Array<Record<string, unknown>>, framing: { rule: 'thirds' as const, layers: { background: 'rainy road' }, focal_point: 'Seoyun' }, depth_of_field: 'shallow' as const,
  props: [], first_frame: 'Seoyun looks at Doshik.', motion: '',
}
const designOf = (out: Partial<typeof BASE_OUT> & Record<string, unknown>, key = 'k'): StoredAddedDesign => ({ version: 1, key, model: 'm', out: { ...BASE_OUT, ...out } as unknown as StoredAddedDesign['out'] })
type Layout = { characters: Array<{ character_id: string; start: { screen_x: number; apparent_height: number } }> }
const fillWith = (design: StoredAddedDesign | null, stage: SceneStage = STAGE3(), type = 'MCU') => {
  const shot = addedShot('sh_01_09', '서윤이 도식을 바라본다', { shot_type: type })
  const f = fillAddedShot({ shot, sceneShots: [Q1, shot], stage, format: 'horizontal_16:9', design })
  return f?.static_spec as { screen_layout?: Layout; added_fill?: { design?: unknown; design_failed?: { reason: string } } } | null
}

describe('설계 답이 이 샷 인물을 화면에서 빼도(H1)', () => {
  // 왜: 검토 H1 — 모델이 이 샷 인물의 시점(pov)을 고르거나 MCU 에서 한 사람만 피사체로 고르면 다른 인물이 화면에서 빠져 자리 계산이 통째로 실패했다.
  //   그러면 더한 직후 채운 자리까지 빛만 남은 칸으로 덮이고, 설계가 저장되지 않아 그릴 때마다 모델을 다시 불렀다.
  it('설계가 이 샷 인물을 카메라로 삼거나(시점) 한 사람만 피사체로 골라 다른 인물이 빠지면, 빠지는 인물을 피사체에 더해 다시 계산해 자리를 채우고 설계를 남긴다', () => {
    for (const camera of [
      { ...BASE_OUT.camera, subject: ['doshik'], pov_of: 'seoyun' },
      { ...BASE_OUT.camera, subject: ['seoyun'], from_direction: 'E' as CompassDir },
      { ...BASE_OUT.camera, subject: ['doshik'], pov_of: 'doshik' },
    ]) {
      const spec = fillWith(designOf({ camera }))
      expect(spec?.screen_layout?.characters.map((c) => c.character_id).sort()).toEqual(['doshik', 'seoyun'])
      expect(spec?.added_fill?.design).toBeTruthy()
    }
  })

  // 왜: 검토 H1 — 코드에서 "group" 은 무대 위 모든 사람이라, 이 샷에 없는 먼 사람(김 씨)까지 피사체가 되어 카메라가 물러났다(MCU 인데 화면 높이 10%, 멀면 자리 없음).
  it('설계 피사체가 group 이면 무대 전원이 아니라 이 샷 인물로 잡아, 이 샷에 없는 먼 사람 때문에 카메라가 물러나지 않는다', () => {
    for (const kimAt of [14, 25, 40]) {
      const group = fillWith(designOf({ camera: { ...BASE_OUT.camera, subject: 'group' } }), STAGE3(kimAt))
      const pair = fillWith(designOf({ camera: { ...BASE_OUT.camera, subject: ['seoyun', 'doshik'] } }), STAGE3(kimAt))
      expect(group?.screen_layout).toBeTruthy()
      expect(group?.screen_layout).toEqual(pair?.screen_layout)
      expect(Math.min(...group!.screen_layout!.characters.map((c) => c.start.apparent_height))).toBeGreaterThan(0.3)
    }
  })

  // 왜: 검토 H1 — 다시 계산해도 자리를 못 잡는 설계(망가진 답)여도 지금 채우기 자리는 남아야 한다. 그 열쇠는 실패로 남겨 다시 부르지 않는다.
  it('다시 계산해도 자리를 못 잡는 설계는 버리고 지금 채우기로 자리를 채우며, 그 열쇠를 실패로 남긴다 — 빛만 남은 칸으로 덮지 않는다', () => {
    const broken = designOf({ start: [{ character_id: 'doshik', x: Number.NaN, y: Number.NaN, facing_deg: 0, posture: 'standing' }] })
    const spec = fillWith(broken)
    const plain = fillWith(null)
    expect(spec?.screen_layout).toEqual(plain?.screen_layout)
    expect(spec?.added_fill?.design).toBeUndefined()
    expect(spec?.added_fill?.design_failed?.reason).toBe('unplaceable')
  })
})

describe('설계 실패 · 늦음 · 동시 부르기 · 무대 바뀜(낮음 1 · 3 · 7)', () => {
  // 왜: 검토 낮음 1 — 모델이 멈춘 동안 그 샷을 그릴 때마다 마감(30초)까지 다시 기다렸다. 실패한 열쇠를 잠깐 기억한다.
  it('글 모델이 실패하거나 늦으면 그 열쇠를 잠깐 기억해, 한동안은 다시 그려도 모델을 부르지 않고 지금 채우기로 그린다', async () => {
    seed(addedShot('sh_01_09', STORY))
    llm.mode = 'fail'
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    expect(llm.calls).toHaveLength(1)
    const mark = (stored('sh_01_09').static_spec as { added_fill: { design_failed: { at: number; reason: string } } }).added_fill
    expect(mark.design_failed.reason).toBe('no_answer')
    mark.design_failed.at -= ADDED_DESIGN_RETRY_AFTER_MS + 1
    llm.mode = 'ok'
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    expect(llm.calls).toHaveLength(2)
  })

  // 왜: 검토 낮음 1 — 마감이 설계를 시작할 때부터 30초라 앞뒤 일(읽기 · 번역 · 내용 검사 · 그림 제출)과 합쳐 60초 요청 한도를 넘길 수 있었다.
  //   요청 시작부터 32초 안에 설계가 끝나게(뒤 일에 28초 남김), 3초도 안 남았으면 설계하지 않는다.
  it('설계 마감은 러프 요청 시작부터 32초 안이고, 남은 시간이 3초보다 적으면 설계하지 않는다', () => {
    expect(addedShotDesignTimeoutMs(1_000, 1_000)).toBe(30_000)
    expect(addedShotDesignTimeoutMs(1_000, 11_000)).toBe(22_000)
    expect(addedShotDesignTimeoutMs(1_000, 31_000)).toBe(0)
  })

  // 왜: 검토 낮음 3 — 같은 더한 샷을 두 요청이 함께 그리면 모델을 두 번 불러 답이 갈리고, 러프와 저장된 설계가 어긋날 수 있었다.
  it('같은 샷을 두 요청이 함께 설계하면 모델은 한 번만 부르고 두 요청이 같은 설계를 쓴다', async () => {
    seed(addedShot('sh_01_09', STORY))
    const [a, b] = await Promise.all([
      refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN),
      refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN),
    ])
    expect(llm.calls).toHaveLength(1)
    expect(a.get('sh_01_09')?.static_spec).toEqual(b.get('sh_01_09')?.static_spec)
  })

  // 왜: 검토 낮음 7 — Writer 를 다시 돌려 무대가 옮겨져도 열쇠가 같으면 옛 좌표 설계를 그대로 써, 카메라가 26m · 46m 로 물러난 자리가 저장됐다.
  it('씬 무대가 바뀌면 옛 무대로 만든 설계는 쓰지 않고 다시 설계한다', async () => {
    seed(addedShot('sh_01_09', STORY))
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    const scene = db.tables.scenes[0]
    const moved = structuredClone(STAGE)
    for (const b of moved.beats) for (const c of [...b.characters, ...(b.end_characters ?? [])]) c.y += 20
    scene.stage = moved
    const row = stored('sh_01_09') as unknown as AddedShotRow
    expect(addedShotNeedsDesign(row, ['seoyun', 'doshik'], moved)).toBe(true)
    const plain = fillAddedShot({ shot: row, sceneShots: [row], stage: moved, format: 'vertical_9:16' })
    expect((plain?.static_spec as { added_fill?: { design?: unknown } } | null)?.added_fill?.design).toBeUndefined()
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    expect(llm.calls).toHaveLength(2)
  })
})

describe('사람이 창에서 고른 눈높이(낮음 4)', () => {
  // 왜: 검토 낮음 4 — [+ 샷 추가] 창에서 일부러 고른 눈높이는 고르지 않은 것(처음 값)과 같아 설계가 하이 · 로 앵글로 덮었다.
  it('[+ 샷 추가] 창에서 일부러 고른 눈높이는 설계가 바꾸지 않는다', async () => {
    llm.reply = { ...structuredClone(REPLY), camera: { ...REPLY.camera, height: 'high' } }
    const chosen = addedShot('sh_01_09', STORY, { static_spec: { shot_id: 'sh_01_09', added_fill: { version: 1, from: null, side: null, beat: null, lighting_from: null, height_chosen: true } } })
    seed(chosen)
    const out = await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    const spec = out.get('sh_01_09')?.static_spec as Spec & { added_fill: { height_chosen?: boolean } }
    expect(spec.camera_setup.height).toBe('eye')
    expect(spec.added_fill.height_chosen).toBe(true)
    expect(llm.calls[0].prompt).toContain('사람이 고른 앵글 eye')
    seed(addedShot('sh_01_10', STORY))
    const free = (await refillAddedShots(PROJECT, ['sh_01_10'], undefined, DESIGN)).get('sh_01_10')?.static_spec as Spec
    expect(free.camera_setup.height).toBe('high')
  })
})

describe('움직임을 설계한 더한 샷의 실사(M1)', () => {
  // 왜: 검토 M1 — 러프 끝 장은 설계한 움직임 · 끝 자리를 그리는데 실사는 그 샷을 "멈춘 러프"로 보고 세 칸을 같은 그림 · 화살표 없이 그리라 했다(러프 끝 장과 반대 지시).
  it('움직임 · 끝 상태를 설계한 더한 샷은 실사가 멈춘 러프로 보지 않고, 움직임이 없는 채운 샷은 지금처럼 멈춘 러프로 본다', async () => {
    seed(addedShot('sh_01_09', STORY))
    const out = await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    const t = 1_800_000_000_000
    const rough = { generatedAt: t + 1500, frames: { start: `a.png?v=${t}`, direction: `b.png?v=${t + 20}`, end: `c.png?v=${t + 900}` } }
    const designedSpec = out.get('sh_01_09')?.static_spec
    expect(roughIsStaticHold({ source: 'manual', static_spec: designedSpec, dynamic_spec: null, design_ref: null, rough_storyboard: rough })).toBe(false)
    const added = addedShot('sh_01_10', STORY)
    const plain = fillAddedShot({ shot: added, sceneShots: [P0, P1, P2, added, P3], stage: STAGE, format: 'vertical_9:16' })!.static_spec
    expect(roughIsStaticHold({ source: 'manual', static_spec: plain, dynamic_spec: null, design_ref: null, rough_storyboard: rough })).toBe(true)
  })
})

describe('다시 계산의 겹침 · 실패 표시(재검토 낮음 1 · 2)', () => {
  // 왜: 재검토 낮음 1 — 한 사람만 피사체 + 축 위 방향(E) 답을 다시 계산하면 더한 인물(도식)과 피사체(서윤)가 화면 한가운데 겹쳐(도식 등이 서윤을 가림)
  //   지금 채우기보다 못한 구도가 설계째 남았다. 두 사람이 다 있는지만이 아니라 겹치지 않는지까지 본다(겹침 = 화면 x 차이 0.15 미만).
  it('다시 계산으로 더한 인물이 다른 인물과 화면에서 겹치면 앞 샷 방향으로 다시 계산해, 두 사람이 겹치지 않게 놓는다', () => {
    const spec = fillWith(designOf({ camera: { ...BASE_OUT.camera, subject: ['seoyun'], from_direction: 'E' } }))
    const xs = spec!.screen_layout!.characters.map((c) => c.start.screen_x)
    expect(xs).toHaveLength(2)
    expect(Math.abs(xs[0] - xs[1])).toBeGreaterThanOrEqual(0.15)
    expect(spec?.added_fill?.design).toBeTruthy()
  })

  // 왜: 앞 샷 방향으로도 겹치면 그 설계로는 쓸 만한 구도가 없다 — 설계를 버리고 지금 채우기로 채우며, 그 열쇠를 실패로 남겨 다시 부르지 않는다.
  it('앞 샷 방향으로 다시 계산해도 겹치면 설계를 버리고 지금 채우기로 채우며, 그 열쇠를 실패로 남긴다', () => {
    const stacked = designOf({
      camera: { ...BASE_OUT.camera, subject: ['seoyun'], pov_of: 'doshik' },
      start: [
        { character_id: 'seoyun', x: 0, y: 0, facing_deg: 0, posture: 'standing' },
        { character_id: 'doshik', x: 0, y: 0.05, facing_deg: 0, posture: 'standing' },
      ],
    })
    const spec = fillWith(stacked)
    const plain = fillWith(null)
    expect(spec?.screen_layout).toEqual(plain?.screen_layout)
    expect(spec?.added_fill?.design).toBeUndefined()
    expect(spec?.added_fill?.design_failed?.reason).toBe('unplaceable')
  })

  // 왜: 재검토 낮음 2 — 설계 자리도 지금 채우기 자리도 못 잡고 빛 · 고른 앵글 표시도 없으면 칸이 비어 실패가 저장되지 않아, 그릴 때마다 모델을 다시 불렀다.
  it('설계 자리도 지금 채우기 자리도 못 잡고 빛 · 고른 앵글 표시도 없어도, 실패 표시를 남겨 다음 그리기에 모델을 다시 부르지 않는다', async () => {
    const broken = structuredClone(STAGE)
    for (const b of broken.beats) for (const c of [...b.characters, ...(b.end_characters ?? [])]) c.x = Number.NaN
    seed(addedShot('sh_01_09', STORY), [])
    db.tables.scenes[0].stage = broken
    llm.reply = { ...structuredClone(REPLY), start: [], end: [] }
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    await refillAddedShots(PROJECT, ['sh_01_09'], undefined, DESIGN)
    expect(llm.calls).toHaveLength(1)
    const spec = stored('sh_01_09').static_spec as { screen_layout?: unknown; added_fill?: { design_failed?: { reason: string } } }
    expect(spec.screen_layout).toBeUndefined()
    expect(spec.added_fill?.design_failed?.reason).toBe('unplaceable')
  })
})
