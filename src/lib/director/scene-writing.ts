// 실사 그림의 글자 규칙 — 순수 문장만(오너 2026-12-01 "실사 이미지 생성 시 글자를 지우라는 문구가 있어서 글자가 다 날아가는데 없애줘").
//   장면 속 글자(휴대폰 화면 · 간판 · 쪽지 · 상표)는 남기고, 콘티가 그림 위에 쓴 표시 글자(화살표 이름 · 연출 메모 · KEY · FOCUS · 색온도 띠 · 칸 이름 · 번호)만 막는다.
//   예전 "어디에도 글자 없음" · "간판 · 화면에 글자 없음"이 운영 903c010a sh_02_03 휴대폰 화면의 "911 Emergency Call"을 빨간 점으로 만들었다.
//   실사 그림 지시문 다섯 곳(photo-strip · storyboard-strip · strip-fix-prompt · real-arrow-prompts 끝 장 · 밑층)이 같이 쓴다.
//   약속: tests/director/scene-writing.test.ts
const SCENE_WRITING = 'Writing that is part of the scene itself'
const WHAT = 'what a phone screen, a sign, a note or a label'

/** 러프에서 한 샷을 그릴 때 — 말은 러프 칸이 보여 주는 것이 먼저, 러프에 없을 때만 샷 글의 말(사람이 보고 확정한 것은 러프다). */
export const SCENE_WRITING_FROM_ROUGH = `${SCENE_WRITING} stays: ${WHAT} in the shot says, in the words the pencil panels show; where they show none, in the words the shot description gives.`

/** 네 샷 시트 — 시트 지시문에는 샷 글이 없어 러프 칸의 말만 따른다. */
export const SCENE_WRITING_FROM_SHEET = `${SCENE_WRITING} stays: ${WHAT} in a column's shot says, in the words its pencil panels show.`

/** 지금 그림을 바탕으로 고치거나 다시 그릴 때 — 그 그림에 있는 장면 글자는 그대로(tail 은 마침표 앞에 붙는 조건). */
export const sceneWritingAsIn = (picture: string, tail = ''): string => `${SCENE_WRITING}, such as ${WHAT} says, stays as it is in ${picture}${tail}.`

/** 그린 표시를 지우는 밑층 — 장면 글자는 그린 표시가 아니다. */
export const SCENE_WRITING_NOT_A_MARK = `${SCENE_WRITING}, such as ${WHAT} says, is not drawn on top: keep it.`

/** 실사 그림체 길 — 어느 칸에도 그림 위에 쓴 글자가 없다(가운데 칸은 화살표만 남는다). 줄 머리 "- No text"는 다른 시험이 위치 표지로 쓴다. */
export const NO_STORYBOARD_TEXT =
  'No text drawn over the picture in any panel: no arrow labels, no direction notes (such as "zoom out"), no technical caption block (such as KEY, FOCUS or WARM 2700K), no panel names or shot numbers, no speech bubbles or subtitles.'

// 올린 그림체의 "피할 것"(분석기가 쓴 "Avoid …, readable text, …")은 손대지 않는다 — 오너 2026-10-10 결정(tests/director/grid-user-style.test.ts)이
//   그 문장을 그대로 싣게 했다. 그 줄 뒤의 마지막 줄이 장면 글자는 남기라고 적는다. 글자 항목을 뺄지는 오너 결정 대기(d-realtext 끝 보고).
