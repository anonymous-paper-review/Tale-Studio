// producer-gate — 핸드오프 게이트의 결정적 판정 (제품 레이어).
//
// architecture §3: 채팅 LLM 추출은 폼을 채우는 *제안*일 뿐, 게이트 충족 판정은 코드가 한다.
//   게이트 A(Story Foundation, 옛 S0) + 게이트 B(Cast, 옛 S2, depth 연동)를 순수 함수로 판정한다.
//   하드 게이트만 핸드오프를 차단하고, soft는 경고만(채팅 넛지로 의식적 선택 유도).
import type { ProjectSettings } from '@/types'
import { depthLevelFromRuntime } from '@/lib/depth'
import { translate } from '@/lib/i18n'
import type { AppLocale } from '@/lib/locale'

// locale 을 안 넘기는 호출부(테스트 등)가 조용히 안 깨지도록 기존 동작(항상 한국어)을 기본값으로
//   보존한다 — 앱 전역 DEFAULT_LOCALE('en')이 아니라 "미갱신 호출부의 하위호환" 목적의 로컬 상수
//   (card-mention.ts 와 동일 취급).
const UNSPECIFIED_LOCALE_FALLBACK: AppLocale = 'ko'

export type EntityType = 'person' | 'object'

export interface CastArc {
  start_state: string
  end_state: string
  arc_type: string
}
export interface CastMotivation {
  want: string
  need?: string
  wound?: string
}

// producer가 편집하는 캐스트 멤버. characters 테이블 컬럼과 1:1 (handoff 시 upsert).
export interface CastMember {
  // slug. producer 편집 중에는 미정(핸드오프 때 생성)일 수 있다 — 로컬 임시 키는 localId.
  localId: string
  characterId?: string
  name: string
  entityType: EntityType
  appearance: string
  role?: string
  arc?: CastArc
  motivation?: CastMotivation
  // 'treatment' — 새 프로젝트 트리트먼트가 만든 인물(2026-10-02 시안 v04). 빈 칸은 넘기기를 막지 않는다.
  origin?: 'producer' | 'writer' | 'treatment'
  // 사용자가 카드 UI 로 직접 손댄 값인지. true 면 채팅이 덮어쓰기 전에 승인 게이트를 거친다.
  userEdited?: boolean
  /** #image-to-artist: 채팅에 올려 이 카드에 붙인 그림(원본 업로드 주소). 넘길 때 Artist 의 대표 사진·시트 출처가 된다. */
  sourceImageUrl?: string
  /** Artist 브레이크다운에서 레퍼런스로 올린 그림이다(2026-10-27 오너 "입력한 이미지는 그대로 artist에 사용") —
   *  넘길 때 시트의 출처가 아니라 그대로 기본 모습의 시트 · 대표 사진이 된다. */
  sourceImageAsIs?: boolean
  /** 트리트먼트에서 맞춘 때의 내용 지문(2026-10-02 시안 v04) — 지금 내용과 다르면 사람이 고친 카드다. */
  treatmentHash?: string
  /** 시리즈 다음 화가 앞 화에서 이어받은 카드(2026-10-26). 변화 · 동기는 화마다 새로 정해 빈 칸이 넘기기를 막지 않는다. */
  inherited?: boolean
  /** 산문에 나오는 다른 이름(또는) — 산문 재점검에서 이름을 고치거나 합치면 남는다(2026-10-27 오너). 넘길 때는 싣지 않는다. */
  aliases?: string[]
}

