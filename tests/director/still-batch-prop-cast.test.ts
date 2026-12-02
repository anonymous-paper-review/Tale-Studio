// 실사 일괄 그리기가 인물 칸 · 모습 스냅샷에 소품 id 가 섞인 샷 때문에 통째로 멈추지 않는지(w1202 A — 운영에도 있던 409 영어 토스트) 검사한다
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  checkGenerationCapacity: vi.fn(),
  reserveGenerationJob: vi.fn(),
  confirmGenerationJobReceipt: vi.fn(),
  rejectGenerationJobReservation: vi.fn(),
  falImageSubmit: vi.fn(),
}))

vi.mock('@/lib/supabase/admin', () => ({ supabaseAdmin: { from: mocks.from } }))
vi.mock('@/lib/demo/guard-server', () => ({ demoWriteBlock: () => null }))
vi.mock('@/lib/api/guard', () => ({
  requireProjectAccess: async () => ({ ok: true as const, projectId: PROJECT_ID, userId: 'user-1', viaShare: false }),
}))
vi.mock('@/lib/generation-quota', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/generation-quota')>()),
  checkGenerationCapacity: mocks.checkGenerationCapacity,
}))
vi.mock('@/lib/generation-jobs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/generation-jobs')>()),
  reserveGenerationJob: mocks.reserveGenerationJob,
  confirmGenerationJobReceipt: mocks.confirmGenerationJobReceipt,
  rejectGenerationJobReservation: mocks.rejectGenerationJobReservation,
}))
vi.mock('@/lib/writer/llm/fal', () => ({ falImageSubmit: mocks.falImageSubmit }))
vi.mock('@/lib/style-anchor', () => ({ resolveStyleAnchor: async () => null }))
vi.mock('@/lib/fal/webhook-url', () => ({ resolveWebhookUrl: () => 'https://hook.test/webhook', resolveWebhookBaseUrl: () => 'https://base.test' }))
// 시트 합성은 sharp 를 쓰는 무거운 순수 함수 — 이 파일의 검사 대상이 아니다.
vi.mock('@/lib/director/storyboard-strip', () => ({
  composeRoughReferenceGrid: async () => Buffer.from('grid'),
  buildRealGridPrompt: () => 'GRID PROMPT',
  realSheetCanvas: () => '2048x1536',
}))
vi.mock('@/lib/storage/media', () => ({
  mediaUpload: async () => ({ error: null }),
  mediaPublicUrl: (path: string) => `https://media.test/${path}`,
}))

import { POST } from '@/app/api/director/generate-storyboard-batch/route'

const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `sh_01_${String(from + i).padStart(2, '0')}`)

let db: Record<string, Array<Record<string, unknown>>>

/** 'target->>batchRunId' 같은 JSON 경로도 읽는다. */
function valueAt(row: Record<string, unknown>, column: string): unknown {
  const [base, key] = column.split('->>')
  const value = row[base]
  if (key === undefined) return value
  return value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined
}

/** supabase-js 체인 최소 스텁 — 생성 작업 표만 실제로 거른다(새 조회가 고르는 행을 검사). 나머지 표는 넣은 행이 곧 결과. */
function queryFor(table: string) {
  const filters: Array<(row: Record<string, unknown>) => boolean> = []
  const q: Record<string, unknown> = {}
  for (const name of ['select', 'order', 'gte', 'limit', 'not', 'is']) q[name] = () => q
  q.eq = (column: string, value: unknown) => {
    filters.push((row) => valueAt(row, column) === value)
    return q
  }
  q.in = (column: string, values: unknown[]) => {
    filters.push((row) => values.includes(valueAt(row, column)))
    return q
  }
  const rows = () => (db[table] ?? []).filter((row) => table !== 'generation_jobs' || filters.every((f) => f(row)))
  q.maybeSingle = q.single = async () => ({ data: rows()[0] ?? null, error: null })
  q.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(resolve)
  return q
}

