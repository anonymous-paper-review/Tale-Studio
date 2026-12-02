'use client'

// 휴대폰 화면인가 — 폭이 768보다 좁으면 스튜디오를 휴대폰 틀로 그린다(모바일 시안 v0.8 · 2026-12-02).
//   값은 lib/studio-frame 의 PHONE_MAX_WIDTH 와 같다. 서버 그리기 · 창이 없는 곳에서는 PC 로 본다. 약속: tests/mobile/studio-shell.test.ts
import { useSyncExternalStore } from 'react'

const PHONE_QUERY = '(max-width: 767px)'

function phoneNow(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches
}

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
  const list = window.matchMedia(PHONE_QUERY)
  list.addEventListener('change', onChange)
  return () => list.removeEventListener('change', onChange)
}

export function usePhoneScreen(): boolean {
  return useSyncExternalStore(subscribe, phoneNow, () => false)
}
