// 더한 샷 채우기(오너 2026-11-27 N2 "채팅으로 더한 샷은 앞뒤 샷의 내용으로 정보 채우기 — writer 파이프라인에 추가한 기능") — 순수 함수.
//   채팅 · [+ 샷 추가](writer-store addShot)로 더한 샷은 이야기 · 샷 크기 · 길이 · 대사 · 인물만 있고, 파이프라인이 샷마다 채우는
//   인물 자리 · 자세(무대 배치) · 모습 키 · 빛이 비어 있었다. 인물이 둘 이상이면 러프 · 실사가 누가 어디 서는지 몰랐다(W6 ②).
//   여기서 같은 씬의 바로 앞 · 뒤 샷과 씬 무대(scenes.stage)로 그 빈 칸을 채운다. 계산은 파이프라인 자기 코드(applyStageToShots ·
//   장부 핀 규칙)만 쓰고 글 모델은 부르지 않는다.
//   - 자리 · 자세: 앞 샷이 끝난 무대 상태(장부가 정한 변화 주인 샷보다 앞이면 변화 전 — ledger "앞 샷 START, 뒤 샷 END"),
//     앞 샷이 없으면 뒤 샷이 시작하는 상태, 둘 다 없으면 씬 무대의 첫 순간. 무대가 없거나 그 샷 인물이 무대에 없으면 채우지 않는다.
//   - 모습 키: 같은 씬 가까운 앞 샷(없으면 뒤 샷)이 쓴 그 인물의 모습. 없으면 지금 값(처음은 'current').
//   - 빛: 앞(없으면 뒤) 샷의 빛. 사람이 [+ 샷 추가] 창에서 빛을 고른 샷은 빌리지 않는다.
//   - 빌리지 않는 것: 움직임(dynamic_spec) · 소품 자리 · 구도 겹 · 초점 · 심도 · 색감 — 그 샷 · 그 카메라만의 것이다.
//   채운 칸은 static_spec 에 파이프라인과 같은 모양으로 두고 표시 added_fill 을 붙인다(새 DB 칸 없음). 약속: tests/writer/added-shot-fill.test.ts
//   한 샷 설계(w1202 B · stage/added_shot_design): 러프 길이 이야기가 있는 더한 샷을 글 모델로 설계하면 그 답(added_fill.design)을 재료로
//   같은 무대 계산을 한다 — 시작 · 끝 상태 · 카메라 · 구도 겹 · 초점 · 소품 자리가 그 샷의 것이 된다. 열쇠(이야기 · 인물 · 크기 · 앵글)가 같으면
//   다시 계산할 때도 저장된 답을 쓴다(모델 없이). 인물 칸에 섞인 소품 id 는 사람 맞추기에서 뺀다(w1202 A2, people).
import type {
  CompassDir,
  SceneStage,
  ShotCameraSetup,
  ShotDesign,
  ShotStaticSpec,
  StageCharacterState,
  StagePosture,
} from '@/lib/writer/types/pipeline'
import { applyStageToShots, defaultCameraSetup, stageStatesForBeat } from '@/lib/writer/pipeline/stage/apply'
import { aspectRatioOf, isCompassDir } from '@/lib/writer/pipeline/stage/geometry'
import { deriveTransitions, normalizeStageTransitions, transitionKey } from '@/lib/writer/pipeline/stage/ledger'
import { postureFromMotionText, postureFromPoseText } from '@/lib/writer/pipeline/stage/posture_text'
import { isDefaultLighting } from '@/lib/writer/shot-config-from-design'
import { angleOfCamera } from '@/lib/writer/shot-edit'
import { ADDED_FILL_VERSION, isAddedFillSpec } from '@/lib/writer/pipeline/stage/added_fill_mark'
import { ADD_SHOT_START_LIGHTING } from '@/lib/writer/add-shot-defaults'
import {
  ADDED_DESIGN_RETRY_AFTER_MS,
  addedShotDesignKey,
  stageFingerprint,
  storedAddedDesignOf,
  type AddedDesignFailure,
  type AddedShotDesign,
  type AddedShotDesignInput,
  type DesignNeighbor,
  type StoredAddedDesign,
} from '@/lib/writer/pipeline/stage/added_shot_design'

export { ADDED_FILL_VERSION, isAddedFillSpec }

/** 샷 행(DB shots) 중 채우기가 읽는 칸. */
export interface AddedShotRow {
  shot_id: string
  scene_id?: string | null
  source?: unknown
  shot_type?: unknown
  characters?: unknown
  character_appearance_keys?: unknown
  camera_config?: unknown
  lighting_config?: unknown
  static_spec?: unknown
  dynamic_spec?: unknown
  design_ref?: unknown
  action_description?: unknown
  action_description_native?: unknown
}

/** 채운 표시 — 어느 샷의 어느 순간을 이었는지(사람이 읽는 기록 · 되돌리기 열쇠). */
export interface AddedFillMark {
  version: number
  /** 자리 · 자세를 이은 샷 id(없으면 씬 무대만으로 — null). */
  from: string | null
  /** 'end' = 앞 샷이 끝난 상태, 'start' = 뒤 샷이 시작하는 상태(이을 샷이 없으면 씬 첫 순간). 자리를 못 채웠으면 null. */
  side: 'end' | 'start' | null
  beat: number | null
  /** 빛을 이은 샷 id. */
  lighting_from: string | null
  /** 한 샷 설계로 채웠으면 그 답(w1202 B) — 다시 계산할 때 모델 없이 쓰는 재료. */
  design?: StoredAddedDesign
  /** 설계를 못 쓴 열쇠(검토 H1 · 낮음 1) — 자리를 못 잡은 설계(unplaceable)는 다시 부르지 않고, 답이 없던 것(no_answer)은 잠깐 뒤 다시 부른다. */
  design_failed?: AddedDesignFailure
  /** [+ 샷 추가] 창에서 사람이 앵글을 일부러 골랐다(눈높이 포함, 검토 낮음 4) — 설계가 높이를 바꾸지 않는다. */
  height_chosen?: true
}

