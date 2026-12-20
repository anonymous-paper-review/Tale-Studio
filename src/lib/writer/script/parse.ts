// 대본 판별·요소 추출(#script-preserve 2026-09-17) — 사용자가 붙여 넣은 글이 촬영용 대본·무대 희곡·라디오 드라마인지
//   알아보고, 씬·인물·대사·지문·카메라·트랜지션·화면 문자·소리를 종류별로 나눈다. LLM 없음. 대사 본문은 원문 그대로(양끝 공백만).
//   실측 근거: LCFA 촬영용 10편(INT./EXT. 헤딩·대문자 큐·괄호 지시), 위키문헌 희곡 7편(막·장 + 등장인물/때/무대광경 앞머리,
//   "이름: 대사"), 라디오 1편((MUSIC…)/(SOUND…) 큐). research/seeds/scripts/ 참조.
//   약속: tests/writer/script-parse.test.ts

import { isWordLikeId } from '@/lib/cast-slug';

export type ScriptKind = 'screenplay' | 'stage_play' | 'radio' | 'none';

export interface ScriptDetection {
  kind: ScriptKind;
  confidence: number; // 0~1
  signals: Record<string, number>;
}

export type ScriptElement =
  | { type: 'action'; text: string }
  | { type: 'dialogue'; character: string; character_id: string; text: string; parenthetical?: string; extension?: string }
  | { type: 'transition'; text: string }
  | { type: 'camera'; text: string }
  | { type: 'sound'; text: string }
  | { type: 'on_screen'; text: string }
  /** 해설(2026-12-20) — 만화의 내레이션 상자. "해설: 글자" 줄. 인물 대사가 아니라 화면 밖 해설 목소리 · 자막이다. */
  | { type: 'narration'; text: string };

export interface ScriptScene {
  scene_id: string;
  index: number;
  heading: string;
  int_ext?: 'INT' | 'EXT' | 'INT/EXT';
  location: string;
  time_of_day?: string;
  elements: ScriptElement[];
  /** 말한 인물 + 지문에 이름이 나온 인물(character_id, 첫 등장 순) */
  characters: string[];
}

export interface ScriptCharacter {
  id: string;
  name: string; // 정본 이름(설명 목록에 있으면 그 이름, 없으면 큐 이름)
  aliases: string[]; // 큐에 쓰인 다른 표기(예: MAYA ← MAYA RIVAS, 양수 ← 강양수)
  description?: string; // 인물 설정(character breakdown) 본문
  /** 큐 줄의 괄호 메모 중 확장(V.O./O.S./CONT'D)이 아닌 것 — "제프 (보안요원)". 대사 지시가 아니라 인물 메모다(2026-09-21). */
  notes?: string[];
  line_count: number;
}

export interface ScriptDocument {
  kind: Exclude<ScriptKind, 'none'>;
  title?: string;
  author?: string;
  front_matter: {
    raw: string; // 첫 씬 앞의 원문 전부
    logline?: string;
    on_screen: string[]; // 첫 씬 앞의 SUPER/ON SCREEN 문자
    notes: string[]; // 초안 표기·경고 등 남은 줄
    default_location?: string; // 무대 희곡 앞머리의 무대·장소
    default_time?: string; // 무대 희곡 앞머리의 때·시절
  };
  characters: ScriptCharacter[];
  scenes: ScriptScene[];
  stats: { scenes: number; dialogue_lines: number; action_blocks: number; camera: number; transitions: number; sound: number; on_screen: number };
}

