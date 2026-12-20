// 만화 원고 → 대본(2026-10-09 오너 "그대로 영상화") — 쪽 · 칸 순서대로 읽어 대사를 말풍선 글자 그대로 옮긴 대본을
//   쓰게 하는 지시문과, 답이 대본으로 읽히는지 확인하는 순수 함수. 옮긴 대본은 대본 그대로 쓰기(#script-preserve)로
//   Writer 에 간다 — 그래서 대본 해석기(parseScript)가 읽는 형식(S# 장면 머리 · "이름: 대사" · 효과음 · 자막 · 화면 문자)으로 쓰게 한다.
//   모델 호출은 여기 없다(comic-script-llm.ts). 약속: tests/producer/comic-script.test.ts
import { translate } from '@/lib/i18n/translate'
import type { AppLocale } from '@/lib/locale'
import { parseScript } from '@/lib/writer/script/parse'

export interface ComicScriptStats {
  scenes: number
  dialogue_lines: number
  action_blocks: number
  characters: number
}

export type ComicScriptCheck =
  | { ok: true; stats: ComicScriptStats }
  | { ok: false; reason: 'empty' | 'not_script' | 'no_scenes' }

/** 지문을 쓸 말 — 대사 · 글자는 언제나 원문 그대로다. */
export type ComicActionLanguage = 'ko' | 'en' | 'ja'

const ACTION_LANGUAGE_NAME: Record<ComicActionLanguage, string> = {
  ko: '한국어', // i18n-ok: 모델 지시문의 언어 이름
  en: '영어', // i18n-ok: 모델 지시문의 언어 이름
  ja: '일본어', // i18n-ok: 모델 지시문의 언어 이름
}

/** 그림이 만화 원고가 아니라고 할 때의 답 — 시작 화면에서 그대로로 시작한 그림만 이 답을 허락한다(사진 찍은 대본 · 메모는 읽은 글 그대로). */
export const NOT_COMIC_REPLY = 'NOT_A_COMIC'

/** 만화 쪽들을 대본으로 옮기라는 지시문(모델용 · 사용자에게 보이지 않는다). 첨부 순서 = 쪽 순서.
 *  notComic: 만화가 아닌 그림(글이 적힌 문서 · 대본 · 메모 사진)이면 NOT_COMIC_REPLY 로만 답하게 한다(2026-11-11 오너 결정 3 — 시작 화면).
 *  채팅으로 올린 만화는 사용자가 만화라고 고른 것이라 이 답을 두지 않는다. */
