// Writer 는 관리자 계정이어도 V1 한 가지로만 돌고, 화면 머리에 V1 · V2 엔진 고르기가 없다 (2026-12-01 오너 "ADMIN에만 뜨는 V1, V2 파이프라인 제거 (V2는 앞으로 폐기)")
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  user: vi.fn(), owns: vi.fn(), adminOwned: vi.fn(), createRun: vi.fn(), activeRun: vi.fn(), trigger: vi.fn(), after: vi.fn(),
}))

// 작은 가짜 DB — 읽기는 비어 있고, 쓰기는 성공한다.
function chain(table: string) {
  const entry = { table, op: 'select' }
  const result = () => {
    if (table === 'writer_runs' && entry.op === 'update') return { data: [{ id: 'run-1' }], error: null }
    return { data: entry.op === 'select' ? null : [], error: null }
  }
  const builder: Record<string, unknown> = {}
  for (const name of ['select', 'eq', 'is', 'order', 'limit', 'in']) builder[name] = () => builder
  for (const op of ['update', 'insert', 'upsert', 'delete']) builder[op] = () => { entry.op = op; return builder }
  builder.maybeSingle = async () => result()
  builder.single = async () => result()
  builder.then = (resolve: (v: unknown) => void, reject: (e: unknown) => void) => Promise.resolve(result()).then(resolve, reject)
  return builder
}

vi.mock('next/server', async (importOriginal) => ({ ...(await importOriginal<typeof import('next/server')>()), after: mocks.after }))
vi.mock('@/lib/supabase/auth', () => ({ getUser: mocks.user }))
vi.mock('@/lib/supabase/admin', () => ({ supabaseAdmin: { from: (table: string) => chain(table), rpc: async () => ({ error: null }) } }))
vi.mock('@/lib/generation-jobs', () => ({ userOwnsProject: mocks.owns }))
vi.mock('@/lib/writer/run-store', () => ({ createRun: mocks.createRun, getActiveRun: mocks.activeRun }))
vi.mock('@/lib/writer/pipeline/steps', () => ({ WRITER_TOTAL_UNITS: 15, WRITER_V2_TOTAL_UNITS: 1, triggerWriterStep: mocks.trigger }))
vi.mock('@/lib/admin', () => ({ isAdminOwnedProject: mocks.adminOwned }))
vi.mock('@/lib/writer/i18n/derive-en', () => ({ appearanceI18nFields: async (_id: string, appearance: string) => ({ appearance, appearance_native: appearance }), applyProducerI18n: async () => undefined }))
vi.mock('@/lib/writer/i18n/entity-names', () => ({ ensureEntityNamesEn: async () => undefined }))

import { POST } from '@/app/api/writer/start/route'

const genre = { genre: '드라마', tone: [], targetEmotion: [], runtime_seconds: 300, depth_level: 'D4', format: 'horizontal_16:9' }
// 이 시험을 위해 새로 지은 글 — 실제 작품이 아니다.
const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/writer/start', {
  method: 'POST',
  body: JSON.stringify({
    projectId: 'project-1', story: '두 아이가 다투고 화해하는 이야기', runtimeSeconds: 300, genre,
    cast: { characters: [{ character_id: 'jia', name: '지아', entity_type: 'person', appearance: '분홍 원피스' }] },
    backgrounds: { locations: [{ location_id: 'yard', name: '운동장', visual_description: '흙바닥', purpose: '다툼' }] },
    ...body,
  }),
  headers: { 'Content-Type': 'application/json' },
}))

/** 만든 실행 — 입력과 단계 수. */
const startedRun = () => {
  expect(mocks.createRun).toHaveBeenCalledOnce()
  const [projectId, input, units] = mocks.createRun.mock.calls[0]
  return { projectId, input, units }
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full))
    else if (/\.tsx?$/.test(entry)) out.push(full)
  }
  return out
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.user.mockResolvedValue({ id: 'user-admin', email: 'admin@tale.studio' })
  mocks.owns.mockResolvedValue(true)
  mocks.adminOwned.mockResolvedValue(true)
  mocks.activeRun.mockResolvedValue(null)
  mocks.createRun.mockResolvedValue({ id: 'run-1', state: {} })
})

describe('Writer 는 관리자 계정이어도 V1 으로만 돈다', () => {
  // 왜: 오너(12/1) "ADMIN에만 뜨는 V1, V2 파이프라인 제거" — 고르기는 관리자 소유 프로젝트의 Writer 콘티 머리 줄(러프 보드 · 대사 탭)에만 보였다.
  //   고르기는 화면이 열린 뒤 관리자 확인을 거쳐서야 나타나 정적 그리기로는 안 보인다 — 그래서 그 부품을 그리는 화면이 하나도 없는지 본다.
  it('관리자 계정이어도 Writer 콘티 화면 머리에 V1 · V2 엔진 고르기가 보이지 않는다', () => {
    const drawers = sourceFiles(path.join(process.cwd(), 'src'))
      .filter((file) => !file.endsWith(path.join('features', 'writer', 'writer-engine-picker.tsx')))
      .filter((file) => /from ['"]@\/features\/writer\/writer-engine-picker['"]|<WriterEnginePicker\b/.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(process.cwd(), file))
    expect(drawers).toEqual([])
  })

  // 왜: 오너(12/1) "V2는 앞으로 폐기" — 관리자도 고객과 같은 V1 으로만 돈다. V1 은 씬 스토리 확정 단계를 거친다.
  it('관리자 프로젝트에서 V2 로 시작해 달라는 요청이 와도 Writer 는 V1 으로 시작한다', async () => {
    const response = await post({ writerEngine: 'v2' })

    expect(response.status).toBe(200)
    const { projectId, input, units } = startedRun()
    expect(projectId).toBe('project-1')
    expect(input).toMatchObject({ writerEngine: 'v1', sceneGate: true })
    expect(units).toBe(15)
  })

  // 왜(혼자 정한 것): 배포 전부터 열려 있던 옛 화면이 예전에 고른 값을 보낼 수 있다 — 거절하면 사용자는 영문 모를 실패를 본다.
  //   예전에는 관리자가 아니면 V2 요청을 거절(403)했다.
  it('V2 로 시작해 달라는 요청은 관리자가 아니어도 거절하지 않고 V1 으로 시작한다', async () => {
    mocks.user.mockResolvedValue({ id: 'user-plain', email: 'someone@example.com' })
    mocks.adminOwned.mockResolvedValue(false)

    const response = await post({ writerEngine: 'v2' })

    expect(response.status).toBe(200)
    expect(startedRun().input).toMatchObject({ writerEngine: 'v1', sceneGate: true })
  })
})
