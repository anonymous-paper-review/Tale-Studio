// Writer 엔진 — 2026-12-01 V2 엔진을 지웠다(오너 결정 1 "V2 엔진 코드를 지운다. 저장된 V2 샷을 읽는 부분만 남긴다").
//   새 실행은 늘 'v1' 이다(시작 라우트가 요청의 엔진을 읽지 않는다). 'v2' 는 예전(2026-08) 실행 기록에만 남아 있다
//   (운영: 회사 계정 프로젝트 1개). 여기는 그 기록을 알아보는 것만 둔다 — 고르기 · 브라우저 저장값 · 이름표는 지웠다.
//   약속: tests/writer/v2-retired.test.ts · tests/writer/engine-v1-only.test.ts

/** 실행 기록에 적힌 엔진. 누락된 구형 실행은 V1 로 읽는다. */
export type WriterEngine = 'v1' | 'v2'

/** 예전 V2 엔진으로 만든 실행 기록인가 — 산문 본문이 없고(화면은 저장된 씬 요약으로 본다), 다시 돌리지 않는다. */
export function isRetiredV2Run(input: { writerEngine?: unknown } | null | undefined): boolean {
  return input?.writerEngine === 'v2'
}
