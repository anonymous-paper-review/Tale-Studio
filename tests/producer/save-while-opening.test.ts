// 프로젝트를 여는 중(저장된 초안을 아직 다 읽지 않음)에 초안 저장이 끼어들어도, 저장된 대사 언어 · 원작 그대로 표시를 빈 화면 값으로 덮지 않는지 검사한다 (QA 2026-12-19 웹툰 확정 뒤 대사 언어 유실)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ save: vi.fn(), project: null as unknown, release: null as null | (() => void) }))
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: (table: string) => ({
      select: () => {
        const chain = {
          eq: () => chain,
          // 프로젝트 읽기는 테스트가 풀어 줄 때까지 기다린다 — 느린 첫 읽기.
          single: () => new Promise((resolve) => {
            db.release = () => resolve({ data: table === 'projects' ? db.project : null, error: null })
          }),
          then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
            Promise.resolve({ data: [], error: null }).then(resolve, reject),
        }
        return chain
      },
      update: (patch: Record<string, unknown>) => ({
        eq: (_column: string, projectId: string) => ({
          select: () => ({ single: () => db.save(projectId, patch) }),
        }),
      }),
    }),
  }),
  createCatalogClient: vi.fn(),
}))

import { useProducerStore } from '@/stores/producer-store'
import { useProjectStore } from '@/stores/project-store'

// 만화를 원작 그대로 옮기고 대사 언어를 한국어로 답해 저장한 초안.
const savedDraft = {
  version: 1,
  savedAt: 1,
  storyText: 'S#1. 방 안 - 낮\n\n후추: 짜잔!',
  storyReady: true,
  settings: { playtime: 300, genre: 'SF·판타지', format: 'horizontal_16:9', tone: [], dialogueLanguage: 'ko' },
  cast: [{ localId: 'cast-1', name: '후추', entityType: 'person', appearance: '검은 긴 머리', origin: 'producer', userEdited: false }],
  backgrounds: [],
  preserveScript: true,
  treatmentSyncedVersion: null,
}
type SavedPatch = { producer_draft: typeof savedDraft }

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.stubGlobal('window', {})
  db.release = null
  useProducerStore.getState().reset()
  useProjectStore.setState({ projectId: 'p-comic', currentStage: 'producer', reachedStage: 'producer', producerLocked: false, treatmentDraft: false })
  db.project = { story_text: savedDraft.storyText, settings: { playtime: 300, genre: 'SF·판타지', dialogueLanguage: '' }, last_writer_run_id: null, producer_draft: savedDraft, style_anchor_key: null, custom_style_anchor: null }
  db.save.mockImplementation(async (_projectId: string, patch: SavedPatch) => ({ data: patch, error: null }))
})
afterEach(() => {
  db.release?.()
  useProducerStore.getState().reset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('프로젝트를 여는 중의 초안 저장', () => {
  it('프로젝트를 다 읽기 전에 자동 저장이 예약되면, 다 읽은 뒤의 자료로 저장해 대사 언어와 원작 그대로 표시를 지우지 않는다', async () => {
    // 왜: Writer 산문 화면을 새로 열면 산문 조건(길이 · 장르)을 맞추는 일이 저장된 초안을 읽기 전에 먼저 돌 수 있다.
    //   그때 저장하면 빈 화면 값(대사 언어 없음 · 원작 그대로 표시 없음)이 초안을 덮어, 확정 뒤 씬 나누기가 "대사 언어 필요"로 막혔다.
    const opening = useProducerStore.getState().loadProject()
    useProducerStore.getState().updateSettings({ playtime: 266, genre: 'SF·판타지' })
    await vi.advanceTimersByTimeAsync(800)
    expect(db.save).not.toHaveBeenCalled()
    db.release?.()
    await opening
    await vi.advanceTimersByTimeAsync(800)
    for (const [, patch] of db.save.mock.calls as [string, SavedPatch][]) {
      expect(patch.producer_draft.settings.dialogueLanguage).toBe('ko')
      expect(patch.producer_draft.preserveScript).toBe(true)
    }
    expect(useProducerStore.getState().projectSettings.dialogueLanguage).toBe('ko')
  })

  it('프로젝트를 다 읽기 전에 확정이 초안을 저장하면, 다 읽을 때까지 기다렸다가 읽은 자료로 저장한다', async () => {
    // 왜: 화면을 열자마자 [예, 확정하기]를 누르면 확정이 초안부터 저장한다 — 그 저장도 빈 화면 값으로 덮으면 안 된다.
    const opening = useProducerStore.getState().loadProject()
    const saving = useProducerStore.getState().saveDraftNow()
    await vi.advanceTimersByTimeAsync(0)
    expect(db.save).not.toHaveBeenCalled()
    db.release?.()
    await opening
    expect(await saving).toBe(true)
    expect(db.save).toHaveBeenCalledOnce()
    const [projectId, patch] = db.save.mock.calls[0] as [string, SavedPatch]
    expect(projectId).toBe('p-comic')
    expect(patch.producer_draft.settings.dialogueLanguage).toBe('ko')
    expect(patch.producer_draft.preserveScript).toBe(true)
    expect(patch.producer_draft.cast.map((c) => c.name)).toEqual(['후추'])
  })
})
