// 홈 화면에 추가(설치) 권유 — 언제 · 어떤 안내를 띄울지 (오너 2026-12-01 모바일 시안 v0.8).
//   휴대폰으로 다른 날 다시 들어오면 권한다. 첫 방문 · PC · 이미 설치한 앱 · [나중에] 뒤 2주는 권하지 않는다.
//   안드로이드는 브라우저 설치 창을 대신 띄우고, 아이폰은 공유 단추 따라 하기, 앱 안 브라우저(카톡 등)는 다른 브라우저로 열기 안내.
//   약속: tests/mobile/install-prompt.test.ts

export type InstallPlatform = 'android' | 'ios' | 'in-app' | 'desktop'
export type InstallPromptKind = 'android' | 'ios' | 'in-app'

export const INSTALL_SNOOZE_MS = 14 * 24 * 60 * 60 * 1000
/** 들른 날은 최근 몇 개만 기억한다 — 두 날만 있으면 되니 길게 쌓을 까닭이 없다. */
const MAX_VISIT_DAYS = 5

const IN_APP_RE = /KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|Line\/|DaumApps|everytimeApp/i
const IOS_RE = /iPhone|iPad|iPod/i
const ANDROID_RE = /Android/i

export function detectInstallPlatform(userAgent: string): InstallPlatform {
  if (IN_APP_RE.test(userAgent)) return 'in-app'
  if (IOS_RE.test(userAgent)) return 'ios'
  if (ANDROID_RE.test(userAgent)) return 'android'
  return 'desktop'
}

/** 그 사람 시계 기준의 날짜(YYYY-MM-DD). */
function localDay(ms: number): string {
  const d = new Date(ms)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

/** 오늘 들른 것을 적는다. 같은 날 여러 번은 한 번으로 친다. */
export function recordVisitDay(days: readonly string[], now: number): string[] {
  const today = localDay(now)
  const next = days.includes(today) ? [...days] : [...days, today]
  return next.slice(-MAX_VISIT_DAYS)
}

export interface InstallPromptInput {
  platform: InstallPlatform
  /** 홈 화면 앱(주소창 없는 창)으로 열렸나 */
  standalone: boolean
  visitDays: readonly string[]
  /** [나중에]를 누른 때(ms). 없으면 null */
  dismissedAt: number | null
  now: number
  /** Vercel 미리보기 주소인가 — 그러면 첫 방문에도 띄운다(오너 확인용, 2026-12-02). */
  previewDeploy?: boolean
}

export function decideInstallPrompt(input: InstallPromptInput): InstallPromptKind | null {
  if (input.platform === 'desktop') return null
  if (input.standalone) return null
  if (input.dismissedAt !== null && input.now - input.dismissedAt < INSTALL_SNOOZE_MS) return null
  if (!input.previewDeploy && new Set(input.visitDays).size < 2) return null
  return input.platform
}

/** 크롬이 넘겨주는 설치 창 묶음(beforeinstallprompt) 중 쓰는 부분. */
export interface DeferredInstallEvent {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

export async function runInstallPrompt(event: DeferredInstallEvent): Promise<'accepted' | 'dismissed'> {
  await event.prompt()
  const choice = await event.userChoice
  return choice.outcome
}
