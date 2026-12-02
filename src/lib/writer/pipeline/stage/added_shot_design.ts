// 더한 샷 한 샷 설계(오너 2026-12-02 "샷을 나중에 추가할 때 주변 shot 들과 너무 안 맞는데, writer 파이프라인에서 고민했던 내용들(주변 shot 참조 등등)
//   필요한 부분만 넣어서" · 리드 w1202 결정 B) — 지시문 만들기 · 답 검사 · 설계 열쇠(순수). 모델 부르기는 util/added_shot_design_llm.ts.
//   채우기(stage/added_shot)는 앞(뒤) 샷 하나의 무대 상태를 그대로 베껴, 이야기가 말하는 동작(나란히 서기 · 돌아보기)과 반대인 그림이 났다.
//   파이프라인 v4 가 샷마다 보는 것 중 한 샷에 필요한 것만 싣는다: 씬 무대(좌표 · 180° 축 · 비트 상태) · 이 샷이 이어 시작하는 상태 ·
//   같은 씬 앞 2샷 · 뒤 1샷(크기 · 카메라 · 인물 자리 · 첫 프레임 · 움직임) · 연속성 계약("이어지되 새 프레임") · 렌즈 낱말(V3) · 소품 목록 · 이야기와 인물.
//   싣지 않는 것: 데쿠파주 · 샷 나누기 · 대사 · 길이 · 크기(사람 · 더하기가 정한다) · 샷 점검(C2) · 영상 움직임 칸 — 씬 전체를 다시 읽거나 영상 길을 바꾼다.
//   모델은 카메라 방향 · 높이 · 렌즈 · 피사체와 인물의 세계 좌표 상태 · 구도 겹 · 초점 · 소품 자리만 고른다. 화면 자리 · 180° 축 · 자세 권한은 코드(stage/apply)가 계산한다.
//   약속: tests/writer/added-shot-design.test.ts
import type { CompassDir, SceneStage, StageCharacterState, StagePosture } from '@/lib/writer/types/pipeline'
import { isCompassDir } from '@/lib/writer/pipeline/stage/geometry'

export const ADDED_DESIGN_VERSION = 1
/** llm_calls 에 남는 단계 이름. */
export const ADDED_DESIGN_STAGE_LABEL = 'addedShotDesign'
/** 답이 없던(실패 · 늦음 · 쓸 수 없는 답) 열쇠는 이만큼 다시 부르지 않는다 — 모델이 멈춘 동안 그릴 때마다 마감까지 기다리지 않게(검토 낮음 1). */
export const ADDED_DESIGN_RETRY_AFTER_MS = 10 * 60_000
/** 러프 요청 시작부터 설계가 끝나야 하는 때 — 60초 요청 한도에서 뒤 일(번역 · 내용 검사 · 배치도 · 제출)에 28초를 남긴다(검토 낮음 1). */
const DESIGN_BUDGET_MS = 32_000
const DESIGN_TIMEOUT_MAX_MS = 30_000
const DESIGN_TIMEOUT_MIN_MS = 3_000

/** 이 러프 요청에서 설계에 쓸 수 있는 시간(ms) — 요청 시작부터 32초 안, 최대 30초. 3초도 안 남으면 0(설계하지 않는다). */
export function addedShotDesignTimeoutMs(requestStartedAt: number, now: number): number {
  const left = Math.min(DESIGN_TIMEOUT_MAX_MS, requestStartedAt + DESIGN_BUDGET_MS - now)
  return left >= DESIGN_TIMEOUT_MIN_MS ? left : 0
}

/** 설계를 못 쓴 열쇠(static_spec.added_fill.design_failed) — unplaceable 은 그 열쇠로 다시 부르지 않고, no_answer 는 잠깐 뒤 다시 부른다. */
export interface AddedDesignFailure {
  key: string
  reason: 'unplaceable' | 'no_answer'
  at: number
}

export type DesignHeight = 'eye' | 'low' | 'high' | 'overhead'
export type DesignFramingRule = 'thirds' | 'center' | 'symmetry' | 'diagonal' | 'frame_in_frame' | 'asymmetric'

