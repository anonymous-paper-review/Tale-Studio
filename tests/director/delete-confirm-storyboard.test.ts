// Director 스토리보드 보기에서도 Lumi 에게 한 지우기 부탁이 그 자리에서 확인 창을 띄우는지 검사한다
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('스토리보드 보기의 지우기 확인 창', () => {
  // 왜: 확인 창이 노드 보기 캔버스(CanvasInner) 안에만 붙어 있어, 스토리보드 보기에서는 Lumi 가 "확인 창에서 승인하면 지워져요"라고 해도
  //   창이 뜨지 않았고(개발 서버 재현 2026-12-01), 나중에 노드 보기로 바꾸면 그때 옛 부탁의 창이 떴다. 번호 당기기(오너 "밀거나 땡기기")도 막혔다.
  it('스토리보드 보기에서 Lumi 에게 샷을 지워 달라고 하면 그 보기에서 바로 지우기 확인 창이 뜬다', () => {
    const page = readFileSync('src/app/studio/director/page.tsx', 'utf8')
    // 노드 보기는 캔버스 안의 창을 쓰고, 스토리보드 보기는 바깥에 같은 창을 붙인다(한 번에 하나만 붙는다).
    expect(page).toMatch(/\{viewMode === 'storyboard' && <DeleteConfirmModal \/>\}/)
    const canvasInner = page.slice(page.indexOf('function CanvasInner()'))
    expect(canvasInner).toContain('<DeleteConfirmModal />')
  })
})
