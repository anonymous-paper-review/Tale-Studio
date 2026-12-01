// 실사 그림의 글자 규칙 — 순수 문장만(오너 2026-12-01 "실사 이미지 생성 시 글자를 지우라는 문구가 있어서 글자가 다 날아가는데 없애줘").
//   장면 속 글자(휴대폰 화면 · 간판 · 쪽지 · 상표)는 남기고, 콘티가 그림 위에 쓴 표시 글자(화살표 이름 · 연출 메모 · KEY · FOCUS · 색온도 띠 · 칸 이름 · 번호)만 막는다.
//   예전 "어디에도 글자 없음" · "간판 · 화면에 글자 없음"이 운영 903c010a sh_02_03 휴대폰 화면의 "911 Emergency Call"을 빨간 점으로 만들었다.
//   실사 그림 지시문 다섯 곳(photo-strip · storyboard-strip · strip-fix-prompt · real-arrow-prompts 끝 장 · 밑층)이 같이 쓴다.
//   2차(오너 12/1 "너의 추천대로 해줘"): 결정 9 올린 그림체 "피할 것"의 글자 항목은 실사 시트에서만 뺀다 · 결정 10 러프 글자와 샷 글 글자가 다르면 샷 글이 먼저 ·
//   결정 11 네 샷 시트에 칸별 장면 글자 줄(샷 글에서 뽑는다).
//   약속: tests/director/scene-writing.test.ts · tests/director/sheet-scene-writing.test.ts
const SCENE_WRITING = 'Writing that is part of the scene itself'
const WHAT = 'what a phone screen, a sign, a note or a label'

/** 러프에서 한 샷을 그릴 때 — 말은 샷 글(이야기)이 먼저, 러프 칸의 말과 달라도 샷 글. 샷 글에 없을 때만 러프 칸의 말(오너 결정 10). */
export const SCENE_WRITING_FROM_ROUGH = `${SCENE_WRITING} stays: ${WHAT} in the shot says, in the words the shot description gives, even where the pencil panels show other words; where it gives none, in the words the pencil panels show.`

/** 네 샷 시트 — 칸별 장면 글자 줄(결정 11)이 있으면 그 줄의 말이 먼저, 줄이 없는 칸은 러프 칸의 말. 줄이 하나도 없으면 1차 문장 그대로.
 *  줄이 없는 칸이라도 목록이 다른 칸에 적은 물건이 나오면 그 물건은 목록의 말 — 목록 머리말("같은 물건은 모든 칸에서 같은 말")과
 *  한 칸에 다른 말을 시키지 않게(검토 rev-other-r2 낮음 4: sh_01_02 의 같은 쪽지에 러프 "last note"가 그려져 있다). */
export const sceneWritingFromSheet = (hasList: boolean): string =>
  hasList
    ? `${SCENE_WRITING} stays: ${WHAT} in a column's shot says, in the words the scene writing list above gives for that column, even where its pencil panels show other words; for a column it does not list, in the words its pencil panels show. In a column it does not list, an object that the list names for another column keeps the listed words.`
    : `${SCENE_WRITING} stays: ${WHAT} in a column's shot says, in the words its pencil panels show.`

/** 칸별 장면 글자 줄이 없는 네 샷 시트의 문장(1차 그대로). */
export const SCENE_WRITING_FROM_SHEET = sceneWritingFromSheet(false)

/** 칸별 장면 글자 줄(결정 11) — 칸(=샷) 순서대로, 글이 있는 칸만. 하나도 없으면 빈 목록(지시문은 1차와 글자까지 같다). */
export function sceneWritingList(lines: ReadonlyArray<string | null | undefined> | undefined): string[] {
  const entries = (lines ?? []).map((line, i) => ({ i, line: (line ?? '').trim() })).filter((e) => e.line.length > 0)
  if (!entries.length) return []
  return [
    // 같은 물건은 그 물건이 나오는 칸마다 같은 말 — 글자가 적힌 샷만 줄이 있어 옆 칸의 같은 쪽지가 러프 말로 갈라지지 않게(혼자 정한 것 r2-f).
    `- Scene writing from the story, per column (${WHAT} in that shot says; the same object keeps the same words in every column where it appears):`,
    ...entries.map((e) => `    · Column ${e.i + 1}: ${e.line}`),
  ]
}

