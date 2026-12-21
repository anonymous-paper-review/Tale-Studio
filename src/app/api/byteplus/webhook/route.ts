// POST /api/byteplus/webhook?jobId=… — BytePlus(ModelArk) 영상 작업 상태가 바뀌면 오는 알림(2026-12-19 직접 계약).
//
// 알림 내용은 믿지 않는다(서명이 없다). 작업 번호로 우리 작업 행을 찾고, BytePlus 로 보낸 queued 작업이면
//   BytePlus 에 직접 다시 물어(reconcileJobFromFal → fetchBytePlusVideo) 그 답으로 저장 · 다음 생성처로 넘기기를 한다.
//   그래서 누가 이 주소를 아무렇게나 불러도 할 수 있는 일은 "지금 상태 확인"뿐이다. 화면이 닫혀 있어도 영상이 저장되는 길이다.
// 빠르게 2xx 를 돌려준다(BytePlus 는 5초 안에 답이 없으면 다시 보낸다) — 무거운 저장은 응답 뒤에 한다.
import { NextResponse, after } from 'next/server'
import { getGenerationJobById } from '@/lib/generation-jobs'
import { reconcileJobFromFal } from '@/lib/fal/reconcile'
import { isBytePlusRequestId } from '@/lib/byteplus/video'
import { continueVideoBatch } from '@/lib/director/batch-continue'

export const runtime = 'nodejs'
export const maxDuration = 60

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function runAfterResponse(work: () => Promise<void>): Promise<void> {
  try {
    after(work)
  } catch {
    await work()
  }
}

export async function POST(req: Request) {
  const jobId = new URL(req.url).searchParams.get('jobId')
  if (!jobId || !UUID_RE.test(jobId)) return NextResponse.json({ ok: true })
  const job = await getGenerationJobById(jobId)
  if (!job || job.status !== 'queued' || !isBytePlusRequestId(job.request_id)) return NextResponse.json({ ok: true })

  await runAfterResponse(async () => {
    try {
      const settled = await reconcileJobFromFal(job)
      // 저장이 끝났으면 같은 묶음의 다음 영상을 낸다 — fal 웹훅과 같은 자리(#batch-resume).
      if (settled.status === 'completed' && job.batch_id) {
        await continueVideoBatch({ batchId: job.batch_id, projectId: job.project_id })
      }
    } catch (error) {
      // 남은 일은 폴링 · 유령 청소부 · 묶음 주기 점검이 마저 한다.
      console.error('[byteplus/webhook] reconcile failed:', job.id, error instanceof Error ? error.message : error)
    }
  })
  return NextResponse.json({ ok: true })
}
