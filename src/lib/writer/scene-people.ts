// 씬 등장 목록 중 사람(인물 표에 있는 것)만 — 등장 목록에 섞인 소품(휴대폰 · 쪽지 · 우산)은 뺀다.
//   Director 채팅(결정 12a · 12c)이 먼저 쓰던 규칙을 모든 샷 더하기 길(writer-store addShot — 보드 [+ 샷 추가] · 씬 팝업 · 우클릭 · 채팅)이 같이 쓴다(w1202 A).
//   소품 id 가 인물 칸에 들어가면 채우기가 자리를 못 잡고 실사 일괄 전체가 409(영어 토스트)로 멈췄다.
//   [+ 샷 추가] 창의 등장 줄도 저장과 같은 함수(inheritedShotCast)로 보인다(w1202 통합 확인 — 창은 소품 id 까지 보이는데 저장은 사람만 했다).
//   약속: tests/writer/added-shot-people.test.ts · tests/director/chat-add-shot.test.ts · tests/writer/storyboard-add-shot.test.ts

export interface SceneCastMember {
  id: string
  name: string
}

export type CastManifest = {
  scenes: ReadonlyArray<{ sceneId: string; charactersPresent?: readonly string[] }>
  characters?: ReadonlyArray<{ characterId: string; name: string }>
} | null | undefined

/** 그 씬 등장 목록 중 인물 표(characters)에 있는 사람(id · 이름) — 등장 목록에 섞인 소품은 뺀다(혼자 정한 것 12a). 없는 씬이면 null. */
export function scenePeople(manifest: CastManifest, sceneId: string): SceneCastMember[] | null {
  const scene = manifest?.scenes.find((candidate) => candidate.sceneId === sceneId)
  if (!scene) return null
  const people = new Map((manifest?.characters ?? []).map((character) => [character.characterId, character.name]))
  return [...new Set(scene.charactersPresent ?? [])].flatMap((id) => (people.has(id) ? [{ id, name: people.get(id)! }] : []))
}

/**
 * 인물을 따로 주지 않고 더한 샷이 물려받는 인물 — 그 씬 등장 목록 중 사람만(소품 빼고).
 * 인물 표가 비어 사람을 가를 수 없으면 undefined: 부르는 쪽이 지금처럼 씬 등장 목록을 물려받는다(혼자 정한 것 12c · 12f, 검토 rev-director-r2 2-2).
 */
export function inheritedShotPeople(manifest: CastManifest, sceneId: string): string[] | undefined {
  if ((manifest?.characters ?? []).length === 0) return undefined
  return scenePeople(manifest, sceneId)?.map((member) => member.id)
}

/**
 * 인물을 따로 주지 않고 더한 샷이 물려받는 인물(id · 보이는 이름) — 저장(writer-store addShot)과 [+ 샷 추가] 창의 등장 줄이 같이 쓴다.
 *   인물 표가 있으면 씬 등장 목록 중 사람만(소품 빼고) 이름과 함께, 비어 가를 수 없으면 씬 등장 목록 그대로(이름을 몰라 id). 없는 씬이면 null.
 */
export function inheritedShotCast(manifest: CastManifest, sceneId: string): SceneCastMember[] | null {
  const scene = manifest?.scenes.find((candidate) => candidate.sceneId === sceneId)
  if (!scene) return null
  if ((manifest?.characters ?? []).length > 0) return scenePeople(manifest, sceneId)
  return [...new Set(scene.charactersPresent ?? [])].map((id) => ({ id, name: id }))
}
