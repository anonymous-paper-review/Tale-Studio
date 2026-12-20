// 소품 그림 서버 첫 그림(D7 · 리드 결정 2, 2026-11-22) — [만들기]의 인물 · 배경 첫 그림(draft-trigger) 다음에 그림 없는 소품을 그린다.
//   빈칸만(멱등): 그림이 있거나 · 그리는 중이거나 · 같은 소품 실패가 상한에 닿았으면 건너뛴다. 자리가 없으면 건너뛰고 기록을 남긴다 —
//   화면이 인물 · 배경을 다 그린 뒤 이어 그린다(artist-store continueMissingProps). 각 소품의 실패는 흡수한다(자동 재시도 없음).
//   service-role 전용. 약속: tests/artist/prop-drafts.test.ts
import { supabaseAdmin } from '@/lib/supabase/admin'
import { countFailedJobsForTarget, AUTO_GENERATION_GIVE_UP_THRESHOLD } from '@/lib/generation-jobs'
import { resolveStyleAnchor } from '@/lib/style-anchor'
import { styleDrawsWithoutReference } from '@/lib/style-facets/reference-image'
import { resolvePhotoLook } from '@/lib/style-facets/photo-look'
import { assertUserTextAllowed } from '@/lib/moderation/creem'
import { recordWriterObservabilityEvent } from '@/lib/writer/debug-events'
import { styleIdOf } from '@/lib/series/snapshot'
import { propImageStamp } from '@/lib/artist/prop-image'
import { planPropImageSubmit } from '@/lib/artist/prop-image-plan'
import { PROP_SHEET_FILE } from '@/lib/artist/prop-sheet-template'
import { templateAssetUrl } from '@/lib/storage/template-asset'
import { hasQueuedPropImageJob, submitPropImageJob } from '@/lib/artist/prop-jobs'
import { comicRefOf, readComicRefs } from '@/lib/artist/comic-refs-server'

export interface PropDraftResult {
  submitted: number
  skipped: number
  failed: number
}

export async function triggerPropDrafts(projectId: string): Promise<PropDraftResult> {
  const result: PropDraftResult = { submitted: 0, skipped: 0, failed: 0 }
  try {
    const [{ data: props }, { data: project }] = await Promise.all([
      supabaseAdmin.from('props').select('prop_id, name, appearance, image_url').eq('project_id', projectId).is('image_url', null),
      supabaseAdmin.from('projects').select('workspace_id, style_anchor_key, custom_style_anchor, settings').eq('id', projectId).maybeSingle(),
    ])
    const rows = ((props ?? []) as Array<{ prop_id: string; name: string; appearance: string | null; image_url: string | null }>).filter((row) => !row.image_url)
    if (!rows.length || !project) return result
    const anchor = await resolveStyleAnchor(project as Parameters<typeof resolveStyleAnchor>[0])
    const styleWithoutReference = !anchor && (await styleDrawsWithoutReference(project as Parameters<typeof styleDrawsWithoutReference>[0]))
    const styleId = styleIdOf(project as { style_anchor_key?: string | null; custom_style_anchor?: unknown })
    const workspaceId = (project as { workspace_id: string }).workspace_id
    // 소품 양식(m1126 A2) — 카드 · 창의 그리기와 같은 양식. 못 올리면 양식 없이 그린다.
    const templateUrl = await templateAssetUrl(PROP_SHEET_FILE)
    // 실사 그림체(기준 그림 없는 실사)만 사진 글(리드 R2) — 카드 · 창의 그리기와 같다.
    const photoLook = anchor ? null : await resolvePhotoLook(project as Parameters<typeof resolvePhotoLook>[0])
    // 만화 원작 칸(2026-12-20 오너) — 인물 · 배경과 함께 앞에서 찾아 둔 기록을 읽기만 한다(AI 를 부르지 않는다). 만화가 아닌 작품은 빈 표.
    const comicRefs = await readComicRefs(projectId)
    for (const row of rows) {
      if (await hasQueuedPropImageJob(projectId, row.prop_id)) {
        result.skipped++
        continue
      }
      if ((await countFailedJobsForTarget(projectId, 'prop_image', { propId: row.prop_id })) >= AUTO_GENERATION_GIVE_UP_THRESHOLD) {
        result.skipped++
        continue
      }
      try {
        const appearance = row.appearance ?? ''
        // 만화 원고로 만든 작품이면 그 소품이 나온 원작 칸을 마지막 참고 그림으로(2026-12-20 오너).
        const comicPanelUrl = comicRefOf(comicRefs, 'prop', row.prop_id)
        const plan = planPropImageSubmit({ name: row.name, appearance, anchor, styleWithoutReference, templateUrl, photoLook, comicPanelUrl })
        const moderation = await assertUserTextAllowed([row.name, appearance], { projectId, kind: 'prop_image', userId: null })
        try {
          const job = await submitPropImageJob({
            projectId,
            propId: row.prop_id,
            plan,
            stamp: propImageStamp(appearance, styleId),
            actor: 'writer',
            userId: null,
            workspaceId,
            styleAnchorKey: anchor?.key ?? null,
            safeMode: false,
            chatTraceId: null,
            moderation,
          })
          await recordWriterObservabilityEvent(projectId, 'fal_submit_accepted', { source: 'writer_v2_design', kind: 'prop_image', propId: row.prop_id, model: job.model, requestId: job.request_id }, { generationJobId: job.id })
          result.submitted++
        } catch (error) {
          if (error instanceof Error && error.name === 'GenerationCapacityError') {
            // 자리가 없어 예약이 거절됐다 — 이 소품은 건너뛰고 다른 소품은 계속한다(화면이 나중에 이어 그린다).
            const capacity = error as Error & { axis?: string; queued?: number; limit?: number }
            result.skipped++
            await recordWriterObservabilityEvent(projectId, 'asset_trigger_blocked', { source: 'writer_v2_design', reason: 'capacity', axis: capacity.axis, queued: capacity.queued, limit: capacity.limit, kind: 'prop_image', propId: row.prop_id })
            continue
          }
          throw error
        }
      } catch (error) {
        result.failed++
        await recordWriterObservabilityEvent(projectId, 'route_failed', { source: 'writer_v2_design', kind: 'prop_image', propId: row.prop_id, error: error instanceof Error ? error.message : String(error) })
        console.error(`[prop-drafts] ${projectId}/${row.prop_id} submit failed:`, error instanceof Error ? error.message : error)
      }
    }
  } catch (error) {
    console.error(`[prop-drafts] ${projectId} failed:`, error instanceof Error ? error.message : error)
  }
  return result
}
