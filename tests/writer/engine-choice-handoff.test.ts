// 브라우저에 예전에 고른 Writer 엔진(V2)이 남아 있어도 Writer 로 넘길 때는 V1 으로 보낸다 (2026-12-01 오너 "V2는 앞으로 폐기")
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectSettings } from '@/types'
import type { BackgroundSource } from '@/lib/producer-gate'

// projects.update(...).eq(...) 가 성공해야 넘김이 시작 요청까지 간다.
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: () => ({
      update: () => ({ eq: async () => ({ error: null }) }),
    }),
  }),
}))

import { useProducerStore } from '@/stores/producer-store'
import { useProjectStore } from '@/stores/project-store'

const readySettings: ProjectSettings = {
  playtime: 30, // D2 → 인물 0명이어도 넘길 수 있다
  genre: 'SF 스릴러',
  subGenre: '사이버펑크',
  format: 'horizontal_16:9',
  tone: ['dark'],
  targetEmotion: [],
  dialogueLanguage: 'ko',
}

const background: BackgroundSource = {
  localId: 'loc-1',
  locationId: 'neon_market',
  name: '네온 시장',
  visualDescription: '비에 젖은 네온 골목',
  purpose: '정보 거래 거점',
  origin: 'producer',
  userEdited: false,
  stale: false,
}

beforeEach(() => {
  localStorage.clear()
  useProducerStore.getState().reset()
  useProjectStore.getState().resetProject()
  useProjectStore.setState({ projectId: 'proj-1' })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('Writer 로 넘길 때 엔진', () => {
  // 왜(혼자 정한 것): 관리자 브라우저에는 프로젝트마다 예전에 고른 엔진이 남아 있다 — 고르기가 사라지면 바꿀 길도 없으니 읽지 않는다.
  it('브라우저에 예전에 고른 V2 가 남아 있어도 Writer 로 넘길 때 V1 으로 보낸다', async () => {
    localStorage.setItem('tale-studio:writer-engine:proj-1', 'v2')
    // 브라우저처럼 window 저장소가 보이게 한다(노드 시험 환경에는 window 가 없다).
    vi.stubGlobal('window', { localStorage })
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ runId: 'r1' }), { status: 200 }))
    useProducerStore.setState({
      storyText: '스토리',
      storyReady: true,
      styleAnchorKey: 'style_a',
      projectSettings: readySettings,
      cast: [],
      backgrounds: [background],
    })

    expect(await useProducerStore.getState().saveAndHandoff()).toBe(true)

    const start = fetchSpy.mock.calls.find(([url]) => url === '/api/writer/start')
    expect(start).toBeTruthy()
    expect(JSON.parse(String(start?.[1]?.body)).writerEngine).toBe('v1')
  })
})