export interface BackgroundSource {
  localId: string
  locationId?: string
  name: string
  visualDescription: string
  purpose: string
  origin?: 'producer' | 'writer' | 'treatment'
  userEdited?: boolean
  stale?: boolean
  /** #image-to-artist: 채팅에 올려 이 카드에 붙인 그림. 넘길 때 그대로 그 배경의 와이드샷이 된다. */
  sourceImageUrl?: string
  /** Artist 브레이크다운에서 레퍼런스로 올린 그림이다(2026-10-27 오너) — 와이드샷이 비어 있을 때 그대로 그 배경의 와이드샷이 된다. */
  sourceImageAsIs?: boolean
  /** 트리트먼트에서 맞춘 때의 내용 지문(2026-10-02 시안 v04) — 지금 내용과 다르면 사람이 고친 카드다. */
  treatmentHash?: string
  /** 시리즈 다음 화가 앞 화에서 이어받은 배경(2026-10-26). 목적은 화마다 새로 정해 빈 칸이 넘기기를 막지 않는다. */
  inherited?: boolean
  /** 산문에 나오는 다른 이름(또는) — 산문 재점검에서 이름을 고치거나 합치면 남는다(2026-10-27 오너). */
  aliases?: string[]
}

export interface GateIssue {
  field: string
  label: string // 영어가 base, translate(locale) 로 UI 노출용 완역(#i18n-s5-batch4)
  detail?: string
}

export interface GateResult {
  /** 하드 게이트가 전부 충족돼 핸드오프 가능한가. */
  canHandoff: boolean
  hardMissing: GateIssue[]
  softMissing: GateIssue[]
}

export interface GateInput {
  settings: ProjectSettings
  storyReady: boolean
  cast: CastMember[]
  backgrounds: BackgroundSource[]
  /** 선택된 영상 스타일 앵커 키 — null/미지정이면 하드 게이트에 걸린다(#style-gate 2026-08-11). */
  styleAnchorKey?: string | null
  /** GateIssue.label/detail 번역에 쓰는 로케일. 미지정이면 기존 동작(한국어) 유지. */
  locale?: AppLocale
  /** 대본 그대로 쓰기(그대로 영상화) — 영상 길이는 원작 길이대로라 필수 칸이 아니다(2026-10-09 오너). */
  preserveScript?: boolean | null
}

function isFilled(v: unknown): boolean {
  if (typeof v === 'string') return v.trim().length > 0
  if (Array.isArray(v)) return v.length > 0
  return v != null
}

function arcComplete(arc?: CastArc): boolean {
  return (
    !!arc &&
    isFilled(arc.start_state) &&
    isFilled(arc.end_state) &&
    isFilled(arc.arc_type)
  )
}

// depth별 person 필수 필드 (proposal §2 게이트 B 표).
function evaluatePersonFields(
  person: CastMember,
  depth: (typeof DEPTH_ORDER)[number],
  locale: AppLocale,
): GateIssue[] {
  const issues: GateIssue[] = []
  const who = person.name || translate(locale, 'Unnamed person')
  // 모든 depth: name + appearance 필수.
  if (!isFilled(person.name))
    issues.push({
      field: `cast:${person.localId}:name`,
      label: translate(locale, '{who}: name needed', { who }),
    })
  if (!isFilled(person.appearance))
    issues.push({
      field: `cast:${person.localId}:appearance`,
      label: translate(locale, '{who}: appearance needed', { who }),
    })

  // D3+ : arc / motivation.want 추가 필수.
  if (depthAtLeast(depth, 'D3')) {
    if (!arcComplete(person.arc))
      issues.push({
        field: `cast:${person.localId}:arc`,
        label: translate(locale, '{who}: arc (start/end/type) needed', { who }),
      })
    if (!isFilled(person.motivation?.want))
      issues.push({
        field: `cast:${person.localId}:want`,
        label: translate(locale, '{who}: motivation (want) needed', { who }),
      })
  }
  return issues
}

const DEPTH_ORDER = ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7'] as const
function depthAtLeast(
  depth: (typeof DEPTH_ORDER)[number],
  min: (typeof DEPTH_ORDER)[number],
): boolean {
  return DEPTH_ORDER.indexOf(depth) >= DEPTH_ORDER.indexOf(min)
}

