// FAL 큐 상태를 진실로 삼아 generation_job 을 reconcile — webhook 누락/조기-에러 공통 안전망.
//
// 두 호출처가 공유한다(중복 finalize 디스패치 제거):
//   1) GET /api/generation-jobs/[id] — queued 잡 폴링 시 webhook 미도착 대비.
//   2) POST /api/fal/webhook — 사유 없는 generic 'ERROR' webhook(느린 i2i 의 fal 조기/타임아웃)을
//      터미널로 믿지 않고 FAL 큐 진실로 재확인(완료면 회수). shot 이미지가 영영 실패로 굳던 버그(2026-06-30).
//
// 멱등: 호출 전 job.status==='queued' 전제(각 finalize 가 다시 가드). COMPLETED→finalize, FAILED→fail,
//   그 외(IN_QUEUE/IN_PROGRESS/일시오류)→그대로 두어 다음 폴링/webhook 이 마저 처리.
import {
  failGenerationJob,
  getGenerationJobById,
  GenerationJobFinalizeInProgressError,
  GenerationJobTerminalTransitionError,
  staleQueuedOrFilter,
  type GenerationJob,
} from '@/lib/generation-jobs'
import { describeFinalizeError, normalizeFailureEvidence } from '@/lib/fal/error-evidence'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { markDirectorVideoAttemptFailed } from '@/lib/director-video-takes'
import { failDirectorVideoAttemptOrFallback } from '@/lib/director/video-fallback'
import { falImageFetch, falVideoFetch } from '@/lib/writer/llm/fal'
import { falMusicFetch } from '@/lib/fal/music'
import { BytePlusRequestError, fetchBytePlusVideo, isBytePlusRequestId } from '@/lib/byteplus/video'
import { isTakeBilledJobKind } from '@/lib/billing/take-cost'
import { FalUnknownKeyError } from '@/lib/fal/keys'
import { recordWriterObservabilityEvent } from '@/lib/writer/debug-events'
import { releaseTakesForJob } from '@/lib/billing/take-hold'
import {
  DirectorVideoCompletionPersistenceError,
  finalizeGenerationJob,
} from '@/lib/fal/finalize'

async function terminalizeJob(job: GenerationJob, message: string): Promise<GenerationJob> {
  // Detail-less provider placeholders get wrapped with job context before they hit the ledger.
  const evidence = normalizeFailureEvidence(message, job.kind)
  if (job.kind === 'shot_video' && job.video_clip_id) {
    // markDirectorVideoAttemptFailed 가 hold 반환까지 맡는다(자체 이육 반복 방지).
    await markDirectorVideoAttemptFailed(job.project_id, job.id, evidence)
  } else {
    await failGenerationJob(job.id, evidence)
    // #payments-phase-2 #gen-quota-atomic-gate: unlinked shot_video/shot_previz_video 도 hold 대상이다. 2026-11-26 부터 음악(editor_music)도 —
    //   Take 를 묶는 종류는 take-cost.ts TAKE_BILLED_JOB_KINDS 한 곳에 있다.
    if (isTakeBilledJobKind(job.kind)) {
      try {
        await releaseTakesForJob(job.id)
      } catch (releaseError) {
        console.error('[fal/reconcile] take release failed:', releaseError instanceof Error ? releaseError.message : releaseError)
      }
    }
  }
  return { ...job, status: 'failed', error: evidence }
}

