// 산문 초안의 이야기 구조를 물었을 때 AI가 구조안을 목록으로 줘도 산문 초안이 멈추지 않는다
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  generateJson: vi.fn(),
}))

vi.mock('@/lib/writer/llm/dispatch', () => ({
  DEFAULT_MODELS: {
    S: { provider: 'gemini', model: 'gemini-test' },
    V: { provider: 'gemini', model: 'gemini-test' },
    C: { provider: 'claude', model: 'claude-test' },
  },
  generateJson: mocks.generateJson,
  describeAxisConfig: (cfg: { provider: string; model?: string }) => `${cfg.provider}/${cfg.model ?? ''}`,
}))

import { runNarrativeStructure } from '@/lib/writer/pipeline/stages/s1_structure'
import type { Genre, PipelineInput } from '@/lib/writer/types/pipeline'
import type { PipelineLogger } from '@/lib/writer/logger'

const plan = (theme: string) => ({
  structure_type: '3-act',
  acts: [
    { act_id: 'act1', purpose: '설정', proportion: 0.3 },
    { act_id: 'act2', purpose: '대립', proportion: 0.5 },
    { act_id: 'act3', purpose: '해소', proportion: 0.2 },
  ],
  pov: '3인칭',
  theme,
  central_dramatic_question: '그는 노래를 끝까지 부를 수 있을까?',
  turning_point_position: 0.7,
})

const logger = {
  markStage: vi.fn(async () => {}),
  saveLlmCall: vi.fn(async () => {}),
  saveStage: vi.fn(async () => {}),
} as unknown as PipelineLogger

const input = { story: '무대 공포증이 있는 가수가 마지막 공연에 선다.' } as unknown as PipelineInput
const genre = { depth_level: 'D3' } as unknown as Genre
const gemini = { provider: 'gemini', model: 'gemini-3-flash-preview' } as const

beforeEach(() => {
  vi.clearAllMocks()
  mocks.generateJson.mockReset()
})

describe('이야기 구조 단계가 AI 답을 받는 방법', () => {
  // 왜: 정상 경로 고정 — 거의 모든 이야기는 AI가 구조안 하나를 준다.
  it('AI가 구조안 하나를 주면 그 안을 그대로 쓴다', async () => {
    mocks.generateJson.mockResolvedValueOnce(plan('용기'))

    const result = await runNarrativeStructure(input, genre, logger, gemini)

    expect(result.theme).toBe('용기')
    expect(mocks.generateJson).toHaveBeenCalledTimes(1)
  })

  // 왜: 2026-11-23 운영에서 한 사람의 이야기에 AI가 구조안 3개를 목록으로 8번 연속 돌려줬다.
  //   안은 셋 다 멀쩡했는데 통째로 버려 산문 초안이 6번 실패했고, 그 사람은 다음으로 넘어가지 못했다.
  it('AI가 구조안을 여러 개 목록으로 주면 모양이 맞는 첫 번째 안을 쓴다', async () => {
    mocks.generateJson.mockResolvedValueOnce([{ theme: '모양이 틀린 안' }, plan('두 번째 안'), plan('세 번째 안')])

    const result = await runNarrativeStructure(input, genre, logger, gemini)

    expect(result.theme).toBe('두 번째 안')
    expect(mocks.generateJson).toHaveBeenCalledTimes(1)
  })

  // 왜: 같은 모델에 같은 질문을 다시 하면 같은 모양으로 틀렸다(11/23 실측). 다른 모델로 한 번 더 물어야 빠져나온다.
  //   Claude 쪽은 답 모양을 강제할 수 있다. 대신 이 이야기에는 웹 검색이 빠진다.
  it('답 모양이 맞는 안이 하나도 없으면 웹 검색 없이 Claude에게 한 번 더 묻는다', async () => {
    mocks.generateJson.mockResolvedValueOnce([{ theme: '모양이 틀린 안' }])
    mocks.generateJson.mockResolvedValueOnce(plan('Claude 안'))

    const result = await runNarrativeStructure(input, genre, logger, gemini)

    expect(result.theme).toBe('Claude 안')
    expect(mocks.generateJson).toHaveBeenCalledTimes(2)
    const [, cfg, opts] = mocks.generateJson.mock.calls[1]
    expect(cfg).toMatchObject({ provider: 'claude' })
    expect(opts).toMatchObject({ webSearch: false, enforceSchema: true })
    expect(opts.schema).toBeDefined()
  })

  // 왜: 8월 사고(잘린 답이 "정상"으로 통과해 샷 8개가 2개로 줄었다) 뒤의 원칙 — 모양이 틀린 답으로 조용히 넘어가지 않는다.
  it('Claude 답도 모양이 틀리면 산문 초안을 멈추고 실패로 알린다', async () => {
    mocks.generateJson.mockResolvedValueOnce({ theme: '모양이 틀린 안' })
    mocks.generateJson.mockRejectedValueOnce(new Error('LLM 산출 스키마 위반 (claude/claude-test): acts: Required'))

    await expect(runNarrativeStructure(input, genre, logger, gemini)).rejects.toThrow(/스키마 위반/)
    expect(mocks.generateJson).toHaveBeenCalledTimes(2)
  })

  // 왜: 처음부터 Claude로 묻는 설정에서는 같은 곳에 다시 물어도 소용없다 — 바로 실패로 알린다.
  it('처음부터 Claude에게 물었는데 답 모양이 틀리면 다시 묻지 않고 실패로 알린다', async () => {
    mocks.generateJson.mockRejectedValueOnce(new Error('LLM 산출 스키마 위반 (claude/claude-test): acts: Required'))

    await expect(runNarrativeStructure(input, genre, logger, { provider: 'claude', model: 'claude-test' })).rejects.toThrow(/스키마 위반/)
    expect(mocks.generateJson).toHaveBeenCalledTimes(1)
  })
})