/** 약속 L: 배경 카드의 빈 칸 하나하나를 카드 이름과 함께 — "○○: 목적이 비어 있어요". */
export function evaluateBackgroundFields(
  background: BackgroundSource,
  locale: AppLocale = UNSPECIFIED_LOCALE_FALLBACK,
): GateIssue[] {
  const t = (text: string, params?: Record<string, string | number>) => translate(locale, text, params)
  const who = background.name?.trim() || t('Unnamed background')
  const out: GateIssue[] = []
  if (!isFilled(background.name))
    out.push({ field: `background:${background.localId}:name`, label: t('{who}: name needed', { who }) })
  if (!isFilled(background.visualDescription))
    out.push({ field: `background:${background.localId}:visualDescription`, label: t('{who}: visual description needed', { who }) })
  if (!isFilled(background.purpose))
    out.push({ field: `background:${background.localId}:purpose`, label: t('{who}: purpose needed', { who }) })
  return out
}

export function isProducerBackgroundComplete(background: BackgroundSource): boolean {
  return (
    isFilled(background.name) &&
    isFilled(background.visualDescription) &&
    isFilled(background.purpose)
  )
}

export function evaluateProducerGate({
  settings,
  storyReady,
  cast,
  backgrounds,
  styleAnchorKey,
  locale = UNSPECIFIED_LOCALE_FALLBACK,
  preserveScript = null,
}: GateInput): GateResult {
  const hardMissing: GateIssue[] = []
  const softMissing: GateIssue[] = []
  const t = (text: string, params?: Record<string, string | number>) => translate(locale, text, params)

  // ── 게이트 A: Story Foundation ──────────────────────────────
  if (!isFilled(settings.genre))
    hardMissing.push({ field: 'genre', label: t('Genre needed') })
  // 영상 스타일(#style-gate 2026-08-11) — 앵커 없이 넘어가면 artist·director 의 모든 생성이
  //   스타일 없이 나간다. 실측 사고: 스타일이 비었는데 핸드오프 제안이 떠서 스타일 픽커와 Enter 를
  //   경합했다. 게이트에 넣으면 순서가 강제된다: 스타일을 골라야 핸드오프 제안이 뜬다.
  if (!isFilled(styleAnchorKey))
    hardMissing.push({ field: 'styleAnchor', label: t('Video style needed') })
  if (preserveScript !== true && !(typeof settings.playtime === 'number' && settings.playtime >= 5 && settings.playtime <= 1800 + 600))
    hardMissing.push({ field: 'playtime', label: t('Runtime needed (5 sec to 30 min+)') })
  if (!isFilled(settings.format))
    hardMissing.push({ field: 'format', label: t('Format needed') })
  if (!isFilled(settings.dialogueLanguage))
    hardMissing.push({ field: 'dialogueLanguage', label: t('Dialogue language needed') })
  if (!storyReady)
    hardMissing.push({ field: 'storyText', label: t("Story isn't ready yet") })

  // soft: subGenre / tone[]
  if (!isFilled(settings.subGenre))
    softMissing.push({
      field: 'subGenre',
      label: t('Sub-genre (subGenre)'),
      detail: t('Leaves it blank when passed to Writer'),
    })
  if (!isFilled(settings.tone))
    softMissing.push({
      field: 'tone',
      label: t('Tone (tone)'),
      detail: t('Fill this in for a better script'),
    })

  // ── 게이트 B: Cast (depth 연동) ─────────────────────────────
  const depth = depthLevelFromRuntime(
    typeof settings.playtime === 'number' ? settings.playtime : 0,
  )
  // 핸드오프 하드게이트는 producer 원천 카드만 평가한다 — writer 파이프라인이 (부분/실패 run 중)
  //   추가한 writer-origin 카드(미완성일 수 있음)가 producer 의 재핸드오프/재실행을 막지 않도록.
  //   origin 미지정(레거시)은 producer 로 간주해 포함한다.
  const isProducerOrigin = (c: { origin?: CastMember['origin'] }) => c.origin !== 'writer'
  // 트리트먼트가 만든 카드(2026-10-02 시안 v04 "비어 있는 곳은 Writer에서 채웁니다")는 인원 · 배경 수에는 들지만
  //   빈 칸은 채우면 좋은 것(soft)으로만 싣는다 — 넘기기를 막지 않는다.
  //   시리즈 다음 화가 이어받은 카드(inherited)도 같다 — 변화 · 동기 · 목적은 이번 화에서 새로 정한다(2026-10-26).
  const gapsOf = (c: { origin?: CastMember['origin']; inherited?: boolean }) => (c.origin === 'treatment' || c.inherited ? softMissing : hardMissing)
  const producerCast = cast.filter(isProducerOrigin)
  const persons = producerCast.filter((c) => c.entityType === 'person')

  // 최소 캐스트: D1~D2 = 0명, D3 = 1명, D4+ = 1명 필수 + 2명 권장.
  if (depthAtLeast(depth, 'D3') && persons.length < 1) {
    hardMissing.push({
      field: 'cast:minPerson',
      label: t('At least 1 protagonist needed (required)'),
      detail: t('If runtime is 1 minute or more, at least 1 character is needed'),
    })
  }
  if (depthAtLeast(depth, 'D4') && persons.length < 2) {
    softMissing.push({
      field: 'cast:recommendPersons',
      label: t('2 or more characters recommended'),
      detail: t('For videos 5 minutes or longer, multiple related characters are recommended'),
    })
  }

  // 정의된 인물의 필수 필드 (object는 name+appearance만 — person 전용 필드 면제).
  for (const p of persons) {
    const issues = evaluatePersonFields(p, depth, locale)
    // 원작 그대로 쓰는 대본(2026-12-20 좀비 웹툰 QA): 변화 · 동기는 이야기를 새로 지을 때의 뼈대다 — 대본이 정해져 있으면
    //   채우면 좋은 것(soft)으로만 싣는다. 이름 · 외모는 그림에 필요해 그대로 막는다. 약속: tests/producer/preserved-script-person-gaps.test.ts
    const storyOnly = (i: GateIssue) => preserveScript === true && (i.field.endsWith(':arc') || i.field.endsWith(':want'))
    softMissing.push(...issues.filter(storyOnly))
    gapsOf(p).push(...issues.filter((i) => !storyOnly(i)))
  }
  for (const o of producerCast.filter((c) => c.entityType === 'object')) {
    const who = o.name || t('Unnamed object')
    if (!isFilled(o.name))
      gapsOf(o).push({ field: `cast:${o.localId}:name`, label: t('{who}: name needed', { who }) })
    if (!isFilled(o.appearance))
      gapsOf(o).push({
        field: `cast:${o.localId}:appearance`,
        label: t('{who}: appearance needed', { who }),
      })
  }

  // ── 게이트 C: Background source (producer-owned location pool) ───────
  //   약속 L(2026-09-04): 빈 칸이 있는 배경 카드는 이름과 빈 칸을 목록에 싣는다 — 완성 배경이 하나라도 있으면 넘김은 통과하되
  //   권장 목록(soft)에, 완성 배경이 없으면 필수 목록(hard)에. 옛 코드는 "완성 배경 하나"만 보고 나머지 카드의 빈 칸을 삼켜
  //   채팅과 여정이 몰랐다(실측 겨울_6: 배경 4장 중 3장 목적 비었는데 "남은 필수 항목 없음").
  const producerBackgrounds = backgrounds.filter(isProducerOrigin)
  const hasCompleteBackground = producerBackgrounds.some(isProducerBackgroundComplete)
  if (producerBackgrounds.length === 0) {
    hardMissing.push({
      field: 'background:minComplete',
      label: t('At least 1 background needed'),
      detail: t('A background card with a name, visual description, and purpose is needed'),
    })
  }
  for (const b of producerBackgrounds) {
    const issues = evaluateBackgroundFields(b, locale)
    if (!issues.length) continue
    ;(hasCompleteBackground || b.origin === 'treatment' || b.inherited ? softMissing : hardMissing).push(...issues)
  }

  return {
    canHandoff: hardMissing.length === 0,
    hardMissing,
    softMissing,
  }
}