export function buildComicScriptPrompt({ pageCount, actionLanguage = 'ko', notComic = false, part }: { pageCount: number; actionLanguage?: ComicActionLanguage; notComic?: boolean; part?: ComicPagePart }): string {
  const lang = ACTION_LANGUAGE_NAME[actionLanguage] ?? ACTION_LANGUAGE_NAME.ko
  return [
    '# 작업: 만화 원고를 대본으로 옮기기', // i18n-ok: 모델 지시문
    '',
    ...(notComic
      ? [`먼저 볼 것: 첨부한 그림이 만화 · 웹툰 원고(칸 · 말풍선이 있는 그림)가 아니라 글이 적힌 문서 · 대본 · 메모를 찍은 사진이면, 다른 말 없이 ${NOT_COMIC_REPLY} 한 줄만 답한다. 만화 원고면 아래대로 옮긴다.`, ''] // i18n-ok: 모델 지시문
      : []),
    ...(part
      ? [`나눠 읽기: 이 그림들은 전체 ${part.total}쪽 중 ${part.from}~${part.to}쪽이다. 다른 쪽은 따로 옮긴다. 이 쪽들에 그려진 것만 옮기고, 앞뒤 쪽의 내용을 짐작해 쓰지 않는다. 첫 칸 앞에 장면 머리를 쓴다(앞 쪽에서 이어지는 장면이면 같은 장소 · 때로).`, ''] // i18n-ok: 모델 지시문
      : []),
    `첨부한 그림 ${pageCount}장은 한 만화 원고의 쪽들이다. 첨부 순서가 곧 쪽 순서다. 한 쪽 안에서는 칸을 읽는 순서(보통 위에서 아래로, 같은 줄이면 왼쪽에서 오른쪽, 세로 웹툰이면 위에서 아래)대로 읽는다.`, // i18n-ok: 모델 지시문
    '이 만화를 영상으로 그대로 옮길 대본을 쓴다. 각색하지 않는다.', // i18n-ok: 모델 지시문
    '',
    '규칙', // i18n-ok: 모델 지시문
    '1. 말풍선 · 내레이션 상자 · 효과음 · 그림 속 글자는 한 글자도 바꾸지 않고 그대로 옮긴다(띄어쓰기 · 문장부호 · 말줄임표 포함). 읽을 수 없는 글자는 [판독 불가]로 쓴다.', // i18n-ok: 모델 지시문
    '2. 칸을 빠뜨리거나 합치지 않는다. 칸마다 그 칸에 그려진 것(누가 · 어디서 · 무엇을 하는지, 표정, 화면 크기)을 지문 한 단락으로 먼저 쓰고, 이어서 그 칸의 대사와 글자를 쓴다. 칸과 칸 사이는 빈 줄 하나.', // i18n-ok: 모델 지시문
    '3. 장소나 때가 바뀌면 새 장면 머리를 쓴다: `S#번호. 장소 - 때` (첫 칸 앞에도 하나).', // i18n-ok: 모델 지시문(대본 해석기가 읽는 표기)
    '4. 대사는 `이름: 대사` 한 줄. 이름을 알 수 없으면 생김새로 짧게 부르고(예: 남자, 소녀) 끝까지 같은 이름을 쓴다. 대사에서 이름이 나오면 그 이름을 쓴다. 속마음 · 혼잣말은 `이름 (V.O.): 대사`.', // i18n-ok: 모델 지시문
    '5. 효과음은 `효과음: 글자`, 내레이션 상자는 `해설: 글자`, 그림 속 화면 글자(간판 · 휴대폰 알림 · 화면 안내 등)는 `화면 문자: 글자`.', // i18n-ok: 모델 지시문
    '6. 만화 제목이 그림에 있으면 맨 위에 `제목: 제목` 한 줄. 쪽 번호 · 작가 이름 · 저작권 표시는 옮기지 않는다.', // i18n-ok: 모델 지시문
    `7. 그림에 없는 사건 · 대사 · 설명을 지어내지 않는다. 지문은 보이는 것만 짧게, ${lang}로 쓴다.`, // i18n-ok: 모델 지시문
    '8. 답은 ```script 코드블록 하나에 대본만 쓴다. 다른 말은 쓰지 않는다.', // i18n-ok: 모델 지시문
  ].join('\n')
}

const RETRY_WHY: Record<Exclude<ComicScriptCheck, { ok: true }>['reason'], string> = {
  no_scenes: '장면 머리(S#번호. 장소 - 때)가 없었다', // i18n-ok: 모델 지시문
  empty: '답이 비어 있었다', // i18n-ok: 모델 지시문
  not_script: '대본 형식으로 읽히지 않았다', // i18n-ok: 모델 지시문
}

/** 다시 시도할 때 덧붙이는 말 — 앞 답이 대본으로 읽히지 않았다. */
export function comicScriptRetryNote(reason: Exclude<ComicScriptCheck, { ok: true }>['reason']): string {
  return `\n\n앞의 답은 ${RETRY_WHY[reason] ?? RETRY_WHY.not_script}. 위 규칙 3 · 4 · 8을 지켜 \`\`\`script 코드블록 하나로 다시 쓴다.` // i18n-ok: 모델 지시문
}

/** 답에서 대본을 꺼낸다 — ```script 블록이 있으면 그 안, 없으면 답 전체.
 *  끊겨서 닫는 표시가 없는 답도 여는 표시 줄은 지운다(2026-12-19 QA — 대본 맨 위에 ```script 가 남았다). */
export function extractComicScript(text: string): string {
  const fenced = /```(?:script|text|txt|plaintext)?[^\S\n]*\n([\s\S]*?)\n```/.exec(text ?? '')
  if (fenced) return fenced[1].trim()
  return (text ?? '').replace(/^\s*```(?:script|text|txt|plaintext)?[^\S\n]*\n/, '').replace(/\n```\s*$/, '').trim()
}

