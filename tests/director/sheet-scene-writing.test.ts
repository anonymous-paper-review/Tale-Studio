// [시작] 네 샷 시트 요청이 샷 글에 적힌 장면 글자(쪽지 · 간판 · 화면)를 칸별 한 줄로 시트 지시문에 싣고 내용 검사에도 넣는지 검사한다 (오너 2026-12-01 2차 결정 11 "네 샷 시트에 칸별 장면 글자 한 줄을 더한다")
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  reserveGenerationJob: vi.fn(),
  resolveStyleAnchor: vi.fn(),
  assertUserTextAllowed: vi.fn(),
  recordEvent: vi.fn(async () => undefined),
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
// 시트 합성(sharp)만 빼고 지시문은 실제 함수로 만든다 — 이 파일은 지시문에 무엇이 실리는지 본다.
vi.mock('@/lib/director/storyboard-strip', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/director/storyboard-strip')>()),
  composeRoughReferenceGrid: async () => Buffer.from('grid'),
}))
vi.mock('@/lib/storage/media', () => ({ mediaUpload: async () => ({ error: null }), mediaPublicUrl: (path: string) => `https://media.test/${path}` }))
// 관측 기록(거절 · 통과 기록이 가는 곳)에 무엇이 남는지 본다.
vi.mock('@/lib/writer/debug-events', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/writer/debug-events')>()),
  recordWriterObservabilityEvent: mocks.recordEvent,
}))

import { POST } from '@/app/api/director/generate-storyboard-batch/route'
import { ModerationBlockedError } from '@/lib/moderation/creem'
import { _clearPhotoLookCacheForTest } from '@/lib/style-facets/photo-look'
import { _clearReferenceImageCacheForTest } from '@/lib/style-facets/reference-image'

const PROJECT_ID = '22222222-2222-4222-8222-222222222222'
// 이 시험을 위해 지은 샷 글 — 1번은 쪽지 글자, 3번은 Director 에서 고친 글의 간판 글자, 2 · 4번은 글자 없음.
const NOTE = 'a small cream note on the white refrigerator door that says OPEN ME'
const SIGN = "A sign on the door that says 'GO AWAY'"