async function completeOrTerminalizeJob(
  job: GenerationJob,
  result: Parameters<typeof finalizeGenerationJob>[1] | (() => Parameters<typeof finalizeGenerationJob>[1]),
): Promise<GenerationJob> {
  try {
    const url = await finalizeGenerationJob(job, typeof result === 'function' ? result() : result)
    if (job.kind === 'shot_rough_storyboard') {
      void recordWriterObservabilityEvent(
        job.project_id,
        'finalize_completed',
        { resultUrlPresent: Boolean(url), status: 'completed' },
        { generationJobId: job.id },
      )
    }
    return { ...job, status: 'completed', result_url: url }
  } catch (error) {
    if (error instanceof GenerationJobTerminalTransitionError) {
      // 중복 finalize 경쟁(폴링 ↔ webhook) — 이미 종결됐으니 진실은 DB 에 있다. 반드시 다시 읽는다.
      //   여기서 job 은 요청 시작 시점의 *queued* 스냅샷이라 result_url 이 null 이다. 그대로
      //   completed 로 돌려주면 폴링 클라(pollGenerationJob)가 "완료됐지만 결과 URL이 없음"으로
      //   던져, 서버에선 멀쩡히 끝난 생성이 화면에선 실패로 굳었다(#dup-finalize-null-url 2026-07-31).
      //   경쟁의 승자가 실패로 종결했을 수도 있으므로 status 까지 DB 값을 그대로 채택한다.
      console.warn('[fal/reconcile] duplicate finalize ignored (already terminal):', job.id)
      return (await getGenerationJobById(job.id)) ?? { ...job, status: 'completed' }
    }
    if (error instanceof GenerationJobFinalizeInProgressError) {
      // 다른 쪽(웹훅)이 지금 저장하는 중이다(2026-11-24 finalize claim). 실패가 아니라 내 차례가 아닌 것 —
      //   queued 그대로 돌려주면 화면은 다음 폴링(3초 뒤)에서 완료를 본다. 저장하는 쪽이 죽으면 2분 뒤 이어받는다.
      return job
    }
    if (error instanceof DirectorVideoCompletionPersistenceError) {
      // 영상·이미지 공통(#image-persist-retryable 2026-09-08).
      console.error('[fal/reconcile] media persistence failed; retaining queued attempt:', error.message)
      throw error
    }
    const message = `[finalize] ${describeFinalizeError(error)}`
    if (job.kind === 'shot_rough_storyboard') {
      void recordWriterObservabilityEvent(
        job.project_id,
        'finalize_failed',
        { error: message },
        { generationJobId: job.id },
      )
    }
    return terminalizeJob(job, message)
  }
}

function isPermanentProviderLookupFailure(error: unknown): boolean {
  const statusValue = typeof error === 'object' && error !== null
    ? (error as { status?: unknown; statusCode?: unknown }).status
      ?? (error as { statusCode?: unknown }).statusCode
    : undefined
  const status = typeof statusValue === 'number'
    ? statusValue
    : typeof statusValue === 'string' ? Number(statusValue) : undefined
  // 401/403 은 "잡이 사라짐"이 아니라 우리 자격증명/권한 문제다 — FAL 키 회전·오설정의 순간에
  //   지불이 끝난 회수 가능 잡들을 failed 로 굳히면 안 된다(#ghost-reconcile review S2).
  //   transient 로 두면 queued 유지 → 키가 고쳐진 뒤 다음 폴/스윕이 회수한다.
  return typeof status === 'number' && Number.isFinite(status) && status >= 400 && status < 500
    && status !== 401 && status !== 403
    && status !== 408 && status !== 425 && status !== 429
}

