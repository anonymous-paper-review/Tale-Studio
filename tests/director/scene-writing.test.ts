// 실사 그림 지시문(한 샷 · 네 샷 시트 · 이미지 고치기 · 화살표 고친 끝 장 · 가운데 장 밑층)이 휴대폰 화면 · 간판 · 쪽지 같은 장면 속 글자는 남기고, 콘티가 그림 위에 쓴 표시 글자만 막는지 검사한다 (오너 2026-12-01 "실사 이미지 생성 시 글자를 지우라는 문구가 있어서 글자가 다 날아가는데 없애줘")
import { describe, expect, it } from 'vitest'
import { buildPhotoGridPrompt, buildPhotoStripPrompt } from '@/lib/director/photo-strip'
import { buildRealGridPrompt, buildRealStripPrompt } from '@/lib/director/storyboard-strip'
import { buildStripFixPrompt } from '@/lib/director/strip-fix-prompt'
import { REAL_STRIP_ARROWS_PROMPT, realEndFramePlan } from '@/lib/storyboard/real-arrow-prompts'

// 이 시험을 위해 지은 샷 — 휴대폰으로 911 을 누르는 사람.
const SHOT = 'A woman sits on the kitchen floor and dials 911 on her phone.'
const PHOTO = { clause: null }
const photoStrip = (o: Partial<Parameters<typeof buildPhotoStripPrompt>[1]> = {}) => buildPhotoStripPrompt(SHOT, { characterRefCount: 1, photoLook: PHOTO, ...o })
const photoGrid = (o: Partial<Parameters<typeof buildPhotoGridPrompt>[1]> = {}) => buildPhotoGridPrompt(3, { characterRefCount: 1, photoLook: PHOTO, ...o })
const otherStrip = (o: Partial<Parameters<typeof buildRealStripPrompt>[1]> = {}) => buildRealStripPrompt(SHOT, { characterRefCount: 1, hasStyleRef: true, ...o })
const otherGrid = (o: Partial<Parameters<typeof buildRealGridPrompt>[1]> = {}) => buildRealGridPrompt(3, { characterRefCount: 1, hasStyleRef: true, ...o })
const fix = () => buildStripFixPrompt({ change: 'make her shirt blue', shotDescription: SHOT, characterRefCount: 1, worldRefCount: 0, extraRefCount: 0 })
const end = (photoLook: { clause: string | null } | null) =>
  realEndFramePlan({ start: 'https://media.test/ws/p1/shots/sh_02_03_storyboard_start.png?v=1', line: 'She presses the call button.', seconds: 4, photoLook }).prompt

// 처음 그리기 · 같은 설정 다시 그리기의 실사 지시문 — 실사 그림체(사진 길): 한 샷 · 네 샷 시트, 멈춘 러프 · 사람 없는 샷 · 가로 세 칸.
const PHOTO_STRIPS = () => [photoStrip(), photoStrip({ staticHold: true }), photoStrip({ noPeople: true, characterRefCount: 0 }), photoStrip({ frameAxis: 'cols' })]
const PHOTO_GRIDS = () => [photoGrid(), photoGrid({ noPeople: true, characterRefCount: 0 })]
// 다른 그림체(일본 멜로 · 애니 · 그림체 없음 …) 길 — 혼자 정한 것 c(오너 확인 대기). "실사 그림체만"이면 scene-writing.ts 한 줄과 아래 c 묶음을 함께 되돌린다.
const OTHER_STRIPS = () => [otherStrip(), otherStrip({ hasStyleRef: false }), otherStrip({ frameAxis: 'cols' })]
const OTHER_GRIDS = () => [otherGrid(), otherGrid({ hasStyleRef: false })]

const KEEP_FROM_ROUGH = 'Writing that is part of the scene itself stays: what a phone screen, a sign, a note or a label in the shot says, in the words the pencil panels show; where they show none, in the words the shot description gives.'
const KEEP_FROM_SHEET = "Writing that is part of the scene itself stays: what a phone screen, a sign, a note or a label in a column's shot says, in the words its pencil panels show."
const NO_STORYBOARD_TEXT = '- No text drawn over the picture in any panel: no arrow labels, no direction notes (such as "zoom out"), no technical caption block (such as KEY, FOCUS or WARM 2700K), no panel names or shot numbers, no speech bubbles or subtitles.'

