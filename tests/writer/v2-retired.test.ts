// Writer V2 엔진을 지운 뒤에도 예전 V2 실행 기록은 안전하게 읽히고 다시 돌지 않으며, V2 를 고르고 · 적용하고 · 보던 길은 없다 (2026-12-01 오너 결정 1)
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  activeRun: vi.fn(),
  saveRunState: vi.fn(),
  markFailed: vi.fn(),
  resumeFailedRun: vi.fn(),
  dramaturgy: vi.fn(),
  fetch: vi.fn(),
  after: vi.fn(),
  scheduled: [] as unknown[],
}))

vi.mock('next/server', async (importOriginal) => ({ ...(await importOriginal<typeof import('next/server')>()), after: m.after }))
vi.mock('@/lib/supabase/auth', () => ({ getUser: async () => ({ id: 'u1' }) }))
vi.mock('@/lib/generation-jobs', () => ({ userOwnsProject: async () => true, getGenerationJobById: async () => null, STALE_QUEUED_MS: 3_600_000 }))
vi.mock('@/lib/api/guard', () => ({ requireProjectAccess: vi.fn(async (_req: Request, projectId: string) => ({ ok: true, projectId })) }))
// 미리 보기가 함께 읽는 표(프로젝트 언어 · 인물 · 모습 · 배경)는 비어 있다.
vi.mock('@/lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: () => {
      const query: Record<string, unknown> = {
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve: (r: { data: unknown[]; error: null }) => unknown) => resolve({ data: [], error: null }),
      }
      for (const name of ['select', 'eq', 'in', 'order', 'limit', 'lt']) query[name] = () => query
      return query
    },
  },
}))
vi.mock('@/lib/writer/run-store', () => ({
  getActiveRun: m.activeRun,
  saveRunState: m.saveRunState,
  markFailed: m.markFailed,
  markCompleted: vi.fn(),
  markAwaiting: vi.fn(),
  advanceProjectStageAfterWriter: vi.fn(),
  resumeFailedRun: m.resumeFailedRun,
  listStalledRunningProjects: vi.fn(),
}))
vi.mock('@/lib/writer/debug-events', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/writer/debug-events')>()),
  recordWriterObservabilityEvent: vi.fn(async () => undefined),
}))
vi.mock('@/lib/writer/logger', () => ({
  PipelineLogger: class PipelineLogger {
    async init() {}
    async flushRawLlm() {}
    async markStage() {}
    async saveLlmCall() {}
    async saveStage() {}
  },
  makeProjectId: () => 'p',
}))
// V1 단계는 하나도 돌면 안 된다 — 맨 앞 단계(드라마투르그)가 불리는지 본다.
vi.mock('@/lib/writer/pipeline/stages/s0_dramaturgy', () => ({ runDramaturgySafe: m.dramaturgy }))
vi.mock('@/lib/writer/pipeline/stages/s1_structure', () => ({ runNarrativeStructure: vi.fn() }))
vi.mock('@/lib/writer/pipeline/stages/s1s3_merged', () => ({ runStructureScenesMerged: vi.fn() }))
vi.mock('@/lib/writer/pipeline/stages/s3_scenes', () => ({ runScenes: vi.fn(), mergeOpenCast: vi.fn(), mergeOpenWorld: vi.fn(), normalizeSceneLocations: vi.fn() }))
vi.mock('@/lib/writer/pipeline/stages/c_validation_1', () => ({ runStoryCheck: vi.fn() }))
vi.mock('@/lib/writer/pipeline/stages/v0_visual', () => ({ runVisualIdentity: vi.fn() }))
vi.mock('@/lib/writer/pipeline/stages/v1_act_arc', () => ({ runActVisualArc: vi.fn() }))
vi.mock('@/lib/writer/pipeline/stages/v2_design', () => ({ runV2Design: vi.fn() }))
vi.mock('@/lib/writer/pipeline/stages/v3_scene_plan', () => ({ runSceneCinematography: vi.fn() }))
vi.mock('@/lib/writer/pipeline/stages/decoupage', () => ({ runDecoupage: vi.fn(), runtimeFitCap: vi.fn() }))
vi.mock('@/lib/writer/pipeline/stages/v4_shots', () => ({ runShotDesign: vi.fn() }))
vi.mock('@/lib/writer/pipeline/stages/c_application_2', () => ({ runShotCheck: vi.fn() }))
vi.mock('@/lib/writer/pipeline/stages/v5_prompts', () => ({ runRenderPrompts: vi.fn() }))
vi.mock('@/lib/writer/pipeline/stages/dialogue', () => ({ runDialogue: vi.fn(), toDialogueTrack: vi.fn() }))
vi.mock('@/lib/writer/pipeline/util/infer_v3', () => ({ inferSceneCinematographyFromShots: vi.fn(() => []) }))
vi.mock('@/lib/writer/pipeline/util/persist_design_tokens', () => ({ persistDesignTokens: vi.fn() }))
vi.mock('@/lib/writer/pipeline/util/persist_manifest', () => ({ persistAssetsToDb: vi.fn(), persistShotsToDb: vi.fn(), persistSceneStagesToDb: vi.fn(), persistSceneLedgersToDb: vi.fn() }))
vi.mock('@/lib/writer/pipeline', () => ({
  resolveModels: vi.fn(() => ({ S: { provider: 'mock' }, V: { provider: 'mock' }, C: { provider: 'mock' } })),
  resolveSkip: vi.fn(() => ({ validation1: false })),
  emptyC1Report: vi.fn(() => ({})),
}))
vi.mock('@/lib/writer/llm/raw_collector', () => ({
  getPendingRawCalls: vi.fn(() => []),
  getUsageTotals: vi.fn(() => ({ calls: 0, inputTokens: 0, outputTokens: 0, inputChars: 0, outputChars: 0, rateLimitHits: 0 })),
}))
vi.mock('@/lib/artist/draft-trigger', () => ({ triggerAssetDrafts: vi.fn() }))