export interface AddedShotFill {
  /** 채운 설계 칸 — 채울 것이 하나도 없으면 null(지금처럼 비움). */
  static_spec: Record<string, unknown> | null
  /** 지금 인물 목록과 정확히 같은 모습 키. */
  character_appearance_keys: Record<string, string>
}

export interface AddedShotFillInput {
  shot: AddedShotRow
  /** 같은 씬의 샷 전부, 보드 순서(더한 샷 포함). */
  sceneShots: readonly AddedShotRow[]
  /** scenes.stage — 없거나 모양이 다르면 자리 · 자세는 채우지 않는다. */
  stage?: unknown
  /** 프로젝트 화면 비율(settings.format). */
  format?: string | null
  /** 프로젝트 인물 표의 id — 주면 인물 칸 중 이 사람들만 자리를 채운다(소품 id 를 사람으로 세지 않는다, w1202 A2). 비었으면 가르지 않는다. */
  people?: readonly string[]
  /** 한 샷 설계 답(w1202 B) — 주지 않으면 저장된 답 중 열쇠가 지금과 같은 것을 쓴다. null 이면 설계 없이 채운다. */
  design?: StoredAddedDesign | null
  /** 이번에 설계를 못 받은 기록(답 없음 · 늦음) — 주지 않으면 저장된 기록 중 열쇠가 같은 것을 잇는다. */
  designFailure?: AddedDesignFailure | null
  /** 이번 계산 시각 — 자리를 못 잡은 설계를 실패로 남길 때 쓴다(없으면 0, 같은 입력이면 같은 값). */
  now?: number
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()))] : []

/**
 * 채울 수 있는 더한 샷인가 — 사람이 더한 샷(source 'manual')이고 파이프라인 설계(design_ref · 움직임)가 없으며,
 *   설계 칸이 비었거나 이 채우기가 채운 칸이다. 그 밖의 설계(다른 엔진 등)는 건드리지 않는다.
 */
export function isFillableAddedShot(row: AddedShotRow | null | undefined): boolean {
  if (!row || row.source !== 'manual') return false
  if (typeof row.design_ref === 'string' && row.design_ref.trim()) return false
  if (row.dynamic_spec !== null && row.dynamic_spec !== undefined) return false
  return row.static_spec === null || row.static_spec === undefined || isAddedFillSpec(row.static_spec)
}

function keyOf(row: AddedShotRow | undefined, characterId: string): string | null {
  const keys = row?.character_appearance_keys
  if (!isRecord(keys)) return null
  const key = keys[characterId]
  return typeof key === 'string' && key.trim() ? key.trim() : null
}

type Lighting = ShotStaticSpec['lighting']

/** 사람이 빛을 고르지 않은 샷인가 — 비어 있거나 DB 처음 값(front/50/5000), 또는 [+ 샷 추가] 창의 처음 값(5600K) 그대로. */
function lightingUntouched(value: unknown): boolean {
  if (!isRecord(value)) return true
  if (isDefaultLighting(value as Parameters<typeof isDefaultLighting>[0])) return true
  const start = ADD_SHOT_START_LIGHTING
  return (value.position ?? start.position) === start.position && (value.brightness ?? start.brightness) === start.brightness && (value.colorTemp ?? start.colorTemp) === start.colorTemp
}

function lightingOf(row: AddedShotRow): Lighting | null {
  const spec = isRecord(row.static_spec) ? row.static_spec : null
  const l = spec && isRecord(spec.lighting) ? spec.lighting : null
  if (!l) return null
  const out: Partial<Lighting> = {}
  if (typeof l.key_fill_ratio === 'string' && l.key_fill_ratio.trim()) out.key_fill_ratio = l.key_fill_ratio
  if (typeof l.color_temp_kelvin === 'number' && Number.isFinite(l.color_temp_kelvin) && l.color_temp_kelvin > 0) out.color_temp_kelvin = l.color_temp_kelvin
  if (l.quality === 'hard' || l.quality === 'soft' || l.quality === 'diffused') out.quality = l.quality
  if (typeof l.key_direction === 'string' && l.key_direction.trim()) out.key_direction = l.key_direction
  return out.key_direction || out.quality || out.color_temp_kelvin ? (out as Lighting) : null
}

interface LayoutLike {
  beat: number
  characters: Array<{ character_id?: unknown; start?: { posture?: unknown }; end?: { posture?: unknown } }>
  end_derived?: { characters?: unknown }
}
function layoutOf(row: AddedShotRow): LayoutLike | null {
  const spec = isRecord(row.static_spec) ? row.static_spec : null
  const lay = spec && isRecord(spec.screen_layout) ? spec.screen_layout : null
  if (!lay || typeof lay.beat !== 'number' || !Number.isFinite(lay.beat)) return null
  return { ...(lay as unknown as LayoutLike), characters: Array.isArray(lay.characters) ? (lay.characters as LayoutLike['characters']) : [] }
}

const POSTURES: ReadonlySet<string> = new Set(['standing', 'sitting', 'kneeling', 'crouching', 'lying', 'walking', 'running', 'floating', 'other'])
const isPosture = (v: unknown): v is StagePosture => typeof v === 'string' && POSTURES.has(v)

/** 이은 샷이 그 인물을 그린 자세 — 끝 상태(side 'end')는 END 배치(러프 전용 END 추정은 제외), 시작은 START 배치. 모르면 null. */
function refPosture(layout: LayoutLike, characterId: string, side: 'end' | 'start'): StagePosture | null {
  const ch = layout.characters.find((c) => c?.character_id === characterId)
  if (!ch) return null
  const derived = Array.isArray(layout.end_derived?.characters) && (layout.end_derived.characters as unknown[]).includes(characterId)
  const place = side === 'end' && ch.end && !derived ? ch.end : ch.start
  return isPosture(place?.posture) ? place.posture : null
}

