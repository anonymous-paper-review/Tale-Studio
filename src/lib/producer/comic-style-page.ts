// 만화 그림체를 정할 쪽 고르기 — 지시문과 답 읽기(순수). 모델 호출은 comic-style-page-llm.ts (2026-12-20).
//   첫 쪽이 사람 없는 풍경이면 그림체 설명에 사람 그리는 법이 빠져 인물 그림이 모델 기본(애니풍)으로 흐른다(좀비 웹툰 QA).
//   인물과 그림체가 가장 잘 보이는 쪽을 고르게 하고, 고르지 못하면 호출부가 첫 쪽을 쓴다. 약속: tests/producer/comic-style-page.test.ts

/** 쪽마다 그림 값이 든다 — 앞쪽 몇 장이면 인물이 나온다. */ // i18n-ok: 모델 지시문
export const MAX_STYLE_PAGE_CANDIDATES = 8

export function buildStylePagePrompt(count: number): string {
  return [
    `위 그림 ${count}장은 한 만화의 쪽들이다(순서대로 1쪽 ~ ${count}쪽).`, // i18n-ok: 모델 지시문
    '이 만화의 그림체를 영상의 기준으로 삼으려 한다. 주요 인물이 크고 또렷하게 나오고(얼굴 · 몸 · 옷이 보이는), 이 만화의 그림체가 가장 잘 드러나는 쪽 하나를 골라라.', // i18n-ok: 모델 지시문
    '사람이 없는 풍경 쪽, 글자만 있는 쪽, 표지 · 안내 쪽은 고르지 않는다.', // i18n-ok: 모델 지시문
    '답은 쪽 번호 숫자 하나만 쓴다.', // i18n-ok: 모델 지시문
  ].join('\n')
}

/** 1 ~ count 사이 번호가 정확히 하나일 때만 0부터 센 순서. 아니면 null. */ // i18n-ok: 모델 지시문
export function parseStylePagePick(text: string, count: number): number | null {
  const numbers = [...new Set((text.match(/\d+/g) ?? []).map(Number))]
  if (numbers.length !== 1) return null
  const n = numbers[0]
  return n >= 1 && n <= count ? n - 1 : null
}