describe('같이 정한 것 — 장면 속 글자를 지우라고 하지 않는다', () => {
  it('실사 그림체의 실사 한 샷 · 네 샷 시트 지시문에는 "어디에도 글자 없음" · "간판 · 화면에 글자 없음" 줄이 없다', () => {
    // 왜: 운영 903c010a sh_02_03 — 러프 휴대폰 화면의 "911 Emergency Call"이 실사에서 빨간 점만 남았다(오너 12/1 "글자를 지우라는 문구가 있어서 글자가 다 날아가는데").
    for (const prompt of [...PHOTO_STRIPS(), ...PHOTO_GRIDS()]) {
      expect(prompt).not.toMatch(/No text, letters or numbers anywhere/)
      expect(prompt).not.toMatch(/No text anywhere/)
      expect(prompt).not.toMatch(/carry no lettering|letter-like shapes/)
    }
  })

  it('실사 그림체의 실사 한 샷 · 네 샷 시트 지시문은 휴대폰 화면 · 간판 · 쪽지 · 상표 같은 장면 속 글자는 남기라고 적는다', () => {
    // 왜: 같은 제보 — 글자 줄만 바꾸고 남기라는 말이 없으면, 러프를 다시 그리는 모델이 화면 · 쪽지 글자를 표시 글자로 보고 지울 수 있다.
    for (const prompt of PHOTO_STRIPS()) expect(prompt).toContain(KEEP_FROM_ROUGH)
    for (const prompt of PHOTO_GRIDS()) expect(prompt).toContain(KEEP_FROM_SHEET)
  })

  it('이미지 고치기 지시문은 시작 · 끝 칸의 장면 글자를 없애라고 하지 않고, 장면 글자는 지금 그림대로 두라고 적는다', () => {
    // 왜: 채팅 · Director 상세의 고치기는 지금 실사를 바탕으로 바꿀 점만 바꾼다 — "시작 · 끝 칸에 글자 없음"이 남으면 고칠 때마다 화면 글자가 지워진다.
    const prompt = fix()
    expect(prompt).not.toMatch(/free of arrows, marks and text\./)
    expect(prompt).not.toMatch(/No text anywhere/)
    expect(prompt).toContain('Writing that is part of the scene itself, such as what a phone screen, a sign, a note or a label says, stays as it is in the first reference image.')
  })

  it('실사 화살표를 고친 뒤 끝 장 지시문에는 "글자 없음" 줄이 없고, 장면 글자는 시작 장대로 두라고 적는다 — 실사 그림체 · 다른 그림체 모두', () => {
    // 왜: 끝 장은 실사 시작 장 한 장으로 다시 그린다 — "어디에도 글자 없음"이면 시작 장의 휴대폰 화면 글자가 끝 장에서 사라진다.
    for (const photoLook of [PHOTO, null]) {
      const prompt = end(photoLook)
      expect(prompt).not.toMatch(/No text, letters, numbers/)
      expect(prompt).toContain('Writing that is part of the scene itself, such as what a phone screen, a sign, a note or a label says, stays as it is in this picture unless the movement changes it.')
    }
  })
})

describe('혼자 정한 것 c — 다른 그림체 실사도 같은 글자 규칙 (오너 확인 대기, 되돌리기는 scene-writing.ts 한 줄)', () => {
  it('다른 그림체의 실사 한 샷 · 네 샷 시트 지시문에도 "어디에도 글자 없음" 줄이 없고, 장면 속 글자는 남기라고 적는다', () => {
    // 왜(혼자 정한 것 c): 장면 글자가 지워지는 것은 실사 그림체만의 일이 아니다 — 다른 그림체의 마지막 줄도 "No text anywhere except …"였다(리드 2026-12-01 "모든 그림체에").
    for (const prompt of [...OTHER_STRIPS(), ...OTHER_GRIDS()]) {
      expect(prompt).not.toMatch(/No text anywhere/)
      expect(prompt).not.toMatch(/the only panel with text/)
    }
    for (const prompt of OTHER_STRIPS()) expect(prompt).toContain(KEEP_FROM_ROUGH)
    for (const prompt of OTHER_GRIDS()) expect(prompt).toContain(KEEP_FROM_SHEET)
  })

  it('다른 그림체 실사의 가운데 칸은 지금처럼 화살표와 화살표 이름만 그림 위에 둔다 (한 샷 · 네 샷)', () => {
    // 왜(혼자 정한 것 d): 11/23 오너가 "1 이전"으로 고정한 동작이고 이번 요청 밖이다 — 장면 글자를 지우던 말만 바꾼다.
    for (const prompt of OTHER_STRIPS()) {
      expect(prompt).toContain('redrawn boldly on top as an annotation overlay, clearly visible. This is the only panel with annotations.')
      expect(prompt).toContain("- No text drawn over the picture except the middle panel's arrow labels.")
    }
    for (const prompt of OTHER_GRIDS()) {
      expect(prompt).toContain('arrows and labels redrawn boldly only in row 2')
      expect(prompt).toContain("- No text drawn over the picture except row 2's arrow labels.")
    }
  })
})

describe('혼자 정한 것 — 바꿀 점이 장면 글자일 때 (리드 검토 rev-other)', () => {
  it('이미지 고치기 지시문은 장면 글자를 지금 그림대로 두되, 바꿀 점이 그 글자를 고치라는 것이면 그 글자만 바꾸라고 적는다', () => {
    // 왜: "휴대폰 화면 글자를 Call ended 로 바꿔 줘" 같은 고치기에서 "장면 글자는 지금 그림대로"만 있으면 지시문이 바꿀 점과 다툰다(리드 검토 rev-other 중간).
    const prompt = buildStripFixPrompt({ change: "make the phone screen say 'Call ended'", shotDescription: SHOT, characterRefCount: 1, worldRefCount: 0, extraRefCount: 0 })
    const keep = prompt.indexOf('stays as it is in the first reference image.')
    const except = prompt.indexOf('If the change above is about that writing, change only that writing, exactly as asked.')
    expect(prompt).toContain("Make ONLY this change: make the phone screen say 'Call ended'")
    expect(keep).toBeGreaterThan(0)
    expect(except).toBeGreaterThan(keep)
  })
})