/** 한 번에 읽는 쪽 수(2026-12-19 오너 "나눠 읽기") — 8쪽을 한 번에 읽혔더니 답이 글자 한도(출력 16,000)에 걸려 앞 2쪽 반만 남았다.
 *  3쪽이면 한 번의 답이 한도 안에 든다. 이보다 적은 원고는 지금처럼 한 번에 읽는다. */
export const COMIC_PAGES_PER_READ = 3

/** 나눠 읽을 때 이 묶음이 몇 쪽째인지(1부터). */
export interface ComicPagePart {
  from: number
  to: number
  total: number
}

/** 쪽들을 읽을 묶음으로 나눈다 — 쪽 순서 그대로. 묶음이 하나면 part 를 두지 않는다(지시문이 지금과 같다). */
export function chunkComicPages(pages: string[][]): Array<{ urls: string[]; pageCount: number; part?: ComicPagePart }> {
  if (pages.length <= COMIC_PAGES_PER_READ) return [{ urls: pages.flat(), pageCount: pages.length }]
  const chunks: Array<{ urls: string[]; pageCount: number; part?: ComicPagePart }> = []
  for (let start = 0; start < pages.length; start += COMIC_PAGES_PER_READ) {
    const slice = pages.slice(start, start + COMIC_PAGES_PER_READ)
    chunks.push({ urls: slice.flat(), pageCount: slice.length, part: { from: start + 1, to: start + slice.length, total: pages.length } })
  }
  return chunks
}

const SCENE_HEADING = /^S#\s*\d+\s*\./
const TITLE_LINE = /^제목\s*:/ // i18n-ok: 대본 해석기가 읽는 표기

/** 나눠 읽은 대본을 쪽 순서대로 잇는다 — 장면 번호는 처음부터 다시 매기고, 제목 줄은 첫 묶음 것만 둔다. */
export function joinComicScripts(parts: string[]): string {
  let scene = 0
  let titled = false
  const out: string[] = []
  for (const part of parts) {
    const lines: string[] = []
    for (const line of part.split('\n')) {
      if (TITLE_LINE.test(line.trim())) {
        if (titled) continue
        titled = true
      }
      if (SCENE_HEADING.test(line.trim())) {
        scene += 1
        lines.push(line.trim().replace(SCENE_HEADING, `S#${scene}.`))
        continue
      }
      lines.push(line)
    }
    out.push(lines.join('\n').trim())
  }
  return out.filter(Boolean).join('\n\n')
}

/** 읽다 끊긴 원고의 안내 — 전체 쪽 수와 읽은 쪽 수를 말하고, 잘린 대본은 쓰지 않았다고 알린다. */
export function comicCutNotice({ pagesRead, pageCount }: { pagesRead: number; pageCount: number }, locale: AppLocale): string {
  return pagesRead > 0
    ? translate(locale, 'Read only {read} of the {total} comic pages before it stopped. I did not use the cut script. Please try again in a moment.', { read: String(pagesRead), total: String(pageCount) })
    : translate(locale, 'Reading stopped partway through the {total} comic pages, so I did not use the cut script. Please try again in a moment.', { total: String(pageCount) })
}

/** 그림 모델이 만화 원고가 아니라고 답했는가(NOT_COMIC_REPLY 한 줄 — 앞뒤 빈칸 · 코드블록 · 마침표는 봐준다). */
export function isNotComicReply(text: string): boolean {
  return new RegExp(`^\\s*(?:\`\`\`[a-z]*\\s*)?${NOT_COMIC_REPLY}\\.?\\s*(?:\`\`\`)?\\s*$`).test(text ?? '')
}

/** 대본 해석기가 장면을 읽어 내는지 — 대본 그대로 쓰기가 같은 해석기를 쓴다. */
export function checkComicScript(script: string): ComicScriptCheck {
  if (!script.trim()) return { ok: false, reason: 'empty' }
  // 옮긴 대본은 대본이라고 정한 글이다 — 판별 기준(장면 머리 · 대사 수)에 못 미치는 짧은 만화도 대본 그대로 쓰기와 같은 방식으로 읽는다.
  const doc = parseScript(script, { assumeScript: true })
  if (!doc) return { ok: false, reason: 'not_script' }
  if (doc.scenes.length === 0) return { ok: false, reason: 'no_scenes' }
  return {
    ok: true,
    stats: {
      scenes: doc.scenes.length,
      dialogue_lines: doc.stats.dialogue_lines,
      action_blocks: doc.stats.action_blocks,
      characters: doc.characters.length,
    },
  }
}

