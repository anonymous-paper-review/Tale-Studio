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

/** 이미지 고치기의 예외 — 바꿀 점이 그 장면 글자를 고치라는 것이면 그 글자만 바꾼다("장면 글자는 그대로"와 다투지 않게, 리드 검토 rev-other). */
export const SCENE_WRITING_CHANGE_EXCEPTION = 'If the change above is about that writing, change only that writing, exactly as asked.'

/** 그린 표시를 지우는 밑층 — 장면 글자는 그린 표시가 아니다. */
export const SCENE_WRITING_NOT_A_MARK = `${SCENE_WRITING}, such as ${WHAT} says, is not drawn on top: keep it.`

/** 실사 그림체 길 — 어느 칸에도 그림 위에 쓴 글자가 없다(가운데 칸은 화살표만 남는다). 줄 머리 "- No text"는 다른 시험이 위치 표지로 쓴다. */
export const NO_STORYBOARD_TEXT =
  'No text drawn over the picture in any panel: no arrow labels, no direction notes (such as "zoom out"), no technical caption block (such as KEY, FOCUS or WARM 2700K), no panel names or shot numbers, no speech bubbles or subtitles.'

// 올린 그림체의 "피할 것"(분석기가 쓴 "Avoid …, readable text, …")은 손대지 않는다 — 오너 2026-10-10 결정(tests/director/grid-user-style.test.ts)이
//   그 문장을 그대로 싣게 했다. 그 줄 뒤의 마지막 줄이 장면 글자는 남기라고 적는다. 글자 항목을 뺄지는 오너 결정 대기(d-realtext 끝 보고).

// ── 다른 그림체(일본 멜로 · 애니 · 수채 · 그림체 없음 …)의 실사 ─────────────────────────────
// 장면 글자가 지워지는 것은 실사 그림체만의 일이 아니라 다른 그림체에도 같은 규칙을 쓴다(리드 2026-12-01 (c), 오너 확인 대기).
//   "실사 그림체만"으로 되돌리려면 아래 한 줄을 false 로 바꾼다 — 다른 그림체 지시문이 11/23 오너 고정본 문장으로 글자까지 돌아간다.
//   그때 시험도 같이: tests/fixtures/other-style-prompts.json 의 strip/ · grid/ 를 f07191ad 판으로, scene-writing.test.ts 의 "다른 그림체" 묶음과
//   other-styles-unchanged 의 이름 꼬리 "(장면 글자 줄만 12/1 오너 요청대로)"를 오너 문장대로.
export const SCENE_WRITING_IN_OTHER_STYLES = true

/** 다른 그림체 실사 지시문의 글자 문장 셋(storyboard-strip 이 쓴다) — 고르는 곳은 여기 한 곳. */
export const OTHER_STYLE_TEXT = SCENE_WRITING_IN_OTHER_STYLES
  ? {
      /** 한 샷 가운데 칸 — 표시 글자는 이 칸에만(장면 글자는 칸마다 남는다). */
      middlePanel: 'This is the only panel with annotations.',
      stripLast: `- No text drawn over the picture except the middle panel's arrow labels. ${SCENE_WRITING_FROM_ROUGH}`,
      gridLast: `- No text drawn over the picture except row 2's arrow labels. ${SCENE_WRITING_FROM_SHEET}`,
    }
  : {
      middlePanel: 'This is the only panel with text.',
      stripLast: "- No text anywhere except the middle panel's arrow labels.",
      gridLast: "- No text anywhere except row 2's arrow labels.",
    }
