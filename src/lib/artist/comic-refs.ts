// 만화 원작 칸 참고(2026-12-20 오너 "원작 그림 기반으로 캐릭터시트, 월드시트, 소품시트 그리는거 아냐?" · "기존 플로우에 영향을 주면 안되는데").
//   만화 원고로 만든 작품만: 원고 쪽 주소를 작품 보관함의 기록(comic-refs/manifest.json)에 남기고, 첫 그림을 그리기 전에 그림 읽는 AI 가
//   인물 · 배경 · 소품마다 가장 잘 보이는 칸 하나를 고른다. 그 칸을 잘라 참고 그림으로 넣는다 — 시트로 그대로 쓰지 않는다(말풍선).
//   기록이 없으면(만화가 아닌 작품) 아무것도 하지 않는다. 이 파일은 순수하다 — 저장 · 모델 호출은 comic-refs-server.ts.
//   약속: tests/artist/comic-refs.test.ts

export type ComicRefKind = 'character' | 'location' | 'prop'

export interface ComicRefEntity {
  kind: ComicRefKind
  id: string
  name: string
  description: string
}

/** 작품 보관함의 원고 기록. refs = 찾은 칸(잘라 올린 주소), missing = 원작에 안 나온다고 본 것(다시 찾지 않는다). */
export interface ComicRefsManifest {
  pages: string[]
  refs: Record<string, string>
  missing: string[]
}

export interface ComicRefHit {
  key: string
  /** 0부터 센 원고 그림 순서. */
  page: number
  /** 그 그림 안의 [왼, 위, 오른, 아래] — 0 ~ 1 비율. */
  box: [number, number, number, number]
}

export const COMIC_REFS_MANIFEST_FILE = 'comic-refs/manifest.json'

export function comicRefKey(kind: ComicRefKind, id: string): string {
  return `${kind}:${id}`
}

/**
 * Artist 화면이 이어 그리는 첫 그림의 원작 칸(2026-12-21) — 아직 그리지 않은 인물·장소만. 이미 그림이 있으면 그 그림이 기준이라 null.
 *   만화가 아닌 작품은 표가 비어 늘 null 이다.
 */
export function firstDrawComicRef(refs: ReadonlyMap<string, string>, kind: ComicRefKind, id: string, alreadyDrawn: boolean): string | null {
  if (alreadyDrawn) return null
  return refs.get(comicRefKey(kind, id))?.trim() || null
}

const strings = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [])

/** 기록 읽기 — 원고 쪽이 하나도 없으면 만화 작품이 아니다(null). */
export function readComicRefsManifest(raw: unknown): ComicRefsManifest | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as { pages?: unknown; refs?: unknown; missing?: unknown }
  const pages = strings(o.pages)
  if (!pages.length) return null
  const refs: Record<string, string> = {}
  if (o.refs && typeof o.refs === 'object') {
    for (const [key, url] of Object.entries(o.refs as Record<string, unknown>)) if (typeof url === 'string' && url.trim()) refs[key] = url
  }
  return { pages, refs, missing: strings(o.missing) }
}

/** 아직 찾지 않은 것만 — 찾은 칸 · 안 나온다고 본 것은 다시 묻지 않는다(비용). */
export function comicRefsTargets(manifest: ComicRefsManifest, entities: readonly ComicRefEntity[]): ComicRefEntity[] {
  const done = new Set([...Object.keys(manifest.refs), ...manifest.missing])
  return entities.filter((e) => e.id && e.name.trim() && !done.has(comicRefKey(e.kind, e.id)))
}

const KIND_RULE: Record<ComicRefKind, string> = {
  character: 'a person: box tightly around that one person (head to at least the waist when shown), the panel where the face and clothes are largest and clearest',
  location: 'a place: box the whole panel that shows the widest, clearest view of that place, preferably with the fewest people',
  prop: 'an object: box around that object, the panel where it is largest and clearest',
}

export function buildComicRefsPrompt(entities: readonly ComicRefEntity[], pageCount: number): string {
  return [
    `The ${pageCount} images above are the pages of one comic, in reading order (image 1 to image ${pageCount}).`,
    'For each item below, find the ONE panel where it is shown largest and clearest, and give a box on that image.',
    `Rules by kind — ${KIND_RULE.character}; ${KIND_RULE.location}; ${KIND_RULE.prop}.`,
    'Match people by name in the speech balloons and captions, and by the description. A person who is only a voice (never drawn) is not shown.',
    'If an item is never drawn on any page, give "page": null. Never guess a different person or place.',
    'Items:',
    ...entities.map((e) => `- ${comicRefKey(e.kind, e.id)} — ${e.name}${e.description.trim() ? `: ${e.description.trim()}` : ''}`),
    'Answer ONLY with JSON: {"items":[{"key":"<key>","page":<image number from 1, or null>,"box":[left,top,right,bottom]}]} where the box values are fractions 0 to 1 of that image\'s width and height.',
  ].join('\n')
}

