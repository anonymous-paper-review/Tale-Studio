'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { translate } from '@/lib/i18n'
import { useLocaleStore } from '@/stores/locale-store'
import { useProjectStore } from '@/stores/project-store'
import { activeJobsSnapshot } from '@/lib/generation-queue'
import { aiWorkInProgress, idleLogoutExempt, nextIdleClock, type IdleClock } from '@/lib/idle-logout'
import { useAiBusyStore } from '@/stores/ai-busy-store'
import { signOutHere } from '@/lib/signed-in-reset'

// 30분 무조작 자동 로그아웃(25분에 경고). 예외 계정 목록은 src/lib/idle-logout.ts 한 곳.
// 2026-12-20: AI가 그림 · 대본을 만드는 동안에는 로그아웃하지 않고, 끝난 때부터 다시 센다(nextIdleClock) —
//   실사 그림 140장을 기다리던 중 30분째 로그아웃돼 남은 그림이 멈췄다(좀비 웹툰 시험).
const CHECK_EVERY_MS = 15_000

export function useIdleTimeout() {
  const router = useRouter()

  useEffect(() => {
    const supabase = createClient()
    let disposed = false
    let clock: IdleClock = { idleSince: Date.now(), warned: false }
    let interval: ReturnType<typeof setInterval> | null = null
    let loggingOut = false
    const events = ['mousemove', 'keydown', 'mousedown', 'touchstart'] as const

    const touch = () => {
      clock = { idleSince: Date.now(), warned: false }
    }

    const check = async () => {
      if (loggingOut) return
      const aiWorking = aiWorkInProgress({
        activeJobs: activeJobsSnapshot(useProjectStore.getState().projectId),
        holds: useAiBusyStore.getState().tokens.length,
      })
      const step = nextIdleClock(clock, { now: Date.now(), aiWorking })
      clock = step.clock
      if (step.action === 'warn') {
        const locale = useLocaleStore.getState().locale
        toast.warning(translate(locale, 'Your session is about to expire'), {
          description: translate(locale, "You'll be automatically logged out after 5 minutes of inactivity."),
          duration: 10_000,
        })
      } else if (step.action === 'logout') {
        loggingOut = true
        // 이 탭의 로그아웃 — 스튜디오를 비우는 쪽이 목록으로 보내지 않고 여기서 /login 으로 간다(signed-in-reset).
        await signOutHere(() => supabase.auth.signOut())
        router.push('/login')
      }
    }

    // 현재 로그인 계정이 예외 목록이면 시계 · 리스너를 아예 가동하지 않는다(= 자동 로그아웃 없음).
    void supabase.auth.getUser().then(({ data }) => {
      if (disposed) return
      if (idleLogoutExempt(data.user?.email)) return
      events.forEach((e) => window.addEventListener(e, touch, { passive: true }))
      touch()
      interval = setInterval(() => void check(), CHECK_EVERY_MS)
    })

    return () => {
      disposed = true
      events.forEach((e) => window.removeEventListener(e, touch))
      if (interval) clearInterval(interval)
    }
  }, [router])
}