/** 지금 그림을 바탕으로 고치거나 다시 그릴 때 — 그 그림에 있는 장면 글자는 그대로(tail 은 마침표 앞에 붙는 조건). */
export const sceneWritingAsIn = (picture: string, tail = ''): string => `${SCENE_WRITING}, such as ${WHAT} says, stays as it is in ${picture}${tail}.`

/** 이미지 고치기의 예외 — 바꿀 점이 그 장면 글자를 고치라는 것이면 그 글자만 바꾼다("장면 글자는 그대로"와 다투지 않게, 리드 검토 rev-other). */
export const SCENE_WRITING_CHANGE_EXCEPTION = 'If the change above is about that writing, change only that writing, exactly as asked.'

/** 그린 표시를 지우는 밑층 — 장면 글자는 그린 표시가 아니다. */
export const SCENE_WRITING_NOT_A_MARK = `${SCENE_WRITING}, such as ${WHAT} says, is not drawn on top: keep it.`

/** 실사 그림체 길 — 어느 칸에도 그림 위에 쓴 글자가 없다(가운데 칸은 화살표만 남는다). 줄 머리 "- No text"는 다른 시험이 위치 표지로 쓴다. */
export const NO_STORYBOARD_TEXT =
  'No text drawn over the picture in any panel: no arrow labels, no direction notes (such as "zoom out"), no technical caption block (such as KEY, FOCUS or WARM 2700K), no panel names or shot numbers, no speech bubbles or subtitles.'

// ── 결정 9: 올린 그림체 "피할 것"의 글자 항목 ─────────────────────────────────────────
// 그림체 분석기는 "Avoid …, readable text, logos, watermarks"처럼 쓴다. 실사 네 샷 시트에 실을 때만 읽히는 글자 항목을 뺀다
//   (로고 · 워터마크 · 서명 · 자막은 그림 위에 얹는 것이라 남긴다 — 혼자 정한 것 r2-h). Artist 그림에는 그대로 싣는다.
const TEXT_WORD = String.raw`(?:(?:readable|legible|visible|written|on-screen)\s+)?(?:text|texts|lettering|letters|typography|words|writing)`
const TEXT_ITEM = new RegExp(`^${TEXT_WORD}$`, 'i')
// 앞말(any · all · no · some)은 떼고 본다 — "any readable text"도 글자 항목이다.
const QUANTIFIER = /^(?:any|all|no|some)\s+/i
const isTextPart = (part: string) => TEXT_ITEM.test(part.trim().replace(QUANTIFIER, ''))

/**
 * 쉼표 항목 하나에서 글자 쪽만 뺀다 — "readable text or logos" → "logos"(검토 rev-other-r2 중간 1: 경량 분석기의 실제 결과가 이 꼴이다).
 *   " or " · " and "로 묶인 말을 한 번 더 나눠 본다("ink-and-wash"처럼 띄어 쓰지 않은 말은 나누지 않는다).
 *   뺄 것이 없으면 받은 항목 그대로, 모두 글자면 null.
 */
function withoutTextPart(item: string): string | null {
  const lead = /^\s*((?:and|or)\s+)?/i.exec(item)?.[1] ?? ''
  const body = item.trim().slice(lead.length).trim()
  const parts = body.split(/\s+(?:or|and)\s+/i)
  const kept = parts.filter((part) => !isTextPart(part))
  if (kept.length === parts.length) return item
  if (!kept.length) return null
  return `${lead}${kept.map((part) => part.trim()).join(/\s+or\s+/i.test(body) ? ' or ' : ' and ')}`
}

/** "Avoid …" 문장에서 글자 항목만 뺀다 — 뺄 것이 없으면 받은 문장 그대로(한 글자도 바꾸지 않는다), 글자 항목뿐이면 null(그 줄을 싣지 않는다). */
export function withoutTextAvoid(avoid: string): string | null {
  const text = avoid.trim()
  const m = /^Avoid\s+([^.]*)(\.?)([\s\S]*)$/.exec(text)
  if (!m) return text
  const [, list, dot, rest] = m
  const items = list.split(/,\s*/)
  const rewritten = items.map(withoutTextPart)
  if (rewritten.every((item, i) => item === items[i])) return text
  const kept = rewritten.filter((item): item is string => item !== null && item.trim().length > 0)
  const head = kept.length ? `Avoid ${kept.map((item) => item.trim()).join(', ')}${dot || '.'}` : ''
  return `${head}${rest}`.trim() || null
}

