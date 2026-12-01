// 기록 상자 안을 마지막으로 누른 때 — 상자 밑 화면(Director 노드 캔버스)이, 상자가 닫히며 사라진 자리로 떨어진 클릭을 가려내는 데 쓴다
//   (검토 hist2-review 2회차 F1, 2026-12-02). 칸을 누르면 상자가 닫히므로, 두 번 누르면(더블클릭) 둘째 클릭은 상자가 있던 자리 밑에 떨어질 수 있다.
//   상자는 한 번에 하나만 눌리니 화면 전체에 값 하나면 된다. 화면 안에서만 쓰고 저장하지 않는다.
//   약속: tests/director/history-box-double-click.test.ts

let pressedAt: number | null = null

/** 기록 상자 안을 눌렀다(칸 · 틈 어디든). */
export function markHistoryBoxPress(now: number = Date.now()): void {
  pressedAt = now
}

/** 기록 상자 안을 마지막으로 누른 뒤 지난 시간(ms). 누른 적이 없으면 null. */
export function msSinceHistoryBoxPress(now: number = Date.now()): number | null {
  return pressedAt === null ? null : now - pressedAt
}