/** queued job을 persisted provider의 진실로 reconcile한다. Provider 조회 오류만 queued로 남긴다. */
export async function reconcileJobFromFal(job: GenerationJob): Promise<GenerationJob> {
  // 접수 여부가 확인될 때까지 예약과 사용량을 유지한다.
  //   request_id='reserved:<id>' 는 어떤 kind·일괄 작업이든 제공자 요청이 접수됐을 수 있는 상태다.
  //   확인이 늦으면 사용량이 묶이지만, 시간만으로 미제출이라 단정해 실패·환급하거나 재제출하면
  //   같은 생성의 중복 비용이 발생할 수 있다. 접수 기록 복구는 호출자의 범위를 벗어나므로
  //   현재 확인할 수 없는 상태를 queued 그대로 보존한다.
  if (job.request_id.startsWith('reserved:')) return job

  // 키 미지정(null) 또는 레지스트리에 없는 id 는 조회 불가능한 영구 상태다(#fal-key-pool) — 404 분기와
  //   동일하게 터미널 처리한다(재시도해도 어느 키로 조회할지 모른다).
  //   2026-10-11 에 지운 자체 호스팅(provider 'local') 예전 작업도 키가 없으니 이 경로로
  //   들어와 대기 상태로 방치되지 않는다.
  let result: Awaited<ReturnType<typeof falImageFetch | typeof falVideoFetch | typeof falMusicFetch | typeof fetchBytePlusVideo>>
  try {
    // BytePlus 직접 계약으로 보낸 영상(접수 번호 'byteplus:…', 2026-12-19)은 BytePlus 에 묻는다 — fal 에 물으면 "없는 요청"이다.
    if (isBytePlusRequestId(job.request_id)) result = await fetchBytePlusVideo(job.request_id)
    else if (!job.fal_key_id) throw new FalUnknownKeyError(job.fal_key_id)
    else result = job.kind === 'shot_video' || job.kind === 'shot_previz_video'
      ? await falVideoFetch(job.model, job.request_id, job.fal_key_id)
      : job.kind === 'editor_music'
        ? await falMusicFetch(job.model, job.request_id, job.fal_key_id)
        : await falImageFetch(job.model, job.request_id, job.fal_key_id)
  } catch (error) {
    // BytePlus 가 그 작업을 모른다고 하거나(4xx) 키가 빠졌으면 기다려도 답이 없다 — 실패로 끝내지 않고 fal 로 넘긴다.
    if (
      isBytePlusRequestId(job.request_id)
      && error instanceof BytePlusRequestError
      && (error.status === undefined || isPermanentProviderLookupFailure(error))
      && job.kind === 'shot_video' && job.video_clip_id
    ) {
      return failDirectorVideoAttemptOrFallback(job, normalizeFailureEvidence(error.message, job.kind))
    }
    if (error instanceof FalUnknownKeyError || isPermanentProviderLookupFailure(error)) {
      // fal ApiError 는 404(NOT_FOUND)에서 message 가 빈 문자열이다. 그대로 넘기면 terminalizeJob 의
      //   "failure evidence must be nonblank" 가드에 걸려 종결이 실패하고, 그 잡은 영원히 queued 로
      //   남아 그 샷의 재생성을 계속 막는다 (2026-08-27 A1 재현에서 확인).
      //   name/status/cause 를 합성해 사유를 항상 채운다.
      return terminalizeJob(job, describeFinalizeError(error))
    }
    console.error('[fal/reconcile] transient provider fetch failed:', error instanceof Error ? error.message : error)
    return job
  }

  if (result.status === 'IN_QUEUE' || result.status === 'IN_PROGRESS') return job

  if (result.status === 'FAILED') {
    // 생성처가 실패한 연결된 영상은 다음 모델로 넘긴다(2026-10-12). 저장 실패·조회 불가는 여기로 오지 않는다.
    if (job.kind === 'shot_video' && job.video_clip_id) {
      return failDirectorVideoAttemptOrFallback(job, normalizeFailureEvidence(result.error, job.kind))
    }
    return terminalizeJob(job, result.error)
  }
  if (result.status !== 'COMPLETED') return job

  return completeOrTerminalizeJob(
    job,
    job.kind === 'shot_video' || job.kind === 'shot_previz_video'
      ? { media: 'video', url: result.url, payload: result.raw }
      : job.kind === 'editor_music'
        ? { media: 'audio', url: result.url, payload: result.raw }
        : { media: 'image', url: result.url, payload: result.raw },
  )
}