import { NextRequest } from 'next/server'
import { POST as resumePost } from '@/app/api/writer/resume/route'
import { GET as previewGet } from '@/app/api/writer/preview/[projectId]/route'
import * as steps from '@/lib/writer/pipeline/steps'
import { proseRunState } from '@/lib/prose/busy'

/** 예전(2026-08) V2 엔진으로 만든 실행 기록 — 입력에 V2 표시, V1 산문 칸은 없고 V2 결과 묶음만 있다(운영 090042eb 와 같은 모양). */
const v2Run = (status: 'running' | 'failed' | 'completed') => ({
  id: 'run-1',
  project_id: 'p1',
  status,
  current_stage: 'v2SemanticUnits',
  completed_units: status === 'completed' ? 1 : 0,
  state_version: 5,
  error: status === 'failed' ? 'v2 call failed' : null,
  updated_at: new Date(Date.now() - 600_000).toISOString(),
  created_at: new Date(Date.now() - 900_000).toISOString(),
  state: {
    input: { story: '자판기 이야기', writerEngine: 'v2', sceneGate: false },
    v2Package: { engine: 'v2', status: 'ready', units: [{ unit_id: 'u1' }], user_review: { required: false, status: 'accepted' } },
  },
})
const json = { 'Content-Type': 'application/json' }
const resume = async () => (await (await resumePost(new NextRequest('http://localhost/api/writer/resume', { method: 'POST', body: JSON.stringify({ projectId: 'p1' }), headers: json }))).json()).data
const preview = async () => (await previewGet(new NextRequest('http://localhost/api/writer/preview/p1?locale=ko'), { params: Promise.resolve({ projectId: 'p1' }) })).json()
/** 다음 단계 호출(/api/writer/step)을 띄운 프로젝트 — 띄운 차례대로. */
const stepCalls = async () => {
  await Promise.all(m.scheduled)
  return m.fetch.mock.calls.filter(([url]) => String(url).endsWith('/api/writer/step')).map(([, init]) => JSON.parse(String((init as RequestInit).body)).projectId)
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
  for (const fn of [m.activeRun, m.saveRunState, m.markFailed, m.resumeFailedRun, m.dramaturgy, m.fetch, m.after]) fn.mockReset()
  m.scheduled = []
  m.saveRunState.mockResolvedValue(6)
  m.resumeFailedRun.mockResolvedValue(true)
  m.fetch.mockImplementation(async () => new Response('{}'))
  m.after.mockImplementation((task: () => Promise<void>) => {
    m.scheduled.push(task())
  })
  vi.stubGlobal('fetch', m.fetch)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('V2 엔진은 없다', () => {
  // 왜: 결정 1 "V2 엔진 코드를 지운다" — 관리자 실험용 길(V2 단계 · 엔진 확인 · V2 적용 · V2 검토)이 남아 있으면 누군가 다시 V2 를 돌릴 수 있다.
  it('V2 를 만들고 · 고르고 · 적용하고 · 검토하던 길(V2 단계 · 엔진 확인 · V2 적용 · V2 검토 주소)이 없다', () => {
    expect('WRITER_V2_STEPS' in steps).toBe(false)
    for (const route of ['src/app/api/writer/engine/route.ts', 'src/app/api/writer/v2/apply/route.ts', 'src/app/api/writer/v2/review/route.ts']) {
      expect(existsSync(route), route).toBe(false)
    }
  })

  // 왜: 결정 1 "그 회사 프로젝트(운영 090042eb)는 콘티의 V2 탭만 사라지고" — V2 결과를 보이던 탭과 그 화면을 그리는 곳이 없어야 한다.
  it('예전 V2 실행만 있는 프로젝트의 콘티에도 V2 탭이 없다', () => {
    const drawers = sourceFiles(path.join(process.cwd(), 'src'))
      .filter((file) => /writer-v2-preview|<TabsTrigger value="v2"|setV2Available/.test(readFileSync(file, 'utf8')))
      .map((file) => path.relative(process.cwd(), file))
    expect(drawers).toEqual([])
  })
})

describe('예전 V2 실행 기록', () => {
  // 왜: 결정 1 "씬 · 샷 · Director 는 그대로" — V2 실행 기록에는 산문 본문이 없다. 지금처럼 저장된 씬 요약으로 보여야 Writer 산문이 비지 않는다.
  //   V2 탭이 쓰던 V2 결과 묶음은 볼 곳이 없어졌으니 내보내지 않는다.
  it('예전 V2 실행만 있는 프로젝트를 열면 Writer 산문은 저장된 씬 요약으로 보이고 V2 결과 묶음은 내보내지 않는다', async () => {
    m.activeRun.mockResolvedValue(v2Run('completed'))

    const body = await preview()

    expect(body).toMatchObject({ started: true, completed: true, engine: 'v2', scenes: [] })
    expect(body).not.toHaveProperty('v2Package')
    expect(body).not.toHaveProperty('v2Apply')
    expect(proseRunState({ preview: body, previewFailed: false })).toBe('none')
  })

  // 왜(혼자 정한 것): V2 단계가 없어졌다. 대신 V1 단계를 V2 기록 위에 돌리면 씬 확정 없이 새 씬 · 샷을 만들어 이미 있는 씬 · 샷을 덮고 AI 비용도 든다.
  //   실패한 예전 V2 실행에서 [이어서 다시 시도](화면 단추 · 채팅 도구)를 누를 때.
  it('실패한 예전 V2 실행은 [이어서 다시 시도]를 눌러도 다시 돌지 않고 실패 그대로 둔다', async () => {
    m.activeRun.mockResolvedValue(v2Run('failed'))

    expect(await resume()).toEqual({ action: 'noop', status: 'failed' })
    expect(m.resumeFailedRun).not.toHaveBeenCalled()
    expect(await stepCalls()).toEqual([])
  })

  // 왜(혼자 정한 것): 위와 같은 덮어쓰기를 깨우기 길(화면의 멈춤 깨우기 · 하루 한 번 서버 점검 · 다음 단계 호출)에서도 막는 한 자리다.
  //   도는 중으로 갇힌 예전 V2 실행도 실패로 끝나 화면이 기다림에 갇히지 않는다.
  it('도는 중으로 남은 예전 V2 실행을 깨우면 V1 단계를 돌리지 않고 실패로 끝낸다', async () => {
    m.activeRun.mockResolvedValue(v2Run('running'))

    const result = await steps.runWriterSteps('p1', { deadlineMs: Date.now() + 280_000 })

    expect(result).toEqual({ failed: true })
    expect(m.markFailed).toHaveBeenCalledOnce()
    expect(m.markFailed.mock.calls[0][0]).toBe('run-1')
    expect(String(m.markFailed.mock.calls[0][1])).toMatch(/Writer V2 was retired/)
    expect(m.dramaturgy).not.toHaveBeenCalled()
    expect(m.saveRunState).not.toHaveBeenCalled()
  })
})