// 이름 맞추기(2026-12-20 좀비 웹툰 QA) — 3쪽씩 따로 읽으면 같은 인물이 묶음마다 다른 이름(남자 / 토드)으로 적힌다.
//   대사 줄의 말하는 사람 이름만 바꾼다. 지문 · 대사 글은 그대로. 바꿀 이름은 대본에서 실제로 말한 이름이어야 한다.
//   약속: tests/producer/comic-name-unify.test.ts
const COMIC_SPEAKER_LINE = /^([^:\n()]+?)(\s*\([^)\n]*\))?:(.*)$/
const COMIC_RESERVED_LABELS = new Set(['효과음', '자막', '화면 문자', '제목', '해설']) // i18n-ok: 모델 지시문 · 대본 표기

function comicSpeakerOf(line: string): { name: string; tail: string } | null {
  if (/^S#\d+/.test(line.trim())) return null
  const m = COMIC_SPEAKER_LINE.exec(line)
  if (!m) return null
  const name = m[1].trim()
  if (!name || COMIC_RESERVED_LABELS.has(name)) return null
  return { name, tail: (m[2] ?? '') + ':' + m[3] }
}

/** 대본에서 대사를 말한 이름들(등장 순서). */ // i18n-ok: 모델 지시문 · 대본 표기
export function comicSpeakers(script: string): string[] {
  const seen: string[] = []
  for (const line of script.split('\n')) {
    const speaker = comicSpeakerOf(line)
    if (speaker && !seen.includes(speaker.name)) seen.push(speaker.name)
  }
  return seen
}

export function renameComicSpeakers(script: string, mapping: Record<string, string>): string {
  const speakers = new Set(comicSpeakers(script))
  const usable = Object.entries(mapping).filter(([from, to]) => from !== to && speakers.has(from) && speakers.has(to))
  if (!usable.length) return script
  const rename = new Map(usable)
  return script
    .split('\n')
    .map((line) => {
      const speaker = comicSpeakerOf(line)
      const to = speaker && rename.get(speaker.name)
      return to ? to + speaker.tail : line
    })
    .join('\n')
}

export function buildComicSpeakerUnifyPrompt(script: string, speakers: string[]): string {
  return [
    '아래는 만화 원고를 몇 쪽씩 나눠 옮긴 대본이다. 나눠 읽었기 때문에 같은 인물이 묶음마다 다른 이름(예: "남자"와 "토드")으로 적혔을 수 있다.', // i18n-ok: 모델 지시문 · 대본 표기
    '대본의 흐름 · 지문 · 대사를 보고, 같은 인물이 분명한 이름끼리만 묶어라. 확실하지 않으면 묶지 않는다.', // i18n-ok: 모델 지시문 · 대본 표기
    '묶을 때는 진짜 이름(고유 이름)이 있으면 그 이름으로, 없으면 더 자주 나온 이름으로 맞춘다.', // i18n-ok: 모델 지시문 · 대본 표기
    `말하는 사람 이름 목록: ${speakers.join(', ')}`, // i18n-ok: 모델 지시문 · 대본 표기
    '답은 JSON 하나만: {"rename": {"바꿀 이름": "맞출 이름"}} — 두 이름 모두 위 목록에 있어야 한다. 바꿀 것이 없으면 {"rename": {}}.', // i18n-ok: 모델 지시문 · 대본 표기
    '',
    script,
  ].join('\n')
}

// 읽지 못한 그림 속 글자(2026-12-20 오너 "오케이"): "화면 문자:" 줄에 [판독 불가]가 있으면 그 줄을 뺀다 — 그림에 "[판독 불가]"가
//   그려지거나 뜻 없는 글자가 남지 않게. 대사 · 지문 · 해설은 건드리지 않는다. 약속: tests/producer/comic-unreadable-text.test.ts
export function dropUnreadableScreenText(script: string): string {
  return script
    .split('\n')
    .filter((line) => !(/^\s*화면 ?문자\s*[:：]/.test(line) && line.includes('[판독 불가]'))) // i18n-ok: 대본 표기
    .join('\n')
}