function parseStage(value: unknown): SceneStage | null {
  if (!isRecord(value) || !Array.isArray(value.beats) || !value.beats.length) return null
  const beats = value.beats as unknown[]
  const ok = beats.every((b) => isRecord(b) && typeof b.beat === 'number' && Array.isArray(b.characters))
  if (!ok) return null
  return {
    ...(value as unknown as SceneStage),
    landmarks: Array.isArray(value.landmarks) ? (value.landmarks as SceneStage['landmarks']) : [],
    axis: isRecord(value.axis) ? (value.axis as SceneStage['axis']) : null,
    camera_side: value.camera_side === 'left' ? 'left' : 'right',
  }
}

const LENS_DEFAULT = 35
// 일어나기 · 몸 일으키기 — 파이프라인 자세 낱말(posture_text)에 없는 말이라 여기서만 더 본다(여러 사람 샷의 "글이 자세를 말하는가" 판정 전용).
const RISE_WORDS = /일어나|일어난|일어섰|일으키|\bget(?:s|ting)?\s+up\b|\bgot\s+up\b|\bris(?:e|es|ing)\b|\brose\b|\bstand(?:s|ing)?\s+up\b/i
/** 배치에서 자세를 뺀다 — 자세를 비운 샷은 누운 자세 문장("lying down")도 싣지 않는다. */
function withoutPosture<T extends { posture?: unknown }>(place: T): T {
  const copy = { ...place }
  delete copy.posture
  return copy
}
/** 샷 글이 자세나 자세 바꿈을 말하는가 — 파이프라인 자세 낱말(문장 어디든) 또는 일어나기 말. */
function mentionsPosture(text: string | undefined): boolean {
  return !!text && (postureFromMotionText(text) !== null || RISE_WORDS.test(text))
}
/** 영어(인쇄 가능한 ASCII)로만 된 글. */
const ENGLISH_TEXT = /^[\x20-\x7E]+$/
const lensOf = (row: AddedShotRow | undefined): number | null => {
  const spec = row && isRecord(row.static_spec) ? row.static_spec : null
  const lens = spec?.lens_mm
  return typeof lens === 'number' && Number.isFinite(lens) && lens > 0 ? lens : null
}
const shotTypeOf = (row: AddedShotRow): string => String(row.shot_type ?? '').trim().toUpperCase()

/** 앞뒤 샷의 카메라 방향 — 어깨 너머 · 시점 샷의 방향은 그 인물 기준이라 쓰지 않는다. */
function directionOf(row: AddedShotRow | undefined): CompassDir | null {
  const spec = row && isRecord(row.static_spec) ? row.static_spec : null
  const setup = spec && isRecord(spec.camera_setup) ? spec.camera_setup : null
  if (!setup) return null
  if ((typeof setup.pov_of === 'string' && setup.pov_of.trim()) || (typeof setup.over_shoulder_of === 'string' && setup.over_shoulder_of.trim())) return null
  return isCompassDir(setup.from_direction) ? setup.from_direction : null
}

/** 이어 시작하는 상태 — 앞(없으면 뒤) 파이프라인 샷의 그 순간(장부 핀 규칙). 무대가 없거나 그 샷 인물이 무대에 없으면 null. */
interface PlacementBase {
  stage: SceneStage
  /** 그 순간 무대 인물 전원의 상태(그 샷 인물 밖의 인물도 — 시야 가림 · 축 계산에 쓴다). */
  chosen: StageCharacterState[]
  ref: AddedShotRow | undefined
  side: 'end' | 'start'
  beatUsed: number
  postureSilent: boolean
}

function placementBase(
  shot: AddedShotRow,
  characters: string[],
  before: readonly AddedShotRow[],
  after: readonly AddedShotRow[],
  sceneShots: readonly AddedShotRow[],
  stageValue: unknown,
): PlacementBase | null {
  const raw = parseStage(stageValue)
  if (!raw || !characters.length) return null
  const stage = normalizeStageTransitions(raw)
  const prev = before.find((s) => layoutOf(s))
  const next = prev ? undefined : after.find((s) => layoutOf(s))
  const ref = prev ?? next
  const side: 'end' | 'start' = prev ? 'end' : 'start'
  const firstBeat = [...stage.beats].sort((a, b) => a.beat - b.beat)[0].beat
  const refLayout = ref ? layoutOf(ref) : null
  const states = stageStatesForBeat(stage, refLayout?.beat ?? firstBeat)
  if (characters.some((id) => !states.start.some((s) => s.character_id === id))) return null

  // 장부 핀(ledger transitionPins 와 같은 규칙): 변화 주인 샷보다 앞의 샷은 변화 전, 뒤의 샷은 변화 뒤.
  const transitions = new Set(deriveTransitions(stage).map((t) => transitionKey(t.beat, t.character_id)))
  const owners = new Map(
    (raw.ledger?.transitions ?? [])
      .filter((t) => typeof t?.owner === 'string' && t.owner)
      .map((t) => [transitionKey(t.beat, t.character_id), t.owner as string] as const),
  )
  const refIndex = ref ? sceneShots.indexOf(ref) : -1
  const pickSide = (characterId: string): 'end' | 'start' => {
    if (!ref) return 'start'
    const key = transitionKey(states.beatUsed, characterId)
    const owner = transitions.has(key) ? owners.get(key) : undefined
    const ownerIndex = owner ? sceneShots.findIndex((s) => s.design_ref === owner) : -1
    if (ownerIndex < 0 || ownerIndex === refIndex) return side
    return refIndex < ownerIndex ? 'start' : 'end'
  }
  // 한 사람 샷은 글의 자세 낱말이 이긴다(오너 2026-09-08 #posture-authority 와 같은 규칙).
  //   여러 사람 샷의 글이 자세를 말하면(“두 사람이 일어난다”) 누구 자세인지 모른다 — 자리는 채우고 자세 낱말은 비워 글을 따르게 한다(리드 2026-11-27 검토 결정).
  const text = storyOf(shot)
  const textPosture = characters.length === 1 ? postureFromPoseText(text)?.posture ?? null : null
  const postureSilent = characters.length > 1 && mentionsPosture(text)
  const chosen: StageCharacterState[] = states.start.map((startState) => {
    const id = startState.character_id
    const pick = pickSide(id)
    const base = pick === 'end' ? (states.end.find((e) => e.character_id === id) ?? startState) : startState
    const posture = (characters.length === 1 && id === characters[0] ? textPosture : null) ?? (refLayout ? refPosture(refLayout, id, pick) : null) ?? base.posture
    // 무대 메모는 자세 글로 실사 지시문(영어)에 실린다 — 영어가 아닌 메모는 빼고 자세 · 깊이만 적는다(글 모델 없이).
    const { note, ...rest } = base
    return { ...rest, posture, ...(note && ENGLISH_TEXT.test(note) ? { note } : {}) }
  })
  return { stage, chosen, ref, side, beatUsed: states.beatUsed, postureSilent }
}

