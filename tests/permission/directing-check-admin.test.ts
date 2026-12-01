// 러프 보드(지금은 Writer 콘티)의 연출 점검(Directing check)은 관리자 계정을 포함해 누구에게도 보내지 않는다 (2026-11-03 오너 "Directing Check는 관리자 계정 아니면 안 보이게" → 2026-12-01 오너 "연출 점검도 ADMIN에서 안 뜨게 하기")
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  getUserById: vi.fn(),
  access: { ok: true, projectId: '', userId: null as string | null, viaShare: false },
  run: {} as Record<string, unknown>,
}))

vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: { from: mocks.from, auth: { admin: { getUserById: mocks.getUserById } } },
}))
vi.mock('@/lib/api/guard', () => ({
  requireProjectAccess: vi.fn(async (_req: Request, projectId: string) => ({ ...mocks.access, projectId })),
}))
vi.mock('@/lib/generation-jobs', () => ({ STALE_QUEUED_MS: 600_000 }))

import { GET } from '@/app/api/writer/status/[projectId]/route'

const EMAILS: Record<string, string> = {
  'user-admin': 'admin@tale.studio',
  'user-plain': 'someone@example.com',
  'user-promo': 'promotion@talestudio.art',
}

function query() {
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    order: vi.fn(() => builder),
    limit: vi.fn(() => builder),
    in: vi.fn(() => builder),
    maybeSingle: vi.fn(async () => ({ data: mocks.run, error: null })),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(resolve({ data: [], error: null })),
  }
  return builder
}

async function statusAs(userId: string | null, viaShare = false) {
  mocks.access = { ok: true, projectId: '', userId, viaShare }
  const id = '8b0c6a2e-1f4d-4c1a-9a51-0d1f2e3c4b5a'
  const response = await GET(new Request(`http://localhost/api/writer/status/${id}`) as NextRequest, {
    params: Promise.resolve({ projectId: id }),
  })
  expect(response.status).toBe(200)
  return response.json()
}

describe('Storyboard 연출 점검은 관리자 계정을 포함해 누구도 보지 않는다', () => {
  beforeEach(() => {
    mocks.from.mockReset().mockImplementation(query)
    mocks.getUserById.mockReset().mockImplementation(async (id: string) => ({
      data: { user: EMAILS[id] ? { id, email: EMAILS[id] } : null },
      error: null,
    }))
    mocks.run = {
      engine: 'v1', status: 'completed', current_stage: 'done', completed_units: 15, total_units: 15,
      error: null, created_at: '2026-11-03T00:00:00Z', updated_at: '2026-11-03T00:10:00Z', timings: {},
      shot_issues: [
        { category: 'cinematography', severity: 'WARNING', location: 'scene_2/shot_3', message: '반응 샷이 없어요', suggestion: '반응 샷을 더하세요' },
        { category: 'continuity', severity: 'CRITICAL', location: 'scene_1', message: '감정이 끊겨요' },
      ],
    }
  })

  // 왜: 오너(11/3) "Directing Check는 관리자 계정 아니면 안 보이게" — 보드 위 연출 점검 띠는 이 응답이 있을 때만 그려진다.
  it('관리자 계정이 아니면 Storyboard 연출 점검을 보내지 않는다', async () => {
    const body = await statusAs('user-plain')
    expect(body.pipeline_completed).toBe(true)
    expect(body).not.toHaveProperty('directing_issues')
    expect(body).not.toHaveProperty('directing_issue_count')
  })

  // 왜: 시연 계정(promotion@)은 할당량만 면제일 뿐 관리자가 아니다 — 고객에게 보이는 화면과 같아야 한다.
  it('시연 계정에도 연출 점검을 보내지 않는다', async () => {
    const body = await statusAs('user-promo')
    expect(body).not.toHaveProperty('directing_issues')
  })

  // 왜: 공유 링크로 보는 사람은 로그인한 관리자가 아니다.
  it('공유 링크로 보는 사람에게도 연출 점검을 보내지 않는다', async () => {
    const body = await statusAs(null, true)
    expect(body).not.toHaveProperty('directing_issues')
  })

  // 왜: 관리자 계정이 읽기에 실패하면 관리자가 아닌 것으로 본다 — 숨겨야 할 것이 새는 쪽보다 안전하다.
  it('계정 정보를 읽지 못하면 연출 점검을 보내지 않는다', async () => {
    mocks.getUserById.mockImplementation(async () => ({ data: null, error: { message: 'auth down' } }))
    const body = await statusAs('user-unreadable')
    expect(body).not.toHaveProperty('directing_issues')
  })

  // 왜: 이 응답은 진행 중에 몇 초마다 다시 읽힌다 — 보낼 점검이 없을 때는 계정 확인으로 기다리게 하지 않는다(정상 경로 고정).
  it('파이프라인이 끝나기 전에는 계정을 확인하지 않고 연출 점검도 보내지 않는다', async () => {
    mocks.run.status = 'running'
    const body = await statusAs('user-admin-early')
    expect(body).not.toHaveProperty('directing_issues')
    expect(mocks.getUserById).not.toHaveBeenCalled()
  })

  // 왜: 오너(12/1) "연출 점검도 ADMIN에서 안 뜨게 하기" — 콘티 러프 보드 위 연출 점검 띠는 이 응답이 있을 때만 그려진다(11/3 관리자 한정도 이 자리에서 했다).
  //   보낼 것이 없으니 관리자인지 확인하러 계정을 읽지도 않는다. 실행 기록 안의 점검 결과는 그대로 남는다.
  it('관리자 계정에도 연출 점검을 보내지 않아 콘티 러프 보드에 띠가 뜨지 않는다', async () => {
    const body = await statusAs('user-admin')
    expect(body.pipeline_completed).toBe(true)
    expect(body).not.toHaveProperty('directing_issues')
    expect(body).not.toHaveProperty('directing_issue_count')
    expect(mocks.getUserById).not.toHaveBeenCalled()
  })

  // 왜: 오너 결정 2(12/1) — 서버가 보내지 않아 그려질 일이 없는 띠의 화면 코드 · 문구(영어 · 한국어) · 샷 이름 함수를 지운다.
  //   점검기 자체(실행 기록에 남기는 부분)는 결정 3 으로 그대로 둔다.
  it('콘티 러프 보드에는 연출 점검 띠를 그리는 코드와 문구가 없다', () => {
    expect(readFileSync('src/features/writer/rough-storyboard-view.tsx', 'utf8')).not.toMatch(/directing_issues|Directing check/)
    expect(readFileSync('src/lib/writer/use-writer-status.ts', 'utf8')).not.toMatch(/directing_issues/)
    expect(readFileSync('src/lib/i18n/messages-ko.ts', 'utf8')).not.toMatch(/Directing check|연출 점검:/)
    expect(readFileSync('src/lib/board-names.ts', 'utf8')).not.toMatch(/pipelineLocationName/)
  })
})
