// POST /api/produce/comic-style-page — 만화 그림체로 정할 쪽을 고른다 (2026-12-20 좀비 웹툰 QA).
//   첫 쪽이 사람 없는 풍경이면 인물 그림이 원작 그림체를 따르지 못한다 — 인물이 잘 보이는 쪽을 모델이 고른다.
//   실패하면 502 — 호출부(채팅)가 첫 쪽을 쓴다. 동의 · 주소 확인은 anchor-medium 과 같다.
import { NextResponse } from 'next/server'
import { getUser } from '@/lib/supabase/auth'
import { demoWriteBlock } from '@/lib/demo/guard-server'
import { userOwnsProject } from '@/lib/generation-jobs'
import { isOwnMediaUrl } from '@/lib/upload/attachment'
import { isAnalysisConsent } from '@/lib/style-facets/consent'
import { MAX_STYLE_PAGE_CANDIDATES } from '@/lib/producer/comic-style-page'
import { pickComicStylePage } from '@/lib/producer/comic-style-page-llm'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(req: Request) {
  const demoBlocked = demoWriteBlock(req)
  if (demoBlocked) return demoBlocked
  const user = await getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = (await req.json().catch(() => null)) as { projectId?: unknown; imageUrls?: unknown; consent?: unknown } | null
  const projectId = typeof body?.projectId === 'string' ? body.projectId : ''
  const imageUrls = Array.isArray(body?.imageUrls) ? body.imageUrls.filter((u): u is string => typeof u === 'string') : []
  if (!projectId || imageUrls.length === 0) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  if (!isAnalysisConsent(body?.consent)) return NextResponse.json({ error: 'analysis_consent_required' }, { status: 400 })
  if (!imageUrls.every(isOwnMediaUrl)) return NextResponse.json({ error: 'Only images uploaded to this project can be analyzed.' }, { status: 400 })
  if (!(await userOwnsProject(projectId, user.id))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  try {
    const { index } = await pickComicStylePage(imageUrls.slice(0, MAX_STYLE_PAGE_CANDIDATES))
    if (index === null) return NextResponse.json({ error: 'page_pick_failed' }, { status: 502 })
    return NextResponse.json({ index })
  } catch (error) {
    console.error('[comic-style-page] failed:', error)
    return NextResponse.json({ error: 'page_pick_failed' }, { status: 502 })
  }
}