const sameState = (a: StageCharacterState, b: StageCharacterState | undefined) =>
  !!b && a.x === b.x && a.y === b.y && a.facing_deg === b.facing_deg && a.posture === b.posture

type Placement = { spec: ShotStaticSpec; mark: Pick<AddedFillMark, 'from' | 'side' | 'beat'>; issues: string[] }
type DesignCamera = Omit<AddedShotDesign['camera'], 'subject'> & { subject: string[] | null }

/**
 * 무대 계산 하나 — 그 샷 인물의 자리 · 자세 · 카메라. 못 채우면 null.
 *   design(한 샷 설계 답, w1202 B)이 있으면 그 시작 · 끝 상태 · 카메라 · 구도 겹 · 초점 · 소품 자리로, 없으면 빌린 상태 그대로 계산한다.
 *   화면 자리 · 180° 축 · 자세 권한은 어느 쪽이든 파이프라인 계산(applyStageToShots)이 한다.
 *   설계 카메라가 이 샷 인물을 화면에서 빼면(시점 = 이 샷 인물 · 한 사람만 피사체) 빠지는 인물을 피사체에 더해 한 번 더 계산한다(검토 H1).
 *   "group"은 코드에서 무대 위 모든 사람이라 이 샷에 없는 먼 사람까지 잡는다 — 이 샷 인물로 바꾼다.
 */
function stagePlacement(
  shot: AddedShotRow,
  characters: string[],
  before: readonly AddedShotRow[],
  after: readonly AddedShotRow[],
  sceneShots: readonly AddedShotRow[],
  stageValue: unknown,
  format: string | null | undefined,
  design: AddedShotDesign | null,
): Placement | null {
  const placed = placementBase(shot, characters, before, after, sceneShots, stageValue)
  if (!placed) return null
  const solve = (camera: DesignCamera | null) => solvePlacement(placed, shot, characters, before, after, format, design, camera)
  if (!design) return solve(null).result
  let camera: DesignCamera = { ...design.camera, subject: design.camera.subject === 'group' ? [...characters] : design.camera.subject }
  const asked = new Set(camera.subject ?? [])
  let triedLenderDirection = false
  // 빠진 인물을 피사체에 더해 다시 — 더하면 다른 인물이 빠질 수 있어(시점 주인을 피사체로 돌리면 남은 사람이 화면 밖) 더 나아가지 않을 때까지, 인물 수만큼.
  //   더한 인물이 다른 인물과 화면에서 겹치면(피사체끼리는 시야 가림을 보지 않는다 — 축 위 방향에서 한 사람이 다른 사람을 가린다, 재검토 낮음 1)
  //   설계 방향 대신 앞 샷 방향(없으면 무대 기본)으로 한 번 더 계산하고, 그래도 겹치면 이 설계로는 못 잡은 것으로 본다.
  for (let attempt = 0; attempt <= characters.length + 1; attempt++) {
    const tried = solve(camera)
    if (tried.result) {
      const added = (camera.subject ?? []).filter((id) => !asked.has(id))
      if (!added.length || !overlapsOthers(tried.result, added)) return tried.result
      if (triedLenderDirection) return null
      triedLenderDirection = true
      camera = { ...camera, from_direction: null }
      continue
    }
    if (!tried.missing.length) return null
    const missing = new Set(tried.missing)
    const subject = [...new Set([...(camera.subject ?? []), ...tried.missing])]
    const next: DesignCamera = {
      ...camera,
      subject,
      pov_of: camera.pov_of && missing.has(camera.pov_of) ? null : camera.pov_of,
      over_shoulder_of: camera.over_shoulder_of && missing.has(camera.over_shoulder_of) ? null : camera.over_shoulder_of,
    }
    const progressed = subject.length > (camera.subject ?? []).length || next.pov_of !== camera.pov_of || next.over_shoulder_of !== camera.over_shoulder_of
    if (!progressed) return null
    camera = next
  }
  return null
}

/** 화면에서 겹친다고 보는 두 인물의 화면 x 차이(화면 폭 −1~1 기준) — 0.15 = 화면 폭의 7.5%(재검토 낮음 1, 검토자 제안 값). */
const OVERLAP_SCREEN_X = 0.15

/** 더한 인물 중 누구든 이 샷의 다른 인물과 화면 x 가 거의 같은가(앞뒤로 겹쳐 한 사람이 다른 사람을 가린다). */
function overlapsOthers(result: Placement, added: readonly string[]): boolean {
  const xs = new Map(result.spec.screen_layout!.characters.map((c) => [c.character_id, c.start.screen_x] as const))
  return added.some((id) => {
    const x = xs.get(id)
    return typeof x === 'number' && [...xs].some(([other, ox]) => other !== id && Math.abs(ox - x) < OVERLAP_SCREEN_X)
  })
}

