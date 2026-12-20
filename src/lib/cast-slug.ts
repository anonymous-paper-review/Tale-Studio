// cast-slug — 캐스트 이름 → character_id slug 생성 (producer 소유, producer-story-gate §3).
//   storage 경로·씬 참조가 전부 slug 기준이므로 ascii-safe 해야 한다 → 비-ascii(한글 등)는 제거.
//   결과가 비면(예: 순수 한글 이름) 'char' 로 폴백하고, 중복은 _2, _3… suffix 로 푼다.
//   slug 는 생성 후 불변(rename 은 표시명 name 만 변경) — OQ3 결정.

// 영어 한 글자 · 흔한 영어 낱말은 번호가 될 수 없다(2026-12-20 좀비 웹툰 시험) — "목소리 A"의 번호가 a 가 되자
//   문장을 이름으로 푸는 길(resolve-entity-names)이 대사 · 그림 지시문의 관사 a 를 전부 "목소리 A"로 바꿨다.
const WORD_LIKE_IDS = new Set([
  'a', 'an', 'the', 'i', 'me', 'my', 'we', 'us', 'he', 'she', 'it', 'is', 'am', 'be', 'to', 'of', 'in', 'on', 'at',
  'by', 'as', 'if', 'or', 'and', 'so', 'no', 'not', 'do', 'go', 'up', 'you', 'his', 'her', 'its', 'our', 'for', 'but', 'all',
])

/** 문장 속 보통 낱말과 겹치는 번호인가 — 영어 한 글자 · 숫자만(목소리2 → 2) · 흔한 영어 낱말. 이런 번호는 만들지도, 문장에서 이름으로 바꾸지도 않는다. */
export function isWordLikeId(id: string): boolean {
  const key = id.trim().toLowerCase()
  return /^[a-z]$/.test(key) || /^\d+$/.test(key) || WORD_LIKE_IDS.has(key)
}

export function slugifyIdentifier(name: string, fallback: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]/g, '') // ascii 영숫자/공백/_/- 만 남김 (한글·기호 제거)
    .replace(/[\s-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return base && !isWordLikeId(base) ? base : fallback
}

export function slugifyName(name: string): string {
  return slugifyIdentifier(name, 'char')
}

/**
 * 캐스트 배열에 character_id 를 부여. 이미 있으면 유지, 없으면 name 기반 생성 + 중복 suffix.
 * 입력 순서대로 결정적(deterministic)으로 부여한다.
 */
export function assignCastSlugs<T extends { name: string; characterId?: string }>(
  cast: T[],
): (T & { character_id: string })[] {
  const used = new Set<string>()
  return cast.map((m) => {
    const base = m.characterId?.trim() || slugifyName(m.name)
    let slug = base
    let n = 2
    while (used.has(slug)) slug = `${base}_${n++}`
    used.add(slug)
    return { ...m, character_id: slug }
  })
}

export function assignLocationSlugs<T extends { name: string; locationId?: string }>(
  locations: T[],
): (T & { location_id: string })[] {
  const used = new Set<string>()
  return locations.map((location) => {
    const base = location.locationId?.trim() || slugifyIdentifier(location.name, 'location')
    let slug = base
    let n = 2
    while (used.has(slug)) slug = `${base}_${n++}`
    used.add(slug)
    return { ...location, location_id: slug }
  })
}
