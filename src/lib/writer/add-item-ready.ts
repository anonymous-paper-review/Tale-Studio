// 샷 · 씬 더하기 창(add-item-dialog)의 [더하기] 단추를 켤 수 있나 — 순수. 약속: tests/writer/storyboard-add-shot.test.ts
//   자리를 골랐고 저장 중이 아니면 켠다. requireStory(Storyboard 보드의 [+ 샷 추가], 오너 2026-12-02 — Storyboard 가 열리면 Writer 콘티가 잠겨
//   이야기를 나중에 적을 곳이 없다)면 샷의 스토리도 적어야 한다. 콘티(잠기기 전)는 지금처럼 스토리 없이도 더하고 샷 창에서 나중에 적는다.

export function addItemReady(input: {
  /** 창 왼쪽에서 넣을 자리를 골랐다. */
  placed: boolean
  submitting: boolean
  mode: 'shot' | 'scene'
  requireStory: boolean
  /** 샷 스토리(액션) 칸의 글. */
  story: string
}): boolean {
  if (!input.placed || input.submitting) return false
  return !(input.requireStory && input.mode === 'shot' && !input.story.trim())
}