/** 정해진 카메라로 한 번 계산한다 — 못 채우면 화면에서 빠진(또는 자리가 숫자가 아닌) 이 샷 인물 목록과 함께 null. */
function solvePlacement(
  placed: PlacementBase,
  shot: AddedShotRow,
  characters: string[],
  before: readonly AddedShotRow[],
  after: readonly AddedShotRow[],
  format: string | null | undefined,
  design: AddedShotDesign | null,
  designCamera: DesignCamera | null,
): { result: Placement | null; missing: string[] } {
  const { stage, ref, side, beatUsed } = placed
  // 설계는 모델이 이야기를 읽고 자세를 정했다 — 빌린 자세 낱말을 비우는 규칙(여러 사람 샷)은 빌린 상태에만 건다.
  const postureSilent = design ? false : placed.postureSilent
  const keep = new Set(characters)
  const designed = (list: readonly StageCharacterState[] | undefined, id: string) => (keep.has(id) ? list?.find((d) => d.character_id === id) : undefined)
  const chosen = design ? placed.chosen.map((c) => designed(design.start, c.character_id) ?? c) : placed.chosen
  let ended = design ? chosen.map((c) => designed(design.end, c.character_id) ?? c) : null
  let moves = !!ended && ended.some((e, i) => !sameState(e, chosen[i]))

  // 카메라: 이은 샷의 방향(없으면 무대 기본), 높이 = 사람이 고른 앵글(없으면 눈높이), 렌즈 = 같은 씬 같은 크기 샷 → 이은 샷 → 35mm.
  //   설계가 있으면 방향 · 높이(사람이 고른 앵글이 없을 때) · 렌즈 · 피사체 · 어깨 너머 · 시점은 설계 답을 쓴다.
  const shotType = shotTypeOf(shot) || 'MS'
  const sameSize = [...before, ...after].find((s) => shotTypeOf(s) === shotType && lensOf(s))
  const lens = designCamera?.lens_mm ?? lensOf(sameSize) ?? lensOf(ref) ?? LENS_DEFAULT
  const height: ShotCameraSetup['height'] = heightChoiceOf(shot) ?? designCamera?.height ?? 'eye'
  const stageWith = (end: StageCharacterState[] | null, endMoves: boolean): SceneStage =>
    ({ ...stage, beats: [{ beat: beatUsed, characters: chosen, ...(endMoves && end ? { end_characters: end } : {}) }], ledger: undefined })
  let single: SceneStage = stageWith(ended, moves)
  const base: ShotStaticSpec = {
    shot_id: shot.shot_id,
    lens_mm: lens,
    shot_type: shotType,
    camera_angle: height === 'eye' ? 'eye_level' : `${height}_angle`,
    depth_of_field: design?.depth_of_field ?? 'medium',
    framing: design ? { rule: design.framing.rule, layers: design.framing.layers, focal_point: design.framing.focal_point } : { rule: 'thirds', layers: {}, focal_point: '' },
    lighting: { key_fill_ratio: '', color_temp_kelvin: 0, quality: 'soft', key_direction: '' },
    character_blocking: [],
    prop_placement: design ? design.props : [],
    palette_emphasis: [],
    texture_notes: '',
    color_grading_intent: '',
    first_frame_prompt: design?.first_frame ?? '',
  }
  const designSubject = designCamera?.subject
  const subject = designSubject?.length ? (designSubject.length === 1 ? designSubject[0] : designSubject) : characters.length === 1 ? characters[0] : characters
  const setup: ShotCameraSetup = {
    subject,
    from_direction: designCamera?.from_direction ?? directionOf(ref) ?? defaultCameraSetup(base, single, chosen).from_direction,
    height,
    lens_mm: lens,
    over_shoulder_of: designCamera?.over_shoulder_of ?? null,
    axis_cross: 'none',
    end: null,
    pov_of: designCamera?.pov_of ?? null,
  }
  const shotDesign: ShotDesign = {
    intent: {
      shot_id: shot.shot_id, scene_id: String(shot.scene_id ?? ''), story_beat_ref: beatUsed, dramatic_purpose: '', duration_seconds: 5,
      duration_justification: '', audience_focus: '', shot_position_in_scene: 'developing', source_beats: [beatUsed],
    },
    static_spec: { ...base, camera_setup: setup },
    // 움직임은 베끼지 않는다 — 멈춘 카메라 · 동작 없음(설계한 끝 상태는 무대의 END 로만 싣는다, 영상 칸은 쓰지 않는다).
    dynamic_spec: { shot_id: shot.shot_id, camera_motion: { type: 'static', speed: 'slow', magnitude: 'minimal' }, character_motion: [], motion_prompt: '' },
  }
  let applied = applyStageToShots([shotDesign], single, null, { aspect: aspectRatioOf(format) })
  // 멈춘 카메라에서 이 샷 인물이 끝에 화면 밖으로 나가면(설계가 자리를 너무 옮겼다 — 고친 판 확인 sh_02_04, MCU) 자리는 시작 자리에 두고
  //   향 · 자세만 바꾼다(제자리에서 돌아선다). 화면 계산은 같은 파이프라인 계산을 한 번 더 한다.
  if (ended && moves) {
    const leaving = new Set(
      (applied.shots[0]?.static_spec?.screen_layout?.characters ?? [])
        .filter((c) => keep.has(c.character_id) && c.start?.in_frame !== false && c.end && c.end.in_frame === false)
        .map((c) => c.character_id),
    )
    if (leaving.size) {
      ended = ended.map((e, i) => (leaving.has(e.character_id) ? { ...e, x: chosen[i].x, y: chosen[i].y } : e))
      moves = ended.some((e, i) => !sameState(e, chosen[i]))
      single = stageWith(ended, moves)
      applied = applyStageToShots([shotDesign], single, null, { aspect: aspectRatioOf(format) })
    }
  }
  const out = applied.shots[0]?.static_spec
  if (!out?.screen_layout) return { result: null, missing: [] }
  // 그 샷 인물만 남긴다 — 다른 씬 인물은 자리 목록에도 "그리지 말 것"에도 넣지 않는다(나중에 그 인물을 더해도 막지 않게).
  const layout = out.screen_layout
  const startOf = new Map(layout.characters.map((c) => [c.character_id, c.start] as const))
  // 자세를 비울 때는 자세 낱말 · 메모 없이 깊이만 적는다(“in the midground”) — 러프 인물 줄 · 실사 인물 줄이 글의 자세를 따른다.
  const blocking = out.character_blocking
    .filter((b) => keep.has(b.character_id))
    .map((b) => (postureSilent ? { ...b, pose: `in the ${startOf.get(b.character_id)?.depth_band ?? 'midground'}` } : b))
  // 이 샷 인물이 blocking 에 없거나(화면 밖 · 시점 주인) 자리가 숫자가 아니면 못 채운 것 — 그 인물 목록을 돌려 다시 계산하게 한다(검토 H1).
  const finite = (id: string) => {
    const c = layout.characters.find((x) => x.character_id === id)
    return !!c && Number.isFinite(c.start?.screen_x) && Number.isFinite(c.start?.apparent_height)
  }
  const missing = characters.filter((id) => !blocking.some((b) => b.character_id === id) || !finite(id))
  if (missing.length) return { result: null, missing }
  const issues = applied.issues.filter((i) => i.severity !== 'INFO' && !i.constraint).map((i) => i.message)
  return { result: {
    spec: {
      ...out,
      character_blocking: blocking,
      screen_layout: {
        beat: layout.beat,
        camera: layout.camera,
        ...(layout.axis_corrected ? { axis_corrected: true } : {}),
        characters: layout.characters
          .filter((c) => keep.has(c.character_id) && !c.distant)
          // 설계한 끝 상태가 있으면 END 배치도 남긴다(러프 끝 장 "Positions at END") — 빌린 상태는 지금처럼 시작만.
          .map(({ character_id, start, end }) => ({ character_id, start: postureSilent ? withoutPosture(start) : start, ...(moves && end ? { end } : {}) })),
        issues,
      },
    },
    mark: { from: ref?.shot_id ?? null, side, beat: beatUsed },
    issues,
  }, missing: [] }
}

