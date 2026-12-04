// 휴대폰에서 큰 작업 창(샷 상세 · 인물 상세 · 샷 고치기)이 화면 밖으로 잘리지 않는지 검사한다 (오너 2026-12-02 스크린샷)
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (file: string) => readFileSync(file, 'utf8')

describe('휴대폰 큰 작업 창', () => {
  it('휴대폰에서 큰 작업 창은 화면 전체를 쓰고 옆으로 넘치지 않는다', () => {
    // 왜: Director 샷 상세가 휴대폰 폭보다 넓게 그려져 왼쪽이 잘렸다(오너 2026-12-02). 작은 확인 창은 지금처럼 가운데 작은 창.
    const dialog = read('src/components/ui/dialog.tsx')
    const work = dialog.slice(dialog.indexOf('const WORK_PHONE'), dialog.indexOf('\n', dialog.indexOf('const WORK_PHONE')))
    for (const cls of ['max-md:inset-0', 'max-md:max-w-none!', 'max-md:rounded-none', 'max-md:overflow-x-hidden', 'max-md:translate-x-0']) {
      expect(work).toContain(cls)
    }
    expect(dialog).toMatch(/frame === "work" && WORK_PHONE/)
  })

  it('휴대폰에서 Director 샷 상세는 두 칸으로 나누지 않고 위아래로 쌓는다', () => {
    // 왜: 두 칸(그림 | 고치기)을 휴대폰 폭에 나란히 두면 칸마다 글자가 세 글자씩 끊긴다.
    const detail = read('src/features/director/shot-detail/director-shot-detail.tsx')
    expect(detail).toMatch(/const contentLayout = phone \? 'panel' : layout/)
    expect(detail).toMatch(/<ShotImageTab [^>]*layout=\{contentLayout\}/)
    expect(detail).toMatch(/<ShotVideoTab [^>]*layout=\{contentLayout\}/)
  })
})