/** 한 씬에 러프 3장이 갖춰진 샷 count 개 — 4개씩 시트 한 장이 된다. */
function shots(count: number, opts: { withImage?: boolean; characterUntil?: number } = {}) {
  return ids(1, count).map((shot_id, i) => {
    const withCharacter = i < (opts.characterUntil ?? 0)
    return {
      shot_id,
      scene_id: 'scene-1',
      characters: withCharacter ? ['char'] : [],
      character_appearance_keys: withCharacter ? { char: 'current' } : {},
      rough_storyboard: { frames: { start: 'https://r/s.png', direction: 'https://r/d.png', end: 'https://r/e.png' }, generatedAt: 1000 },
      storyboard_image: opts.withImage ? { url: 'https://img/old.png', status: 'completed' } : null,
      static_spec: null,
      director_refs: null,
    }
  })
}


function request(body: Record<string, unknown> = {}) {
  return new Request('http://localhost/api/director/generate-storyboard-batch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: PROJECT_ID, ...body }),
  }) as never
}

/** 이번에 낸 시트들의 샷 묶음 */
const reservedGroups = () => mocks.reserveGenerationJob.mock.calls.map(([input]) => (input as { target: { writerShotIds: string[] } }).target.writerShotIds)

beforeEach(() => {
  vi.clearAllMocks()
  db = {
    projects: [{ workspace_id: 'workspace-1', style_anchor_key: null, custom_style_anchor: null, settings: null }],
    shots: [],
    scenes: [],
    locations: [],
    location_appearances: [],
    characters: [],
    character_appearances: [],
    generation_jobs: [],
  }
  mocks.from.mockImplementation(queryFor)
  mocks.checkGenerationCapacity.mockResolvedValue({ ok: true, queued: 0, limit: 6, scope: 'user', category: 'image', axis: 'user_image' })
  let n = 0
  mocks.reserveGenerationJob.mockImplementation(async () => {
    n += 1
    return { id: `job-${n}`, project_id: PROJECT_ID, fal_key_id: 'key-1', request_id: `reserved:job-${n}`, status: 'queued' }
  })
  mocks.confirmGenerationJobReceipt.mockResolvedValue(undefined)
  mocks.falImageSubmit.mockResolvedValue({ request_id: 'fal-1', model: 'openai/gpt-image-2/edit', fal_key_id: 'key-1', fal_request: {} })
})

describe('인물 칸에 소품이 섞인 샷의 실사 일괄', () => {
  const propShot = (characters: string[]) => ({
    ...shots(1)[0],
    characters,
    character_appearance_keys: Object.fromEntries(characters.map((id) => [id, 'current'])),
  })

  // 왜: 재현 w1202 — 보드 [+ 샷 추가] · 씬 팝업 · 우클릭으로 더한 샷이 씬 등장 목록의 소품(우산)을 인물 칸에 받아,
  //   [이미지 만들기] 일괄 전체가 409 "Character appearance contract error"(한국어 화면에 영어 토스트)로 멈췄다. 이미 저장된 샷도 다시 그려져야 한다.
  it('인물 칸 · 모습 스냅샷에 소품 id 가 섞인 샷이 있어도 실사 일괄은 멈추지 않고 그 소품을 인물로 세지 않는다', async () => {
    db.shots = [propShot(['char', 'umbrella'])]
    db.characters = [{ character_id: 'char', name: '서윤' }]
    db.character_appearances = [{ character_id: 'char', appearance_key: 'current', sheet_url: 'https://sheet/char.png' }]
    db.props = [{ prop_id: 'umbrella', name: '검은 우산' }]
    const res = await POST(request())
    expect(res.status).toBe(200)
    expect(reservedGroups()).toEqual([['sh_01_01']])
  })

  // 왜: 인물 표에도 소품 표에도 없는 id 는 지워진 인물 같은 진짜 계약 위반이다 — 지금처럼 막는다(소품만 사람이 아니라고 본다).
  it('인물 표에도 소품 표에도 없는 id 는 지금처럼 계약 오류로 막는다', async () => {
    db.shots = [propShot(['char', 'ghost'])]
    db.characters = [{ character_id: 'char', name: '서윤' }]
    db.character_appearances = [{ character_id: 'char', appearance_key: 'current', sheet_url: 'https://sheet/char.png' }, { character_id: 'ghost', appearance_key: 'current', sheet_url: 'https://sheet/ghost.png' }]
    db.props = [{ prop_id: 'umbrella', name: '검은 우산' }]
    const res = await POST(request())
    expect(res.status).toBe(409)
    expect(mocks.reserveGenerationJob).not.toHaveBeenCalled()
  })
})