/** 이 샷의 이야기(사람 글 먼저). */
function storyOf(shot: AddedShotRow): string {
  return [shot.action_description_native, shot.action_description].find((t): t is string => typeof t === 'string' && !!t.trim())?.trim() ?? ''
}

/** 그 샷 칸의 채운 표시(added_fill) — 없으면 null. */
function markOf(shot: AddedShotRow): Record<string, unknown> | null {
  const spec = isRecord(shot.static_spec) ? shot.static_spec : null
  return spec && isRecord(spec.added_fill) ? spec.added_fill : null
}

/**
 * 사람이 고른 앵글 — 로 · 하이는 카메라 칸으로, 눈높이는 [+ 샷 추가] 창에서 일부러 골랐다는 표시(height_chosen)로 안다(검토 낮음 4).
 *   표시 없는 눈높이는 고르지 않은 것(창 처음 값 · DB 처음 값)이다.
 */
function heightChoiceOf(shot: AddedShotRow): 'low' | 'high' | 'eye' | null {
  const angle = angleOfCamera(isRecord(shot.camera_config) ? (shot.camera_config as Parameters<typeof angleOfCamera>[0]) : null)
  if (angle === 'low' || angle === 'high') return angle
  return markOf(shot)?.height_chosen === true ? 'eye' : null
}

/** 지금 이 샷의 설계 열쇠 — 이야기 · 자리를 채울 인물 · 크기 · 사람이 고른 앵글 · 무대 판(검토 낮음 7). */
function designKeyOf(shot: AddedShotRow, characters: readonly string[], stageValue: unknown): string {
  return addedShotDesignKey({
    story: storyOf(shot),
    people: characters,
    shotType: shotTypeOf(shot) || 'MS',
    height: heightChoiceOf(shot),
    stage: stageFingerprint(parseStage(stageValue)),
  })
}

/** 그 샷 칸에 저장된 설계 중 열쇠가 지금과 같은 것 — 다르면(이야기 · 인물 · 크기 · 앵글 · 무대를 고쳤다) null. */
function currentStoredDesign(shot: AddedShotRow, characters: readonly string[], stageValue: unknown): StoredAddedDesign | null {
  const stored = storedAddedDesignOf(shot.static_spec)
  return stored && stored.key === designKeyOf(shot, characters, stageValue) ? stored : null
}

const isFailure = (v: unknown): v is AddedDesignFailure =>
  isRecord(v) && typeof v.key === 'string' && (v.reason === 'unplaceable' || v.reason === 'no_answer') && typeof v.at === 'number'

/** 그 샷 칸에 남은 설계 실패 중 열쇠가 지금과 같은 것. */
function currentStoredFailure(shot: AddedShotRow, key: string): AddedDesignFailure | null {
  const failed = markOf(shot)?.design_failed
  return isFailure(failed) && failed.key === key ? failed : null
}

