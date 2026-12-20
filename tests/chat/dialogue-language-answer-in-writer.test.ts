// Writer 산문 화면에서 대사 언어를 고르는 말은 산문 수정 요청으로 보내지 않고 대사 언어로 저장한다 (오너 2026-12-19)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: () => ({
      update: () => ({ eq: async () => ({ error: null }) }),
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    }),
  }),
}))
vi.mock('@/lib/chat-persistence', () => ({ saveChatMessage: vi.fn(), saveChatTrace: vi.fn(), saveChatTracePatch: vi.fn(), loadLatestChatTrace: vi.fn() }))

import { useGlobalChatStore } from '@/stores/global-chat-store'
import { useProducerStore } from '@/stores/producer-store'
import { useProjectStore } from '@/stores/project-store'
import { useLocaleStore } from '@/stores/locale-store'
import { resetActionGuard } from '@/lib/action-guard'

let request: ReturnType<typeof vi.fn>
const saveDraftNow = vi.fn(async () => true)
const urls = () => request.mock.calls.map(([url]) => String(url))

beforeEach(() => {
  resetActionGuard()
  useLocaleStore.setState({ locale: 'ko' })
  useGlobalChatStore.getState().reset()
  useProjectStore.getState().resetProject()
  useProjectStore.setState({ projectId: 'proj-1', currentStage: 'producer', reachedStage: 'producer', producerLocked: false, treatmentDraft: true, projectLocale: 'ko', projectLocaleLocked: true })
  useProducerStore.setState({ preserveScript: true, projectSettings: { ...useProducerStore.getState().projectSettings, dialogueLanguage: '' }, saveDraftNow })
  saveDraftNow.mockClear()
  request = vi.fn(async () => Response.json({ ok: true }))
  vi.stubGlobal('fetch', request)
})

afterEach(() => {
  vi.unstubAllGlobals()
  useLocaleStore.setState({ locale: 'en' })
})

describe('Writer 산문 화면의 대사 언어 답', () => {
  it('대사 언어 질문에 답하면 원작 그대로 프로젝트여도 산문 수정 요청으로 보내지 않고 대사 언어를 저장한다', async () => {
    // 왜: 2026-12-19 QA — 만화로 다시 쓴 뒤 Lumi 가 "대사는 어떤 언어로 할까요?"라고 물었는데, [대사는 한국어로]가 산문 수정 요청으로 가
    //   "원작 그대로라 산문을 고칠 수 없어요"만 돌아왔다. 대사 언어가 빈 채로 남아 콘티의 씬 · 샷 나누기가 "대사 언어 필요"로 막혔다.
    await useGlobalChatStore.getState().sendMessage('대사는 한국어로')

    expect(urls()).not.toContain('/api/writer/scene-gate')
    expect(useProducerStore.getState().projectSettings.dialogueLanguage).toBe('ko')
    expect(saveDraftNow).toHaveBeenCalled()
    const last = useGlobalChatStore.getState().messages.at(-1)
    expect(last?.content).toBe('대사 언어를 한국어로 저장했어요.')
  })

  it('대사 언어와 상관없는 말은 지금처럼 산문 수정 요청으로 간다', async () => {
    // 왜: 정상 경로 고정 — 산문 화면의 말은 산문을 고쳐 달라는 요청이다.
    await useGlobalChatStore.getState().sendMessage('S2를 더 짧게 줄여줘')

    expect(urls()).toContain('/api/writer/scene-gate')
    expect(useProducerStore.getState().projectSettings.dialogueLanguage).toBe('')
  })
})