/** 검사를 거친 모델 답 — static_spec.added_fill.design.out 에 그대로 남는다(다시 그릴 때 모델 없이 다시 계산하는 재료). */
export interface AddedShotDesign {
  camera: {
    subject: string[] | 'group' | null
    from_direction: CompassDir | null
    height: DesignHeight | null
    lens_mm: number | null
    over_shoulder_of: string | null
    pov_of: string | null
  }
  /** 이 샷 인물의 시작 상태(세계 좌표) — 답이 터무니없던 인물은 빠진다(빌린 상태로 둔다). */
  start: StageCharacterState[]
  /** 샷 안에서 상태가 바뀌는 인물의 끝 상태. */
  end: StageCharacterState[]
  framing: { rule: DesignFramingRule; layers: { foreground?: string; midground?: string; background?: string }; focal_point: string }
  depth_of_field: 'shallow' | 'medium' | 'deep'
  props: Array<{ prop: string; position_in_frame: string }>
  first_frame: string
  motion: string
}

/** static_spec.added_fill.design — 어느 입력으로 어느 모델이 설계했는지. */
export interface StoredAddedDesign {
  version: number
  /** 이야기 · 인물 · 크기 · 앵글의 열쇠 — 바뀌면 다시 설계한다. */
  key: string
  model: string
  out: AddedShotDesign
}

/** 지시문에 싣는 앞뒤 샷 한 줄(이미 확정된 샷 — 바꾸지 않는다). */
export interface DesignNeighbor {
  relation: 'prev' | 'next'
  shot_id: string
  shot_type: string
  camera: string
  people: string
  first: string
  motion: string
}

export interface AddedShotDesignInput {
  shotId: string
  shotType: string
  story: string
  people: ReadonlyArray<{ id: string; name: string }>
  stage: SceneStage
  /** 이 샷이 이어 시작하는 상태(채우기가 빌린 상태) — 이 샷 인물만. */
  base: readonly StageCharacterState[]
  baseFrom: { shotId: string | null; side: 'end' | 'start' | null }
  /** 앞 샷(가까운 것 먼저, 둘까지) 뒤 뒤 샷(하나). */
  neighbors: readonly DesignNeighbor[]
  props: ReadonlyArray<{ id: string; name: string }>
  /** 바로 앞 · 뒤 샷이 든 소품 id — 이어짐으로 넣을 수 있는 소품. */
  neighborProps: readonly string[]
  lensVocabulary: readonly number[] | null
  /** 사람이 고른 앵글(로 · 하이, 창에서 일부러 고른 눈높이) — 설계가 바꾸지 않는다. */
  heightLocked: 'low' | 'high' | 'eye' | null
  key: string
}

const POSTURES: ReadonlySet<string> = new Set<StagePosture>(['standing', 'sitting', 'kneeling', 'crouching', 'lying', 'walking', 'running', 'floating', 'other'])
const HEIGHTS: ReadonlySet<string> = new Set<DesignHeight>(['eye', 'low', 'high', 'overhead'])
const RULES: ReadonlySet<string> = new Set<DesignFramingRule>(['thirds', 'center', 'symmetry', 'diagonal', 'frame_in_frame', 'asymmetric'])
const DOFS: ReadonlySet<string> = new Set(['shallow', 'medium', 'deep'])
/** 이어 시작하는 자리에서 한 샷 안에 옮길 수 있는 거리(m) — 넘으면 답을 믿지 않는다. */
const MAX_MOVE_M = 8
/** 무대 표지 · 인물 자리 바깥으로 허용하는 여유(m). */
const STAGE_MARGIN_M = 8
const HANGUL = /[ㄱ-ㆎ가-힣]/

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
/** 지시문(영어)에 실리는 짧은 글 — 영어가 아니거나 비면 ''. */
function englishText(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  const t = v.replace(/\s+/g, ' ').trim()
  if (!t || HANGUL.test(t)) return ''
  return t.length > max ? t.slice(0, max).trim() : t
}

