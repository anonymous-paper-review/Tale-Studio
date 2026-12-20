// AI가 그림 · 대본을 만드는 동안에는 30분 무조작 자동 로그아웃을 하지 않고, 작업이 끝난 때부터 다시 30분을 센다
import { describe, expect, it } from 'vitest'
import { aiWorkInProgress, nextIdleClock, IDLE_LOGOUT_MS, IDLE_WARNING_MS } from '@/lib/idle-logout'

const MIN = 60_000
const start = { idleSince: 0, warned: false }

describe('자동 로그아웃과 AI 작업', () => {
  it('아무 작업 없이 30분 동안 손을 놓으면 로그아웃한다', () => {
    // 왜: 정상 경로 고정 — 자리를 비운 세션은 지금처럼 끊는다.
    expect(IDLE_LOGOUT_MS).toBe(30 * MIN)
    expect(nextIdleClock(start, { now: 30 * MIN, aiWorking: false }).action).toBe('logout')
    expect(nextIdleClock(start, { now: 29 * MIN, aiWorking: false }).action).not.toBe('logout')
  })

  it('25분 동안 손을 놓으면 곧 로그아웃된다고 한 번만 알린다', () => {
    // 왜: 정상 경로 고정 — 로그아웃 5분 전 경고.
    expect(IDLE_WARNING_MS).toBe(25 * MIN)
    const first = nextIdleClock(start, { now: 25 * MIN, aiWorking: false })
    expect(first.action).toBe('warn')
    expect(nextIdleClock(first.clock, { now: 26 * MIN, aiWorking: false }).action).toBe('none')
  })

  it('AI가 그림이나 대본을 만드는 동안에는 30분이 지나도 로그아웃하지 않고 경고도 띄우지 않는다', () => {
    // 왜: 2026-12-20 좀비 웹툰 시험 — 실사 그림 140장을 기다리다 30분째 로그아웃돼 남은 4장이 멈췄다.
    const step = nextIdleClock(start, { now: 45 * MIN, aiWorking: true })
    expect(step.action).toBe('none')
  })

  it('AI 작업이 끝나면 그때부터 다시 30분을 센다', () => {
    // 왜: 작업이 끝나자마자 튕기면 결과를 볼 틈이 없다 — 작업이 끝난 뒤에도 손을 놓은 채 30분이 지나야 끊는다.
    const during = nextIdleClock(start, { now: 45 * MIN, aiWorking: true })
    expect(nextIdleClock(during.clock, { now: 45 * MIN + 29 * MIN, aiWorking: false }).action).not.toBe('logout')
    const warnStep = nextIdleClock(during.clock, { now: 45 * MIN + 25 * MIN, aiWorking: false })
    expect(warnStep.action).toBe('warn')
    expect(nextIdleClock(warnStep.clock, { now: 45 * MIN + 30 * MIN, aiWorking: false }).action).toBe('logout')
  })

  it('만드는 중인 생성 작업이나 화면이 잡아 둔 AI 작업이 있으면 AI 작업 중으로 센다', () => {
    // 왜: 실사 그림 · 러프 · 인물 그림은 생성 작업으로, 씬 · 샷 나누기와 화면이 보내는 그리기는 화면이 잡아 둔 일로 보인다.
    expect(aiWorkInProgress({ activeJobs: [{ cancelledAt: null }], holds: 0 })).toBe(true)
    expect(aiWorkInProgress({ activeJobs: [], holds: 1 })).toBe(true)
    expect(aiWorkInProgress({ activeJobs: [], holds: 0 })).toBe(false)
  })

  it('화면에서 멈춘 작업만 남아 있으면 AI 작업 중으로 세지 않는다', () => {
    // 왜: 멈춘 작업은 fal 에서 끝날 때까지 목록에 남는다 — 그 때문에 자리 비운 세션이 끊기지 않으면 안 된다.
    expect(aiWorkInProgress({ activeJobs: [{ cancelledAt: '2026-12-20T08:00:00Z' }], holds: 0 })).toBe(false)
  })
})