// ── 유령 queued 잡 회수 (#ghost-reconcile 2026-08-17) ──
//
// STALE_QUEUED_MS 를 넘긴 queued 잡은 active 목록에서 숨겨지는데(listActiveGenerationJobs),
// 숨기기만 하면 제출 탭의 폴링이 죽은 잡은 아무도 fal 진실을 회수하지 않는다 — 과금은 끝났고
// 결과가 fal 큐에 있는데 화면은 영영 무반응(실측: rough 잡 5시간 queued 방치). webhook 없는
// 로컬(resolveWebhookUrl()=undefined)에선 폴링이 유일한 완결 경로라 특히 잘 갇힌다.
// active 라우트가 목록 조회 전에 이 스윕을 호출해, 접수된 유령을 fal 진실로 종결시킨다
// (완료→finalize 회수, 실패→failed 배지, 진행 중→그대로). 접수 여부를 확인할 수 없는
// reserved: 행은 여기서도 queued 그대로 보존해 시간만으로 실패·환급하지 않는다.

const GHOST_SWEEP_THROTTLE_MS = 60_000
const GHOST_SWEEP_MAX_JOBS = 5
const ghostSweepLastRun = new Map<string, number>()
// 60s 를 넘기는 스윕(무거운 finalize 연쇄) 동안 다른 탭/폴러가 스로틀 창을 지나 재진입해
//   같은 잡을 중복 스윕하는 것을 막는다 (#ghost-reconcile review S3). 프로세스 로컬이면 충분 —
//   프로세스 간 경합은 finalize 의 CAS 가 최종 방어선이다.
const ghostSweepInFlight = new Set<string>()

export function _resetGhostSweepThrottleForTest(): void {
  ghostSweepLastRun.clear()
  ghostSweepInFlight.clear()
}

/** 프로젝트의 유령 queued 잡을 fal 진실로 종결 시도. 실패는 삼키고 목록 조회를 막지 않는다. */
export async function reconcileGhostQueuedJobs(projectId: string): Promise<number> {
  const last = ghostSweepLastRun.get(projectId) ?? 0
  const now = Date.now()
  if (now - last < GHOST_SWEEP_THROTTLE_MS) return 0
  if (ghostSweepInFlight.has(projectId)) return 0
  ghostSweepInFlight.add(projectId)
  ghostSweepLastRun.set(projectId, now)

  try {
    const { data, error } = await supabaseAdmin
      .from('generation_jobs')
      .select('id')
      .eq('project_id', projectId)
      .eq('status', 'queued')
      // 영상은 30분 · 그림은 10분을 넘긴 것만(2026-11-24 C12) — 진행 목록(listActiveGenerationJobs)이 쓰는 기준의 반대쪽이다.
      .or(staleQueuedOrFilter('stale', now))
      .order('created_at', { ascending: false })
      .limit(GHOST_SWEEP_MAX_JOBS)
    if (error) {
      console.error('[fal/reconcile] ghost sweep query failed:', error.message)
      return 0
    }

    let settled = 0
    for (const { id } of (data ?? []) as Array<{ id: string }>) {
      try {
        // 목록 조회~회수 사이에 webhook/[id] 폴이 먼저 종결했을 수 있다 — 최신 행이 여전히
        //   queued 일 때만 착수해 중복 finalize 시도를 줄인다 (review M11). CAS 는 그대로 최종 방어선.
        const job = await getGenerationJobById(id)
        if (!job || job.status !== 'queued') continue
        const after = await reconcileJobFromFal(job)
        if (after.status !== 'queued') settled += 1
      } catch (e) {
        // 잡 하나의 회수 실패가 스윕 전체·목록 조회를 죽이면 안 된다. 다음 스윕이 재시도한다.
        console.error('[fal/reconcile] ghost sweep job failed:', id, e instanceof Error ? e.message : e)
      }
    }
    if (settled > 0) console.log(`[fal/reconcile] ghost sweep settled ${settled} job(s) (project ${projectId})`)
    return settled
  } finally {
    ghostSweepInFlight.delete(projectId)
  }
}