/** 문자열 열쇠(FNV-1a 32비트) — 브라우저 · 서버 모두에서 같은 값. */
function hash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/**
 * 무대 판 — 설계가 기댄 좌표(비트 인물 자리 · 향 · 자세 · 축 · 표지 자리). Writer 를 다시 돌려 무대가 옮겨지면 바뀐다(검토 낮음 7).
 *   영어 이름처럼 나중에 덧붙는 글은 넣지 않는다 — 글만 바뀌어 다시 설계하지 않게.
 */
export function stageFingerprint(stage: SceneStage | null | undefined): string {
  if (!stage) return ''
  const st = (c: StageCharacterState) => [c.character_id, c.x, c.y, c.facing_deg, c.posture]
  return hash(JSON.stringify([
    stage.beats.map((b) => [b.beat, b.characters.map(st), (b.end_characters ?? []).map(st)]),
    stage.axis ? [stage.axis.from, stage.axis.to] : null,
    stage.camera_side,
    stage.landmarks.map((l) => [l.id, l.x, l.y]),
  ]))
}

/**
 * 설계 열쇠 — 그림에 들어가는 이 샷의 것(이야기 · 인물 · 크기 · 사람이 고른 앵글)과 무대 판이 바뀌면 다시 설계한다.
 *   앞뒤 샷은 열쇠에 넣지 않는다(다시 그릴 때마다 부르지 않게).
 */
export function addedShotDesignKey(parts: { story: string; people: readonly string[]; shotType: string; height: string | null; stage?: string }): string {
  return `v${ADDED_DESIGN_VERSION}:${hash(JSON.stringify([parts.story.trim(), [...parts.people].sort(), parts.shotType, parts.height ?? '', parts.stage ?? '']))}`
}

const stateText = (c: StageCharacterState) =>
  `${c.character_id}@(${c.x},${c.y}) facing ${c.facing_deg}° ${c.posture}${c.note ? ` (${c.note})` : ''}`

/** v4 지시서의 무대 절과 같은 좌표 · 축 · 비트 표기(stages/v4_shots buildStageInstructionBlock) — 계약 문장 없이 사실만. */
function stageLines(stage: SceneStage): string {
  const beats = stage.beats
    .map((b) => `  beat ${b.beat}${b.summary ? ` — ${b.summary}` : ''}\n    start: ${b.characters.map(stateText).join('; ')}${b.end_characters ? `\n    end:   ${b.end_characters.map(stateText).join('; ')}` : ''}`)
    .join('\n')
  const landmarks = stage.landmarks.map((l) => `${l.id}@(${l.x},${l.y}) ${l.label}`).join('; ') || '(없음)'
  return [
    '좌표 단위 m. x = 동(+)/서(−), y = 북(+)/남(−). facing 0 = 북, 90 = 동, 180 = 남, 270 = 서.',
    `180° 축: ${stage.axis ? `${stage.axis.from} → ${stage.axis.to}, 카메라는 그 ${stage.camera_side === 'left' ? '왼쪽' : '오른쪽'}(camera_side=${stage.camera_side})` : '없음'}`,
    `표지: ${landmarks}`,
    '비트별 인물 상태(그 비트 시작 순간 / 끝):',
    beats,
  ].join('\n')
}

