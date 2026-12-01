// 실사 그림 지시문(한 샷 · 네 샷 시트 · 이미지 고치기 · 화살표 고친 끝 장 · 가운데 장 밑층)이 휴대폰 화면 · 간판 · 쪽지 같은 장면 속 글자는 남기고, 콘티가 그림 위에 쓴 표시 글자만 막는지 검사한다 (오너 2026-12-01 "실사 이미지 생성 시 글자를 지우라는 문구가 있어서 글자가 다 날아가는데 없애줘")
import { describe, expect, it } from 'vitest'
import { buildPhotoGridPrompt, buildPhotoStripPrompt } from '@/lib/director/photo-strip'
import { buildRealGridPrompt, buildRealStripPrompt } from '@/lib/director/storyboard-strip'
import { buildStripFixPrompt } from '@/lib/director/strip-fix-prompt'
import { sceneWritingOfShot } from '@/lib/director/scene-writing'
import { applyStyleAnchor } from '@/lib/style-anchor'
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

// 결정 10(2차): 러프 글자와 샷 글 글자가 다르면 샷 글(이야기)이 먼저다 — 1차의 "러프 칸의 말부터"를 뒤집었다.
const KEEP_FROM_ROUGH = 'Writing that is part of the scene itself stays: what a phone screen, a sign, a note or a label in the shot says, in the words the shot description gives, even where the pencil panels show other words; where it gives none, in the words the pencil panels show.'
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

  it('실사 그림체의 한 샷 실사 지시문은 러프 글자와 샷 글 글자가 다르면 샷 글의 말을 먼저 따르고, 샷 글에 없을 때만 러프 칸의 말을 쓰라고 적는다', () => {
    // 왜(오너 결정 10, 12/1 2차): 개발 사본 sh_01_01 은 러프 쪽지가 "last note", 샷 글이 "OPEN ME"로 다르다 — 이야기에 적힌 말이 먼저다.
    for (const prompt of PHOTO_STRIPS()) {
      expect(prompt).toContain('in the words the shot description gives, even where the pencil panels show other words; where it gives none, in the words the pencil panels show.')
      expect(prompt).not.toMatch(/in the words the pencil panels show; where they show none/)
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

// ── 2차(오너 12/1 "너의 추천대로 해줘") ────────────────────────────────────────────
const NOTE = 'a small cream note on the white refrigerator door that says OPEN ME'
const LIST_HEAD = '- Scene writing from the story, per column (what a phone screen, a sign, a note or a label in that shot says; the same object keeps the same words in every column where it appears):'
const KEEP_FROM_LIST = "Writing that is part of the scene itself stays: what a phone screen, a sign, a note or a label in a column's shot says, in the words the scene writing list above gives for that column, even where its pencil panels show other words; for a column it does not list, in the words its pencil panels show."

describe('같이 정한 것(2차) — 결정 9 올린 그림체의 피할 것', () => {
  it('올린 그림체의 "피할 것"에 읽히는 글자 항목이 있으면 실사 네 샷 시트에는 그 항목만 빼고 싣고, 로고 · 워터마크 · 서명은 남긴다', () => {
    // 왜(오너 결정 9): 그림체 분석기가 쓴 "Avoid …, readable text, logos, watermarks"가 [시작] 실사 시트에 실려 장면 글자를 지운다 — 실사 단계에서만 뺀다.
    const prompt = otherGrid({ styleAnchors: 'thin ink lines', styleAvoid: 'Avoid wet floor reflections, readable text, logos, watermarks, signatures.' })
    expect(prompt).toContain('- Avoid wet floor reflections, logos, watermarks, signatures.')
    expect(prompt).not.toMatch(/readable text/)
    // 글자 항목이 없으면 그 문장은 한 글자도 바뀌지 않고, 글자 항목뿐이면 그 줄을 싣지 않는다.
    expect(otherGrid({ styleAnchors: 'thin ink lines', styleAvoid: 'Avoid gloss.' })).toContain('- Avoid gloss.')
    expect(otherGrid({ styleAnchors: 'thin ink lines', styleAvoid: 'Avoid readable text.' })).not.toMatch(/- Avoid/)
  })

  it('올린 그림체의 "피할 것"은 Artist 그림(인물 시트 · 배경)에는 글자 항목까지 지금처럼 싣는다', () => {
    // 왜(오너 결정 9 "실사 단계에서만"): 인물 시트 · 배경에는 글자가 없어야 하는 자리라 지금 문장 그대로다 — 정상 경로 고정.
    const anchor = { key: 'custom_1', imageUrl: 'https://media.test/style.png', facets: { version: null, probeAnchors: 'thin ink lines', figure: null, priority: null, negative: 'Avoid gloss, readable text, logos.' } }
    expect(applyStyleAnchor(anchor, { prompt: 'a character sheet', aspect_ratio: '16:9' }, 'single').prompt).toContain('Avoid gloss, readable text, logos.')
  })
})

describe('같이 정한 것(2차) — 결정 11 네 샷 시트의 칸별 장면 글자 줄', () => {
  it('네 샷 시트 지시문은 칸별 장면 글자 줄이 있으면 칸 번호와 함께 싣고, 그 줄의 말을 러프 칸의 말보다 먼저 따르라고 적는다 — 실사 그림체 · 다른 그림체 모두', () => {
    // 왜(오너 결정 11): 시트에는 샷 글이 없어 쪽지 "OPEN ME"가 글자 없는 쪽지가 됐다(1차 비교 보드) — 이야기에 적힌 글자를 칸마다 한 줄로 준다.
    for (const prompt of [photoGrid({ sceneWriting: [NOTE, null, '  '] }), otherGrid({ sceneWriting: [NOTE, null, '  '] })]) {
      expect(prompt).toContain(`${LIST_HEAD}\n    · Column 1: ${NOTE}`)
      expect(prompt).not.toMatch(/· Column [23]:/)
      expect(prompt).toContain(KEEP_FROM_LIST)
      expect(prompt.indexOf(LIST_HEAD)).toBeLessThan(prompt.indexOf('- No text drawn over the picture'))
    }
  })

  it('칸별 장면 글자 줄이 하나도 없는 네 샷 시트 지시문은 1차와 글자까지 같다 — 실사 그림체 · 다른 그림체 모두', () => {
    // 왜: 글자가 적힌 샷은 드물다 — 글자 없는 시트까지 지시문이 바뀌면 안 된다(정상 경로 고정).
    expect(photoGrid({ sceneWriting: [null, '', '  '] })).toBe(photoGrid())
    expect(otherGrid({ sceneWriting: [null, '', '  '] })).toBe(otherGrid())
    for (const prompt of [photoGrid(), otherGrid()]) {
      expect(prompt).toContain(KEEP_FROM_SHEET)
      expect(prompt).not.toContain('Scene writing from the story')
    }
  })
})

describe('혼자 정한 것(2차) — 칸별 장면 글자 줄을 샷 글에서 뽑는 법', () => {
  it('장면 글자 줄은 샷 글에서 쪽지 · 간판 · 화면 같은 물건 뒤에 "says · reads · labeled"와 따옴표 글이나 대문자 · 숫자 글이 오는 대목만 뽑는다', () => {
    // 왜(혼자 정한 것 r2-b): 이야기에 적힌 글자만 정확히 옮긴다 — 개발 사본 sh_01_01 샷 글 그대로의 예.
    expect(sceneWritingOfShot({ prompt: `Medium shot of Park Su-min in a brightly lit kitchen. She is smiling softly at ${NOTE}, her hand just touching the metallic door handle.` })).toBe(NOTE)
    expect(sceneWritingOfShot({ prompt: "A neon sign reading 'DON'T ENTER' flickers above the door." })).toBe("A neon sign reading 'DON'T ENTER'")
    expect(sceneWritingOfShot({ prompt: 'Her phone screen shows "911" in large digits.' })).toBe('Her phone screen shows "911"')
    expect(sceneWritingOfShot({ prompt: 'The letter, which reads "Come home", lies on the table.' })).toBe('The letter, which reads "Come home"')
    // "showing · displaying"은 따옴표 글이나 숫자일 때만 — 화면이 보여 주는 장면은 글자가 아니다.
    expect(sceneWritingOfShot({ prompt: 'She holds a black smartphone showing a red alert popup.' })).toBeNull()
    expect(sceneWritingOfShot({ prompt: 'A woman sits on the floor and dials 911.' })).toBeNull()
  })

  it('사람이 하는 말(따옴표 대사)은 장면 글자 줄로 뽑지 않는다', () => {
    // 왜(혼자 정한 것 r2-c): 대사가 화면 · 쪽지 글자로 그려지면 안 된다 — 글자를 지니는 물건이 앞에 있어야 뽑는다.
    expect(sceneWritingOfShot({ prompt: `She says "I'm sorry" and turns away.` })).toBeNull()
    expect(sceneWritingOfShot({ prompt: 'Mina reads "Chapter One" aloud, smiling.' })).toBeNull()
  })

  it('장면 글자 줄은 Director 에서 고친 글이 있으면 그 글에서만, 없으면 샷 글, 그것도 없으면 행동 글에서 뽑는다', () => {
    // 왜(혼자 정한 것 r2-a): 한 샷 길이 그리는 글과 같은 글이어야 한다 — 고친 글이 글자를 뺐으면 옛 샷 글에서 되살리지 않는다.
    const sign = "A sign on the door that says 'GO AWAY'"
    expect(sceneWritingOfShot({ director_prompt: `${sign}.`, prompt: `${NOTE}.` })).toBe(sign)
    expect(sceneWritingOfShot({ director_prompt: 'She opens the door.', prompt: `${NOTE}.` })).toBeNull()
    expect(sceneWritingOfShot({ director_prompt: null, prompt: null, action_description: `She looks at ${NOTE}.` })).toBe(NOTE)
  })

  it('한국어 글에서는 장면 글자 줄을 뽑지 않는다', () => {
    // 왜(혼자 정한 것 r2-d): 시트 지시문은 영어이고 시트 길에는 번역 단계가 없다 — 그 칸은 러프 칸의 말을 따른다.
    expect(sceneWritingOfShot({ director_prompt: "냉장고 문에 'OPEN ME'라고 적힌 쪽지가 붙어 있다.", prompt: `${NOTE}.` })).toBeNull()
  })

  it('한 샷에서 뽑는 대목은 둘까지이고, 대목이 140자를 넘으면 물건과 글자 사이의 말을 빼서 줄이되 글자는 자르지 않는다', () => {
    // 왜(혼자 정한 것 r2-e): 한 줄이 시트의 다른 지시를 밀어내지 않게 — 반쯤 잘린 글자는 그림에 틀린 글자로 그려진다.
    const three = "A sign reading 'EXIT' hangs over the door; a poster that says SALE covers the wall; a label that says HOT sits on the cup."
    expect(sceneWritingOfShot({ prompt: three })).toBe("A sign reading 'EXIT'; a poster that says SALE")
    const words = '"WELCOME HOME, DEAR TRAVELLER, REST HERE AWHILE AND BE AT PEACE"'
    expect(sceneWritingOfShot({ prompt: `The old wooden sign hanging on the far wall beside the narrow staircase reads ${words}.` })).toBe(`The old wooden sign reads ${words}`)
  })
})

// ── 검토 뒤 고침(rev-other-r2 3절: 중간 1 · 낮음 3 · 낮음 4, 리드 12/1 오후) ─────────────────────
// 저장소의 경량 그림체 분석 결과 그대로(.claude/docs/2026-10-08/facet-presets/presets/watercolor/lite/fragments.json negative).
const LITE_AVOID = 'Avoid gouache, ink-and-wash line art, photorealistic still life, black outlines, flat cel fills, hard drop shadows, extra hatching, fine leaf veins, extra props, photographic noise, readable text or logos, no speed lines.'
const SAME_OBJECT_EXCEPTION = 'In a column it does not list, an object that the list names for another column keeps the listed words.'

describe('검토 뒤 고침 — 결정 9 · 11 의 빈틈', () => {
  it('올린 그림체의 "피할 것"이 "readable text or logos"처럼 묶여 있어도 읽히는 글자 부분만 빼고 로고는 남긴다', () => {
    // 왜(검토 중간 1): 경량 분석기의 실제 결과가 이 꼴이라, 쉼표 항목만 보면 [시작] 실사 시트에 글자 금지가 그대로 실려 결정 9 가 그 그림체에 걸리지 않았다.
    const prompt = otherGrid({ styleAnchors: 'soft wash', styleAvoid: LITE_AVOID })
    expect(prompt).toContain('- Avoid gouache, ink-and-wash line art, photorealistic still life, black outlines, flat cel fills, hard drop shadows, extra hatching, fine leaf veins, extra props, photographic noise, logos, no speed lines.')
    expect(prompt).not.toMatch(/readable text/)
    // "and"로 묶여도 · 앞말(any)이 붙어도 글자 쪽만 뺀다 — 워터마크 · 서명은 남는다.
    expect(otherGrid({ styleAnchors: 'soft wash', styleAvoid: 'Avoid gloss, readable text and logos, watermarks.' })).toContain('- Avoid gloss, logos, watermarks.')
    expect(otherGrid({ styleAnchors: 'soft wash', styleAvoid: 'Avoid any readable text, signatures.' })).toContain('- Avoid signatures.')
  })

  it('이름이나 사람이 주어인 말은 물건 뒤에 와도 장면 글자 줄로 뽑지 않는다', () => {
    // 왜(검토 낮음 3): "The phone rings, Liam says …"가 화면 글자로 뽑혀 리암의 대사가 휴대폰 화면에 그려질 수 있었다 — 물건이 지닌 글자만 뽑는다.
    expect(sceneWritingOfShot({ director_prompt: 'The phone rings, Liam says "Hello?"' })).toBeNull()
    expect(sceneWritingOfShot({ director_prompt: 'A sign by the road, the old man reading DANGER aloud.' })).toBeNull()
    expect(sceneWritingOfShot({ director_prompt: 'A sign by the road with the old man reading DANGER aloud.' })).toBeNull()
    // 물건이 지닌 글자는 그대로 뽑는다.
    expect(sceneWritingOfShot({ director_prompt: 'The note on the fridge reads OPEN ME.' })).toBe('The note on the fridge reads OPEN ME')
  })

  it('네 샷 시트 지시문은 목록에 없는 칸에 목록이 적은 물건이 나오면 그 물건은 목록의 말을 따르라고 적어, 같은 칸에 다른 말을 시키지 않는다 — 실사 그림체 · 다른 그림체 모두', () => {
    // 왜(검토 낮음 4): 머리말은 "같은 물건은 모든 칸에서 같은 말", 마지막 줄은 "목록에 없는 칸은 러프 말"이라 sh_01_02 의 같은 쪽지(러프 "last note")에 두 말을 시켰다.
    for (const prompt of [photoGrid({ sceneWriting: [NOTE, null] }), otherGrid({ sceneWriting: [NOTE, null] })]) {
      expect(prompt).toContain(`${KEEP_FROM_LIST} ${SAME_OBJECT_EXCEPTION}`)
      expect(prompt).toContain('the same object keeps the same words in every column where it appears')
    }
    // 목록이 없는 시트는 1차 문장 그대로다.
    for (const prompt of [photoGrid(), otherGrid()]) expect(prompt).not.toContain(SAME_OBJECT_EXCEPTION)
  })
})

// ── 검토 뒤 고침 2(rev-other-r2 5-1: 사람 말 막이가 진짜 장면 글자까지 뺀다, 리드 12/1 저녁) ─────────────────
describe('검토 뒤 고침 2 — 사람 말 막이가 장면 글자까지 빼지 않게 (rev-other-r2 5-1)', () => {
  it('쪽지 · 간판 뒤에 "from Mom" · "above Joe\'s Diner"처럼 누가 남긴 것인지 · 어디 있는지 말하는 이름이나, 쉼표로 끼운 짧은 꾸밈말(", crumpled,")이 있으면 그 글자는 물건의 글자로 보고 장면 글자 줄로 뽑는다', () => {
    // 왜(검토 5-1): 사람 말 막이(b2485af6)가 "엄마가 남긴 쪽지" · "식당 위 간판" 같은 흔한 꼴까지 빼서, 그 칸은 러프 말만 따라 글자 없는 쪽지로 그려졌다.
    expect(sceneWritingOfShot({ director_prompt: 'A note from Mom says I LOVE YOU.' })).toBe('A note from Mom says I LOVE YOU')
    expect(sceneWritingOfShot({ director_prompt: "A sign above Joe's Diner reads OPEN." })).toBe("A sign above Joe's Diner reads OPEN")
    expect(sceneWritingOfShot({ director_prompt: 'A small note, crumpled, says HELP.' })).toBe('A small note, crumpled, says HELP')
    // 이름 대신 사람을 가리키는 말이어도 같다.
    expect(sceneWritingOfShot({ director_prompt: 'A letter from her mom reads COME HOME.' })).toBe('A letter from her mom reads COME HOME')
  })

  it('물건 뒤 쉼표 다음에 이름 · 사람이 오거나, 이름 · 사람 바로 뒤에 "reading · saying"이 오면 그 글자는 사람이 하는 말로 보고 장면 글자 줄로 뽑지 않는다', () => {
    // 왜(검토 5-1 · 3절 낮음 3): 위 고침이 대사를 다시 화면 글자로 뽑으면 안 된다 — "with Liam reading DANGER aloud"는 리암이 소리 내어 읽는 것이다.
    expect(sceneWritingOfShot({ director_prompt: 'The phone rings, Liam says "Hello?"' })).toBeNull()
    expect(sceneWritingOfShot({ director_prompt: 'A sign by the road, the old man reading DANGER aloud.' })).toBeNull()
    expect(sceneWritingOfShot({ director_prompt: 'A sign by the road with Liam reading DANGER aloud.' })).toBeNull()
  })
})
