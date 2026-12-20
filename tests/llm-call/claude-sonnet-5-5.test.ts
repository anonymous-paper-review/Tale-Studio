// 작가 단계의 Claude 요청(이야기 점검 · 샷 점검 · Gemini 가 막혔을 때 대신 묻기)은 Sonnet 5.5 로 가고, 5.5 가 받는 설정만 보낸다(오너 2026-12-20 결정)
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => ({ stream: vi.fn() }))
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = {
      create: () => { throw new Error('create 를 쓰면 안 된다') },
      stream: (params: unknown) => ({ finalMessage: () => sdk.stream(params) }),
    }
  },
}))

import { z } from 'zod'
import { claudeGenerateJson } from '@/lib/writer/llm/claude'
import { DEFAULT_MODELS, generateJson } from '@/lib/writer/llm/dispatch'

const answer = (text: string, stop_reason = 'end_turn', extra: Record<string, unknown> = {}) => ({
  content: text ? [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text }] : [],
  stop_reason, usage: { input_tokens: 10, output_tokens: 20 }, ...extra,
})

beforeEach(() => {
  sdk.stream.mockReset().mockResolvedValue(answer('{"ok":true}'))
})

describe('작가 단계 Claude 요청 — Sonnet 5.5', () => {
  // 왜: 오너가 Sonnet 4.6 을 5.5 로 바꾸기로 했다. 점검 축(C)의 기본 모델이 곧 이야기 점검 · 샷 점검 · 대신 묻기 모델이다.
  it('작가 단계 점검 모델을 따로 정하지 않으면 Sonnet 5.5 로 묻는다', async () => {
    expect(DEFAULT_MODELS.C).toEqual({ provider: 'claude', model: 'claude-sonnet-5-5' })
    await generateJson('점검해 줘', DEFAULT_MODELS.C, { systemInstruction: '점검 지시', temperature: 0.3 })
    expect(sdk.stream.mock.calls[0][0]).toMatchObject({ model: 'claude-sonnet-5-5' })
  })

  // 왜: 모델 이름 없이 부르는 곳(스크립트 · 하네스)도 4.6 으로 새지 않게 한다.
  it('모델 이름 없이 Claude 에 물어도 Sonnet 5.5 로 묻는다', async () => {
    await claudeGenerateJson('점검해 줘')
    expect(sdk.stream.mock.calls[0][0]).toMatchObject({ model: 'claude-sonnet-5-5' })
  })

  // 왜: 혼자 정한 것 — 4.6 은 생각 없이 바로 답했고, 5.5 는 생각 깊이를 안 정하면 '높음'으로 생각한 뒤 답해 느려진다.
  //   샷 점검은 4분 안에 끝나야 해서, 4.6 과 가장 가까운 '낮음'으로 정해 보낸다.
  it('Sonnet 5.5 로 물을 때는 생각 깊이를 낮음으로 정해 보내고, 온도는 보내지 않는다', async () => {
    await claudeGenerateJson('점검해 줘', { model: 'claude-sonnet-5-5', temperature: 0.7 })
    const request = sdk.stream.mock.calls[0][0]
    expect(request.output_config).toEqual({ effort: 'low' })
    expect(request).not.toHaveProperty('temperature')
    expect(request).not.toHaveProperty('thinking')
  })

  // 왜: 이야기 구조 단계는 답 모양(스키마)을 강제한다. 모양 강제와 생각 깊이가 한 칸(output_config)에 같이 실려야 둘 다 산다.
  it('답 모양을 강제할 때도 생각 깊이 낮음이 같이 실린다', async () => {
    await claudeGenerateJson('구조를 줘', { model: 'claude-sonnet-5-5', zodSchema: z.object({ ok: z.boolean() }) })
    const request = sdk.stream.mock.calls[0][0]
    expect(request.output_config.effort).toBe('low')
    expect(request.output_config.format).toMatchObject({ type: 'json_schema' })
  })

  // 왜: 정상 경로 고정 — 예전 모델을 직접 지정한 실험 스크립트는 지금처럼 온도만 보내고 생각 깊이는 보내지 않는다.
  it('예전 모델(Claude 4.x)을 직접 지정하면 생각 깊이를 보내지 않고 온도는 그대로 보낸다', async () => {
    await claudeGenerateJson('점검해 줘', { model: 'claude-sonnet-4-6', temperature: 0.3 })
    const request = sdk.stream.mock.calls[0][0]
    expect(request).not.toHaveProperty('output_config')
    expect(request.temperature).toBe(0.3)
  })

  // 왜: 5.5 는 위험하다고 본 요청을 정상 응답(거절)으로 돌려준다. 지금은 "글이 없다"는 뜻 모를 오류가 나서 원인을 못 찾는다.
  it('Sonnet 5.5 가 답을 거절하면 거절 분류를 담은 오류로 알리고 같은 요청을 다시 보내지 않는다', async () => {
    sdk.stream.mockResolvedValue(answer('', 'refusal', { stop_details: { type: 'refusal', category: 'general_harms', explanation: null } }))
    await expect(claudeGenerateJson('점검해 줘', { model: 'claude-sonnet-5-5' })).rejects.toThrow(/refus.*general_harms/i)
    expect(sdk.stream).toHaveBeenCalledTimes(1)
  })
})