/** 한 샷 설계 지시문 — 시스템 글과 본문. */
export function buildAddedShotDesignPrompt(input: AddedShotDesignInput): { system: string; prompt: string } {
  const system = [
    '당신은 V축 V4(샷 실행) 디자이너이다. 이번에는 사람이 나중에 더한 샷 하나만 설계한다.',
    '이 샷 앞뒤의 샷은 이미 확정됐다 — 그 샷들은 바꾸지 않는다. 이 샷이 그 사이에 자연스럽게 들어가도록 씬 무대 위에서 카메라와 인물 상태를 정한다.',
    'JSON 하나만 답한다. 글(note · 구도 겹 · 초점 · 첫 프레임 · 움직임 · 소품 자리)은 모두 짧은 영어로 쓴다.',
  ].join('\n')
  const people = input.people.map((p) => `${p.id}(${p.name})`).join(', ')
  const from = input.baseFrom.shotId
    ? input.baseFrom.side === 'end'
      ? `앞 샷 ${input.baseFrom.shotId} 가 끝난 순간`
      : `뒤 샷 ${input.baseFrom.shotId} 가 시작하는 순간`
    : '씬 무대의 첫 순간'
  const neighborLine = (n: DesignNeighbor) =>
    `  ${n.relation === 'prev' ? '앞' : '뒤'} ${n.shot_id} [${n.shot_type}] 카메라 ${n.camera} · 인물: ${n.people || '(없음)'}\n    첫 프레임: ${n.first || '(없음)'}\n    움직임: ${n.motion || '(없음)'}`
  const prev = input.neighbors.filter((n) => n.relation === 'prev').slice().reverse()
  const next = input.neighbors.filter((n) => n.relation === 'next')
  const lens = input.lensVocabulary?.length ? `[렌즈 낱말(V3)] ${input.lensVocabulary.join(', ')} — lens_mm 은 이 안에서 고른다.\n\n` : ''
  const props = input.props.length ? input.props.map((p) => `${p.id}(${p.name})`).join(', ') : '(없음)'
  const prompt = `[이 샷]
- id: ${input.shotId} · 크기: ${input.shotType} (정해진 크기 — 바꾸지 않는다. 거리는 크기와 렌즈로 코드가 계산한다)
- 인물: ${people}
- 이야기: "${input.story.trim()}"${input.heightLocked ? `\n- 카메라 높이: 사람이 고른 앵글 ${input.heightLocked} — 바꾸지 않는다` : ''}

[씬 무대 — 세계 좌표 (#stage). 화면 안 위치는 여기서 코드가 계산한다]
${stageLines(input.stage)}

[이 샷이 이어 시작하는 상태 — ${from}]
  ${input.base.map(stateText).join('; ') || '(없음)'}

[같은 씬 앞뒤 샷 — 이미 확정된 샷, 연속성 계약]
${[...prev, ...next].map(neighborLine).join('\n') || '  (없음)'}
의상·소품·조명·공간 배치를 모순 없이 이어가고, 인물의 위치·시선은 이어 시작하는 상태에서 자연스럽게 이어지게 설계하라(동일 구도 복제 금지 — 이어지되 새 프레임).
바로 앞 · 뒤 샷과 같은 카메라 방향 · 같은 구도 · 같은 인물 배치를 되풀이하지 마라 — 이 샷만의 새 프레임이어야 한다.

${lens}[소품] ${props} — props 에는 이 id 만 쓴다(이야기에 나오는 소품이면 넣는다).

[정할 것 — JSON 하나]
{
  "camera": { "subject": ["<인물 id>"] 또는 "group", "from_direction": "N|NE|E|SE|S|SW|W|NW", "height": "eye|low|high|overhead", "lens_mm": 50, "over_shoulder_of": null, "pov_of": null },
  "start": [ { "character_id": "<인물 id>", "x": 0, "y": 0, "facing_deg": 0, "posture": "standing|sitting|kneeling|crouching|lying|walking|running|floating|other", "note": "short English pose note" } ],
  "end": [ 같은 모양 — 이 샷 안에서 상태(자리 · 향 · 자세)가 바뀌는 인물만, 없으면 [] ],
  "framing": { "rule": "thirds|center|symmetry|diagonal|frame_in_frame|asymmetric", "layers": { "foreground": "...", "midground": "...", "background": "..." }, "focal_point": "..." },
  "depth_of_field": "shallow|medium|deep",
  "props": [ { "prop": "<소품 id>", "position_in_frame": "..." } ],
  "first_frame": "one short English sentence — what the first frame shows",
  "motion": "one short English sentence — what changes from the first to the last frame, or \\"\\" if nothing changes"
}
규칙:
- start 는 위 "이어 시작하는 상태"에서 출발한다. 이야기가 요구하는 만큼만 옮긴다(나란히 서기 · 다가가기 · 돌아서기 · 앉기). 이야기가 말하지 않는 이동은 하지 않는다.
- 이야기의 동작이 이어 시작하는 상태와 다르면 이야기가 이긴다 — 예: "뒤돌아본다"면 end 에서 그 인물의 facing 을 돌린다. "나란히 · 같이 쓴다"면 start 에서 서로 붙여 세운다.
- start · end 에는 이 샷의 인물만 적는다. 다른 사람을 더하지 않는다.
- from_direction 은 180° 축의 camera_side 쪽에서 고른다(반대편이면 코드가 되돌린다). 설정 · 두 사람 샷은 subject 를 "group" 이나 인물 배열로.
- 배경 겹(background)은 씬 무대의 표지와 앞뒤 샷의 장소를 잇는다 — 다른 장소를 지어내지 않는다.`
  return { system, prompt }
}

