// Writer observability events. This module is server-only because it uses the
// service-role Supabase client; browser callers must go through an API route.
import { supabaseAdmin } from '@/lib/supabase/admin'

export const WRITER_OBSERVABILITY_EVENTS = [
  'auto_check',
  'auto_submit_started',
  'auto_submit_response',
  'auto_submit_blocked',
  'route_entered',
  'route_classified',
  'route_failed',
  'asset_trigger_started',
  'asset_trigger_blocked',
  // 그림체 분석이 도는 동안 Artist 초안을 미룸(2026-10-10) — 분석 창구가 끝날 때 다시 부른다.
  'asset_trigger_deferred',
  'asset_trigger_completed',
  'fal_submit_started',
  'fal_submit_accepted',
  'fal_submit_failed',
  'finalize_completed',
  'finalize_failed',
  'stage_started',
  'stage_completed',
  'stage_failed',
  'cache_read',
  'cache_invalidated',
  // generation lifecycle coordinates (#a2-observability 2026-08-26) - a 429 rejection happens
  // *before* a generation_jobs row exists, so without this event the refusal leaves no trace
  // anywhere (owner autopsy 08-26: the "everything died" session had zero failed jobs in the
  // ledger; the invisible losses were unrecorded quota rejections).
  'generation_submit_rejected_quota',
  // #f4(2026-08-27): refusal because the project's total video budget (100) is spent — same
  //   pre-ledger trace rationale as the quota rejection above.
  'generation_submit_rejected_video_budget',
  // #D(2026-09-02 observability-audit): Take hold 부족(402) 거절 — 잡은 이미 제출된(fal 과금 발생) 다음이다.
  //   402 거부로 잡은 즉시 failed 처리되니 장부 흔적(generation_jobs.status=failed)은 남는다 —
  //   하지만 "왜 거부였는지"(필요·잔액)를 공유하는 공용 429 이벤트에 대응하는 짝이 없어
  //   거절 사유를 상세히 남길 도구가 없었다. 거절 순간 범위(required·balance·jobId)만 단독 이벤트로 남긴다.
  'generation_submit_rejected_takes',
  // Creem 프롬프트 검사 거절(2026-10-11) — 검사는 자리 예약·Take hold 전에 끝나므로 거절이면
  //   generation_jobs 행이 아예 없다. 프롬프트 본문은 남기지 않는다(payload scrubber 가 'prompt' 키를
  //   지우고, 여기 싣는 값은 판정·사유뿐이다).
  'generation_submit_rejected_content_policy',
  'generation_submit_rejected_moderation_unavailable',
  // 통과한 검사도 남긴다(2026-10-11) — "이 작업은 무엇으로 통과했나"를 나중에 답할 수 있어야 하고
  //   (생산 요구의 스냅샷은 같은 요구면 같은 내용이어야 해 생산별 영수증을 거기 넣지 않는다),
  //   사심사가 "모든 프롬프트를 보는가"를 물으면 이 이벤트 하나로 보여줄 수 있다.
  //   실는 것: 작업 id · Creem 검사 id · 판정 · 시각 · 글자 수 · 해시. 프롬프트 본문은 싱지 않는다.
  'generation_submit_moderation_passed',
  // [시작] 네 샷 시트의 장면 글자 줄(2026-12-01 결정 11)만 검사에 걸려 그 줄을 빼고 그렸을 때(검토 rev-other-r2 5-2) —
  //   서버 로그는 하루만 남아 나중에 셀 수 없었다. 거절과 이름을 나눈다: 거절은 "아무것도 안 그림"이고 이것은 그림이 나갔다.
  //   싣는 것: 작업 id · 판 id · 샷 id · 사유 · 판정 · 검사 id. 그 줄의 글은 싣지 않는다. 시트를 실제로 낼 때(자리 예약 뒤) 한 번만(5-4).
  'generation_submit_scene_writing_dropped',
  // Coordinate (4) of the generation lifecycle: the client actually folded a settled job's
  // result into visible UI state (store rehydrate after the job left the active queue).
  // A completed job with no ui_reflected row = "finished but the screen never showed it".
  'ui_reflected',
] as const

export type WriterObservabilityEvent = (typeof WRITER_OBSERVABILITY_EVENTS)[number]

const MAX_PAYLOAD_BYTES = 8_192
const MAX_DEPTH = 4
const MAX_KEYS = 40
const MAX_ARRAY_ITEMS = 40
const MAX_STRING_LENGTH = 256
const SENSITIVE_KEYS = new Set([
  'prompt',
  'story',
  'content',
  'response',
  'input',
  'output',
  'text',
  'messages',
])

function boundedValue(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return '[truncated]'
  if (typeof value === 'string') {
    return value.length > MAX_STRING_LENGTH
      ? `${value.slice(0, MAX_STRING_LENGTH - 1)}…`
      : value
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean' || value === null) return value
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_ITEMS).map((item) => boundedValue(item, depth + 1))
  }
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value).slice(0, MAX_KEYS)) {
      if (SENSITIVE_KEYS.has(key.toLowerCase())) continue
      output[key.slice(0, MAX_STRING_LENGTH)] = boundedValue(child, depth + 1)
    }
    return output
  }
  return null
}

function sanitizePayload(payload: Record<string, unknown> | undefined): Record<string, unknown> {
  try {
    const bounded = boundedValue(payload ?? {}, 0)
    if (!bounded || typeof bounded !== 'object' || Array.isArray(bounded)) return {}
    const encoded = JSON.stringify(bounded)
    if (encoded.length > MAX_PAYLOAD_BYTES) return { truncated: true }
    return JSON.parse(encoded) as Record<string, unknown>
  } catch {
    return { truncated: true }
  }
}

/** Best-effort persistence: diagnostics must never change generation behavior. */
export async function recordWriterObservabilityEvent(
  projectId: string,
  event: WriterObservabilityEvent,
  payload?: Record<string, unknown>,
  refs?: { runId?: string | null; generationJobId?: string | null },
): Promise<void> {
  try {
    const { error } = await supabaseAdmin.from('writer_observability_events').insert({
      project_id: projectId,
      event,
      payload: sanitizePayload(payload),
      run_id: refs?.runId ?? null,
      generation_job_id: refs?.generationJobId ?? null,
    })
    if (error) throw error
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.warn('[writer-observability] persistence failed:', message.slice(0, 200))
  }
}