/** 그 샷 인물 — 인물 표를 받았으면 그 사람들만(인물 칸에 섞인 소품 id 를 사람으로 세지 않는다). */
function peopleOf(shot: AddedShotRow, people: readonly string[] | undefined): { all: string[]; people: string[] } {
  const all = strings(shot.characters)
  const table = people?.length ? new Set(people) : null
  return { all, people: table ? all.filter((id) => table.has(id)) : all }
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).trim()}…` : text)
const textOf = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')

/** 지시문에 싣는 앞뒤 샷 한 줄 — 크기 · 카메라 · 인물 화면 자리 · 첫 프레임(없으면 이야기) · 움직임. */
function describeNeighbor(row: AddedShotRow, relation: 'prev' | 'next'): DesignNeighbor {
  const spec = isRecord(row.static_spec) ? row.static_spec : {}
  const setup = isRecord(spec.camera_setup) ? spec.camera_setup : {}
  const camera = [setup.from_direction, setup.height, typeof setup.lens_mm === 'number' ? `${setup.lens_mm}mm` : null]
    .filter((v): v is string => typeof v === 'string' && !!v)
    .join(' ') || '(모름)'
  const place = (p: unknown): string => {
    if (!isRecord(p)) return ''
    const x = typeof p.screen_x === 'number' ? `x ${Math.round(p.screen_x * 100) / 100}` : ''
    return [x, textOf(p.facing), textOf(p.posture)].filter(Boolean).join(' ')
  }
  const lay = isRecord(spec.screen_layout) && Array.isArray(spec.screen_layout.characters) ? (spec.screen_layout.characters as unknown[]) : []
  const people = lay
    .filter(isRecord)
    .map((c) => `${textOf(c.character_id)} 화면 ${place(c.start) || '?'}${isRecord(c.end) ? ` → 끝 ${place(c.end)}` : ''}`)
    .join('; ')
  const dyn = isRecord(row.dynamic_spec) ? row.dynamic_spec : null
  const first = textOf(spec.first_frame_prompt) || storyOf(row)
  const motion = textOf(dyn?.motion_prompt) || textOf(storedAddedDesignOf(row.static_spec)?.out.motion)
  return { relation, shot_id: row.shot_id, shot_type: shotTypeOf(row) || 'MS', camera, people, first: clip(first, 300), motion: clip(motion, 200) }
}

/**
 * 한 샷 설계 지시문 재료(w1202 B) — 이야기가 있고 무대 위에서 자리를 채울 수 있는 더한 샷만. 아니면 null(모델을 부르지 않는다).
 *   앞뒤 샷은 출처와 상관없이(파이프라인 샷 · 더한 샷) 보드 순서로 같은 씬 앞 2샷 · 뒤 1샷. 이어 시작하는 상태는 채우기와 같은 규칙.
 */
export function addedShotDesignInputOf(
  input: AddedShotFillInput & { names?: ReadonlyMap<string, string>; props?: ReadonlyArray<{ id: string; name: string }>; lensVocabulary?: readonly number[] | null },
): AddedShotDesignInput | null {
  const { shot } = input
  if (!isFillableAddedShot(shot)) return null
  const story = storyOf(shot)
  if (!story) return null
  const scene = input.sceneShots.filter((s) => (s.scene_id ?? null) === (shot.scene_id ?? null))
  const at = scene.findIndex((s) => s.shot_id === shot.shot_id)
  const lends = (s: AddedShotRow) => s.shot_id !== shot.shot_id && !isFillableAddedShot(s)
  const before = (at >= 0 ? scene.slice(0, at) : scene).filter(lends).reverse()
  const after = (at >= 0 ? scene.slice(at + 1) : []).filter(lends)
  const { people } = peopleOf(shot, input.people)
  const placed = placementBase(shot, people, before, after, scene, input.stage)
  if (!placed) return null
  const keep = new Set(people)
  const prevRows = (at >= 0 ? scene.slice(0, at) : []).slice(-2).reverse()
  const nextRows = at >= 0 ? scene.slice(at + 1, at + 2) : []
  // 바로 앞 · 뒤 샷이 든 소품(이어짐) — 설계가 이야기에 없는 소품을 지어내지 않게 넣을 수 있는 소품을 좁힌다.
  const propsOf = (row: AddedShotRow | undefined): string[] => {
    const spec = row && isRecord(row.static_spec) ? row.static_spec : null
    const list = spec && Array.isArray(spec.prop_placement) ? (spec.prop_placement as unknown[]) : []
    return list.flatMap((p) => (isRecord(p) && typeof p.prop === 'string' && p.prop.trim() ? [p.prop.trim()] : []))
  }
  return {
    shotId: shot.shot_id,
    shotType: shotTypeOf(shot) || 'MS',
    story,
    people: people.map((id) => ({ id, name: input.names?.get(id) ?? id })),
    stage: placed.stage,
    base: placed.chosen.filter((c) => keep.has(c.character_id)),
    baseFrom: { shotId: placed.ref?.shot_id ?? null, side: placed.ref ? placed.side : null },
    neighbors: [...prevRows.map((r) => describeNeighbor(r, 'prev')), ...nextRows.map((r) => describeNeighbor(r, 'next'))],
    props: input.props ?? [],
    neighborProps: [...new Set([...propsOf(prevRows[0]), ...propsOf(nextRows[0])])],
    lensVocabulary: input.lensVocabulary ?? null,
    heightLocked: heightChoiceOf(shot),
    key: designKeyOf(shot, people, input.stage),
  }
}

/**
 * 글 모델로 설계해야 하는가 — 이야기가 있는 채울 수 있는 더한 샷 중, 지금 열쇠와 같은 설계가 없고
 *   그 열쇠로 자리를 못 잡은 적(unplaceable)이 없으며, 답이 없던 지 잠깐(ADDED_DESIGN_RETRY_AFTER_MS)이 지났을 때만(검토 H1 · 낮음 1).
 */
export function addedShotNeedsDesign(shot: AddedShotRow, people: readonly string[] | undefined, stageValue: unknown, now = Date.now()): boolean {
  if (!isFillableAddedShot(shot) || !storyOf(shot)) return false
  const characters = peopleOf(shot, people).people
  if (currentStoredDesign(shot, characters, stageValue)) return false
  const failed = currentStoredFailure(shot, designKeyOf(shot, characters, stageValue))
  return !failed || (failed.reason === 'no_answer' && now - failed.at >= ADDED_DESIGN_RETRY_AFTER_MS)
}

/**
 * 더한 샷 하나의 빈 칸을 같은 씬 앞뒤 샷과 씬 무대로 채운다. 채울 수 있는 더한 샷이 아니면 null(아무것도 바꾸지 않는다).
 *   같은 입력이면 늘 같은 값을 돌려준다 — 러프를 그릴 때마다 다시 계산해 바뀐 것만 저장한다(util/added_shot_persist).
 */
export function fillAddedShot(input: AddedShotFillInput): AddedShotFill | null {
  const { shot } = input
  if (!isFillableAddedShot(shot)) return null
  const scene = input.sceneShots.filter((s) => (s.scene_id ?? null) === (shot.scene_id ?? null))
  const at = scene.findIndex((s) => s.shot_id === shot.shot_id)
  // 빌리는 샷 = 더한 샷이 아닌 샷(파이프라인이 만든 샷)만 — 더한 샷은 움직임이 없어 건너뛰어도 같은 상태다. 옆의 아직 안 채운 더한 샷('current')이나
  //   옛 값으로 채운 더한 샷에 묶이지 않는다(2026-11-27 검토 rev-addshot 1 · 2). 자리 순서(장부 핀)는 씬 전체 순서로 본다.
  const lends = (s: AddedShotRow) => s.shot_id !== shot.shot_id && !isFillableAddedShot(s)
  const before = (at >= 0 ? scene.slice(0, at) : scene).filter(lends).reverse()
  const after = (at >= 0 ? scene.slice(at + 1) : []).filter(lends)
  // 자리를 채울 인물 = 인물 칸 중 사람(인물 표를 받았을 때) — 모습 키는 인물 칸 전부와 짝을 맞춘다(실사 일괄의 계약 검사).
  const { all: listed, people: characters } = peopleOf(shot, input.people)

  // 모습 키: 같은 씬 가까운 앞 샷 → 뒤 샷 → 지금 값 → 'current'. 키는 지금 인물 목록과 정확히 같게(실사 일괄의 계약 검사).
  const character_appearance_keys = Object.fromEntries(
    listed.map((id) => [id, [...before, ...after].map((s) => keyOf(s, id)).find((k): k is string => !!k) ?? keyOf(shot, id) ?? 'current']),
  )

  const lightingSource = lightingUntouched(shot.lighting_config) ? [...before, ...after].find((s) => lightingOf(s)) : undefined
  const lighting = lightingSource ? lightingOf(lightingSource) : null
  // 한 샷 설계 — 받은 답, 아니면 저장된 답 중 열쇠(이야기 · 인물 · 크기 · 앵글 · 무대)가 지금과 같은 것(w1202 B).
  const key = designKeyOf(shot, characters, input.stage)
  const design = input.design === undefined ? currentStoredDesign(shot, characters, input.stage) : input.design
  let failure = input.designFailure === undefined ? currentStoredFailure(shot, key) : input.designFailure
  let placement = design ? stagePlacement(shot, characters, before, after, scene, input.stage, input.format, design.out) : null
  const used = placement ? design : null
  // 다시 계산해도 자리를 못 잡는 설계는 버리고 그 열쇠를 실패로 남긴다 — 자리는 설계 없이(지금 채우기) 채운다(검토 H1).
  //   어떤 경우에도 설계 때문에 이미 채울 수 있던 자리를 빛만 남은 칸으로 덮지 않는다.
  if (design && !placement) failure = { key, reason: 'unplaceable', at: input.now ?? 0 }
  if (!placement) placement = stagePlacement(shot, characters, before, after, scene, input.stage, input.format, null)
  const heightChosen = markOf(shot)?.height_chosen === true

  const mark: AddedFillMark = {
    version: ADDED_FILL_VERSION,
    from: placement?.mark.from ?? null,
    side: placement?.mark.side ?? null,
    beat: placement?.mark.beat ?? null,
    lighting_from: lightingSource?.shot_id ?? null,
    ...(used ? { design: used } : failure ? { design_failed: failure } : {}),
    ...(heightChosen ? { height_chosen: true as const } : {}),
  }
  let static_spec: Record<string, unknown> | null = null
  if (placement) {
    const s = placement.spec
    static_spec = {
      shot_id: shot.shot_id,
      shot_type: s.shot_type,
      lens_mm: s.lens_mm,
      camera_angle: s.camera_angle,
      // 무대 칸의 조건(rough-storyboard isRichStaticSpec). 빌린 칸은 구도 겹 · 초점이 그 샷의 것이라 비워 두고,
      //   한 샷 설계는 그 샷의 구도 겹 · 초점 · 심도 · 소품 자리 · 첫 프레임을 싣는다.
      ...(used
        ? { framing: s.framing, depth_of_field: s.depth_of_field, prop_placement: s.prop_placement, first_frame_prompt: s.first_frame_prompt }
        : { framing: { layers: {} } }),
      ...(lighting ? { lighting } : {}),
      character_blocking: s.character_blocking,
      camera_setup: s.camera_setup,
      screen_layout: s.screen_layout,
      added_fill: mark,
    }
  } else if (lighting || heightChosen || failure) {
    // 자리를 못 채워도 빛 · 사람이 고른 앵글 표시 · 설계 실패 기록은 남긴다 — 표시가 사라지면 다음 설계가 눈높이를 덮고,
    //   실패 기록이 사라지면 그릴 때마다 모델을 다시 부른다(재검토 낮음 2).
    static_spec = { shot_id: shot.shot_id, shot_type: shotTypeOf(shot) || 'MS', ...(lighting ? { lighting } : {}), added_fill: mark }
  }
  return { static_spec, character_appearance_keys }
}