/** 무대 안 범위(m) — 비트 인물 자리 · 표지에 여유를 더한다. */
function stageBounds(stage: SceneStage): { minX: number; maxX: number; minY: number; maxY: number } {
  const xs: number[] = []
  const ys: number[] = []
  for (const b of stage.beats) {
    for (const c of [...b.characters, ...(b.end_characters ?? [])]) {
      xs.push(c.x)
      ys.push(c.y)
    }
  }
  for (const l of stage.landmarks) {
    xs.push(l.x)
    ys.push(l.y)
  }
  if (!xs.length) return { minX: -STAGE_MARGIN_M, maxX: STAGE_MARGIN_M, minY: -STAGE_MARGIN_M, maxY: STAGE_MARGIN_M }
  return { minX: Math.min(...xs) - STAGE_MARGIN_M, maxX: Math.max(...xs) + STAGE_MARGIN_M, minY: Math.min(...ys) - STAGE_MARGIN_M, maxY: Math.max(...ys) + STAGE_MARGIN_M }
}

const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * 모델 답 검사 — 이 샷 인물 · 무대 범위 · 소품 표 · 낱말 목록 밖은 버린다. 인물 상태가 터무니없으면(무대 밖 · 너무 먼 이동) 그 인물만 빠진다(빌린 상태로 둔다).
 *   쓸 것이 하나도 없으면 null(지금 채우기로 그린다).
 */