// ── 결정 11: 샷 글에서 장면 글자 대목 뽑기(혼자 정한 것 r2-a ~ r2-e) ───────────────────────
// 글자를 지니는 물건 — 사람이 그 앞에서 무엇을 하는 자리(창 · 문 · 벽 · 거울)는 넣지 않는다("by the window reading …"은 사람이 읽는 것이다).
const OBJECT = String.raw`(?:sticky\s+notes?|post-its?|notes?|signs?|signboards?|banners?|posters?|placards?|plaques?|billboards?|labels?|tags?|stickers?|screens?|displays?|monitors?|smartphones?|cellphones?|phones?|text\s+messages?|messages?|notifications?|pop-?ups?|alerts?|cards?|letters?|envelopes?|menus?|headlines?|newspapers?|tickets?|receipts?|badges?|nameplates?|license\s+plates?|whiteboards?|chalkboards?|blackboards?|t-shirts?|shirts?|mugs?|boxes|box|bottles?|jars?|notebooks?|papers?)`
// 글자를 말하는 말 — 따옴표 글이나 대문자 · 숫자 글이 뒤에 와야 한다.
const SAY = String.raw`(?:that|which)\s+(?:says|said|reads|read|spells(?:\s+out)?)|says|reads|reading|saying|spelling(?:\s+out)?|labell?ed|marked|printed\s+with|written\s+with|bearing(?:\s+the\s+(?:words?|text|name))?|with\s+the\s+(?:words?|text|message)`
// 보여 준다는 말 — 화면이 보여 주는 장면은 글자가 아니라 따옴표 글일 때만.
const SHOW = String.raw`(?:(?:that|which)\s+)?(?:shows|displays)|showing|displaying`
const QUOTED = String.raw`"[^"\n]{1,80}"|“[^”\n]{1,80}”|‘[^’\n]{1,80}’|'(?:[^'\n]|'(?=[A-Za-z]))+'(?=[\s.,;:!?)]|$)`
const CAPS_TOKEN = String.raw`[A-Z0-9][A-Z0-9'’&%#!?:/+$@-]*`
const CAPS = String.raw`${CAPS_TOKEN}(?: ${CAPS_TOKEN})*(?![A-Za-z0-9'’&%#!?:/+$@-])`
// d 깃발: 묶음마다 글 안의 자리(indices)를 받는다. i 깃발은 쓰지 않는다 — 대문자 글(CAPS)이 소문자 낱말까지 먹는다("SALE covers the wall").
//   물건 · 글자 말은 문장 안에서 늘 소문자이고, 문장 첫 관사(A · The)는 DETERMINER_BEFORE 가 따로 본다.
const WRITING_RE = new RegExp(String.raw`\b(${OBJECT})\b([^.;\n]{0,60}?)\s(?:(${SAY})\s+(${QUOTED}|${CAPS})|(${SHOW})\s+(${QUOTED}))`, 'gd')
const OBJECT_RE = new RegExp(String.raw`\b${OBJECT}\b`, 'g')
// 물건과 글자 말 사이에 다른 주어 · 절이 끼면(she says · as he reads) 그 글자는 사람이 하는 말이다.
const OTHER_SUBJECT = /\b(?:she|he|they|we|you|i|who|as|while|whilst|when|then|and|but|because|so)\b/i
// 관계절("that says" · "which reads")이 아닌 글자 말은 물건이 주어일 때만 — 쉼표 뒤 새 절("The phone rings, Liam says …")이나
//   이름 · 사람 명사가 바로 앞에 있으면("… the old man reading DANGER") 사람이 하는 말이다(검토 rev-other-r2 낮음 3).
const RELATIVE_VERB = /^(?:that|which)\s/i
const PERSON_NOUN = String.raw`(?:man|men|woman|women|girl|boy|person|people|child|children|kid|mother|father|mom|dad|lady|guy|elder|officer|doctor|driver|student|teacher|nurse|stranger|crowd|clerk|waiter|waitress|cashier|customer|friend|soldier|police|policeman|detective|boss|neighbor|neighbour)s?`
const PERSON_BEFORE_VERB = new RegExp(String.raw`(?:\b${PERSON_NOUN}|\b[A-Z][a-z]+)\s*$`)
// 위 막이가 진짜 장면 글자까지 빼지 않게(검토 rev-other-r2 5-1) — 두 경우는 물건을 꾸미는 말로 본다.
//   · 쉼표 둘 사이의 짧은 꾸밈말 한두 낱말(", crumpled," · ", half burnt,")은 새 절이 아니다.
//   · 전치사 뒤의 이름 · 사람("A note from Mom says …" · "A sign above Joe's Diner reads …" · "from her mom")은 말하는 사람이 아니다.
//     다만 글자 말이 "reading · saying" 같은 -ing 꼴이면 바로 앞 사람이 하는 일이라("with Liam reading DANGER aloud") 사람의 말로 둔다.
const SHORT_WORD = String.raw`[a-z]+(?:-[a-z]+)*`
const SHORT_ASIDES = new RegExp(String.raw`,(?:\s*${SHORT_WORD}(?:\s+${SHORT_WORD})?\s*,)+`, 'g')
const NAME = String.raw`[A-Z][A-Za-z'’-]*(?:\s+[A-Z][A-Za-z'’-]*)*`
const PERSON_AFTER_PREPOSITION = new RegExp(
  String.raw`\b(?:from|above|by|of|on|at|near|behind|under|over|in|for|to|with|beside|outside|inside)\s+(?:(?:the|a|an|his|her|their|my|your|our)\s+)?(?:${NAME}|(?:[a-z]+\s+)?${PERSON_NOUN})\s*$`,
)
const PARTICIPLE_VERB = /^[a-z]+ing\b/