let db: Record<string, Array<Record<string, unknown>>>
function queryFor(table: string) {
  const q: Record<string, unknown> = {}
  for (const name of ['select', 'eq', 'in', 'order', 'gte', 'limit', 'not', 'is']) q[name] = () => q
  q.maybeSingle = q.single = async () => ({ data: db[table]?.[0] ?? null, error: null })
  q.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: db[table] ?? [], error: null }).then(resolve)
  return q
}
const shot = (i: number, over: Record<string, unknown> = {}) => ({
  shot_id: `sh_01_0${i}`,
  scene_id: 'scene-1',
  source: 'pipeline',
  characters: [],
  character_appearance_keys: {},
  rough_storyboard: { frames: { start: 'https://r/s.png', direction: 'https://r/d.png', end: 'https://r/e.png' }, generatedAt: 1000 },
  storyboard_image: null,
  static_spec: null,
  director_refs: null,
  prompt: 'She waits in the kitchen.',
  action_description: null,
  action_description_native: null,
  director_prompt: null,
  ...over,
})
const request = () => new Request('http://localhost/api/director/generate-storyboard-batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: PROJECT_ID }) }) as never
const sheetPrompt = () => (mocks.reserveGenerationJob.mock.calls[0][0] as { inputSnapshot: { prompt: string } }).inputSnapshot.prompt
const checkedTexts = () => (mocks.assertUserTextAllowed.mock.calls[0][0] as Array<string | null | undefined>).filter((t): t is string => typeof t === 'string')

beforeEach(() => {
  vi.clearAllMocks()
  _clearPhotoLookCacheForTest()
  _clearReferenceImageCacheForTest()
  // 실사 그림체(기준 그림 없이 그리는 실사) 프로젝트 — 사진 길.
  db = {
    projects: [{ workspace_id: 'ws-1', style_anchor_key: 'real', custom_style_anchor: null, settings: { format: 'horizontal_16:9' }, series: null, optional_reference_frame_url: null }],
    style_anchors: [{ key: 'real', medium: 'live_action', style_clause: null, use_reference_image: false }],
    shots: [
      shot(1, { prompt: `She smiles at ${NOTE}, her hand on the handle.` }),
      shot(2),
      shot(3, { prompt: `She looks at ${NOTE}.`, director_prompt: `${SIGN}.` }),
      shot(4, { director_prompt: 'She opens the door.', prompt: `She smiles at ${NOTE}.` }),
    ],
    scenes: [], locations: [], location_appearances: [], characters: [], character_appearances: [], generation_jobs: [],
  }
  mocks.from.mockImplementation(queryFor)
  mocks.resolveStyleAnchor.mockResolvedValue(null)
  mocks.assertUserTextAllowed.mockResolvedValue({ decision: 'allow', id: 'mod_ok', checked_at: '2026-12-01T00:00:00.000Z', chars: 10 })
  mocks.reserveGenerationJob.mockResolvedValue({ id: 'job-1', project_id: PROJECT_ID, fal_key_id: 'key-1', request_id: 'reserved:job-1', status: 'queued' })
})

describe('[시작] 네 샷 시트의 칸별 장면 글자 줄', () => {
  it('[시작] 네 샷 시트 요청은 샷 글에 쪽지 · 간판 · 화면 글자가 적힌 칸만 그 대목을 칸 번호와 함께 장면 글자 줄로 싣고 내용 검사에도 넣는다', async () => {
    // 왜(오너 결정 11 · 혼자 정한 것 r2-g): 시트에는 샷 글이 없어 쪽지 "OPEN ME"가 글자 없는 쪽지가 됐다 — 시트에 실리는 사용자 · 작가 글은 다 검사한다.
    expect((await POST(request())).status).toBe(200)
    const prompt = sheetPrompt()
    expect(prompt).toContain(`    · Column 1: ${NOTE}`)
    expect(prompt).toContain(`    · Column 3: ${SIGN}`)
    expect(prompt).not.toMatch(/· Column [24]:/)
    expect(checkedTexts()).toEqual(expect.arrayContaining([NOTE, SIGN]))
  })

  it('Director 에서 고친 글이 있는 칸은 그 글에서만 장면 글자를 뽑는다 — 고친 글에 글자가 없으면 옛 샷 글의 글자를 싣지 않는다', async () => {
    // 왜(혼자 정한 것 r2-a): 한 샷 길(Director 이미지 만들기)이 그리는 글과 같은 글이어야 한다 — 3번은 고친 글의 간판, 4번은 고친 글에 글자가 없다.
    await POST(request())
    const prompt = sheetPrompt()
    expect(prompt).not.toContain(`Column 3: ${NOTE}`)
    expect(prompt).not.toMatch(/Column 4:/)
  })
})

describe('검토 뒤 고침 — 장면 글자 줄이 내용 검사에 걸리면 (rev-other-r2 중간 2)', () => {
  it('장면 글자 줄만 내용 검사에 걸리면 그 칸의 줄만 빼고 시트는 그리며, 뺀 칸은 응답에 샷 이름과 함께 남는다', async () => {
    // 왜(검토 중간 2): 스릴러 쪽지 "I WILL KILL YOU" 같은 덧말 한 줄 때문에 그 시트 · 첫 장이면 [시작] 전체가 멈췄다 — 2차 전에는 같은 보드가 끝까지 그려졌다.
    mocks.assertUserTextAllowed.mockImplementation(async (texts: Array<string | null | undefined>) => {
      if (texts.includes(SIGN)) throw new ModerationBlockedError('flag', 'mod_1')
      return { decision: 'allow', id: 'mod_ok', checked_at: '2026-12-01T00:00:00.000Z', chars: 10 }
    })
    const response = await POST(request())
    expect(response.status).toBe(200)
    const prompt = sheetPrompt()
    expect(prompt).toContain(`    · Column 1: ${NOTE}`)
    expect(prompt).not.toContain(SIGN)
    const body = (await response.json()) as { data: { skippedSceneWriting?: unknown; skipped: unknown[] } }
    expect(body.data.skippedSceneWriting).toEqual([{ shotId: 'sh_01_03', reason: 'scene_writing_blocked' }])
    // 이 샷은 그려지므로 "아직 못 그려 다시 도는" 건너뜀 목록에는 넣지 않는다.
    expect(body.data.skipped).toEqual([])
  })

  it('샷 글이나 다른 지시문 글이 내용 검사에 걸리면 2차 전처럼 그 시트를 내지 않는다', async () => {
    // 왜: 정상 경로 고정 — 장면 글자 줄 밖의 글이 걸리면 그 글로는 그리지 않는다(첫 장이면 [시작]이 거절로 끝난다).
    mocks.assertUserTextAllowed.mockRejectedValue(new ModerationBlockedError('flag', 'mod_1'))
    const response = await POST(request())
    expect(response.status).toBe(400)
    expect(mocks.reserveGenerationJob).not.toHaveBeenCalled()
  })
})

describe('검토 뒤 고침 2 — 뺀 장면 글자 줄의 관측 기록 (rev-other-r2 5-2)', () => {
  it('장면 글자 줄을 내용 검사 때문에 빼면 거절처럼 관측 기록을 남긴다 — 샷 이름과 사유만 남기고 그 줄의 글은 남기지 않는다', async () => {
    // 왜(검토 5-2): 줄을 뺀 사실이 하루만 남는 서버 로그에만 있어, 오너가 "이 칸 쪽지에 글자가 안 나왔다"고 물으면 나중에 찾거나 셀 수 없었다.
    mocks.assertUserTextAllowed.mockImplementation(async (texts: Array<string | null | undefined>) => {
      if (texts.includes(SIGN)) throw new ModerationBlockedError('flag', 'mod_1')
      return { decision: 'allow', id: 'mod_ok', checked_at: '2026-12-01T00:00:00.000Z', chars: 10 }
    })
    expect((await POST(request())).status).toBe(200)
    const events = mocks.recordEvent.mock.calls as unknown as Array<[string, string, Record<string, unknown>, Record<string, unknown>?]>
    const dropped = events.filter(([, event]) => event === 'generation_submit_scene_writing_dropped')
    // 5-4(리드 12/1 저녁): 자리 예약 뒤에 남기며 생성 작업 id(와 판 id)를 싣는다 — 이 판은 판 id 없이 보냈다.
    expect(dropped).toEqual([
      [PROJECT_ID, 'generation_submit_scene_writing_dropped', { kind: 'storyboard_real_grid', jobId: 'job-1', batchRunId: null, shotId: 'sh_01_03', reason: 'scene_writing_blocked', decision: 'flag', moderationId: 'mod_1', userId: 'user-1' }, { generationJobId: 'job-1' }],
    ])
    expect(JSON.stringify(dropped)).not.toContain('GO AWAY')
    // 시트는 그려졌으므로 "아무것도 안 그린" 거절 기록은 남기지 않는다 — 거절 수가 부풀지 않게.
    expect(events.map(([, event]) => event)).not.toContain('generation_submit_rejected_content_policy')
  })
})

describe('검토 뒤 고침 3 — 뺀 줄 기록은 시트를 실제로 낼 때 한 번 (rev-other-r2 5-4)', () => {
  it('뺀 장면 글자 줄 기록은 그 시트를 실제로 낼 때 한 번만, 생성 작업 id 와 함께 남긴다', async () => {
    // 왜(검토 5-4): 다른 탭이 먼저 자리를 잡았거나 자리가 없어 시트가 다음 판으로 밀리면 검사 · 줄 빼기가 되풀이돼,
    //   같은 샷 기록이 판마다 한 줄씩 쌓였고 작업 id 가 없어 묶어 셀 수도 없었다.
    mocks.assertUserTextAllowed.mockImplementation(async (texts: Array<string | null | undefined>) => {
      if (texts.includes(SIGN)) throw new ModerationBlockedError('flag', 'mod_1')
      return { decision: 'allow', id: 'mod_ok', checked_at: '2026-12-01T00:00:00.000Z', chars: 10 }
    })
    const RUN_ID = '33333333-3333-4333-8333-333333333333'
    const runRequest = () => new Request('http://localhost/api/director/generate-storyboard-batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: PROJECT_ID, runId: RUN_ID }) }) as never
    const dropped = () => (mocks.recordEvent.mock.calls as unknown as unknown[][]).filter((call) => call[1] === 'generation_submit_scene_writing_dropped')
    // 첫 판: 다른 탭의 작업이 먼저 자리를 잡아 이 시트는 내지 못하고 다음 판으로 밀린다.
    mocks.reserveGenerationJob.mockRejectedValueOnce({ code: 'P0001', message: 'storyboard_already_generating', details: '44444444-4444-4444-8444-444444444444' })
    expect((await POST(runRequest())).status).toBe(200)
    expect(mocks.reserveGenerationJob).toHaveBeenCalledTimes(1)
    expect(dropped()).toEqual([])
    // 다음 판: 시트를 낸다 — 그때 한 번, 생성 작업 id(와 판 id)와 함께.
    expect((await POST(runRequest())).status).toBe(200)
    expect(dropped()).toEqual([
      [
        PROJECT_ID,
        'generation_submit_scene_writing_dropped',
        { kind: 'storyboard_real_grid', jobId: 'job-1', batchRunId: RUN_ID, shotId: 'sh_01_03', reason: 'scene_writing_blocked', decision: 'flag', moderationId: 'mod_1', userId: 'user-1' },
        { generationJobId: 'job-1' },
      ],
    ])
  })
})
