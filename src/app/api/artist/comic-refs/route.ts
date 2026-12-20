// POST /api/artist/comic-refs — 만화 원작 칸 찾기를 지금 돌리고 찾은 칸 주소를 돌려준다(2026-12-20 오너 "원작 그림 기반으로 시트를").
//   첫 그림 자동 초안(triggerAssetDrafts)이 같은 일을 하므로 보통은 부를 일이 없다 — 그림을 새로 그리지 않고 칸이 맞게 잘렸는지 보는 확인용.
//   pages(원고 쪽 · 긴 쪽은 나눈 조각, 대본 옮기기와 같은 그림 주소)는 원고 기록이 아직 없는 작품(이 기능 전에 만든 만화 작품)만 받는다 — 이 프로젝트에 올린 그림 주소만.
//   그림 생성은 하지 않는다. 그림 읽는 AI 는 찾을 것이 남았을 때만 부른다. 약속: tests/artist/comic-refs.test.ts
import { NextResponse } from 'next/server'
import { getUser } from '@/lib/supabase/auth'
import { demoWriteBlock } from '@/lib/demo/guard-server'
import { userOwnsProject } from '@/lib/generation-jobs'
import { isOwnMediaUrl, MAX_ATTACHMENT_IMAGES } from '@/lib/upload/attachment'
import { comicRefsRecorded, ensureComicRefs, resetComicRefs, saveComicPages } from '@/lib/artist/comic-refs-server'

export const runtime = 'nodejs'
export const maxDuration = 120

export async function POST(req: Request) {
  const demoBlocked = demoWriteBlock(req)
  if (demoBlocked) return demoBlocked
  const user = await getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = (await req.json().catch(() => null)) as { projectId?: unknown; pages?: unknown; redo?: unknown } | null
  const projectId = typeof body?.projectId === 'string' ? body.projectId : ''
  if (!projectId) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const pages = Array.isArray(body?.pages) ? body.pages.filter((u): u is string => typeof u === 'string') : []
  if (pages.length > MAX_ATTACHMENT_IMAGES || !pages.every((url) => isOwnMediaUrl(url) && url.includes(`/${projectId}/`))) {
    return NextResponse.json({ error: 'Only comic pages uploaded to this project can be used.' }, { status: 400 })
  }
  if (!(await userOwnsProject(projectId, user.id))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  if (pages.length && !(await comicRefsRecorded(projectId))) await saveComicPages(projectId, pages)
  // redo: 찾은 칸을 비우고 처음부터 다시 찾는다(그림 읽는 AI 한 번).
  else if (body?.redo === true) await resetComicRefs(projectId)
  const refs = await ensureComicRefs(projectId)
  return NextResponse.json({ refs: Object.fromEntries(refs) })
}