// ── 줄 판별 정규식 ────────────────────────────────────────────────────────────
const HEADING_RE = /^\s*(?:\d+[.)]?\s*)?(INT\.?\s*\/\s*EXT\.?|I\/E\.?|INT\.?|EXT\.?)\s*[.:\-–—]?\s+(.+?)\s*$/i;
const KO_SCENE_RE = /^\s*(?:S#|씬|장면|Scene)\s*(\d+)\s*[.:\-–—)]?\s*(.*)$/i;
const ACT_RE = /^\s*(?:제\s*)?(\d+)\s*(막|장|경)\s*[.:]?\s*(.*)$|^\s*(프롤로그|에필로그|서막|종막)\s*$|^\s*(ACT|SCENE)\s+([IVX]+|\d+)\s*[.:]?\s*(.*)$/i;
const TRANSITION_RE = /^\s*(CUT TO|SMASH CUT(?: TO)?|MATCH CUT(?: TO)?|HARD CUT(?: TO)?|JUMP CUT(?: TO)?|DISSOLVE(?: TO)?|FADE (?:IN|OUT|TO BLACK|TO WHITE|TO \w+)|CUT TO BLACK|BACK TO SCENE|BACK TO|INTERCUT(?: WITH)?|END OF PLAY|THE END|END|BLACK SCREEN|OVER BLACK|BLACKOUT|CURTAIN|끝|막|암전|검은 화면|흰 화면|페이드 ?(?:인|아웃)|컷 ?투|디졸브)\s*[:.]?\s*$/i;
// 샷 크기 · 앵글 말(2026-11-10 B1: 영어 점검에서 "LONG SHOT." · "MEDIUM SHOT." 줄이 인물이 됐다). 맨 낱말 MEDIUM · LONG 은 넣지 않는다.
//   "MEDIUM: …"(영매) 같은 인물 이름일 수 있다. SHOT · CLOSE-UP · ANGLE 이 붙을 때만 샷 말로 본다.
const SHOT_SIZE_WORDS = String.raw`(?:EXTREME |VERY )?(?:LONG|WIDE) SHOT|FULL SHOT|MEDIUM (?:LONG |WIDE |FULL |CLOSE )?SHOT|MID[- ]SHOT|MEDIUM CLOSE[- ]?UP|CLOSEUP|CLOSE SHOT|COWBOY SHOT|(?:TWO|THREE|2|3)[- ]SHOT|GROUP SHOT|ESTABLISHING(?: SHOT)?|MASTER SHOT|REVERSE SHOT|OVERHEAD(?: SHOT)?|AERIAL(?: SHOT| VIEW)?|BIRD'?S[- ]EYE(?: VIEW| SHOT)?|(?:HIGH|LOW|DUTCH|WIDE) ANGLE|OVER[- ]THE[- ]SHOULDER(?: SHOT)?|P\.O\.V|MCU|HANDHELD|STEADICAM|FREEZE FRAME|SPLIT SCREEN`;
const SHOT_SIZE_WORDS_KO = String.raw`(?:익스트림 ?)?롱 ?숏|미디엄 ?(?:롱 ?|클로즈 ?)?숏|풀 ?숏|바스트 ?숏|웨이스트 ?숏|니 ?숏|투 ?숏|쓰리 ?숏|설정 ?숏|오버 ?(?:더 ?)?숄더(?: ?숏)?|하이 ?앵글|로우 ?앵글|부감(?: ?숏)?|앙각(?: ?숏)?`;
const CAMERA_RE = new RegExp(String.raw`^\s*(${SHOT_SIZE_WORDS}|PUSH IN|PULL BACK|PULL OUT|CLOSE ON|CLOSE UP|CLOSE-UP|C\.U(?=\.)|C\/U|ECU|EXTREME CLOSE|WIDE (?:SHOT|ON)|ANGLE ON|REVERSE ANGLE|INSERT(?!\s*[-\u2013\u2014:]?\s*TEXT)|POV|TILT (?:UP|DOWN)|PAN (?:LEFT|RIGHT|TO|UP|DOWN|ACROSS)|TRACKING|DOLLY|ZOOM|CRANE|HOLD ON|HOLD\b|RACK FOCUS|SLOW MOTION|SLOW-MO|THE CAMERA|CAMERA|카메라|클로즈업|푸시 ?인|틸트|팬|트래킹|줌)\b`, 'i');
// "LONG SHOT. Headlights appear…" 꼴: 대문자 카메라 말 + 구분자 + 글. 카메라 말은 연출 지시, 뒤 글은 지문이다(2026-11-10 B1 · 검토 c).
//   샷 크기 말(LONG SHOT · C.U. · P.O.V. …)은 그 말 바로 뒤 구분자까지다. 뒤에 오는 인물 소개("WIDE SHOT. MAYA, 20s, …")는 지문이다.
//   대상을 받는 지시(CLOSE ON · ANGLE ON · INSERT · PUSH IN …)는 글(영어 소문자 · 한글)이 처음 나오기 바로 앞의 마지막 구분자까지다
//   ("INSERT - THE LETTER: 'Dear…'", "CLOSE ON MAYA, DRIVER AND THE BUS. They stare.").
//   구분자는 . : , en/em dash, 앞뒤에 빈칸이 있는 붙임표(- · --). CLOSE-UP 의 붙임표는 말의 일부다.
const CAMERA_SEPARATOR_RE = /\s*[.:,]|\s*[\u2013\u2014]+|\s+-{1,2}(?=\s)/g;
const TARGET_CAMERA_RE = /^(?:CLOSE ON|WIDE ON|ANGLE ON|REVERSE ANGLE|INSERT|PUSH IN|PULL BACK|PULL OUT|TILT (?:UP|DOWN)|PAN (?:LEFT|RIGHT|TO|UP|DOWN)|TRACKING|DOLLY|ZOOM|CRANE|HOLD ON|HOLD|RACK FOCUS|THE CAMERA|CAMERA)$/i;
function splitCameraLead(line: string, lead: RegExpMatchArray): { camera: string; rest: string } | null {
  const text = line.search(/[a-z가-힣]/);
  if (text <= 0) return null;
  const head = line.slice(0, text);
  const separator = new RegExp(CAMERA_SEPARATOR_RE.source, 'g');
  separator.lastIndex = (lead.index ?? 0) + lead[0].length;
  const first = separator.exec(head);
  let cut = first ? first.index + first[0].length : -1;
  // 대상을 받는 말은 첫 구분자가 마침표가 아니면 마지막 구분자까지 본다. 마침표는 연출 문장의 끝이다("TRACKING SHOT. MAYA, 20s, …", 검토 c · acb4683d).
  if (first && first[0].trim() !== '.' && TARGET_CAMERA_RE.test(lead[1].trim())) {
    for (const m of head.matchAll(CAMERA_SEPARATOR_RE)) cut = (m.index ?? 0) + m[0].length;
  }
  if (cut <= 0) return null;
  const camera = line.slice(0, cut).trim();
  const rest = line.slice(cut).trim();
  return camera && rest && CAMERA_RE.test(camera) ? { camera, rest } : null;
}
// 카메라 말 뒤에 소문자 말이 바로 이어지는 줄("TRACKING SHOT down the empty aisle. Maya sits by the window.")은 ". " 다음에 대문자로
//   시작하는 문장에서 나눈다: 앞은 연출, 뒤는 지문(리드 2026-11-10 R2). 약어의 점(C.U. · P.O.V. · INT. · EXT. · 한 글자 + 점)은 나누는 자리가 아니다.
const SENTENCE_BREAK_RE = /\.\s+(?=["“'‘(]?[A-Z])/g;
const ABBREVIATION_TAIL_RE = /(?:^|[\s("'“‘])(?:[A-Za-z](?:\.[A-Za-z])*|INT|EXT|I\/E)$/i;
function splitCameraSentence(line: string): { camera: string; rest: string } | null {
  for (const m of line.matchAll(SENTENCE_BREAK_RE)) {
    const at = m.index ?? 0;
    if (ABBREVIATION_TAIL_RE.test(line.slice(0, at))) continue;
    const camera = line.slice(0, at + 1).trim();
    const rest = line.slice(at + m[0].length).trim();
    if (camera && rest && LEAD_TEXT_RE.test(rest)) return { camera, rest };
  }
  return null;
}
// 굵은 이름이 카메라 지시인가(검토 c 재검토 · 7550d031): 카메라 지시로 끝나거나("**LONG SHOT.**"), 대상을 받는 카메라 지시로 시작한다
//   ("**CLOSE ON MAYA.**" · "**ZOOM IN ON MAYA.**" · "**CRANE SHOT.**"). 맨 낱말(**CRANE:**)과 그 낱말로 시작하는 이름(**DOLLY PARTON:**)은 인물이다.
const CAMERA_MOVE_NEXT_RE = /^(?:IN|OUT|ON|TO|UP|DOWN|LEFT|RIGHT|BACK|WITH|ACROSS|ALONG|PAST|AWAY|OVER|AROUND|THROUGH|SHOT)$/;
function boldCameraName(raw: string): boolean {
  const name = raw.replace(/[:：.]\s*$/, '').trim();
  if (cameraCueName(name)) return true;
  const m = name.match(CAMERA_RE);
  if (!m || hasLower(m[1])) return false;
  const words = name.split(/\s+/);
  if (words.length < 2) return false;
  return /\s/.test(m[1].trim()) || /^(?:INSERT|TRACKING|POV)$/i.test(m[1].trim()) || CAMERA_MOVE_NEXT_RE.test(words[1]);
}
const LEAD_TEXT_RE = /[a-z가-힣]/;
// 문장 끝맺음(마침표 · 물음표 · 느낌표 · 말줄임 · 닫는 따옴표 · 괄호).
const SENTENCE_END_RE = /[.!?…。"”'’)\]]\s*$/;
/** 카메라 줄 판별용: 줄 앞의 굵은 표시를 뗀다("**LONG SHOT.** …" → "LONG SHOT. …", 검토 c 보통 3). */
function unboldLead(s: string): string {
  return s.replace(/^\*\*([^*]{1,40})\*\*(?=\s|$)/, '$1');
}
// 카메라 지시가 "이름: 대사" 꼴로 들어온 줄(2026-10-06 운영 제보 — 번역 대본의 "메모장으로 푸시 인: …").
//   이름 자리가 카메라 움직임으로 끝나면 대사가 아니라 카메라 지시다. 팬 · 줌 · 틸트처럼 이름일 수도 있는 한 낱말은
//   "왼쪽으로 팬"처럼 방향 말(~로 · ~으로 · ~에 · ~쪽) 뒤에 올 때만 본다("피터 팬: …"은 대사).
//   샷 크기 · 앵글 말("롱 숏: …" · "**LONG SHOT:** …")도 같다(2026-11-10 B1).
const CAMERA_TAIL_RE = new RegExp(String.raw`(?:^|\s)(?:푸시 ?인|풀 ?백|풀 ?아웃|줌 ?인|줌 ?아웃|(?:익스트림 ?)?클로즈 ?업|틸트 ?업|틸트 ?다운|트래킹(?: ?숏)?|인서트(?: ?숏)?|달리 ?인|달리 ?아웃|크레인 ?업|크레인 ?다운|와이드 ?숏|${SHOT_SIZE_WORDS_KO}|POV|PUSH IN|PULL BACK|PULL OUT|CLOSE ON|CLOSE UP|CLOSE-UP|ZOOM IN|ZOOM OUT|TILT UP|TILT DOWN|TRACKING|DOLLY IN|DOLLY OUT|INSERT|${SHOT_SIZE_WORDS})$`, 'i');
const CAMERA_WORD_AFTER_DIRECTION_RE = /\S(?:으로|로|에|쪽)\s+(?:팬|패닝|줌|틸트)$/;
// 한국어 표시(자막·화면 문자·효과음…)는 쌍점이 붙을 때만 받는다 — \b 는 한글을 낱말 글자로 치지 않아 한글 표시 뒤에서 늘 실패했다(2026-10-09).
const KO_LABEL_END = '(?:\\b|(?<=[가-힣])(?=\\s*[:：]))';
const ON_SCREEN_RE = new RegExp(`^\\s*(SUPER|ON SCREEN|TITLE CARD|CHYRON|TEXT ON SCREEN|INSERT\\s*[-–—:]?\\s*TEXT|자막|화면 ?문자|타이틀 ?카드|화면)${KO_LABEL_END}\\s*[:：\\-–—]?\\s*(.*)$`, 'i');
const SOUND_LABEL_RE = new RegExp(`^\\s*(SFX|SOUND(?: EFFECT)?|MUSIC|효과음|음악|소리)${KO_LABEL_END}\\s*[:：\\-–—.]?\\s*(.*)$`, 'i');
// 해설 줄(2026-12-20 오너 "오케이"): 만화 옮기기가 내레이션 상자를 "해설: 글자"로 쓴다 — 인물 "해설"로 읽지 않는다.
const NARRATION_RE = /^\s*해설\s*[:：]\s*(.+)$/;
const RADIO_CUE_RE = /^\s*\(\s*(MUSIC|SOUND|SFX|음악|효과음)(?:\b|(?<=[가-힣])(?=[\s:：)]))[^)]*\)\s*$/i;
const SOUND_WORD_RE = /\b(DING|BANG|SLAM|CRASH|THUD|BUZZ|RING|KNOCK|BEEP|CLICK|SCREECH|SIREN|HONK|GUNSHOT|THUNDER|SPLASH|SCREAM|CLANG|BOOM|CLATTER|BZ+Z+)\b/g;
const PARENTHETICAL_RE = /^\s*\((.*)\)\s*$/;
const STRUCTURAL_CAPS_RE = /^(INT|EXT|I\/E|CUT TO|FADE|MONTAGE|SERIES OF SHOTS|INTERCUT|FLASHBACK|TIME JUMP|BLACK SCREEN|TITLE CARD|SUPER|ON SCREEN|THE END|END|CONTINUED|MORE|BACK TO|LATER|SAME|CONTINUOUS|END OF PLAY|CURTAIN|SCENE|ACT|CONTENT WARNING|DRAFT|CAST|CHARACTERS|PERSONS|PLACE|TIME|SETTING|NOTE|NOTES|CHARACTER BREAKDOWN)\b/;
const EXTENSION_RE = /\(\s*(V\.?O\.?|O\.?S\.?|O\.?C\.?|CONT'?D|CONT’D|PRE-LAP|ON PHONE|INTO PHONE|FILTERED|ON TV|ON RADIO|OFF|narrates?|reads?|sings?)\s*\)/i;
const CAPS_CUE_RE = /^\s*([A-Z0-9][A-Z0-9 .'’\-#&]{0,40}?)\s*((?:\([^)]{1,30}\)\s*)*)\s*:?\s*$/;
const COLON_CUE_RE = /^\s*(?:\*\*)?([가-힣A-Za-z0-9·]{1,10}(?:[ ,·][가-힣A-Za-z0-9·]{1,10}){0,2})(?:\*\*)?\s*((?:\([^)]{1,40}\)\s*)*)\s*[:：]\s*(.*)$/;
const BOLD_CUE_RE = /^\s*\*\*([^*]{1,20})\*\*\s*(.*)$/;

const FRONT_LABELS: Array<{ re: RegExp; kind: 'characters' | 'time' | 'location' | 'logline' }> = [
  { re: /^\s*#*\s*(?:\*\*)?(?:[^:：*]{0,40}?\s)?(등장인물|나오는 사람들|인물 소개|인물 설정|인물|character breakdowns?(?:\s+for\s+.{0,40})?|character sheet|characters?|cast of characters|cast|persons|dramatis personae)(?:\([^)]*\))?(?:\*\*)?\s*(?:[:：]\s*(.*)|\s*(.{0,30}))$/i, kind: 'characters' },
  { re: /^\s*#*\s*(?:\*\*)?(때|시절|시간|시대|time)(?:\([^)]*\))?(?:\*\*)?\s*[:：]?\s*(.*)$/i, kind: 'time' },
  { re: /^\s*#*\s*(?:\*\*)?(무대광경|무대 광경|장경|처소|장소|무대|배경|setting|place and time|place|scene)(?:\([^)]*\))?(?:\*\*)?\s*[.:：]?\s*(.*)$/i, kind: 'location' },
  { re: /^\s*#*\s*(?:\*\*)?(로그라인|logline)(?:\*\*)?\s*[:：]?\s*(.*)$/i, kind: 'logline' },
];
const META_LABEL_RE = /^(핵심 성격|성격|감정 아크|이야기 속 기능|외형|역할|나이|관계|동기|좋아하는 말|말투|비고|자막|화면|장르|형식|분량|출처|초안|작가|원제|제목|core traits|traits|emotional arc|function in story|appearance|role|age|motivation|arc|note|notes|logline|genre|format)$/i;
const BYLINE_RE = /^\s*(?:written\s+by|screenplay\s+by|story\s+by|by|지은이|작가|글)\s*[:：]?\s*(.*)$/i;

function cameraCueName(name: string): boolean {
  const n = name.trim();
  return CAMERA_TAIL_RE.test(n) || CAMERA_WORD_AFTER_DIRECTION_RE.test(n);
}
/** "메모장으로 푸시 인: …" / "**얼굴 클로즈업:** …" — 대사 꼴이지만 이름 자리가 카메라 지시인 줄. */
function cameraCueLine(s: string): boolean {
  const m = s.match(COLON_CUE_RE);
  if (m && cameraCueName(m[1])) return true;
  const b = s.match(BOLD_CUE_RE);
  return !!b && boldCameraName(b[1]); // "**LONG SHOT.** …" 의 끝 마침표도 뗀다(검토 c 보통 3)
}

function isBlank(s: string): boolean {
  return !s.trim();
}

/** 앞 단락(지문·대사)에 이어 붙이지 않는 표시 줄 — 표시 낱말 바로 뒤에 쌍점이 오는 줄("효과음: 쾅" · "화면 문자: 영업 중" · "SFX: thud").
 *  쌍점 없는 줄("화면이 꺼진다" · "SUPER!")은 문장의 줄바꿈일 수 있어 그대로 잇는다. 괄호 소리 줄은 큐 아래 지시일 수 있어 여기서 끊지 않는다.
 *  2026-10-09 만화 옮겨 적기 실측: 칸 안에서 지문 바로 아랫줄에 붙은 표시 줄이 지문에 묻혔다. */
function isLabelBreak(t: string): boolean {
  const on = t.match(ON_SCREEN_RE);
  const sl = on ? null : t.match(SOUND_LABEL_RE);
  if (NARRATION_RE.test(t)) return true;
  const label = on?.[1] ?? (sl && !hasLower(sl[1]) ? sl[1] : null);
  return !!label && /^\s*[:：]/.test(t.trimStart().slice(label.length));
}
function hasLower(s: string): boolean {
  return /[a-z]/.test(s);
}
function stripMd(s: string): string {
  let t = s.replace(/^\s*(?:>\s?)+/, '').replace(/^\s*#{1,6}\s*/, '').replace(/^\s*[-*]\s+/, '').trim();
  const bold = t.match(/^\*\*(.+)\*\*$/);
  if (bold) t = bold[1].trim(); // 줄 전체가 굵게면 표기만 벗긴다("**INT. 보안실 – 낮**")
  return t;
}

/** 촬영 헤딩(INT. · EXT.)의 장소 · 시간 — 대시(— · – · -) 앞이 장소, 뒤가 시간. 장소 안의 "/"는 장소의 일부다. */
function screenplayHeading(m: RegExpMatchArray): { int_ext: ScriptScene['int_ext']; location: string; time_of_day?: string } {
  const tag = m[1].toUpperCase().replace(/\s|\./g, '');
  const int_ext: ScriptScene['int_ext'] = tag.includes('/') || tag === 'I/E' ? 'INT/EXT' : tag.startsWith('INT') ? 'INT' : 'EXT';
  const parts = m[2].split(/\s+(?:-{1,2}|[\u2013\u2014])\s+/); // 붙임표 두 개("-- NIGHT")도 시간 앞 줄표다(검토 c 낮음 5)
  const location = parts[0].trim();
  const time_of_day = parts.length > 1 ? parts.slice(1).join(' - ').trim() : undefined;
  return { int_ext, location, time_of_day };
}

/** 촬영용 씬 헤딩 → 장소·시간. "INT. SECURITY ROOM – DAY" / "EXT. BEACH - DUSK" / "S#3. 편의점 (실내/밤)" / "SCENE 1. INT. 부엌 — 밤" */
function parseHeading(line: string): { int_ext?: ScriptScene['int_ext']; location: string; time_of_day?: string } | null {
  const m = line.match(HEADING_RE);
  if (m) return screenplayHeading(m);
  const k = line.match(KO_SCENE_RE);
  if (k) {
    const rest = k[2].trim();
    // 번호 뒤에 촬영 헤딩이 오면("SCENE 1. INT. 부엌 / 일요일 아침 — 현재") INT. · EXT.를 떼고 촬영 헤딩 규칙으로 나눈다(2026-10-27 오너).
    //   시간을 대시 대신 괄호로 쓴 꼴("S#1. EXT. 해변 (낮)")은 괄호 안을 시간으로 읽는다(예전 읽기와 같게, 검토).
    const inner = rest.match(HEADING_RE);
    if (inner) {
      const head = screenplayHeading(inner);
      const timeInParen = head.time_of_day === undefined ? head.location.match(/^(.*?)\s*[(（](.*?)[)）]\s*$/) : null;
      return timeInParen ? { ...head, location: timeInParen[1].trim() || head.location, time_of_day: timeInParen[2].trim() } : head;
    }
    const paren = rest.match(/^(.*?)\s*[(（](.*?)[)）]\s*$/);
    if (paren) return { location: paren[1].trim() || rest, time_of_day: paren[2].trim() };
    const parts = rest.split(/\s+(?:-{1,2}|[\u2013\u2014/])\s+/);
    return { location: parts[0].trim(), time_of_day: parts.length > 1 ? parts.slice(1).join(' ').trim() : undefined };
  }
  return null;
}

function isActHeading(line: string): string | null {
  const s = stripMd(line);
  if (!ACT_RE.test(s)) return null;
  if (s.length > 40) return null;
  return s;
}

interface CueMatch {
  name: string;
  extension?: string;
  parenthetical?: string;
  /** 큐 줄의 괄호 중 확장이 아닌 것(역할·별칭 메모) — 인물에 남기고 대사에는 붙이지 않는다(2026-09-21 오너 결정). */
  cueNotes?: string[];
  inlineText: string | null; // "이름: 대사" 꼴이면 같은 줄의 대사, 아니면 null
}

/** 촬영용 대문자 큐(다음 줄이 대사). "ELENA RIVAS (CONT'D)" / "JEFF (O.S.)" / "MAYA" */
function matchCapsCue(line: string, next: string | undefined, known?: (name: string) => boolean): CueMatch | null {
  if (!next || isBlank(next)) return null;
  if (hasLower(line)) return null;
  line = line.replace(/\.\s*$/, ''); // "NORA." 꼴
  if (/[:：]\s*\S/.test(line)) return null; // "NAME: text" 는 colon 큐
  const m = line.match(CAPS_CUE_RE);
  if (!m) return null;
  const name = m[1].trim();
  if (!/[A-Z]/.test(name) || name.length > 40) return null;
  if (STRUCTURAL_CAPS_RE.test(name)) return null;
  if (name.split(/\s+/).length > 5) return null;
  if (TRANSITION_RE.test(line) || CAMERA_RE.test(line) || ON_SCREEN_RE.test(line) || SOUND_LABEL_RE.test(line)) return null;
  if (parseHeading(line) || isActHeading(line)) return null;
  // 다음 줄이 또 큐/헤딩/트랜지션이면 큐가 아니다(제목 줄 등)
  if (parseHeading(next) || TRANSITION_RE.test(next) || (!hasLower(next) && CAPS_CUE_RE.test(next) && !PARENTHETICAL_RE.test(next))) return null;
  const exts = [...(m[2] ?? '').matchAll(/\(([^)]{1,30})\)/g)].map((x) => x[1].trim());
  const extension = exts.find((e) => EXTENSION_RE.test(`(${e})`));
  const cueNotes = exts.filter((e) => e !== extension);
  return { name, extension: extension?.replace(/\s+/g, '').replace(/^VO$/i, 'V.O.').replace(/^OS$/i, 'O.S.'), cueNotes: cueNotes.length ? cueNotes : undefined, inlineText: null };
}

/** "이름: 대사" / "이름 (지문): 대사" / "**이름:** 대사" / "**이름** (지문) 대사" */
function matchColonCue(line: string): CueMatch | null {
  const b = line.match(BOLD_CUE_RE);
  if (b) {
    const name = b[1].replace(/[:：]\s*$/, '').trim();
    const rest = b[2].replace(/^[:：]\s*/, '');
    if (FRONT_LABELS.some((f) => f.re.test(name)) || META_LABEL_RE.test(name) || boldCameraName(name)) return null;
    const { parenthetical, text } = splitLeadingParenthetical(rest);
    return { name, parenthetical, inlineText: text };
  }
  const m = line.match(COLON_CUE_RE);
  if (!m) return null;
  const name = m[1].trim();
  if (FRONT_LABELS.some((f) => f.re.test(name)) || META_LABEL_RE.test(name) || cameraCueName(name)) return null;
  if (/^(https?|ftp)$/i.test(name)) return null;
  if (parseHeading(line) || ON_SCREEN_RE.test(line) || SOUND_LABEL_RE.test(line)) return null;
  const exts = [...(m[2] ?? '').matchAll(/\(([^)]{1,40})\)/g)].map((x) => x[1].trim());
  const extension = exts.find((e) => EXTENSION_RE.test(`(${e})`));
  const cueNotes = exts.filter((e) => e !== extension);
  const { parenthetical, text } = splitLeadingParenthetical(m[3]);
  return { name, extension, parenthetical, cueNotes: cueNotes.length ? cueNotes : undefined, inlineText: text };
}

/** 한국어 이름만 있는 큐 줄("리로이" / "엘레나 리바스") — 다음 줄이 대사·괄호 지시이고 이름을 이미 알 때만. */
function matchKoreanNameCue(line: string, next: string | undefined, known: (name: string) => boolean): CueMatch | null {
  if (!next || isBlank(next)) return null;
  const m = line.match(/^\s*([가-힣]{1,6}(?:\s[가-힣]{1,6})?)\s*((?:\([^)]{1,30}\)\s*)*)$/);
  if (!m) return null;
  const name = m[1].trim();
  if (FRONT_LABELS.some((f) => f.re.test(name))) return null;
  if (!known(name)) return null;
  const nx = stripMd(next);
  if (parseHeading(nx) || isActHeading(nx) || TRANSITION_RE.test(nx)) return null;
  const exts = [...(m[2] ?? '').matchAll(/\(([^)]{1,30})\)/g)].map((x) => x[1].trim());
  const extension = exts.find((e) => EXTENSION_RE.test(`(${e})`));
  const cueNotes = exts.filter((e) => e !== extension);
  return { name, extension: extension?.replace(/\s+/g, '').replace(/^VO$/i, 'V.O.').replace(/^OS$/i, 'O.S.'), cueNotes: cueNotes.length ? cueNotes : undefined, inlineText: null };
}

/** 체호프 구텐베르크 꼴 "POPOVA. [Looking at the window] It isn't right…" — 대문자 이름 + 마침표 + 같은 줄 대사. */
function matchPeriodCue(line: string): CueMatch | null {
  const m = line.match(/^\s*([A-Z][A-Z.'’\-]*(?:\s+[A-Z][A-Z.'’\-]*){0,2})\.\s+(\S.*)$/);
  if (!m) return null;
  const name = m[1].trim();
  if (name.length < 2 || STRUCTURAL_CAPS_RE.test(name) || /^(INT|EXT|MR|MRS|MS|DR|ST)$/.test(name)) return null;
  const rest = m[2];
  if (!hasLower(rest)) return null;
  let text = rest.trim();
  const pars: string[] = [];
  for (;;) {
    const b = text.match(/^\[\s*_?([\s\S]*?)_?\s*\]\s*[—–-]?\s*([\s\S]*)$/) ?? text.match(/^\(\s*_?([\s\S]*?)_?\s*\)\s*[—–-]?\s*([\s\S]*)$/) ?? text.match(/^_([\s\S]*?)_\s*[—–-]?\s*([\s\S]*)$/);
    if (!b) break;
    pars.push(b[1].trim());
    text = b[2].trim();
  }
  return { name, parenthetical: pars.join(' / ') || undefined, inlineText: text };
}

function splitLeadingParenthetical(rest: string): { parenthetical?: string; text: string } {
  let text = rest.trim();
  const pars: string[] = [];
  for (;;) {
    const m = text.match(/^[(（]([^()（）]{1,120})[)）]\s*([\s\S]*)$/);
    if (!m) break;
    pars.push(m[1].trim());
    text = m[2].trim();
  }
  return { parenthetical: pars.join(' / ') || undefined, text };
}

function slugify(name: string, fallbackIndex: number): string {
  const ascii = name
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  // 영어 한 글자 · 흔한 낱말(목소리 A → a)은 번호로 쓰지 않는다 — 문장 속 관사가 인물 이름으로 바뀐다(cast-slug).
  return ascii && !isWordLikeId(ascii) ? ascii : `char_${fallbackIndex}`;
}

// ── 판별 ─────────────────────────────────────────────────────────────────────
export function detectScript(text: string): ScriptDetection {
  const lines = (text ?? '').split(/\r?\n/);
  const sig = { headings: 0, act_headings: 0, caps_cues: 0, colon_cues: 0, music_sound: 0, parentheticals: 0, front_labels: 0, transitions: 0, lines: 0 };
  // 이름만 있는 한국어 줄이 반복되면 큐로 센다(파싱과 같은 규칙).
  const bare = new Map<string, number>();
  for (let k = 0; k < lines.length; k++) {
    const t = stripMd(lines[k]);
    const bm = t.match(/^([가-힣]{1,6}(?:\s[가-힣]{1,6})?)\s*((?:\([^)]{1,30}\)\s*)*)$/);
    if (bm && lines[k + 1] !== undefined && !isBlank(lines[k + 1]) && !FRONT_LABELS.some((f) => f.re.test(bm[1])) && !META_LABEL_RE.test(bm[1])) bare.set(bm[1], (bare.get(bm[1]) ?? 0) + 1);
  }
  const bareCue = (t: string) => { const bm = t.match(/^([가-힣]{1,6}(?:\s[가-힣]{1,6})?)\s*((?:\([^)]{1,30}\)\s*)*)$/); return !!bm && (bare.get(bm[1]) ?? 0) >= (bm[1].replace(/\s/g, '').length <= 1 ? 3 : 2); };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isBlank(line)) continue;
    sig.lines++;
    const s = stripMd(line);
    if (parseHeading(s)) { sig.headings++; continue; }
    if (isActHeading(s)) { sig.act_headings++; continue; }
    if (RADIO_CUE_RE.test(s)) { sig.music_sound++; continue; }
    if (TRANSITION_RE.test(s)) { sig.transitions++; continue; }
    if (FRONT_LABELS.some((f) => f.re.test(s) && (stripMd(s).length <= 24 || /^[^:：]{0,24}[:：]/.test(s)))) { sig.front_labels++; continue; }
    if (PARENTHETICAL_RE.test(s)) { sig.parentheticals++; continue; }
    if (matchColonCue(s) || matchPeriodCue(s)) { sig.colon_cues++; continue; }
    if (matchCapsCue(s, lines[i + 1])) { sig.caps_cues++; continue; }
    if (bareCue(s) && lines[i + 1] !== undefined && !isBlank(lines[i + 1])) { sig.colon_cues++; continue; }
  }
  const cues = sig.caps_cues + sig.colon_cues;
  let kind: ScriptKind = 'none';
  let confidence = 0;
  if (sig.headings >= 2 && cues >= 3) {
    kind = 'screenplay';
    confidence = Math.min(1, 0.7 + 0.05 * Math.min(sig.headings, 4) + 0.01 * Math.min(cues, 10));
  } else if (sig.headings >= 1 && cues >= 8) {
    kind = 'screenplay';
    confidence = 0.75;
  } else if (sig.music_sound >= 2 && cues >= 3) {
    kind = 'radio';
    confidence = Math.min(1, 0.7 + 0.05 * Math.min(sig.music_sound, 4));
  } else if ((sig.act_headings >= 1 || sig.front_labels >= 2) && cues >= 3) {
    kind = 'stage_play';
    confidence = Math.min(1, 0.7 + 0.05 * Math.min(sig.act_headings, 2) + 0.05 * Math.min(sig.front_labels, 3));
  } else if (cues >= 8 && cues / Math.max(1, sig.lines) >= 0.3) {
    kind = 'stage_play';
    confidence = 0.6;
  }
  return { kind, confidence, signals: sig };
}

// ── 파싱 ─────────────────────────────────────────────────────────────────────
interface CharacterDraft {
  name: string;
  description?: string;
  aliases: Set<string>;
  notes?: Set<string>;
  line_count: number;
}

/** 인물 설정/등장인물 블록의 한 항목: "ELENA RIVAS – Protagonist…" / "* 강양수(姜良洙)" / "* 김원경(金原卿) / 고등여학교장" / "MAURYA (an old woman)…" */
function parseCharacterEntry(line: string): { name: string; description?: string } | null {
  const s = stripMd(line).replace(/\*\*/g, '').trim();
  if (!s || s.length > 200) return null;
  if (/^[(（]/.test(s)) return null;
  if (META_LABEL_RE.test(s.split(/\s*[:：/–—-]\s*/)[0].trim())) return null;
  let s2 = s.replace(/^([가-힣]{1,6}(?:\s[가-힣]{1,6})?)\s*[(（][\u4e00-\u9fff\s]+[)）]/, '$1'); // 한자 병기 괄호는 이름 주석
  s2 = s2.replace(/^([가-힣]{1,6}(?:\s[가-힣]{1,6})?)\s*[(（][A-Za-z .'’\-]+[)）]/, '$1'); // 영문 병기 괄호도 이름 주석
  const enComma = s2.match(/^([A-Z][A-Z.'’\-]*(?:\s+[A-Z][A-Z.'’\-]*){0,3}),\s+(.+)$/);
  if (enComma) return { name: enComma[1].trim(), description: enComma[2].trim() };
  const ko = s2.match(/^([가-힣]{1,6}(?:\s[가-힣]{1,6})?)\s*(?:[/:：–—-]\s*(.*))?$/);
  if (ko) return { name: ko[1].trim(), description: ko[2]?.trim() || undefined };
  const koDesc = s2.match(/^([가-힣]{2,6})\s*[(（]([^)）]+)[)）]\s*(?:[/:：–—-]?\s*(.*))?$/);
  if (koDesc) return { name: koDesc[1].trim(), description: [koDesc[2], koDesc[3]].filter(Boolean).join(' ').trim() || undefined };
  const en = s.match(/^([A-Z][A-Za-z.'’\-]*(?:\s+[A-Z][A-Za-z.'’\-]*){0,3})\s*(?:[–—-]|:)\s*(.+)$/);
  if (en && !hasLowerWordStart(en[1])) return { name: en[1].trim().toUpperCase(), description: en[2].trim() };
  const enParen = s.match(/^([A-Z][A-Z.'’\-]*(?:\s+[A-Z][A-Z.'’\-]*){0,3})\s*[(（]\s*_?([^)）]*?)_?\s*[)）]/);
  if (enParen) return { name: enParen[1].trim(), description: enParen[2].trim() || undefined };
  const bare = s.match(/^([A-Z][A-Z.'’\-]*(?:\s+[A-Z][A-Z.'’\-]*){0,3})$/);
  if (bare) return { name: bare[1].trim() };
  return null;
}
function hasLowerWordStart(s: string): boolean {
  return s.split(/\s+/).some((w) => /^[a-z]/.test(w));
}

/** 큐 이름이 정본 이름과 같은 사람인가: 같음 · 영어 첫 단어/마지막 단어(MAYA ← MAYA RIVAS) · 한국어 성 뺀 이름(양수 ← 강양수) */
function sameName(cue: string, canonical: string): boolean {
  const c = cue.trim(), cu = c.toUpperCase(), du = canonical.trim().toUpperCase();
  if (du === cu) return true;
  if (/^[A-Z]/.test(cu) && (du.split(/\s+/)[0] === cu || du.endsWith(' ' + cu))) return true;
  if (/[가-힣]/.test(c) && c.length >= 2 && canonical.length > c.length && (canonical.endsWith(c) || canonical.startsWith(c + ' '))) return true;
  return false;
}
function linkName(cue: string, drafts: CharacterDraft[]): CharacterDraft | null {
  const c = cue.trim();
  for (const d of drafts) if (d.name.toUpperCase() === c.toUpperCase() || d.aliases.has(c)) return d;
  for (const d of drafts) if (sameName(c, d.name)) return d;
  return null;
}

/**
 * opts.assumeScript — 사용자가 이미 대본이라고 정한 글(대본 그대로 쓰기 · 만화를 옮긴 대본)은 판별 기준에 못 미쳐도
 *   장면 머리가 하나라도 있으면 촬영용 대본 꼴로 읽는다(2026-10-09: 한두 쪽 만화 대본은 장면 머리 1개 · 대사 몇 줄이라
 *   판별에서 떨어졌다). 장면 머리가 없는 글(줄거리)은 종전대로 대본이 아니다 — 보존을 골랐어도 씬을 새로 만든다.
 */
export function parseScript(text: string, opts?: { assumeScript?: boolean }): ScriptDocument | null {
  const det = detectScript(text);
  const assumed = det.kind === 'none' && opts?.assumeScript === true && (det.signals.headings ?? 0) >= 1;
  if (det.kind === 'none' && !assumed) return null;
  const kind = det.kind === 'none' ? 'screenplay' : det.kind;
  const lines = (text ?? '').replace(/\r\n?/g, '\n').split('\n');

  const drafts: CharacterDraft[] = [];
  const front: ScriptDocument['front_matter'] = { raw: '', on_screen: [], notes: [] };
  const scenes: ScriptScene[] = [];
  let title: string | undefined;
  let author: string | undefined;
  let cur: ScriptScene | null = null;
  let section: 'none' | 'characters' | 'time' | 'location' | 'logline' = 'none';
  let sectionBuf: string[] = [];
  const stats = { scenes: 0, dialogue_lines: 0, action_blocks: 0, camera: 0, transitions: 0, sound: 0, on_screen: 0 };
  const frontLines: string[] = [];
  let sceneCounter = 0;

  const noteChar = (d: CharacterDraft, notes?: string[]) => {
    if (!notes?.length) return;
    d.notes ??= new Set();
    for (const n of notes) d.notes.add(n);
  };
  const ensureChar = (rawCue: string): CharacterDraft => {
    const am = rawCue.match(/^(.+?)\s*[(（]([A-Za-z .'’\-]+)[)）]\s*$/);
    const cueName = am ? am[1].trim() : rawCue.trim();
    const alias = am ? am[2].trim() : null;
    const linked = linkName(cueName, drafts);
    if (linked && alias) linked.aliases.add(alias);
    if (linked) {
      if (linked.name !== cueName) linked.aliases.add(cueName);
      return linked;
    }
    const d: CharacterDraft = { name: cueName, aliases: new Set(alias ? [alias] : []), line_count: 0 };
    drafts.push(d);
    return d;
  };
  const newScene = (heading: string, meta: { int_ext?: ScriptScene['int_ext']; location: string; time_of_day?: string }): ScriptScene => {
    sceneCounter++;
    const sc: ScriptScene = { scene_id: `scene_${sceneCounter}`, index: sceneCounter - 1, heading, int_ext: meta.int_ext, location: meta.location, time_of_day: meta.time_of_day, elements: [], characters: [] };
    scenes.push(sc);
    return sc;
  };
  const flushSection = () => {
    if (section === 'none') return;
    const body = sectionBuf.map((l) => l.trim()).filter(Boolean);
    if (section === 'characters') {
      let last: CharacterDraft | null = null;
      const items = body.flatMap((l) => (/[;／]/.test(l) ? l.split(/\s*[;／]\s*/) : [l]));
      for (const l of items) {
        const e = parseCharacterEntry(l);
        if (e && e.name.length <= 30) {
          const linked = linkName(e.name, drafts);
          if (linked) { last = linked; if (e.description) linked.description = [linked.description, e.description].filter(Boolean).join(' '); continue; }
          last = { name: e.name, description: e.description, aliases: new Set(), line_count: 0 };
          drafts.push(last);
        } else if (last) {
          last.description = [last.description, l].filter(Boolean).join(' ');
        }
      }
    } else if (section === 'time') {
      const v = body.join(' ');
      if (cur) cur.time_of_day = cur.time_of_day ?? v; else front.default_time = front.default_time ?? v;
    } else if (section === 'location') {
      const v = body.join(' ');
      if (cur) cur.location = cur.location || v; else front.default_location = front.default_location ?? v;
    } else if (section === 'logline') {
      front.logline = body.join(' ');
    }
    section = 'none';
    sectionBuf = [];
  };
  const pushEl = (el: ScriptElement) => {
    if (!cur) {
      // 첫 씬 앞: 화면 문자는 앞머리에, 나머지는 노트로
      if (el.type === 'on_screen') { front.on_screen.push(el.text); stats.on_screen++; }
      else if (el.type === 'action') frontLines.push(el.text);
      else if (el.type === 'dialogue') {
        // 헤딩 없는 대본(라디오·희곡)은 첫 대사에서 씬을 연다
        cur = newScene(kind === 'radio' ? 'RADIO' : front.default_location ? front.default_location : '전체', { location: front.default_location ?? '', time_of_day: front.default_time });
        pushEl(el);
      }
      return;
    }
    cur.elements.push(el);
    if (el.type === 'dialogue') {
      stats.dialogue_lines++;
      if (!cur.characters.includes(el.character_id)) cur.characters.push(el.character_id);
    } else if (el.type === 'action') stats.action_blocks++;
    else if (el.type === 'camera') stats.camera++;
    else if (el.type === 'transition') stats.transitions++;
    else if (el.type === 'sound') stats.sound++;
    else if (el.type === 'on_screen') stats.on_screen++;
  };
  // 대사 토막(2026-09-21 오너 결정): 지시가 본문 뒤에 오면 앞 토막을 닫고 새 토막을 연다 — 원문의 읽는 순서를 지킨다.
  //   앞머리 지시(본문 전)는 첫 토막에 붙는다. 큐 줄 지시(cueNotes)는 인물 메모라 여기 오지 않는다.
  type Seg = { pars: string[]; body: string[] };
  const newSegs = (leading: string[] = []): Seg[] => [{ pars: [...leading], body: [] }];
  const segNote = (segs: Seg[], par: string) => {
    const last = segs[segs.length - 1];
    if (last.body.length) segs.push({ pars: [par], body: [] }); else last.pars.push(par);
  };
  const segBody = (segs: Seg[], t: string) => { segs[segs.length - 1].body.push(t); };
  const pushSegs = (d: CharacterDraft, segs: Seg[], extension?: string) => {
    const filled = segs.filter((g) => g.body.length || g.pars.length);
    if (!filled.length) return;
    for (const g of filled) {
      pushEl({ type: 'dialogue', character: d.name, character_id: '', text: g.body.join('\n'), parenthetical: g.pars.join(' / ') || undefined, extension });
    }
    d.line_count++;
  };
  const emitSounds = (actionText: string) => {
    const found = new Set<string>();
    for (const m of actionText.matchAll(SOUND_WORD_RE)) found.add(m[1]);
    for (const w of found) pushEl({ type: 'sound', text: w });
  };

  // 이름만 있는 한국어 줄이 반복되면(2회 이상, 한 글자는 3회) 목록에 없어도 큐로 본다("캐시 엄마"·"주례"·"문").
  const bareCount = new Map<string, number>();
  for (let k = 0; k < lines.length; k++) {
    const t = stripMd(lines[k]);
    const bm = t.match(/^([가-힣]{1,6}(?:\s[가-힣]{1,6})?)\s*((?:\([^)]{1,30}\)\s*)*)$/);
    if (bm && lines[k + 1] !== undefined && !isBlank(lines[k + 1])) bareCount.set(bm[1], (bareCount.get(bm[1]) ?? 0) + 1);
  }
  const repeatedName = (n: string) => (bareCount.get(n) ?? 0) >= (n.replace(/\s/g, '').length <= 1 ? 3 : 2);
  const knownForCue = (n: string) => !!linkName(n, drafts) || repeatedName(n);
  // 줄이 혼자 한 원소가 되는가(본래 줄 판별): 대문자 카메라 말 · 화면 문자 · 소리 큐. 카메라 줄로 시작한 문단은 이런 줄에서 끊는다(검토 c 낮음 6).
  const ownLine = (t: string): boolean => {
    const c = unboldLead(t).match(CAMERA_RE);
    if (c && !hasLower(c[1])) return true;
    const on = t.match(ON_SCREEN_RE);
    if (on && !(on[1] === '화면' && !/^\s*화면\s*[:：]/.test(t))) return true;
    if (RADIO_CUE_RE.test(t)) return true;
    const sl = t.match(SOUND_LABEL_RE);
    return !!sl && !hasLower(sl[1]);
  };
  // 지문(액션): 빈 줄까지 한 덩이. first 를 주면 첫 줄은 그 글로 읽는다(아래 카메라 줄에서 카메라 말을 뗀 나머지). 다음 줄 번호를 돌려준다.
  //   카메라 줄의 나머지 글은 문장이 끝나면 거기서 끝난다. 다음 줄은 예전처럼 새로 판별해야 대본 읽기가 바뀌지 않는다(검토 c 낮음 6).
  //   줄바꿈으로 잘린 문장(끝맺음 없음)만 다음 줄까지 이어 붙인다.
  const readAction = (start: number, first?: string): number => {
    let j = start;
    const block: string[] = [];
    while (j < lines.length && !isBlank(lines[j])) {
      const t = j === start && first !== undefined ? first : stripMd(lines[j]);
      if (j > start && first !== undefined && (SENTENCE_END_RE.test(block[block.length - 1]) || ownLine(t))) break;
      if (j > start && (parseHeading(t) || isActHeading(t) || TRANSITION_RE.test(t) || isLabelBreak(t) || matchColonCue(t) || cameraCueLine(t) || matchPeriodCue(t) || matchKoreanNameCue(t, lines[j + 1], knownForCue) || matchCapsCue(t, lines[j + 1]) || FRONT_LABELS.some((f) => f.re.test(t) && t.length <= 40))) break;
      block.push(t);
      j++;
    }
    const actionText = block.join(' ').trim();
    if (actionText) {
      const p = actionText.match(PARENTHETICAL_RE);
      pushEl({ type: 'action', text: p ? p[1].trim() : actionText });
      if (cur) emitSounds(actionText);
    }
    return Math.max(j, start + 1);
  };

  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    const line = raw.replace(/\s+$/, '');
    const s = stripMd(line);
    if (isBlank(line)) {
      // 인물 설정 블록은 문단(빈 줄)을 넘어 이어진다 — 헤딩·트랜지션·다른 라벨·큐가 나올 때 끝난다.
      if (section !== 'none' && section !== 'characters' && sectionBuf.length) flushSection();
      i++;
      continue;
    }
    if (section === 'characters') {
      // 목록에 있는(아직 확정 전이라도) 인물이 말하기 시작하면 목록이 끝난 것이다.
      const pending = sectionBuf.map((l) => parseCharacterEntry(l)?.name).filter((n): n is string => !!n);
      const known = (n: string) => !!linkName(n, drafts) || pending.some((p) => sameName(n, p)) || repeatedName(n);
      const cueTry = matchColonCue(s);
      const listedSpeaks = !!cueTry && !!cueTry.inlineText && known(cueTry.name) && (/[.?!…]/.test(cueTry.inlineText) || cueTry.inlineText.length > 24 || !!cueTry.parenthetical);
      const periodTry = matchPeriodCue(s);
      const listedSpeaksPeriod = !!periodTry && known(periodTry.name);
      if (parseHeading(s) || isActHeading(s) || TRANSITION_RE.test(s) || matchCapsCue(s, lines[i + 1]) || matchKoreanNameCue(s, lines[i + 1], known) || listedSpeaks || listedSpeaksPeriod) flushSection();
    }
    // 앞머리 라벨 블록(등장인물/때/무대…) — 씬 안팎 모두 인정
    //   번호가 붙은 씬 머리("SCENE 1. …" · "Scene 2:")는 무대 장소 줄("SCENE: 거실")이 아니다 — 라벨로 읽으면 뒤 글 전체가
    //   장소 한 칸에 들어가 씬이 0개가 된다(2026-10-27 운영). 알아보기(detectScript)처럼 씬 머리를 먼저 본다.
    const label = !KO_SCENE_RE.test(s) && FRONT_LABELS.find((f) => f.re.test(s) && stripMd(s).length <= 40 && !matchColonCueStrict(s));
    if (label) {
      flushSection();
      section = label.kind;
      const lm = s.match(label.re);
      const inline = (lm?.[2] ?? lm?.[3])?.trim();
      sectionBuf = inline ? [inline] : [];
      i++;
      continue;
    }
    // 씬 · 막 머리가 오면 앞머리 칸(때 · 장소 · 로그라인)을 닫고 그 줄부터 대본으로 읽는다 — 빈 줄 없이 붙여 넣은 글에서
    //   "때: 현재" 아래 대본 전체가 한 칸에 들어가 씬이 0개가 됐다(2026-10-27 검토). 인물 목록 칸은 위에서 따로 닫는다.
    if (section !== 'none' && (parseHeading(s) || isActHeading(s))) flushSection();
    if (section !== 'none') {
      if (!/^\s*#{1,6}\s/.test(line)) sectionBuf.push(s); // "### 조연" 같은 소제목은 항목이 아니다
      i++;
      continue;
    }
    // 제목·작가(첫 씬 앞)
    if (!cur && !title && !parseHeading(s) && !isActHeading(s) && s.length <= 80 && !BYLINE_RE.test(s) && !TRANSITION_RE.test(s) && !ON_SCREEN_RE.test(s) && frontLines.length === 0 && !matchColonCueStrict(s)) {
      title = s.replace(/\*\*/g, '').trim();
      i++;
      continue;
    }
    const by = !cur ? s.match(BYLINE_RE) : null;
    if (by) {
      const val = by[1]?.trim();
      if (val) author = val;
      else if (lines[i + 1] && !isBlank(lines[i + 1])) { author = stripMd(lines[i + 1]).trim(); i++; }
      i++;
      continue;
    }
    // 씬 헤딩
    const head = parseHeading(s);
    if (head) { cur = newScene(s, head); stats.scenes++; i++; continue; }
    const act = isActHeading(s);
    if (act) { cur = newScene(act, { location: '', time_of_day: undefined }); stats.scenes++; i++; continue; }
    // 트랜지션 / 화면 문자 / 카메라 / 소리 라벨 / 라디오 큐
    if (TRANSITION_RE.test(s)) { pushEl({ type: 'transition', text: s }); i++; continue; }
    const nar = s.match(NARRATION_RE);
    if (nar && cur) { pushEl({ type: 'narration', text: nar[1].trim() }); i++; continue; }
    const on = s.match(ON_SCREEN_RE);
    if (on && !(on[1] === '화면' && !/^\s*화면\s*[:：]/.test(s))) { pushEl({ type: 'on_screen', text: on[2]?.trim() || s }); i++; continue; }
    if (RADIO_CUE_RE.test(s)) { pushEl({ type: 'sound', text: s.replace(/^\(|\)$/g, '').trim() }); i++; continue; }
    const sl = s.match(SOUND_LABEL_RE);
    if (sl && !hasLower(sl[1])) { pushEl({ type: 'sound', text: sl[2]?.trim() || s }); i++; continue; }
    // 굵은 이름 큐("**NAME:**" · "**NAME.**")는 이름이 카메라 지시로 끝날 때만 카메라 줄로 본다("**CRANE:** …"은 인물, 검토 c 재검토).
    //   그 밖의 굵은 줄은 굵은 표시를 떼고 본다(검토 c 보통 3).
    const bold = s.match(BOLD_CUE_RE);
    const boldCamera = !!bold && boldCameraName(bold[1]);
    const plainLead = bold && !boldCamera ? s : unboldLead(s);
    const cm = plainLead.match(CAMERA_RE);
    if ((cm && !hasLower(cm[1])) || cameraCueLine(s)) { // 지시어 자체가 대문자일 때만("the camera pulls back" 같은 지문은 제외)
      // "LONG SHOT. Headlights appear…" 꼴은 카메라 말은 연출, 뒤 글은 지문으로 나눈다(2026-11-10 B1). 줄 전체를 연출로 두면 그 장면에서
      //   일어나는 일이 지문에서 빠져 샷을 나눌 때 보이지 않는다. 카메라 말 바로 뒤가 구분자일 때만 나눈다("PUSH IN on her face." 는 통째로 연출).
      //   굵은 샷 말은 굵은 표시 끝이 구분자다("**WIDE SHOT** Rain falls…", 검토 c 재검토).
      const boldRest = boldCamera ? bold![2].replace(/^[\s:：.,]+/, '').trim() : '';
      const lead = !(cm && !hasLower(cm[1])) ? null
        : boldCamera ? (LEAD_TEXT_RE.test(boldRest) ? { camera: bold![1].trim(), rest: boldRest } : null)
          : splitCameraLead(plainLead, cm) ?? splitCameraSentence(plainLead);
      if (lead) {
        pushEl({ type: 'camera', text: lead.camera });
        i = readAction(i, lead.rest);
        continue;
      }
      pushEl({ type: 'camera', text: s });
      i++;
      continue;
    }
    // 대사: "이름: 대사" 꼴. 촬영용 대본의 첫 씬 헤딩 앞(앞머리)에서는 대사로 보지 않는다 — 번역 메모("번역 표기: …")가
    //   가짜 인물·가짜 첫 대사가 됐던 실측(2026-09-21 script_test_2). 그 줄은 아래 지문 경로로 떨어져 앞머리 노트가 된다.
    const colon = kind === 'screenplay' && !cur ? null : matchColonCue(s);
    if (colon) {
      const d = ensureChar(colon.name);
      noteChar(d, colon.cueNotes);
      const segs = newSegs(colon.parenthetical ? [colon.parenthetical] : []);
      let j = i + 1;
      if (colon.inlineText) {
        segBody(segs, colon.inlineText);
      } else {
        // 같은 줄에 대사가 없으면(라디오 "NAME:" 꼴) 다음 줄들이 대사
        while (j < lines.length && !isBlank(lines[j]) && !parseHeading(stripMd(lines[j])) && !matchColonCue(stripMd(lines[j])) && !cameraCueLine(stripMd(lines[j])) && !TRANSITION_RE.test(stripMd(lines[j])) && !RADIO_CUE_RE.test(stripMd(lines[j])) && !isLabelBreak(stripMd(lines[j]))) {
          const t = stripMd(lines[j]);
          const p = t.match(PARENTHETICAL_RE);
          if (p) segNote(segs, p[1].trim()); else segBody(segs, t);
          j++;
        }
      }
      const hasBody = segs.some((g) => g.body.length);
      pushSegs(d, segs, colon.extension);
      i = hasBody && !colon.inlineText ? j : i + 1;
      continue;
    }
    // 대사: "NAME. 대사" (체호프 구텐베르크 꼴)
    const period = matchPeriodCue(s);
    if (period) {
      const d = ensureChar(period.name);
      let j = i + 1;
      const extra: string[] = [];
      while (j < lines.length && !isBlank(lines[j]) && !parseHeading(stripMd(lines[j])) && !matchPeriodCue(stripMd(lines[j])) && !TRANSITION_RE.test(stripMd(lines[j])) && !isLabelBreak(stripMd(lines[j]))) { extra.push(stripMd(lines[j])); j++; }
      pushEl({ type: 'dialogue', character: d.name, character_id: '', text: [period.inlineText ?? '', ...extra].filter(Boolean).join('\n'), parenthetical: period.parenthetical });
      d.line_count++;
      i = j;
      continue;
    }
    // 대사: 한국어 이름만 있는 큐 줄 + 다음 줄들(괄호 지시 → 대사)
    const koCue = matchKoreanNameCue(s, lines[i + 1], knownForCue);
    if (koCue) {
      const d = ensureChar(koCue.name);
      noteChar(d, koCue.cueNotes);
      let j = i + 1;
      const segs = newSegs();
      while (j < lines.length && !isBlank(lines[j])) {
        const t = stripMd(lines[j]);
        if (parseHeading(t) || TRANSITION_RE.test(t) || isLabelBreak(t) || matchKoreanNameCue(t, lines[j + 1], knownForCue)) break;
        const p = t.match(PARENTHETICAL_RE);
        if (p) segNote(segs, p[1].trim()); else segBody(segs, t);
        j++;
      }
      pushSegs(d, segs, koCue.extension);
      i = j;
      continue;
    }
    // 대사: 대문자 큐 + 다음 줄들. 아는 이름(등장인물 목록·앞서 말한 인물)이면 큐와 대사 사이 빈 줄 하나를 허용한다(웹 페이지 꼴).
    let gap = 0;
    let caps = matchCapsCue(s, lines[i + 1]);
    if (!caps && lines[i + 1] !== undefined && isBlank(lines[i + 1]) && lines[i + 2] !== undefined && !isBlank(lines[i + 2])) {
      const probe = matchCapsCue(s, lines[i + 2]);
      if (probe && linkName(probe.name, drafts)) { caps = probe; gap = 1; }
    }
    if (caps) {
      const d = ensureChar(caps.name);
      noteChar(d, caps.cueNotes);
      let j = i + 1 + gap;
      const segs = newSegs();
      let openParen = false;
      for (;;) {
        if (j >= lines.length) break;
        if (isBlank(lines[j])) {
          // 빈 줄: gap 꼴에서는 괄호 블록 뒤 한 번 더 이어 읽고, 그 밖에는 대사 끝
          if (gap && !segs.some((g) => g.body.length) && lines[j + 1] !== undefined && !isBlank(lines[j + 1]) && !matchCapsCue(stripMd(lines[j + 1]), lines[j + 2]) && !parseHeading(stripMd(lines[j + 1]))) { j++; continue; }
          break;
        }
        const t = stripMd(lines[j]);
        if (parseHeading(t) || TRANSITION_RE.test(t) || isLabelBreak(t)) break;
        if (openParen) {
          const last = segs[segs.length - 1].pars;
          const end = t.match(/^(.*?)\)\s*$/);
          if (end) { last[last.length - 1] += ' ' + end[1].trim(); openParen = false; } else last[last.length - 1] += ' ' + t;
          j++;
          continue;
        }
        const p = t.match(PARENTHETICAL_RE);
        if (p) segNote(segs, p[1].trim());
        else if (/^\(/.test(t) && !/\)\s*$/.test(t)) { segNote(segs, t.replace(/^\(/, '').trim()); openParen = true; } // 여러 줄 괄호 지시
        else segBody(segs, t);
        j++;
      }
      pushSegs(d, segs, caps.extension);
      i = j;
      continue;
    }
    // 지문(액션)
    i = readAction(i);
  }
  flushSection();

  // 인물 정본 확정 + character_id 부여
  const characters: ScriptCharacter[] = drafts.map((d, idx) => ({ id: slugify(d.name, idx + 1), name: d.name, aliases: [...d.aliases], description: d.description, ...(d.notes?.size ? { notes: [...d.notes] } : {}), line_count: d.line_count }));
  const idByName = new Map<string, string>();
  characters.forEach((c) => { idByName.set(c.name, c.id); c.aliases.forEach((a) => idByName.set(a, c.id)); });
  for (const sc of scenes) {
    const ids: string[] = [];
    for (const el of sc.elements) {
      if (el.type === 'dialogue') {
        el.character_id = idByName.get(el.character) ?? slugify(el.character, 0);
        if (!ids.includes(el.character_id)) ids.push(el.character_id);
      }
    }
    // 지문에 이름이 나온 인물도 씬 인물에 포함
    const actionText = sc.elements.filter((e) => e.type === 'action').map((e) => e.text).join(' ');
    for (const c of characters) {
      const names = [c.name, ...c.aliases].filter((n) => n.length >= 2);
      if (!ids.includes(c.id) && names.some((n) => new RegExp(`(^|[^A-Za-z가-힣])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^A-Za-z가-힣])`, 'i').test(actionText))) ids.push(c.id);
    }
    sc.characters = ids;
  }
  front.raw = frontLines.join('\n');
  front.notes = frontLines.filter((l) => /draft|초안|warning|경고|disclaimer|고지|based on|바탕/i.test(l));

  return { kind, title, author, front_matter: front, characters, scenes, stats: { ...stats, scenes: scenes.length } };
}

/** 라벨 판별에서 "때: 현대" 같은 라벨은 큐가 아니다 — 큐 판별을 라벨보다 뒤에 두기 위한 보조. */
function matchColonCueStrict(s: string): boolean {
  const m = s.match(COLON_CUE_RE);
  if (!m) return false;
  return !FRONT_LABELS.some((f) => f.re.test(m[1]));
}
