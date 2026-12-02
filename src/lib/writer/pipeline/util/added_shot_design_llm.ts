// 더한 샷 한 샷 설계의 모델 부르기(w1202 B) — 서버 전용. 지시문 · 답 검사는 stage/added_shot_design(순수).
//   모델 = 파이프라인 V 축과 같은 모델(그 프로젝트 최근 Writer 실행의 입력 → resolveModels, 없으면 기본). 부른 기록은 다른 서버 부름(entry 추천 등)과
//   같은 길(raw 수집 → llm_calls)로 남긴다. 시간을 넘기거나 실패하면 null — 부르는 쪽이 지금 채우기(앞뒤 샷 복사)로 그린다.
//   약속: tests/writer/added-shot-design.test.ts
import { supabaseAdmin } from '@/lib/supabase/admin'
import { describeAxisConfig, generateJson, type LlmAxisConfig } from '@/lib/writer/llm/dispatch'
import { PipelineLogger } from '@/lib/writer/logger'
import { writerSceneIdToMain } from '@/lib/writer/adapters'
import {
  ADDED_DESIGN_STAGE_LABEL,
  buildAddedShotDesignPrompt,
  parseAddedShotDesign,
  type AddedShotDesign,
  type AddedShotDesignInput,
} from '@/lib/writer/pipeline/stage/added_shot_design'

/** 프로젝트 한 번 읽기 — 모델 설정과 씬별 렌즈 낱말(V3 lens_vocabulary). */
export interface AddedShotDesignRun {
  model: LlmAxisConfig
  lensByScene: ReadonlyMap<string, number[]>
}

/** 최근 Writer 실행의 입력 모델 · 씬 촬영 계획. 실행이 없거나 못 읽으면 기본 모델 · 렌즈 낱말 없음. */
export async function loadAddedShotDesignRun(projectId: string): Promise<AddedShotDesignRun> {
  const { resolveModels } = await import('@/lib/writer/pipeline')
  let input: unknown = null
  let cine: unknown = null
  try {
    const { data } = await supabaseAdmin
      .from('writer_runs')
      .select('input:state->input, cine:state->sceneCinematography')
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .limit(1)
    const row = (data ?? [])[0] as { input?: unknown; cine?: unknown } | undefined
    input = row?.input ?? null
    cine = row?.cine ?? null
  } catch (e) {
    console.warn('[added-shot design] writer run read skipped:', e instanceof Error ? e.message : e)
  }
  const model = resolveModels((input && typeof input === 'object' ? input : {}) as Parameters<typeof resolveModels>[0]).V
  const lensByScene = new Map<string, number[]>()
  for (const plan of Array.isArray(cine) ? cine : []) {
    const p = plan as { scene_id?: unknown; lens_vocabulary?: unknown }
    if (typeof p?.scene_id !== 'string' || !Array.isArray(p.lens_vocabulary)) continue
    const lenses = p.lens_vocabulary.filter((mm): mm is number => typeof mm === 'number' && Number.isFinite(mm) && mm > 0)
    if (lenses.length) lensByScene.set(writerSceneIdToMain(p.scene_id), lenses)
  }
  return { model, lensByScene }
}

/** 마감 시각까지 답을 기다린다 — 넘으면 null(늦은 답은 버린다). */
function beforeDeadline<T>(promise: Promise<T>, deadline: number): Promise<T | null> {
  const wait = deadline - Date.now()
  if (wait <= 0) return Promise.resolve(null)
  return new Promise<T | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), wait)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(null)
      },
    )
  })
}

/** 더한 샷 하나를 설계한다 — 검사를 거친 답과 모델 이름. 실패 · 시간 넘김 · 쓸 것 없는 답이면 null. */
export async function designAddedShot(
  projectId: string,
  input: AddedShotDesignInput,
  run: AddedShotDesignRun,
  opts: { deadline: number },
): Promise<{ design: AddedShotDesign; model: string } | null> {
  const { system, prompt } = buildAddedShotDesignPrompt(input)
  try {
    const raw = await beforeDeadline(generateJson<unknown>(prompt, run.model, { systemInstruction: system, temperature: 0.4 }), opts.deadline)
    if (raw === null) {
      console.warn(`[added-shot design] ${input.shotId}: no answer (failed or past the deadline) — filling from neighbours`)
      return null
    }
    const design = parseAddedShotDesign(raw, input)
    if (!design) {
      console.warn(`[added-shot design] ${input.shotId}: unusable answer — filling from neighbours`)
      return null
    }
    return { design, model: describeAxisConfig(run.model) }
  } finally {
    await new PipelineLogger(projectId).flushRawLlm(ADDED_DESIGN_STAGE_LABEL).catch(() => 0)
  }
}

/** 진행 중인 설계 — 같은 샷 · 같은 열쇠를 두 요청이 함께 설계하면 모델은 한 번만 부르고 같은 답을 나눈다(검토 낮음 3, 같은 서버 안). */
const inflight = new Map<string, Promise<{ design: AddedShotDesign; model: string } | null>>()

export function designAddedShotOnce(
  projectId: string,
  input: AddedShotDesignInput,
  run: AddedShotDesignRun,
  opts: { deadline: number },
): Promise<{ design: AddedShotDesign; model: string } | null> {
  const key = `${projectId}|${input.shotId}|${input.key}`
  const running = inflight.get(key)
  if (running) return running
  const call = designAddedShot(projectId, input, run, opts).finally(() => inflight.delete(key))
  inflight.set(key, call)
  return call
}
