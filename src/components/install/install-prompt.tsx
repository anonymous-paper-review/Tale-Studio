'use client'

// 홈 화면에 추가 권유 창 (모바일 시안 v0.8 · 2026-12-02) — 휴대폰 화면 아래에서 올라오는 창 하나.
//   언제 띄울지는 lib/install/install-prompt 가 정하고, 여기는 보이기만 한다. 로그인한 사람만 보는 프로젝트 목록에 붙는다.
//   안드로이드: 크롬이 넘겨준 설치 창을 [홈 화면에 추가]로 바로 띄운다(못 받았으면 메뉴 따라 하기).
//   아이폰: 공유 단추 → 홈 화면에 추가 따라 하기. 앱 안 브라우저(카톡 등): 다른 브라우저로 열기부터.
//   약속: tests/mobile/install-prompt.test.ts

import { useEffect, useState } from 'react'
import { EllipsisVertical, Share } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useT } from '@/lib/i18n'
import {
  decideInstallPrompt,
  detectInstallPlatform,
  recordVisitDay,
  runInstallPrompt,
  type DeferredInstallEvent,
  type InstallPromptKind,
} from '@/lib/install/install-prompt'

const VISITS_KEY = 'tale.install.visits'
const DISMISSED_KEY = 'tale.install.dismissedAt'

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // 저장이 막힌 브라우저(사생활 보호 창 등)는 다음에 또 물을 뿐이다.
  }
}

function isStandalone(): boolean {
  const nav = window.navigator as Navigator & { standalone?: boolean }
  return window.matchMedia?.('(display-mode: standalone)').matches === true || nav.standalone === true
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-3 rounded-[12px] bg-side-raised px-3 py-2.5 text-label text-foreground">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary font-num text-meta font-semibold text-primary-foreground">
        {n}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
    </li>
  )
}

export function InstallPrompt() {
  const t = useT()
  const [kind, setKind] = useState<InstallPromptKind | null>(null)
  const [deferred, setDeferred] = useState<DeferredInstallEvent | null>(null)
  const [manualAndroid, setManualAndroid] = useState(false)

  useEffect(() => {
    const now = Date.now()
    const visits = recordVisitDay(readJson<string[]>(VISITS_KEY, []), now)
    writeJson(VISITS_KEY, visits)
    const decided = decideInstallPrompt({
      platform: detectInstallPlatform(window.navigator.userAgent),
      standalone: isStandalone(),
      visitDays: visits,
      dismissedAt: readJson<number | null>(DISMISSED_KEY, null),
      now,
      previewDeploy: process.env.NEXT_PUBLIC_VERCEL_ENV === 'preview',
    })
    setKind(decided)

    // 크롬은 설치할 수 있을 때 이 신호를 한 번 보낸다. 받아 두었다가 [홈 화면에 추가]에서 띄운다.
    const onBeforeInstall = (e: Event) => {
      e.preventDefault()
      setDeferred(e as unknown as DeferredInstallEvent)
    }
    const onInstalled = () => setKind(null)
    window.addEventListener('beforeinstallprompt', onBeforeInstall)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [])

  if (!kind) return null

  const later = () => {
    writeJson(DISMISSED_KEY, Date.now())
    setKind(null)
  }

  const install = async () => {
    if (!deferred) {
      setManualAndroid(true)
      return
    }
    const outcome = await runInstallPrompt(deferred)
    setDeferred(null)
    if (outcome === 'accepted') setKind(null)
    else later()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end bg-lobby/60" role="presentation" onClick={later}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="install-prompt-title"
        data-testid="install-prompt"
        onClick={(e) => e.stopPropagation()}
        className="w-full rounded-t-[22px] bg-side px-5 pb-[calc(20px+env(safe-area-inset-bottom))] pt-3"
      >
        <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-side-raised" aria-hidden />

        {kind === 'android' && !manualAndroid ? (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element -- 사이트 아이콘 한 장, 최적화 불필요 */}
              <img src="/icon.png" alt="" className="size-12 shrink-0 rounded-[12px]" />
              <div className="min-w-0">
                <h2 id="install-prompt-title" className="text-body font-semibold text-foreground">
                  {t('Add Tale Studio to your home screen')}
                </h2>
                <p className="text-caption text-muted-foreground">{t('Open it like an app, straight to your projects.')}</p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" className="h-12 rounded-full" onClick={later}>
                {t('Later')}
              </Button>
              <Button className="h-12 rounded-full" onClick={() => void install()}>
                {t('Add to home screen')}
              </Button>
            </div>
          </div>
        ) : null}

        {kind === 'android' && manualAndroid ? (
          <div className="flex flex-col gap-3">
            <h2 id="install-prompt-title" className="text-body font-semibold text-foreground">
              {t('Add it from the browser menu')}
            </h2>
            <ol className="flex flex-col gap-2">
              <Step n={1}>
                {t('Tap the browser menu')} <EllipsisVertical className="inline size-4 align-text-bottom" aria-label={t('Menu')} />
              </Step>
              <Step n={2}>{t('Choose "Add to home screen"')}</Step>
            </ol>
            <Button variant="secondary" className="h-12 rounded-full" onClick={later}>
              {t('Got it')}
            </Button>
          </div>
        ) : null}

        {kind === 'ios' ? (
          <div className="flex flex-col gap-3">
            <h2 id="install-prompt-title" className="text-body font-semibold text-foreground">
              {t('Add it to your home screen in two taps')}
            </h2>
            <ol className="flex flex-col gap-2">
              <Step n={1}>
                {t('Tap the share button')} <Share className="inline size-4 align-text-bottom" aria-label={t('Share')} />
              </Step>
              <Step n={2}>{t('Choose "Add to Home Screen"')}</Step>
            </ol>
            <p className="text-caption text-muted-foreground">{t('Then open Tale Studio from your home screen.')}</p>
            <Button variant="secondary" className="h-12 rounded-full" onClick={later}>
              {t('Got it')}
            </Button>
          </div>
        ) : null}

        {kind === 'in-app' ? (
          <div className="flex flex-col gap-3">
            <h2 id="install-prompt-title" className="text-body font-semibold text-foreground">
              {t('Open it in your browser first')}
            </h2>
            <p className="text-label text-muted-foreground">
              {t('This in-app browser cannot add Tale Studio to your home screen.')}
            </p>
            <ol className="flex flex-col gap-2">
              <Step n={1}>{t('Tap the menu in the corner')}</Step>
              <Step n={2}>{t('Choose "Open in another browser"')}</Step>
            </ol>
            <Button variant="secondary" className="h-12 rounded-full" onClick={later}>
              {t('Got it')}
            </Button>
          </div>
        ) : null}
      </section>
    </div>
  )
}
