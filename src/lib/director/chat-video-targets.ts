// Director 채팅의 영상 부탁이 사용자가 분명히 말한 샷만 겨누는가(오너 2026-11-14 9번 "루미에게 부탁하면 바로 실행" — 확인 카드가 없다).
//   영상은 Take 를 써서 잘못 읽으면 되돌릴 수 없다. 원칙(재검토 b 보통 A → 재재검토 보통 C, 리드): 바로 만드는 것은 허락하는 꼴 하나뿐이다 —
//   샷 번호(@멘션) 또는 묶음 말을 지운 나머지가 시키는 말("영상 (다시) 만들어 줘" · "make the video for … please")뿐이고 물음표가 없을 때.
//   막는 말 목록에 기대지 않는다(목록에 없는 부정 · 질문이 바로 시작됐다).
//   두 꼴 모두 모델이 영상으로 고른 샷 밖은 만들지 않는다(사용자 말 · 모델 부탁 어느 쪽보다도 많이 만들지 않는다).
//   그 밖이면 만들지 않고 화면이 센 목록(모델이 고른 샷 ∩ 말한 번호 · 묶음, 뺀 것 제외)으로 되묻는다 — "응"이면 그 목록 그대로 만든다.
//   만들지 말라는 말뿐이면 만들지 않는다. 순수 함수 — 약속: tests/director/video-request-guard.test.ts · tests/director/lumi-chat-runs.test.ts
export interface ChatShotRef {
  nodeId: string
  /** 보드에 보이는 샷 번호(전체 번호). 보드에 없는 샷은 null. */
  shotNo: number | null
  imageReady: boolean
  videoFailed: boolean
}

/** 숫자 하나 — 바로 뒤에 단위(초 · s · sec · % · 배 · x · fps · 분)가 붙으면 샷 번호가 아니다("샷 3, 5초짜리로"의 5). */
const UNIT = String.raw`(?:초|s\b|secs?\b|seconds?\b|%|배|x\b|fps\b|분|mins?\b|minutes?\b)` // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
const NUM = String.raw`\d+(?!\d)(?!\s*${UNIT})`
const NUMBER_LIST = String.raw`${NUM}(?:\s*(?:[·,、&~\-–/]|to|and|or|vs|와|과|및|이랑|랑|하고|이나|또는|혹은|이든|아니면)\s*${NUM})*` // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
/** 고르는 말("샷 3이나 4" · "또는" · "이든" · "3/4" · "or" · "vs") — 둘 중 하나를 고르라는 말이라 바로 만들지 않고 센 목록으로 되묻는다(검토 a 통합 · 검토 b 낮음). */
const CHOICE = /(이나|거나|또는|혹은|아니면|이든|\/|\bor\b|\beither\b|\bvs\b)/i // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
/** "샷 3" · "Shot 3" · "@Real Shot 3" — 낱말 가운데("Screenshots 2" · "스크린샷 2")는 샷이 아니다. */
const SHOT_LIST = new RegExp(String.raw`(?<![A-Za-z가-힣])(?:샷|shots?)\s*#?\s*(${NUMBER_LIST})`, 'gi') // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
/** "3번 샷" · "3이나 4번 샷" — "번 샷" 앞의 번호 목록 전부(고르는 말 앞의 번호도 놓치지 않게, 검토 b 탐침 C1). */
const NUMBERED_SHOT = new RegExp(String.raw`(${NUMBER_LIST})\s*번\s*샷`, 'g') // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
/** 바로 앞 번호를 빼는 말("2 빼고" · "샷 4 말고") · 바로 뒤 번호를 빼는 말("except shot 2" · "not shot 4" · "leave out shot 2").
 *   "빼지 말고" · "don't skip" · "without skipping"은 빼는 말이 아니다(검토 b efac9881). */
