// 만화 원작 칸 참고 — 저장 · 모델 호출 · 자르기(서버). 규칙은 comic-refs.ts(순수). 약속: tests/artist/comic-refs.test.ts
//   기록은 작품 보관함의 파일(`{작업 공간}/{프로젝트}/comic-refs/manifest.json`) 하나다 — DB 칸을 새로 만들지 않고,
//   만화 원고로 만든 작품에만 생긴다. 파일이 없으면 아무것도 하지 않는다(만화가 아닌 작품은 지금 그대로).
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { CLAUDE_MODEL, getAnthropicClient } from '@/lib/claude'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { mediaDownload, mediaPublicUrl, mediaUpload } from '@/lib/storage/media'
import { isOwnMediaUrl } from '@/lib/storage/media-url'
import {
  COMIC_REFS_MANIFEST_FILE,
  comicRefKey,
  cropRect,
  readComicRefsManifest,
  runComicRefs,
  type ComicRefEntity,
  type ComicRefHit,
  type ComicRefsManifest,
} from '@/lib/artist/comic-refs'

const CANONICAL_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

async function projectFolder(projectId: string): Promise<string | null> {
  const { data } = await supabaseAdmin.from('projects').select('workspace_id').eq('id', projectId).maybeSingle()
  const workspaceId = (data as { workspace_id?: string } | null)?.workspace_id
  return workspaceId && CANONICAL_SEGMENT.test(workspaceId) && CANONICAL_SEGMENT.test(projectId) ? `${workspaceId}/${projectId}` : null
}

async function readManifest(folder: string): Promise<ComicRefsManifest | null> {
  const { data, error } = await mediaDownload(`${folder}/${COMIC_REFS_MANIFEST_FILE}`)
  if (error || !data) return null
  try {
    return readComicRefsManifest(JSON.parse(await data.text()))
  } catch {
    return null
  }
}

async function writeManifest(folder: string, manifest: ComicRefsManifest): Promise<void> {
  const body = Buffer.from(JSON.stringify(manifest))
  const { error } = await mediaUpload(`${folder}/${COMIC_REFS_MANIFEST_FILE}`, body, { contentType: 'application/json', upsert: true, cacheControl: '0' })
  if (error) throw new Error(`comic refs manifest write failed: ${error.message}`)
}

/** 만화 원고를 대본으로 옮긴 뒤 — 원고 쪽 주소를 기록한다. 다시 옮기면 찾은 칸도 비운다(원고가 바뀌었을 수 있다). 실패는 던지지 않는다. */
export async function saveComicPages(projectId: string, pages: string[]): Promise<void> {
  try {
    const own = pages.filter((url) => isOwnMediaUrl(url))
    if (!own.length) return
    const folder = await projectFolder(projectId)
    if (!folder) return
    await writeManifest(folder, { pages: own, refs: {}, missing: [] })
  } catch (error) {
    console.warn('[comic-refs] could not record comic pages:', error instanceof Error ? error.message : error)
  }
}

async function askPanels(pages: string[], prompt: string): Promise<string> {
  const started = Date.now()
  const response = await getAnthropicClient().messages.create({
    model: CLAUDE_MODEL,
    // 33개 남짓의 칸 상자 JSON — 4,000 으로는 답이 비어 왔다(2026-12-20 좀비 웹툰 확인: 생각에 다 써 버림).
    max_tokens: 16000,
    messages: [
      {
        role: 'user',
        content: [
          ...pages.map((url) => ({ type: 'image' as const, source: { type: 'url' as const, url } })),
          { type: 'text' as const, text: prompt },
        ],
      },
    ],
  })
  console.log(`[comic-refs] model=${response.model} pages=${pages.length} stop=${response.stop_reason} ${Date.now() - started}ms`)
  return response.content.map((block) => (block.type === 'text' ? block.text : '')).join('').trim()
}

