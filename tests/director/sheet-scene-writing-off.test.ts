// 다른 그림체 스위치(SCENE_WRITING_IN_OTHER_STYLES)를 끄면 [시작] 네 샷 시트가 장면 글자 줄을 지시문에도 싣지 않고 내용 검사에도 넣지 않는지 검사한다 (리드 2026-12-01 검토 rev-other-r2 중간 2 고침)
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  reserveGenerationJob: vi.fn(),
  resolveStyleAnchor: vi.fn(),
  assertUserTextAllowed: vi.fn(),
}))

vi.mock('@/lib/supabase/admin', () => ({ supabaseAdmin: { from: mocks.from } }))
vi.mock('@/lib/demo/guard-server', () => ({ demoWriteBlock: () => null }))
vi.mock('@/lib/api/guard', () => ({ requireProjectAccess: async () => ({ ok: true as const, projectId: PROJECT_ID, userId: 'user-1', viaShare: false }) }))
vi.mock('@/lib/generation-quota', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/generation-quota')>()),
  checkGenerationCapacity: async () => ({ ok: true, queued: 0, limit: 6, scope: 'user', category: 'image', axis: 'user_image' }),
}))
vi.mock('@/lib/generation-jobs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/generation-jobs')>()),
  reserveGenerationJob: mocks.reserveGenerationJob,
  confirmGenerationJobReceipt: async () => undefined,
  rejectGenerationJobReservation: async () => undefined,
}))
vi.mock('@/lib/moderation/creem', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/moderation/creem')>()),
  assertUserTextAllowed: mocks.assertUserTextAllowed,
}))
vi.mock('@/lib/writer/llm/fal', () => ({ falImageSubmit: async () => ({ request_id: 'fal-1', model: 'm', fal_key_id: 'key-1', fal_request: {} }) }))
vi.mock('@/lib/style-anchor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/style-anchor')>()),
  resolveStyleAnchor: mocks.resolveStyleAnchor,
}))
vi.mock('@/lib/fal/webhook-url', () => ({ resolveWebhookUrl: () => 'https://hook.test/webhook', resolveWebhookBaseUrl: () => 'https://base.test' }))
vi.mock('@/lib/director/storyboard-strip', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/director/storyboard-strip')>()),
  composeRoughReferenceGrid: async () => Buffer.from('grid'),
}))
vi.mock('@/lib/storage/media', () => ({ mediaUpload: async () => ({ error: null }), mediaPublicUrl: (path: string) => `https://media.test/${path}` }))
// "실사 그림체만"으로 되돌린 상태 — 다른 그림체 스위치만 끈다.
vi.mock('@/lib/director/scene-writing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/director/scene-writing')>()),
  SCENE_WRITING_IN_OTHER_STYLES: false,
}))

import { POST } from '@/app/api/director/generate-storyboard-batch/route'

const PROJECT_ID = '33333333-3333-4333-8333-333333333333'
// 이 시험을 위해 지은 샷 글 — 1번 칸에 쪽지 글자가 적혀 있다.
const NOTE = 'a small cream note on the white refrigerator door that says OPEN ME'

let db: Record<string, Array<Record<string, unknown>>>
function queryFor(table: string) {
  const q: Record<string, unknown> = {}
  for (const name of ['select', 'eq', 'in', 'order', 'gte', 'limit', 'not', 'is']) q[name] = () => q
  q.maybeSingle = q.single = async () => ({ data: db[table]?.[0] ?? null, error: null })
  q.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: db[table] ?? [], error: null }).then(resolve)
  return q
}
const shot = (i: number, prompt: string) => ({
  shot_id: `sh_01_0${i}`, scene_id: 'scene-1', source: 'pipeline', characters: [], character_appearance_keys: {},
  rough_storyboard: { frames: { start: 'https://r/s.png', direction: 'https://r/d.png', end: 'https://r/e.png' }, generatedAt: 1000 },
  storyboard_image: null, static_spec: null, director_refs: null, prompt, action_description: null, action_description_native: null, director_prompt: null,
})
const request = () => new Request('http://localhost/api/director/generate-storyboard-batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: PROJECT_ID }) }) as never

beforeEach(() => {
  vi.clearAllMocks()
  // 다른 그림체(일본 애니 프리셋) 프로젝트 — 기준 그림이 있어 사진 길이 아니다.
  db = {
    projects: [{ workspace_id: 'ws-1', style_anchor_key: 'jp_anime', custom_style_anchor: null, settings: { format: 'horizontal_16:9' }, series: null, optional_reference_frame_url: null }],
    shots: [shot(1, `She smiles at ${NOTE}.`), shot(2, 'She waits in the kitchen.')],
    scenes: [], locations: [], location_appearances: [], characters: [], character_appearances: [], generation_jobs: [],
  }
  mocks.from.mockImplementation(queryFor)
  mocks.resolveStyleAnchor.mockResolvedValue({ key: 'jp_anime', imageUrl: 'https://media.test/jp.png', styleClause: 'Preset style clause.' })
  mocks.assertUserTextAllowed.mockResolvedValue({ decision: 'allow', id: 'mod_ok', checked_at: '2026-12-01T00:00:00.000Z', chars: 10 })
  mocks.reserveGenerationJob.mockResolvedValue({ id: 'job-1', project_id: PROJECT_ID, fal_key_id: 'key-1', request_id: 'reserved:job-1', status: 'queued' })
})

describe('다른 그림체 스위치를 끈 [시작] 네 샷 시트', () => {
  it('다른 그림체 스위치가 꺼져 지시문에 싣지 않는 장면 글자 줄은 내용 검사에도 넣지 않는다', async () => {
    // 왜(검토 중간 2): 지시문에 싣지도 않는 글 때문에 시트가 검사에 걸려 막히면 안 된다 — "실사 그림체만"으로 되돌렸을 때 2차 전과 같아야 한다.
    expect((await POST(request())).status).toBe(200)
    const prompt = (mocks.reserveGenerationJob.mock.calls[0][0] as { inputSnapshot: { prompt: string } }).inputSnapshot.prompt
    expect(prompt).not.toContain('Scene writing from the story')
    const checked = mocks.assertUserTextAllowed.mock.calls.flatMap((call) => call[0] as Array<string | null | undefined>)
    expect(checked).not.toContain(NOTE)
  })
})
