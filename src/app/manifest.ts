import type { MetadataRoute } from 'next'

// 홈 화면 앱 정보 (모바일 시안 v0.8 · 2026-12-02) — 홈 화면에서 열면 주소창 없이 프로젝트 목록부터.
//   색은 스튜디오 밖 바탕(globals.css --lobby)과 같다. 약속: tests/mobile/install-prompt.test.ts
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Tale Studio',
    short_name: 'Tale Studio',
    start_url: '/projects',
    scope: '/',
    display: 'standalone',
    // eslint-disable-next-line no-restricted-syntax -- 홈 화면 앱 정보 파일은 CSS 변수를 못 읽는다(--lobby 값)
    background_color: '#141312',
    // eslint-disable-next-line no-restricted-syntax -- 위와 같음
    theme_color: '#141312',
    icons: [
      { src: '/icon.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
  }
}