const EXCLUDED_BEFORE = new RegExp(String.raw`(${NUMBER_LIST})\s*(?:번)?\s*(?:샷)?\s*(?:은|는|을|를|이|가)?\s*(?:영상\s*(?:은|는)?\s*)?(?:말고|빼고|제외|그대로\s*두|됐고|됐어|필요\s*없)`, 'g') // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
const EXCLUDED_AFTER = new RegExp(String.raw`(?<!\b(?:don['’]?t|do\s+not|never|without)\s+)\b(?:except|excluding|without|not|skip|skipping|leave(?:\s+out)?|other\s+than|don['’]?t\s+bother\s+with|no\s+videos?\s+for)\s+(?:for\s+)?(?:the\s+)?(?:shots?\s*)?#?\s*(${NUMBER_LIST})`, 'gi')
/** 생성을 말리거나 미루는 말 — 그 절의 번호 · 묶음은 대상이 아니다. "건 아니"는 만들기 말에 붙은 꼴만("급한 건 아니니까"는 부탁 — 검토 b efac9881). */
const STOP = /(만들지\s*(?:는|도)?\s*(?:마|말|않아도|않을래|않을게|않겠)|(?:만드는|만들|만들려는|만들라는|생성하는|생성할|생성하라는)\s*(?:건|게)\s*아니|만들진\s*(?:마|말)|(?:만들면|하면)\s*안\s*(?:돼|되)|싫어|생성하지\s*(?:는|도)?\s*(?:마|말)|하지\s*(?:는|도)?\s*(?:마|말)|안\s*만들|만들\s*필요\s*없|나중에|이따가|\b(?:don['’]?t|do\s+not|never|no\s+need\s+to)\s+(?:make|create|generate|render|remake|do)\b|\b(?:stop|cancel)\b|\bhold\s+off\b|\blater\b|\bnot\s+now\b)/i // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
/** 범위 · 수량 말(씬 · 그중 · 하나 · two of …) — 모델이 샷 칸을 비웠으면(남은 전부) 이 말이 가리키는 샷을 화면이 몰라 번호로 묻는다.
 *   "하나씩 · 하나도 · 한 개도 · one by one"은 몇 개만 고르라는 말이 아니다(검토 b efac9881). */
const SCOPE = /(씬|장면|중에|하나(?![씩도])|한\s*개(?!\s*[씩도])|(?:두|세|네)\s*(?:개|편|가지|장)|(?<![가-힣])둘|몇|일부|\bscenes?\b|\bof\s+the\b|\b(?:(?<!\bby\s+)one(?!\s+(?:by\s+one|at\s+a\s+time)\b)|two|three|four|five|some|few|couple|half)\b)/i // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
/** 시키는 말 — 샷 번호 · 묶음 말을 지운 나머지가 이 동사 하나와 아래 조각 · 문장 부호뿐이면 시키는 꼴이다. */
const COMMAND_VERB = /(?:만들어|생성해|뽑아)\s*(?:줘|주세요|줄래)?\s*요?|\b(?:make|remake|generate|regenerate)\b/gi // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
const COMMAND_FILLER = [
  /(?:영상|비디오)\s*(?:을|를)?/g, // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  /다시/g, // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  /(?<![가-힣])(?:의|은|는|도|만|좀)(?![가-힣])/g, // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  /\b(?:the|a|an|videos?|for|please|pls|plz|again)\b/gi,
  /[ㅎㅋ]+/g, // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  /'s\b/gi,
  /@[A-Za-z가-힣]*/g, // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
]
/** 생성 말 · 영상 말 — 묶음 말은 생성 말과 같은 절에 있을 때만 받는다. 번호 꼴은 둘 다 있어야 분명하다. */
const MAKE = /(만들|생성|뽑|돌려|\b(?:make|makes|making|create|generate|render|remake|redo)\b)/i // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
const VIDEO = /(영상|비디오|\bvideos?\b)/i // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
const EXCLUDE_AFTER_GROUP = /^\s*(?:은|는|을|를)?\s*(?:말고|빼고|제외)/ // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
const EXCLUDE_BEFORE_GROUP = /\b(?:except|excluding|without|not)\s+(?:for\s+)?(?:the\s+)?$/i
type Group = 'all' | 'failed' | 'imageReady' | 'selected'
const GROUPS: Record<Group, RegExp[]> = {
  all: [
    /(영상|비디오)\s*(?:을|를)?\s*(?:다|전부|모두)\s*(?=만들|생성|뽑|돌려)/, // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
    /(?<![가-힣])(?:다|전부|모두|전체)\s*(?:영상|비디오)/, // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
    /(?<![가-힣])(?:모든|전체|남은|나머지)\s*(?:샷|영상)/, // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
    /\ball\s+(?:the\s+)?(?:remaining\s+)?videos\b/i,
    /\b(?:all|every)\s+(?:the\s+)?(?:remaining\s+)?shots?\b/i,
    /\b(?:remaining|rest\s+of\s+the)\s+(?:shots|videos)\b/i,
  ],
  failed: [/실패한\s*(?:샷|영상)/, /\bfailed\s+(?:shots?|videos?|ones?)\b/i], // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  imageReady: [
    /이미지\s*(?:가|이)?\s*(?:나온|있는|된|완료된|다\s*된)\s*샷/, // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
    /\bshots?\s+with\s+(?:an?\s+)?images?\b/i,
    /\bshots?\s+whose\s+images?\s+(?:are|is)\s+(?:ready|done)\b/i,
  ],
  selected: [/(?:고른|선택한|선택된)\s*샷|(?<![가-힣])이\s*샷/, /\b(?:selected|chosen|picked)\s+shots?\b|\bthis\s+shot\b/i], // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
}

/** 다시 만들기 말("다시" · again · remake · regenerate · redo) — 영상은 [다시 만들기]처럼 그 샷의 가장 최근 Take 설정을 이어받는다(리드 낮음 6). */
const REMAKE = /(다시|\b(?:again|remake|regenerate|redo)\b)/i // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
export function asksRemake(text: string): boolean {
  return REMAKE.test(text)
}

/** 목록(1·2 · 1, 2 · 1과 2)과 구간(1~3 · 1-3 · 1 to 3)을 편다. */
function expandNumbers(list: string, into: Set<number>): void {
  const tokens = list.match(/\d+|~|-|–|\bto\b/gi) ?? []
  let prev: number | null = null
  let range = false
  for (const token of tokens) {
    if (/^\d+$/.test(token)) {
      const n = Number(token)
      if (range && prev !== null && n >= prev && n - prev <= 200) for (let i = prev; i <= n; i++) into.add(i)
      else into.add(n)
      prev = n
      range = false
    } else {
      range = true
    }
  }
}

/** 말에 나온 샷 번호 — "샷 3" · "Shot 3" · "@Real Shot 3" · "3번 샷", 목록 · 구간 포함(단위가 붙은 숫자 · 낱말 가운데는 빼고). */
export function mentionedShotNumbers(text: string): Set<number> {
  const numbers = new Set<number>()
  for (const match of text.matchAll(SHOT_LIST)) expandNumbers(match[1], numbers)
  for (const match of text.matchAll(NUMBERED_SHOT)) expandNumbers(match[1], numbers)
  return numbers
}

/** Lumi 가 번호를 물은 바로 다음 말 — 번호만으로 된 대답("3번" · "3번이랑 4번" · "1, 2" · "샷 3")이면 그 번호들, 아니면 null. */
const NUMBER_ANSWER = new RegExp(String.raw`^(?:(?:샷|shots?)\s*)?${NUM}\s*(?:번)?(?:\s*(?:[·,、&~\-–/]|to|and|or|vs|와|과|및|랑|이랑|하고|이나|또는|혹은|이든|아니면)\s*(?:(?:샷|shots?)\s*)?${NUM}\s*(?:번)?(?:든)?)*\s*(?:샷|shots?)?\s*(?:영상|videos?)?\s*(?:을|를)?\s*(?:만들어\s*(?:줘|주세요)?|해\s*(?:줘|주세요)|please)?$`, 'i') // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
function numbersOfAnswer(text: string): Set<number> | null {
  const said = text.replace(/[?？]+/g, '').trim().replace(/[.!]+$/, '').trim()
  if (!NUMBER_ANSWER.test(said)) return null
  const numbers = new Set<number>()
  expandNumbers(said, numbers)
  return numbers.size > 0 ? numbers : null
}
export function answeredShotNumbers(text: string): Set<number> | null {
  // "2?"(되묻는 말 — 재재검토 b) · "3이나 4"(고르는 말 — 검토 a 통합)는 대답이 아니다 — askedBackShotNumbers 가 그 목록으로 되묻는다.
  if (/[?？]/.test(text) || CHOICE.test(text)) return null
  return numbersOfAnswer(text)
}
/** 번호를 물은 뒤 "2?" · "3이나 4"처럼 되묻거나 고르는 말로 답했으면 그 번호들 — 바로 만들지 않고 그 샷 목록으로 되묻는다. 아니면 null. */
export function askedBackShotNumbers(text: string): Set<number> | null {
  if (!/[?？]/.test(text) && !CHOICE.test(text)) return null
  return numbersOfAnswer(text)
}

/** 절 — 문장 부호(번호 목록 안의 쉼표는 빼고) · 접속 말 · "말고 · 빼고 · 아니고" 뒤에서 자른다("다 만드는 건 아니고 샷 3 만"의 샷 3 은 뒤 절). */
function clausesOf(text: string): string[] {
  return text
    .replace(/(말고|빼고|제외하고|아니고|아니라(?!면))/g, '$1\n') // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
    .split(/[.;!?\n]+|,(?!\s*\d)|\s(?:그리고|하지만|근데|그런데|but|then)\s/i) // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
    .map((clause) => clause.trim())
    .filter(Boolean)
}

/** 절의 묶음 말 — 뒤에 "말고 · 빼고"가 붙거나 앞에 "except · not"이 붙으면 뺀 묶음, 아니면 생성 말과 같은 절일 때만 부탁한 묶음. */
function groupsOf(clause: string): { wanted: Set<Group>; excluded: Set<Group> } {
  const wanted = new Set<Group>()
  const excluded = new Set<Group>()
  for (const [name, patterns] of Object.entries(GROUPS) as Array<[Group, RegExp[]]>) {
    for (const pattern of patterns) {
      const match = pattern.exec(clause)
      if (!match) continue
      if (EXCLUDE_AFTER_GROUP.test(clause.slice(match.index + match[0].length)) || EXCLUDE_BEFORE_GROUP.test(clause.slice(0, match.index))) excluded.add(name)
      else if (MAKE.test(clause)) wanted.add(name)
    }
  }
  return { wanted, excluded }
}

/** 허락하는 꼴 — 물음표가 없고, 샷 번호 · 묶음 말을 지운 나머지가 시키는 말 하나와 조각 · 문장 부호뿐이다. */
function plainCommand(text: string): boolean {
  // 물음표(묻는 말) · 고르는 말("3이나 4" · or)이 있으면 허락하는 꼴이 아니다.
  if (/[?？]/.test(text) || CHOICE.test(text)) return false
  let rest = text.replace(SHOT_LIST, ' ').replace(NUMBERED_SHOT, ' ')
  for (const patterns of Object.values(GROUPS)) {
    for (const pattern of patterns) rest = rest.replace(new RegExp(pattern.source, pattern.flags.replace('g', '') + 'g'), ' ')
  }
  if (!new RegExp(COMMAND_VERB.source, 'i').test(rest)) return false
  rest = rest.replace(COMMAND_VERB, ' ')
  for (const filler of COMMAND_FILLER) rest = rest.replace(filler, ' ')
  return rest.replace(/[\s.!,·、~…]+/g, '') === ''
}

/** 말을 절로 읽는다 — 댄 번호(뺀 번호 · 만들지 말라는 절의 번호는 뺌) · 뺀 번호 · 부탁한 묶음 · 뺀 묶음 · 만들지 말라는 말 · 만들라는 말. */
function readRequest(text: string) {
  const named = new Set<number>()
  const excluded = new Set<number>()
  const groups = new Set<Group>()
  const excludedGroups = new Set<Group>()
  let stopped = false
  let asked = false
  for (const clause of clausesOf(text)) {
    const mentioned = mentionedShotNumbers(clause)
    if (STOP.test(clause)) {
      stopped = true
      for (const n of mentioned) excluded.add(n)
      // "실패한 샷은 만들지 마"처럼 만들지 말라는 절의 묶음도 뺀 것이다("전부"는 빼지 않는다 — "전부는 말고").
      const found = groupsOf(clause)
      for (const group of [...found.wanted, ...found.excluded]) if (group !== 'all') excludedGroups.add(group)
      continue
    }
    if (MAKE.test(clause) || VIDEO.test(clause)) asked = true
    for (const n of mentioned) named.add(n)
    for (const match of clause.matchAll(EXCLUDED_BEFORE)) expandNumbers(match[1], excluded)
    for (const match of clause.matchAll(EXCLUDED_AFTER)) expandNumbers(match[1], excluded)
    const found = groupsOf(clause)
    for (const group of found.wanted) groups.add(group)
    for (const group of found.excluded) excludedGroups.add(group)
  }
  for (const n of excluded) named.delete(n)
  return { named, excluded, groups, excludedGroups, stopped, asked }
}

/** 그 부탁에서 사람이 번호로 댄 샷 번호 — "샷 2 빼고"의 2 · 만들지 말라는 절의 번호는 댄 것이 아니다(리드 11/14 · 검토 b 낮음 1).
 *  영상 있는 샷의 새 Take 는 여기 든 샷만 만든다. */
export function namedShotNumbers(text: string): Set<number> {
  return readRequest(text).named
}

export type VideoGrounding =
  /** 아주 분명한 꼴 — 이 샷들만 바로 만든다(캔버스 순서). 빈 목록이면 "지금 그런 샷이 없어요". */
  | { kind: 'run'; shotIds: string[] }
  /** 분명하지 않다 — 이 목록으로 되묻고 "응"이면 그대로 만든다(캔버스 순서, 비지 않음). */
  | { kind: 'confirm'; shotIds: string[] }
  /** 목록을 셀 수 없다 — 만들지 않고 번호로 묻는다. */
  | { kind: 'ask' }
  /** 만들지 말라는 말이다 — 만들지 않는다. */
  | { kind: 'none' }

/**
 * requested = 모델이 고른 샷(노드 id) · null 이면 모델이 "남은 샷 전부"로 읽었다. eligible = 지금 영상을 만들 수 있는 샷(캔버스 순서).
 *   돌려주는 샷은 eligible 안에서만 — 이미 영상이 있거나 만드는 중인 샷은 빠진다.
 */
export function groundVideoRequest(input: {
  text: string
  requested: readonly string[] | null
  shots: readonly ChatShotRef[]
  eligible: readonly string[]
  selected: readonly string[]
  /** 다시 만들기 부탁일 때 번호로 대면 겨눌 수 있는 샷(영상이 이미 있어도 · 만드는 중은 빼고) — 리드 결정(오너 9번 · 샷 상세 [다시 만들기]는 늘 새 Take).
   *  묶음 말은 이것을 쓰지 않는다(지금처럼 eligible 만). 없으면 번호도 eligible 만. */
  remakable?: readonly string[]
}): VideoGrounding {
  const { text, requested, shots, eligible, selected } = input
  const { named, excluded, groups, excludedGroups, stopped, asked } = readRequest(text)
  if (stopped && !asked) return { kind: 'none' }

  // 화면이 센 묶음 — 말한 번호 · 부탁한 묶음(없으면 제한 없음)과 뺀 것.
  const inGroup = (shot: ChatShotRef, group: Group) =>
    group === 'all' ? true : group === 'failed' ? shot.videoFailed : group === 'imageReady' ? shot.imageReady : selected.includes(shot.nodeId)
  const said = named.size > 0 || groups.size > 0
  const allowed = new Set<string>()
  const removed = new Set<string>()
  for (const shot of shots) {
    if (shot.shotNo !== null && named.has(shot.shotNo)) allowed.add(shot.nodeId)
    if ([...groups].some((group) => inGroup(shot, group))) allowed.add(shot.nodeId)
    if (shot.shotNo !== null && excluded.has(shot.shotNo)) removed.add(shot.nodeId)
    // "전부 말고"는 "전부는 아니고"다 — 모든 샷을 빼지 않는다.
    if ([...excludedGroups].some((group) => group !== 'all' && inGroup(shot, group))) removed.add(shot.nodeId)
  }
  const picks = requested === null ? null : new Set(requested)
  const pick = (id: string) => (picks === null || picks.has(id)) && !removed.has(id)
  // 겨눌 수 있는 샷(캔버스 순서) — 번호로 댄 샷은 다시 만들기면 remakable 도, 그 밖은 eligible 만.
  const eligibleSet = new Set(eligible)
  const remakableSet = new Set(input.remakable ?? [])
  const namedIds = new Set(shots.filter((shot) => shot.shotNo !== null && named.has(shot.shotNo)).map((shot) => shot.nodeId))
  const shotOrder = shots.map((shot) => shot.nodeId)
  const pool = [
    ...shotOrder.filter((id) => eligibleSet.has(id) || (namedIds.has(id) && remakableSet.has(id))),
    ...eligible.filter((id) => !shotOrder.includes(id)),
  ]

  const plain = plainCommand(text) && excluded.size === 0 && excludedGroups.size === 0
  const clearNumbers = plain && named.size > 0 && groups.size === 0 && VIDEO.test(text)
  // 묶음 꼴은 영상 말이 있어야 한다 — "실패한 샷 다시"만은 영상이 실패한 샷이라 영상 말 없이도 분명하다.
  const clearGroups = plain && named.size === 0 && groups.size > 0 && (VIDEO.test(text) || [...groups].every((group) => group === 'failed'))
  if (clearNumbers || clearGroups) {
    const screen = pool.filter((id) => allowed.has(id))
    const shotIds = screen.filter(pick)
    // 모델이 말한 샷 밖만 골랐다 — 무엇을 원하는지 모른다.
    return screen.length > 0 && shotIds.length === 0 ? { kind: 'ask' } : { kind: 'run', shotIds }
  }
  // 범위 · 수량 말이 있는데 모델이 칸을 비웠다 — 전부를 목록으로 내밀지 않고 번호로 묻는다.
  if (picks === null && SCOPE.test(text)) return { kind: 'ask' }
  const list = pool.filter((id) => pick(id) && (!said || allowed.has(id)))
  if (list.length > 0) return { kind: 'confirm', shotIds: list }
  return stopped ? { kind: 'none' } : { kind: 'ask' }
}

// ── 되묻기에 만들라는 말로 답하기(오너 2026-12-01 결정 8) ──────────────────────────────────────────────
//   "샷 3 영상(5 Take)을 만들까요?"에 "그대로 해주고 영상 생성해줘"처럼 만들라는 말로 답해도 "응"으로 받는다. 물음표나 "말고"가 있으면 받지 않는다.
//   받는 말은 낱말 목록으로 좁힌다 — 만드는 낱말이 하나 있고 나머지는 뜻을 바꾸지 않는 말(응 · 그대로 · 영상 · 되물은 그 샷 번호 …)뿐일 때.
//   바꿀 점 · 다른 샷 · 모르는 낱말이 하나라도 섞이면 "응"이 아니다(그 말은 지금처럼 Lumi 가 읽는다).
//   약속: tests/director/video-ask-make-reply.test.ts
/** 만드는 낱말(하나는 있어야 한다). */
const MAKE_VERB = new Set([
  '만들어', '만들어줘', '만들어줘요', '만들어주세요', '만들어주고', '만들어요', '만들자', '만들어봐', // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  '생성', '생성해', '생성해줘', '생성해줘요', '생성해주세요', '생성해주고', '생성해요', '생성하자', // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  '진행', '진행해', '진행해줘', '진행해줘요', '진행해주세요', '진행해주고', '진행해요', '진행하자', // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  '시작', '시작해', '시작해줘', '시작해줘요', '시작해주세요', '시작해주고', '시작해요', '시작하자', // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  '해', '해줘', '해줘요', '해주세요', '해주고', '해요', '하자', '하고', '돌려', '돌려줘', '뽑아', '뽑아줘', '가자', '고고', 'ㄱㄱ', // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  '부탁해', '부탁해요', '부탁할게', '부탁할게요', '부탁드려요', '부탁드립니다', // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  'make', 'generate', 'create', 'start', 'proceed', 'go', 'do', 'run', 'render', 'produce',
  'remake', 'redo', 'regenerate', // 한국어 "다시 만들어줘"와 같게(검토 rev-director-r2 1-1) // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
]) // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
/** 뜻을 바꾸지 않는 말 — 대답 · 그대로 · 바로 · 영상 · 그거 · please 같은 말. */ // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
const MAKE_FILLER = new Set([
  '응', '웅', '어', '네', '예', '넵', '그래', '그래요', '좋아', '좋아요', '좋습니다', '오케이', '콜', 'ㅇㅇ', 'ㅇㅋ', '알겠어', '알겠어요', // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  '그대로', '그냥', '바로', '지금', '이대로', '그렇게', '어서', '빨리', '일단', '계속', '다시', '한번', '그럼', '그러면', '그리고', '고', // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  '영상', '영상을', '영상도', '영상으로', '영상들', '영상들을', '비디오', '비디오를', '그거', '그걸', '그것', '그것을', '그걸로', '이거', '이걸', '이것', // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  '새로', '새', '테이크', '테이크를', 'take', '줘', '주세요', // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
  'yes', 'yeah', 'yep', 'sure', 'ok', 'okay', 'alright', 'fine', 'please', 'ahead', 'it', 'them', 'the', 'a', 'video', 'videos', 'now', 'just', 'as', 'is',
  'and', 'then', 'this', 'that', 'these', 'those', 'one', 'new', 'right', 'away', 'sounds', 'good', "let's", 'lets', 'for', 'me',
  'again', // "다시"처럼 뜻을 바꾸지 않는다(검토 rev-director-r2 1-1) // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
]) // i18n-ok: 사용자 말을 읽는 낱말 목록 자체 — 범위를 바꾸는 말(다 · 모두 · 전부 · all)은 넣지 않는다("영상 다 다시 만들어줘"는 새 부탁).
/** 만들지 말라는 말 — 하지 마 · 만들지 마 · 안 해 · 않아 · 취소 · 아니 · 그만 · 멈춰 · 보류 · 나중 · 기다려 · don't · no · cancel …(만드는 낱말이 들어 있어도 받지 않는다). */ // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
const MAKE_NEGATION = /지\s*마|말아|안\s*(?:해|만들|할|돼|되)|않|취소|아니|그만|멈춰|중지|보류|나중|기다려|\b(?:no|not|don'?t|never|cancel|stop|wait|later|hold)\b/i // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
/** "말고"와 같은 뜻 — 되물은 것과 다른 것을 고르는 말. */ // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
const MAKE_OTHER = /말고|빼고|제외|아니고|아니라|instead|except/i // i18n-ok: 사용자 말을 읽는 낱말 목록 자체

/** "만들까요?"(되물은 샷 목록 askedShotNumbers)에 만들라는 말로 답했나 — 물음표 · "말고" · 부정어가 있거나, 되물은 샷과 다른 번호를 대거나,
 *  만드는 낱말 밖에 뜻을 바꾸는 말(바꿀 점 · 모르는 낱말)이 있으면 아니다. 되물은 그 샷 번호만 대는 것은 된다("샷 3 다시 만들어줘"). */
export function saysMakeIt(text: string, askedShotNumbers: ReadonlySet<number>): boolean {
  if (!text.trim() || /[?？]/.test(text) || MAKE_OTHER.test(text) || MAKE_NEGATION.test(text)) return false
  const named = mentionedShotNumbers(text)
  if (named.size > 0 && (named.size !== askedShotNumbers.size || [...named].some((n) => !askedShotNumbers.has(n)))) return false
  const words = text
    .replace(SHOT_LIST, ' ')
    .replace(NUMBERED_SHOT, ' ')
    .toLowerCase()
    .replace(/[.!,~…"“”‘’]+/g, ' ')
    // 띄어 쓴 꼴을 붙인다 — "만들어 줘" · "진행해 주세요" · "해 주고".
    .replace(/(만들어|생성해|진행해|시작해|해)\s+(줘요|줘|주세요|주고)/g, '$1$2') // i18n-ok: 사용자 말을 읽는 낱말 목록 자체
    .split(/\s+/)
    .filter(Boolean)
  return words.length > 0 && words.some((word) => MAKE_VERB.has(word)) && words.every((word) => MAKE_VERB.has(word) || MAKE_FILLER.has(word))
}
