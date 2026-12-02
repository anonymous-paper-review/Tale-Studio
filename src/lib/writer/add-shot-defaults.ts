// [+ 샷 추가] 창이 처음 보여 주는 값 — 창(add-item-dialog)과 더한 샷 채우기(stage/added_shot)가 같이 쓴다.
//   창은 이 값을 그대로 저장하므로, 저장된 값이 이것과 같으면 사람이 고른 값이 아니다(채우기가 앞뒤 샷의 빛을 잇는다 — 오너 2026-11-27 N2).
//   약속: tests/writer/added-shot-fill.test.ts
import type { LightingConfig, ShotType } from '@/types/shot'

export const ADD_SHOT_START_LIGHTING: Readonly<LightingConfig> = { position: 'front', brightness: 50, colorTemp: 5600 }

// 크기를 정하지 않고 더한 샷의 크기(w1202 B4 — 오너 2026-12-02 "주변 shot 과 너무 안 맞는다") — 파이프라인 크기 문법(decoupage
//   "같은 사이즈를 연속 배치하지 마라" · "인접 샷 사다리 3단계 이상 점프 금지")을 앞뒤 샷에 맞춰 적용한다. 예전에는 언제나 MS 라
//   씬이 MS · MS · MS 로 늘어섰다. 사람이 크기를 준 샷(보드 창 · 채팅이 준 크기)에는 쓰지 않는다.
//   약속: tests/writer/added-shot-people.test.ts
const SIZE_LADDER: readonly ShotType[] = ['ECU', 'CU', 'MCU', 'MS', 'MFS', 'FS', 'WS', 'EWS']
/** 고르는 차례 — MS 에 가까운 것 먼저, 같은 거리면 더 가까운(타이트한) 크기 먼저. */
const SIZE_PREFERENCE: readonly ShotType[] = ['MS', 'MCU', 'MFS', 'CU', 'FS', 'WS', 'ECU', 'EWS']
/** 사다리 밖 크기는 가까운 칸으로 잰다(투샷 · 어깨 너머 ≈ MS). POV · TRACK 은 크기를 말하지 않아 재지 않는다. */
const LADDER_ALIAS: Partial<Record<string, ShotType>> = { '2S': 'MS', OTS: 'MS' }

function ladderIndex(type: string | null | undefined): number | null {
  if (!type) return null
  const at = SIZE_LADDER.indexOf((LADDER_ALIAS[type] ?? type) as ShotType)
  return at >= 0 ? at : null
}

/**
 * 같은 씬 바로 앞 샷 · 바로 뒤 샷 크기 사이에 넣을 크기 — 둘과 같은 크기를 피하고 둘 모두에서 사다리 두 칸 안.
 *   그런 크기가 없으면(앞뒤가 너무 멀다) 둘과 다르기만 한 MS 쪽 크기, 앞뒤가 없으면 MS.
 */
export function addedShotSizeBetween(prev: string | null | undefined, next: string | null | undefined): ShotType {
  const near = [ladderIndex(prev), ladderIndex(next)].filter((i): i is number => i !== null)
  const differs = (type: ShotType) => type !== prev && type !== next
  const fits = SIZE_PREFERENCE.find((type) => differs(type) && near.every((i) => Math.abs(SIZE_LADDER.indexOf(type) - i) <= 2))
  return fits ?? SIZE_PREFERENCE.find(differs) ?? 'MS'
}
