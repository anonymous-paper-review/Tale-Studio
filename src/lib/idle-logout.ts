// 유휴 자동 로그아웃(30분) 예외 계정 — 화면 모듈(use-idle-timeout 이 읽는다).
//   관리자 편의(2026-07-09, 사용자 요청) + 시연 계정(2026-10-27 오너 "promotion 계정도 자동 로그아웃 안 되게" — 화면을 보여 주는 동안
//   설명하느라 손을 놓으면 로그인 화면으로 튕겼다). 클라 UX 예외일 뿐 — 세션 자체는 Supabase JWT 만료/갱신이 관장한다.
//   트레이드오프: 예외 계정은 자리 비운 세션이 유휴로 끊기지 않는다(시연 계정은 외부와 비밀번호를 나눈다 — 시연 뒤 비밀번호 교체 권장).
import { isDemoAccountEmail } from '@/lib/demo-accounts'

const ADMIN_IDLE_EXEMPT_EMAILS = new Set(['admin@tale.studio'])

export function idleLogoutExempt(email: string | null | undefined): boolean {
  const normalized = email?.trim().toLowerCase() ?? ''
  if (!normalized) return false
  return ADMIN_IDLE_EXEMPT_EMAILS.has(normalized) || isDemoAccountEmail(normalized)
}

// ── 무조작 시계 (2026-12-20 좀비 웹툰 시험) ──────────────────────────────────────────────
//   AI가 그림 · 대본을 만드는 동안 30분 자동 로그아웃이 걸려 실사 그림이 멈췄다(화면이 보내는 그리기는 화면을 떠나면 멈춘다).
//   AI가 일하는 동안은 시계를 그 순간으로 계속 당겨 둔다 → 일이 끝난 때부터 다시 30분을 센다. 경고도 그때부터.

export const IDLE_LOGOUT_MS = 30 * 60 * 1000
export const IDLE_WARNING_MS = 25 * 60 * 1000

export interface IdleClock {
  /** 마지막으로 손을 댄(또는 AI 작업을 본) 때(epoch ms). */
  idleSince: number
  /** 이번 무조작 구간에서 경고를 이미 띄웠다. */
  warned: boolean
}

export function nextIdleClock(
  clock: IdleClock,
  input: { now: number; aiWorking: boolean },
): { clock: IdleClock; action: 'none' | 'warn' | 'logout' } {
  if (input.aiWorking) return { clock: { idleSince: input.now, warned: false }, action: 'none' }
  const idle = input.now - clock.idleSince
  if (idle >= IDLE_LOGOUT_MS) return { clock, action: 'logout' }
  if (idle >= IDLE_WARNING_MS && !clock.warned) return { clock: { ...clock, warned: true }, action: 'warn' }
  return { clock, action: 'none' }
}

/** AI가 일하는 중인가 — 멈추지 않은 생성 작업이 있거나, AI 잠금 화면(AiBusyOverlay · ai-busy-store 의 표)이 떠 있다(씬 · 샷 나누기 · 러프 · 산문 쓰기). */
export function aiWorkInProgress(input: { activeJobs: ReadonlyArray<{ cancelledAt?: string | null }>; holds: number }): boolean {
  return input.holds > 0 || input.activeJobs.some((job) => !job.cancelledAt)
}
