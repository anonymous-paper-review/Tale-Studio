// 더한 샷 채운 칸의 표시(오너 2026-11-27 N2) — 계산(added_shot.ts) 없이 표시만 읽는 곳(실사 지시문의 멈춘 러프 판정 등)이 가볍게 쓴다.
//   채운 칸 = 같은 씬 앞뒤 샷 · 씬 무대로 채운 자리 · 자세 · 빛이다. 움직임 설계가 아니다 — 러프는 지금처럼 멈춘 한 순간으로 그려진다.
export const ADDED_FILL_VERSION = 1

/** 앞뒤 샷으로 채운 설계 칸인가(static_spec.added_fill). */
export function isAddedFillSpec(spec: unknown): boolean {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return false
  const mark = (spec as { added_fill?: unknown }).added_fill
  return !!mark && typeof mark === 'object' && !Array.isArray(mark)
}

/**
 * 러프 칸 재료(w1202 B) — 한 샷 설계로 채운 더한 샷은 영상 움직임 칸(dynamic_spec)이 없어도 설계한 움직임 한 줄을 끝 장 재료로 싣는다.
 *   채운 더한 샷의 끝 장은 "시작과 거의 같은 멈춘 그림"이었다. 영상 칸은 쓰지 않는다(영상은 지금처럼).
 *   그 밖의 샷은 받은 그대로 — 파이프라인 샷의 러프 칸은 한 글자도 안 바뀐다. 약속: tests/writer/added-shot-design.test.ts
 */
export function addedDesignRoughSpec<S, D>(staticSpec: S, dynamicSpec: D | null | undefined): { staticSpec: S; dynamicSpec?: D } {
  if (dynamicSpec) return { staticSpec, dynamicSpec }
  const mark = (staticSpec as { added_fill?: { design?: { out?: { motion?: unknown } } } } | null)?.added_fill
  const motion = mark?.design?.out?.motion
  if (!isAddedFillSpec(staticSpec) || typeof motion !== 'string' || !motion.trim()) return { staticSpec, dynamicSpec: undefined }
  const shotId = (staticSpec as { shot_id?: unknown }).shot_id
  const synthesized = {
    shot_id: typeof shotId === 'string' ? shotId : '',
    camera_motion: { type: 'static', speed: 'slow', magnitude: 'minimal' },
    character_motion: [],
    motion_prompt: motion.trim(),
  }
  return { staticSpec, dynamicSpec: synthesized as unknown as D }
}

/**
 * 한 샷 설계가 이 샷의 움직임을 정했는가 — 설계한 움직임 글이 있거나 끝 배치(END)가 있다(검토 M1).
 *   그런 샷의 러프는 끝 장이 시작과 다르다 — 실사가 "멈춘 러프"로 보지 않는다(still-prompt roughIsStaticHold).
 */
export function addedDesignMoves(spec: unknown): boolean {
  if (!isAddedFillSpec(spec)) return false
  const s = spec as { added_fill?: { design?: { out?: { motion?: unknown } } }; screen_layout?: { characters?: unknown } }
  const motion = s.added_fill?.design?.out?.motion
  if (!s.added_fill?.design) return false
  if (typeof motion === 'string' && motion.trim()) return true
  const chars = Array.isArray(s.screen_layout?.characters) ? (s.screen_layout?.characters as Array<{ end?: unknown }>) : []
  return chars.some((c) => !!c && typeof c === 'object' && !!c.end)
}