export function parseAddedShotDesign(
  raw: unknown,
  input: Pick<AddedShotDesignInput, 'people' | 'stage' | 'base' | 'props' | 'lensVocabulary' | 'story' | 'neighborProps'>,
): AddedShotDesign | null {
  if (!isRecord(raw)) return null
  const ids = new Set(input.people.map((p) => p.id))
  const bounds = stageBounds(input.stage)
  const baseById = new Map(input.base.map((s) => [s.character_id, s]))
  const state = (v: unknown): StageCharacterState | null => {
    if (!isRecord(v) || typeof v.character_id !== 'string' || !ids.has(v.character_id)) return null
    const x = num(v.x)
    const y = num(v.y)
    const facing = num(v.facing_deg)
    if (x === null || y === null || facing === null) return null
    if (x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY) return null
    const base = baseById.get(v.character_id)
    if (base && Math.hypot(x - base.x, y - base.y) > MAX_MOVE_M) return null
    const posture = (typeof v.posture === 'string' && POSTURES.has(v.posture) ? v.posture : base?.posture ?? 'standing') as StagePosture
    const note = englishText(v.note, 120)
    return { character_id: v.character_id, x: round2(x), y: round2(y), facing_deg: ((Math.round(facing) % 360) + 360) % 360, posture, ...(note ? { note } : {}) }
  }
  const states = (v: unknown): StageCharacterState[] => {
    const seen = new Set<string>()
    return (Array.isArray(v) ? v : []).map(state).filter((s): s is StageCharacterState => !!s && !seen.has(s.character_id) && !!seen.add(s.character_id))
  }
  const start = states(raw.start)
  const end = states(raw.end)

  const cam = isRecord(raw.camera) ? raw.camera : {}
  const person = (v: unknown): string | null => (typeof v === 'string' && ids.has(v) ? v : null)
  const subject = cam.subject === 'group' ? 'group' : Array.isArray(cam.subject) ? cam.subject.map(person).filter((id): id is string => !!id) : person(cam.subject) ? [cam.subject as string] : []
  let lens = num(cam.lens_mm)
  if (lens !== null && (lens < 12 || lens > 300)) lens = null
  if (lens !== null && input.lensVocabulary?.length) {
    const target = lens
    lens = input.lensVocabulary.reduce((best, mm) => (Math.abs(mm - target) < Math.abs(best - target) ? mm : best), input.lensVocabulary[0])
  }
  const camera: AddedShotDesign['camera'] = {
    subject: subject === 'group' ? 'group' : subject.length ? subject : null,
    from_direction: isCompassDir(cam.from_direction) ? cam.from_direction : null,
    height: typeof cam.height === 'string' && HEIGHTS.has(cam.height) ? (cam.height as DesignHeight) : null,
    lens_mm: lens,
    over_shoulder_of: person(cam.over_shoulder_of),
    pov_of: person(cam.pov_of),
  }

  const fr = isRecord(raw.framing) ? raw.framing : {}
  const ly = isRecord(fr.layers) ? fr.layers : {}
  const layers: AddedShotDesign['framing']['layers'] = {}
  for (const k of ['foreground', 'midground', 'background'] as const) {
    const t = englishText(ly[k], 200)
    if (t) layers[k] = t
  }
  const framing: AddedShotDesign['framing'] = {
    rule: typeof fr.rule === 'string' && RULES.has(fr.rule) ? (fr.rule as DesignFramingRule) : 'thirds',
    layers,
    focal_point: englishText(fr.focal_point, 120),
  }

  const propIdByKey = new Map<string, string>()
  for (const p of input.props) {
    propIdByKey.set(p.id, p.id)
    if (p.name) propIdByKey.set(p.name, p.id)
  }
  // 넣을 수 있는 소품 = 이야기가 말하는 것(이름 · 이름 끝 낱말 · id) + 바로 앞 · 뒤 샷이 든 것(이어짐). 그 밖은 모델이 골라도 넣지 않는다 —
  //   고친 판 확인(사본 sh_02_04)에서 이야기에 없는 서윤의 젖은 가방을 도식에게 메게 해 러프에 그려졌다.
  const story = input.story.toLowerCase()
  const told = (p: { id: string; name: string }) => {
    const name = p.name.trim().toLowerCase()
    const head = name.split(/\s+/).at(-1) ?? ''
    return (!!name && story.includes(name)) || (head.length >= 2 && story.includes(head)) || story.includes(p.id.toLowerCase())
  }
  const allowed = new Set([...input.props.filter(told).map((p) => p.id), ...input.neighborProps])
  const seenProps = new Set<string>()
  const props = (Array.isArray(raw.props) ? raw.props : []).flatMap((p) => {
    if (!isRecord(p) || typeof p.prop !== 'string') return []
    const id = propIdByKey.get(p.prop.trim())
    if (!id || !allowed.has(id) || seenProps.has(id)) return []
    seenProps.add(id)
    return [{ prop: id, position_in_frame: englishText(p.position_in_frame, 80) || 'in frame' }]
  })

  const design: AddedShotDesign = {
    camera,
    start,
    end,
    framing,
    depth_of_field: typeof raw.depth_of_field === 'string' && DOFS.has(raw.depth_of_field) ? (raw.depth_of_field as AddedShotDesign['depth_of_field']) : 'medium',
    props,
    first_frame: englishText(raw.first_frame, 400),
    motion: englishText(raw.motion, 200),
  }
  const usable = !!camera.from_direction || start.length > 0 || end.length > 0 || Object.keys(layers).length > 0 || props.length > 0
  return usable ? design : null
}

/** 저장된 설계 표시 읽기 — 모양이 맞을 때만. */
export function storedAddedDesignOf(spec: unknown): StoredAddedDesign | null {
  if (!isRecord(spec) || !isRecord(spec.added_fill)) return null
  const d = spec.added_fill.design
  if (!isRecord(d) || typeof d.key !== 'string' || !isRecord(d.out) || !isRecord(d.out.camera) || !Array.isArray(d.out.start) || !Array.isArray(d.out.end)) return null
  return d as unknown as StoredAddedDesign
}
