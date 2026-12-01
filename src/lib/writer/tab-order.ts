// Storyboard(id writer) 화면 탭 순서 — 러프 스토리보드 · 대사. Alt+←/→ 순환과 슬라이드 방향의 기준.
//   마스터 시트 탭은 2026-10-20 오너 지시로 없앴다 — 마스터 시트는 [내보내기] 메뉴에서 받는다(lib/export/master-sheet).
//   예전 V2 프로젝트의 맨 앞 'v2' 탭은 2026-12-01 V2 엔진과 함께 없앴다(오너 결정 1).
//   약속: tests/writer/ui-store.test.ts · tests/writer/tabs.test.ts
import type { WriterTab } from '@/stores/writer-ui-store'

export function writerTabOrder(): readonly WriterTab[] {
  return ['storyboard', 'dialogue']
}