async function loadEntities(projectId: string): Promise<ComicRefEntity[]> {
  const [{ data: chars }, { data: looks }, { data: locations }, { data: props }] = await Promise.all([
    supabaseAdmin.from('characters').select('character_id, name, entity_type').eq('project_id', projectId),
    supabaseAdmin.from('character_appearances').select('character_id, appearance').eq('project_id', projectId).eq('is_default', true),
    supabaseAdmin.from('locations').select('location_id, name, visual_description').eq('project_id', projectId),
    supabaseAdmin.from('props').select('prop_id, name, appearance').eq('project_id', projectId),
  ])
  const lookOf = new Map(((looks ?? []) as Array<{ character_id: string; appearance: string | null }>).map((row) => [row.character_id, row.appearance ?? '']))
  return [
    ...((chars ?? []) as Array<{ character_id: string; name: string | null; entity_type?: string | null }>)
      .filter((row) => row.entity_type !== 'object')
      .map((row) => ({ kind: 'character' as const, id: row.character_id, name: row.name ?? '', description: lookOf.get(row.character_id) ?? '' })),
    ...((locations ?? []) as Array<{ location_id: string; name: string | null; visual_description: string | null }>)
      .map((row) => ({ kind: 'location' as const, id: row.location_id, name: row.name ?? '', description: row.visual_description ?? '' })),
    ...((props ?? []) as Array<{ prop_id: string; name: string | null; appearance: string | null }>)
      .map((row) => ({ kind: 'prop' as const, id: row.prop_id, name: row.name ?? '', description: row.appearance ?? '' })),
  ]
}

async function cropAndStore(folder: string, hit: ComicRefHit, pageUrl: string): Promise<string | null> {
  const res = await fetch(pageUrl)
  if (!res.ok) return null
  const image = sharp(Buffer.from(await res.arrayBuffer())).rotate()
  const meta = await image.metadata()
  const rect = cropRect(hit.box, meta.width ?? 0, meta.height ?? 0)
  if (!rect) return null
  const data = await image.extract(rect).jpeg({ quality: 90 }).toBuffer()
  // 한글 id(배경 "거실" · "거리")는 글자를 지우면 이름이 겹쳐 서로 덮었다 — key 의 지문으로 이름을 짓는다.
  const path = `${folder}/comic-refs/${createHash('sha256').update(hit.key).digest('hex').slice(0, 16)}.jpg`
  const { error } = await mediaUpload(path, data, { contentType: 'image/jpeg', upsert: true })
  if (error) throw new Error(error.message)
  return `${mediaPublicUrl(path)}?v=${Date.now()}`
}

/** 원작 칸 주소 — key(comicRefKey) → 잘라 올린 그림. 만화 작품이 아니면 빈 표. */
export type ComicRefs = ReadonlyMap<string, string>

/**
 * 첫 그림을 그리기 전에 부른다 — 아직 찾지 않은 인물 · 배경 · 소품만 한 번에 찾아 기록하고 지금 표를 돌려준다.
 *   만화가 아닌 작품은 기록 파일이 없어 AI 를 부르지 않는다. 어떤 실패도 던지지 않는다(그림은 원작 칸 없이 지금처럼).
 */
export async function ensureComicRefs(projectId: string): Promise<ComicRefs> {
  try {
    const folder = await projectFolder(projectId)
    if (!folder) return new Map()
    const manifest = await readManifest(folder)
    if (!manifest) return new Map()
    const next = await runComicRefs({
      manifest,
      entities: await loadEntities(projectId),
      ask: askPanels,
      cropAndStore: (hit, pageUrl) => cropAndStore(folder, hit, pageUrl),
    })
    if (next && next !== manifest) await writeManifest(folder, next).catch((error) => console.warn('[comic-refs]', error instanceof Error ? error.message : error))
    return new Map(Object.entries(next?.refs ?? {}))
  } catch (error) {
    console.warn('[comic-refs] skipped:', error instanceof Error ? error.message : error)
    return new Map()
  }
}

/** 찾아 둔 칸을 읽기만 한다 — AI 를 부르지 않는다. 기록이 없거나 못 읽으면 빈 표. */
export async function readComicRefs(projectId: string): Promise<ComicRefs> {
  try {
    const folder = await projectFolder(projectId)
    const manifest = folder ? await readManifest(folder) : null
    return new Map(Object.entries(manifest?.refs ?? {}))
  } catch {
    return new Map()
  }
}

/** 원고 쪽은 그대로 두고 찾은 칸을 모두 비운다 — 다음 찾기가 처음부터 다시 찾는다. */
export async function resetComicRefs(projectId: string): Promise<void> {
  const folder = await projectFolder(projectId)
  const manifest = folder ? await readManifest(folder) : null
  if (folder && manifest) await writeManifest(folder, { pages: manifest.pages, refs: {}, missing: [] })
}

/** 원고 기록이 있는가(만화 원고로 만든 작품인가). */
export async function comicRefsRecorded(projectId: string): Promise<boolean> {
  const folder = await projectFolder(projectId)
  return !!folder && !!(await readManifest(folder))
}

/** 표에서 한 칸 — 없으면 null. */
export function comicRefOf(refs: ComicRefs | null | undefined, kind: ComicRefEntity['kind'], id: string): string | null {
  return refs?.get(comicRefKey(kind, id)) ?? null
}