/** 답 읽기 — 목록에 없는 key · 범위 밖 쪽 · 깨진 상자는 뺀다. 읽지 못하면 빈 결과. */
export function parseComicRefs(text: string, entities: readonly ComicRefEntity[], pageCount: number): { hits: ComicRefHit[]; notShown: string[] } {
  const empty = { hits: [], notShown: [] }
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return empty
  let parsed: unknown
  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch {
    return empty
  }
  const items = (parsed as { items?: unknown })?.items
  if (!Array.isArray(items)) return empty
  const known = new Set(entities.map((e) => comicRefKey(e.kind, e.id)))
  const hits: ComicRefHit[] = []
  const notShown: string[] = []
  const seen = new Set<string>()
  for (const item of items as Array<{ key?: unknown; page?: unknown; box?: unknown }>) {
    const key = typeof item?.key === 'string' ? item.key : ''
    if (!known.has(key) || seen.has(key)) continue
    seen.add(key)
    if (item.page === null) {
      notShown.push(key)
      continue
    }
    const page = typeof item.page === 'number' && Number.isInteger(item.page) ? item.page - 1 : -1
    const box = Array.isArray(item.box) && item.box.length === 4 && item.box.every((v) => typeof v === 'number' && v >= 0 && v <= 1)
      ? (item.box as [number, number, number, number])
      : null
    if (page < 0 || page >= pageCount || !box || box[0] >= box[2] || box[1] >= box[3]) continue
    hits.push({ key, page, box })
  }
  return { hits, notShown }
}

/** 이보다 작은 칸은 참고가 안 된다(픽셀). */
export const COMIC_REF_MIN_EDGE = 64
/** 상자 둘레를 넓히는 몫 — AI 가 정한 경계는 조금 어긋난다. */
const PAD = 0.05

/** 그림 안에서 자를 자리(정수 픽셀). 상자가 뒤집혔거나 너무 작으면 null. */
export function cropRect(box: readonly [number, number, number, number], width: number, height: number): { left: number; top: number; width: number; height: number } | null {
  const [l, t, r, b] = box
  if (!(r > l && b > t) || width <= 0 || height <= 0) return null
  const padX = (r - l) * PAD
  const padY = (b - t) * PAD
  const left = Math.max(0, Math.round((l - padX) * width))
  const top = Math.max(0, Math.round((t - padY) * height))
  const right = Math.min(width, Math.round((r + padX) * width))
  const bottom = Math.min(height, Math.round((b + padY) * height))
  if (right - left < COMIC_REF_MIN_EDGE || bottom - top < COMIC_REF_MIN_EDGE) return null
  return { left, top, width: right - left, height: bottom - top }
}

/**
 * 한 번 찾기 — 기록이 없으면(만화가 아닌 작품) null, 찾을 것이 없으면 그대로, 있으면 AI 를 한 번 불러 잘라 올린 주소를 더한다.
 *   AI · 자르기가 실패하면 그것만 빼고 이어 간다(그림은 원작 칸 없이 지금처럼).
 */
export async function runComicRefs(deps: {
  manifest: ComicRefsManifest | null
  entities: readonly ComicRefEntity[]
  ask: (pages: string[], prompt: string) => Promise<string>
  cropAndStore: (hit: ComicRefHit, pageUrl: string) => Promise<string | null>
}): Promise<ComicRefsManifest | null> {
  const { manifest } = deps
  if (!manifest) return null
  const targets = comicRefsTargets(manifest, deps.entities)
  if (!targets.length) return manifest
  let answer = ''
  try {
    answer = await deps.ask(manifest.pages, buildComicRefsPrompt(targets, manifest.pages.length))
  } catch (error) {
    console.warn('[comic-refs] panel search failed (drawing without panels):', error instanceof Error ? error.message : error)
    return manifest
  }
  const { hits, notShown } = parseComicRefs(answer, targets, manifest.pages.length)
  console.log(`[comic-refs] asked ${targets.length}, found ${hits.length}, not shown ${notShown.length}${hits.length ? '' : ` — answer: ${answer.slice(0, 400)}`}`)
  const refs = { ...manifest.refs }
  for (const hit of hits) {
    try {
      const url = await deps.cropAndStore(hit, manifest.pages[hit.page])
      if (url) refs[hit.key] = url
    } catch (error) {
      console.warn(`[comic-refs] crop failed for ${hit.key}:`, error instanceof Error ? error.message : error)
    }
  }
  return { ...manifest, refs, missing: [...new Set([...manifest.missing, ...notShown])] }
}

/** 인물 시트의 정체성 참고 그림 — 사람이 카드에 붙인 사진이 이기고, 없으면 원작 칸. */
export function characterSourceImage(derivedFromUrl: string | null | undefined, comicRef: string | null | undefined): string | null {
  return derivedFromUrl?.trim() || comicRef?.trim() || null
}

/** 배경 첫 그림의 원작 칸 참고 — 앞 화 그림(시리즈)이 있으면 그쪽이 이긴다(null). 칸은 장소만 보고 다시 그리게 한다. */
export function locationComicReference(
  seriesWideShotUrl: string | null | undefined,
  comicRef: string | null | undefined,
): { urls: string[]; prompt: (base: string) => string } | null {
  if (seriesWideShotUrl || !comicRef?.trim()) return null
  return { urls: [comicRef.trim()], prompt: withComicPlaceReference }
}

export function withComicPlaceReference(prompt: string): string {
  return [
    prompt,
    'the LAST reference image is a panel from the original comic that shows this same place — take ONLY the identity of the place from it: the layout, landmarks, architecture, furniture and colors',
    'redraw that place in the art style declared for this image; leave out the people, speech balloons, captions and sound-effect lettering in that panel',
  ].join('\n')
}

/** 소품 그림의 원작 칸 참고 절. */
export const COMIC_PROP_REFERENCE_CLAUSE =
  'The LAST reference image is a panel from the original comic that shows this same object — keep its shape, parts and colors; leave out the people, speech balloons, captions and lettering in that panel.'