/** 물건과 글자 말 사이의 글(gap)로 보아 그 글자를 사람이 하는 말로 볼지 — 관계절이 아닌 글자 말에만 쓴다. */
function spokenByPerson(gap: string, verb: string): boolean {
  const core = gap.replace(SHORT_ASIDES, ' ')
  if (core.includes(',')) return true
  if (!PERSON_BEFORE_VERB.test(core)) return false
  return PARTICIPLE_VERB.test(verb) || !PERSON_AFTER_PREPOSITION.test(core)
}
const DETERMINER_BEFORE = /(?:^|[\s(])((?:a|an|the|her|his|their|its|my|your|our|this|that|these|those|one|another)\s+(?:[A-Za-z'-]+\s+){0,3})$/i
const CLAUSE_MAX = 140
const CLAUSES_MAX = 2

/** 대문자 글이 낱말 하나짜리 관사 · 대명사(A · I)면 글자가 아니다. */
const realCaps = (words: string) => /^["“‘']/.test(words) || words.length >= 2 || /\d/.test(words)

/**
 * 그 샷의 "지금 글"에서 장면 글자 대목을 뽑는다(결정 11) — Director 에서 고친 글 → 샷 글 → 행동 글 중 처음 있는 글 하나만(r2-a).
 *   한국어 글이면 뽑지 않는다(r2-d). 대목은 둘까지, 140자를 넘으면 물건과 글자 사이의 말을 뺀다 — 글자는 자르지 않는다(r2-e). 없으면 null.
 */
export function sceneWritingOfShot(row: { director_prompt?: unknown; prompt?: unknown; action_description?: unknown } | null | undefined): string | null {
  const text = [row?.director_prompt, row?.prompt, row?.action_description].find((t): t is string => typeof t === 'string' && t.trim().length > 0)
  if (!text || /[ㄱ-ㆎ가-힣]/.test(text)) return null // i18n-ok: 한국어 글인지 알아보기
  const clauses: string[] = []
  for (const m of text.matchAll(WRITING_RE)) {
    const verbAt = m.indices?.[3] ?? m.indices?.[5]
    const wordsAt = m.indices?.[4] ?? m.indices?.[6]
    const firstObjAt = m.indices?.[1]
    if (!verbAt || !wordsAt || !firstObjAt) continue
    const verb = text.slice(verbAt[0], verbAt[1]).replace(/\s+/g, ' ')
    const words = text.slice(wordsAt[0], wordsAt[1])
    if (!realCaps(words) || words.length > 82) continue
    // 물건 말이 사이에 또 있으면 글자에 가장 가까운 물건이 그 글자를 지닌다("the phone screen" · "covers the note that says …").
    const region = text.slice(firstObjAt[0], verbAt[0])
    const objects = [...region.matchAll(OBJECT_RE)]
    const last = objects[objects.length - 1]
    if (!last) continue
    const objStart = firstObjAt[0] + (last.index ?? 0)
    const objEnd = objStart + last[0].length
    const gap = text.slice(objEnd, verbAt[0])
    if (OTHER_SUBJECT.test(gap)) continue
    if (!RELATIVE_VERB.test(verb) && spokenByPerson(gap, verb)) continue
    const lead = DETERMINER_BEFORE.exec(text.slice(0, objStart))
    const leadStart = lead ? objStart - lead[1].length : objStart
    let clause = text.slice(leadStart, wordsAt[1]).replace(/\s+/g, ' ').trim()
    if (clause.length > CLAUSE_MAX) clause = `${text.slice(leadStart, objEnd).replace(/\s+/g, ' ').trim()} ${verb} ${words}`
    if (!clauses.includes(clause)) clauses.push(clause)
    if (clauses.length >= CLAUSES_MAX) break
  }
  return clauses.length ? clauses.join('; ') : null
}

// ── 다른 그림체(일본 멜로 · 애니 · 수채 · 그림체 없음 …)의 실사 ─────────────────────────────
// 장면 글자가 지워지는 것은 실사 그림체만의 일이 아니라 다른 그림체에도 같은 규칙을 쓴다(리드 2026-12-01 (c) · 오너 결정 6 "모든 그림체에 그대로").
//   "실사 그림체만"으로 되돌리려면 아래 한 줄을 false 로 바꾼다 — 다른 그림체 지시문이 11/23 오너 고정본 문장으로 글자까지 돌아간다
//   (2차의 장면 글자 줄 · 올린 그림체 "피할 것" 글자 항목 빼기도 같이 빠진다).
//   그때 시험도 같이: tests/fixtures/other-style-prompts.json 의 strip/ · grid/ 를 f07191ad 판으로, scene-writing.test.ts 의 다른 그림체 묶음과
//   결정 9 · 11 의 다른 그림체 경우, other-styles-unchanged 의 이름 꼬리 "(장면 글자 줄만 12/1 오너 요청대로)"를 오너 문장대로.
export const SCENE_WRITING_IN_OTHER_STYLES = true

interface OtherStyleText {
  /** 한 샷 가운데 칸 — 표시 글자는 이 칸에만(장면 글자는 칸마다 남는다). */
  middlePanel: string
  stripLast: string
  /** 네 샷 시트 마지막 줄 — 칸별 장면 글자 줄이 있으면 그 줄을 먼저 따르라고 한다. */
  gridLast: (hasList: boolean) => string
  /** 칸별 장면 글자 줄(결정 11). */
  gridList: (lines: ReadonlyArray<string | null | undefined> | undefined) => string[]
  /** 올린 그림체 "피할 것"(결정 9). */
  avoid: (avoid: string) => string | null
}

/** 다른 그림체 실사 지시문의 글자 문장(storyboard-strip 이 쓴다) — 고르는 곳은 여기 한 곳. */
export const OTHER_STYLE_TEXT: OtherStyleText = SCENE_WRITING_IN_OTHER_STYLES
  ? {
      middlePanel: 'This is the only panel with annotations.',
      stripLast: `- No text drawn over the picture except the middle panel's arrow labels. ${SCENE_WRITING_FROM_ROUGH}`,
      gridLast: (hasList) => `- No text drawn over the picture except row 2's arrow labels. ${sceneWritingFromSheet(hasList)}`,
      gridList: sceneWritingList,
      avoid: withoutTextAvoid,
    }
  : {
      middlePanel: 'This is the only panel with text.',
      stripLast: "- No text anywhere except the middle panel's arrow labels.",
      gridLast: () => "- No text anywhere except row 2's arrow labels.",
      gridList: () => [],
      avoid: (avoid) => avoid.trim(),
    }
