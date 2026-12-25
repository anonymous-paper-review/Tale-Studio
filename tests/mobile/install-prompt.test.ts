// 휴대폰으로 들어온 사람에게 "홈 화면에 추가"를 언제 · 어떤 안내로 권하는지 검사한다 (오너 2026-12-01 모바일 시안 v0.8)
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  INSTALL_SNOOZE_MS,
  decideInstallPrompt,
  detectInstallPlatform,
  recordVisitDay,
  runInstallPrompt,
} from '@/lib/install/install-prompt'

const NOW = new Date('2026-12-02T09:00:00+09:00').getTime()
const DAY = 24 * 60 * 60 * 1000

const UA = {
  android: 'Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  kakao: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 10.9.0',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
}

const base = {
  platform: detectInstallPlatform(UA.android),
  standalone: false,
  visitDays: ['2026-11-30', '2026-12-02'],
  dismissedAt: null as number | null,
  now: NOW,
}

describe('홈 화면에 추가 권유 · 같이 정한 것', () => {
  it('휴대폰으로 처음 들어왔을 때는 권유하지 않는다', () => {
    // 왜: 아직 뭘 하는 곳인지 모르는 첫 방문에 창을 띄우면 화면을 막는다(시안 v0.7 "첫 방문에 바로 띄우지 않음").
    expect(decideInstallPrompt({ ...base, visitDays: ['2026-12-02'] })).toBeNull()
  })

  it('휴대폰으로 다른 날 다시 들어오면 홈 화면에 추가를 권한다', () => {
    // 왜: 다시 왔다는 건 계속 쓸 사람이라는 뜻 — 이때 권해야 알림(결정 2)을 받을 수 있다. 정상 경로 고정.
    expect(decideInstallPrompt(base)).toBe('android')
  })

  it('같은 날 여러 번 들어온 것은 다시 온 것으로 치지 않는다', () => {
    // 왜: 한 번 쓰는 동안 새로 고침이나 탭 이동만으로 "두 번째 방문"이 되면 첫 방문에 창이 뜬다.
    const days = recordVisitDay(recordVisitDay([], NOW), NOW + 60 * 1000)
    expect(days).toEqual(['2026-12-02'])
    expect(decideInstallPrompt({ ...base, visitDays: days })).toBeNull()
  })

  it('[나중에]를 누르면 2주 동안 다시 묻지 않는다', () => {
    // 왜: 거절한 사람에게 들어올 때마다 묻지 않는다. 2주가 지나면 한 번 더 묻는다.
    expect(INSTALL_SNOOZE_MS).toBe(14 * DAY)
    expect(decideInstallPrompt({ ...base, dismissedAt: NOW - 13 * DAY })).toBeNull()
    expect(decideInstallPrompt({ ...base, dismissedAt: NOW - 15 * DAY })).toBe('android')
  })

  it('안드로이드에서 [홈 화면에 추가]를 누르면 브라우저 설치 창을 바로 띄운다', async () => {
    // 왜: 안드로이드 크롬은 설치 창을 대신 띄울 수 있다 — 한 번 누르면 끝나야 한다. 정상 경로 고정.
    const prompt = vi.fn(async () => {})
    const event = { prompt, userChoice: Promise.resolve({ outcome: 'accepted' as const }) }
    await expect(runInstallPrompt(event)).resolves.toBe('accepted')
    expect(prompt).toHaveBeenCalledTimes(1)
  })

  it('아이폰 사파리에서는 "공유 단추 → 홈 화면에 추가" 따라 하기 안내를 보여 준다', () => {
    // 왜: 아이폰 사파리는 설치 창을 대신 띄울 수 없어서 사람이 직접 눌러야 한다.
    expect(decideInstallPrompt({ ...base, platform: detectInstallPlatform(UA.iphone) })).toBe('ios')
  })

  it('카톡처럼 앱 안의 브라우저로 열었으면 다른 브라우저로 열기부터 안내한다', () => {
    // 왜: 카톡 · 인스타 안 브라우저에서는 홈 화면에 추가가 아예 없다. 링크를 카톡으로 받아 여는 경우가 많다.
    expect(detectInstallPlatform(UA.kakao)).toBe('in-app')
    expect(decideInstallPrompt({ ...base, platform: 'in-app' })).toBe('in-app')
  })
})

describe('홈 화면에 추가 권유 · 혼자 정한 것', () => {
  it('이미 홈 화면 앱으로 열었으면 권유하지 않는다', () => {
    // 왜: 이미 설치한 사람에게 설치하라고 하면 고장처럼 보인다.
    expect(decideInstallPrompt({ ...base, standalone: true })).toBeNull()
  })

  it('PC에서는 권유하지 않는다', () => {
    // 왜: 이번 권유는 휴대폰용이다. PC 화면은 지금 그대로 둔다.
    expect(detectInstallPlatform(UA.mac)).toBe('desktop')
    expect(decideInstallPrompt({ ...base, platform: 'desktop' })).toBeNull()
  })

  it('로그인한 사람만 보는 프로젝트 목록에서만 권유한다', () => {
    // 왜: 소개 페이지 방문자는 아직 쓰는 사람이 아니다. 프로젝트 목록은 로그인해야 열린다.
    const projects = readFileSync('src/app/projects/page.tsx', 'utf8')
    expect(projects).toMatch(/<InstallPrompt\b/)
    const landing = readFileSync('src/app/page.tsx', 'utf8')
    expect(landing).not.toMatch(/InstallPrompt/)
  })

  it('홈 화면 앱 이름은 Tale Studio이고, 열면 프로젝트 목록에서 시작한다', async () => {
    // 왜: 홈 화면에서 열었을 때 소개 페이지가 아니라 바로 내 작업이 보여야 한다.
    const { default: manifest } = await import('@/app/manifest')
    const m = manifest()
    expect(m.name).toBe('Tale Studio')
    expect(m.start_url).toBe('/projects')
    expect(m.display).toBe('standalone')
  })

  it('홈 화면 앱 정보 파일은 로그인 없이도 열린다', () => {
    // 왜: 휴대폰 브라우저는 이 파일을 로그인 쿠키 없이 받아 간다. 로그인 화면으로 돌려보내면 홈 화면에 추가가 앱처럼 열리지 않는다.
    const middleware = readFileSync('src/middleware.ts', 'utf8')
    expect(middleware).toMatch(/pathname === '\/manifest\.webmanifest'/)
  })

  it('미리보기 주소에서는 첫 방문에도 권유 창을 띄워 바로 확인할 수 있다', () => {
    // 왜: 오너가 미리보기 주소로 휴대폰에서 확인할 때 다음 날까지 기다리지 않게(2026-12-02). 실제 사이트는 그대로 두 번째 날부터.
    expect(decideInstallPrompt({ ...base, visitDays: ['2026-12-02'], previewDeploy: true })).toBe('android')
    expect(decideInstallPrompt({ ...base, visitDays: ['2026-12-02'], previewDeploy: false })).toBeNull()
    const component = readFileSync('src/components/install/install-prompt.tsx', 'utf8')
    expect(component).toMatch(/previewDeploy: process\.env\.NEXT_PUBLIC_VERCEL_ENV === 'preview'/)
  })
})