describe('혼자 정한 것 — 콘티 표시 글자는 지금처럼 막는다', () => {
  it('실사 그림체 지시문은 화살표 이름 · 연출 메모 · KEY · FOCUS · 색온도 캡션 띠 · 칸 이름 · 번호 · 말풍선 · 자막을 그림 위에 쓰지 말라고 적는다 (한 샷 · 네 샷)', () => {
    // 왜(혼자 정한 것 a): 글자 줄을 통째로 지우면 러프 연출 칸의 FREEZES · PRESSES · 손으로 쓴 "zoom out" · KEY / FOCUS / WARM 2700K 띠가 실사로 옮겨진다(개발 사본 sh_02_03 러프).
    for (const prompt of [photoStrip(), photoStrip({ staticHold: true }), photoGrid()]) {
      expect(prompt).toContain(NO_STORYBOARD_TEXT)
      expect(prompt).toMatch(/if a pencil START or END panel has arrows, motion lines, shake marks or speed marks, they are annotations: leave them out\./)
    }
  })

  it('이미지 고치기 · 실사 끝 장 지시문은 그림 위에 쓴 글자와 표시만 막는다', () => {
    // 왜(혼자 정한 것 a): 바탕 그림에서 고칠 때도 시작 · 끝 칸에 화살표 · 표시 글자가 새로 생기면 영상에 들어간다.
    expect(fix()).toContain('The START and END panels stay free of arrows, marks and text drawn over the picture.')
    expect(fix()).toContain("- No text drawn over the picture except the middle panel's existing arrows.")
    for (const photoLook of [PHOTO, null]) expect(end(photoLook)).toContain('No arrows, marks or text drawn over the picture.')
  })

  it('실사 그림체의 한 샷 실사 지시문은 장면 글자를 러프 칸이 보여 주는 말부터 따르고 러프에 없을 때만 샷 글의 말을 쓰라고 하며, 샷 글이 없는 네 샷 시트는 러프 칸의 말만 따르라고 한다', () => {
    // 왜(혼자 정한 것 b): 사람이 보고 확정한 것은 러프다 — 개발 사본 sh_01_01 은 러프 쪽지가 "last note", 샷 글이 "OPEN ME"로 서로 다르다.
    for (const prompt of PHOTO_STRIPS()) expect(prompt).toContain('in the words the pencil panels show; where they show none, in the words the shot description gives.')
    for (const prompt of PHOTO_GRIDS()) {
      expect(prompt).toContain('in the words its pencil panels show.')
      expect(prompt).not.toMatch(/shot description gives/)
    }
  })

  it('실사 그림체 지시문은 연필 흔적 · 가운데 칸 손글씨를 막을 때 그림 위에 쓴 것만 가리킨다 — 냉장고 쪽지 · 휴대폰 화면 글자가 같이 지워지지 않게', () => {
    // 왜(혼자 정한 것 e): "어느 칸에도 손글씨 없음" · "가운데 칸에서 아무 말도 옮기지 마라"는 장면 속 쪽지 손글씨(개발 사본 sh_01_01 "last note")와 화면 글자까지 지운다.
    for (const prompt of [photoStrip(), photoGrid()]) {
      expect(prompt).toContain('Nothing of the pencil drawing may remain: no pencil lines, hatching, sketch outlines or paper texture in any panel.')
      expect(prompt).not.toMatch(/or handwriting in any panel/)
      expect(prompt).not.toMatch(/[Cc]opy no words/)
    }
    expect(photoStrip()).toContain('Copy none of the words, labels or notes drawn over reference panel 2')
    expect(photoGrid()).toContain('copy none of the words, labels or notes drawn over the reference')
  })

  it('실사 가운데 장 밑층 지시문은 그림 위에 그린 화살표 · 글씨만 지우고 휴대폰 화면 · 간판 · 쪽지 같은 장면 글자는 남기라고 적는다', () => {
    // 왜(혼자 정한 것 f): 밑층은 저장되는 가운데 장과 영상(시작+미들)의 바탕이다 — "글씨 지우기"가 화면 글자까지 지우면 영상에도 없다.
    expect(REAL_STRIP_ARROWS_PROMPT).toMatch(/Remove every arrow, motion line, dashed path, direction indicator and text label drawn on top of this picture\./)
    expect(REAL_STRIP_ARROWS_PROMPT).toContain('Writing that is part of the scene itself, such as what a phone screen, a sign, a note or a label says, is not drawn on top: keep it.')
  })
})
