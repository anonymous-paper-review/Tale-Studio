// 모습 추가 창(인물 · 배경 · 소품 공용)의 상태 — 창 한 번 열기 = 한 회차(오너 2026-12-01 Artist 줄).
//   [모습 추가하고 이미지 만들기]는 모습(이름 · 때 · 설명)만 저장하고 창을 닫는다. 그림은 저장 함수가 뒤에서 그린다(창이 그림을 기다리지 않는다).
//   창은 판마다 하나라 카드들이 같이 쓴다 — 다른 카드로 열거나 닫으면 새 회차가 되어, 쓰던 글 · 도는 원 · 안내가 다른 카드로 새지 않는다.
//   저장이 끝났을 때 그 회차가 아직 열려 있을 때만 창을 닫는다(늦게 끝난 앞 저장이 새로 연 다른 카드의 창을 닫지 않게).
//   약속: tests/artist/add-appearance-popup.test.ts
import type { NarrativeTime } from '@/types/asset'

export interface LookDraft {
  label: string
  time: NarrativeTime
  text: string
}

export interface LookFormState extends LookDraft {
  /** 창을 연 카드(인물 · 배경 · 소품 id). 닫혀 있으면 null. */
  target: string | null
  /** 열고 닫을 때마다 하나씩 는다 — 저장이 끝났을 때 그 창이 아직 같은 회차인지 가린다. */
  session: number
  saving: boolean
  error: string | null
}

export const CLOSED_LOOK_FORM: LookFormState = { target: null, session: 0, label: '', time: 'past', text: '', saving: false, error: null }

/**
 * 창을 연 카드가 바뀌면 새 회차다. 다른 카드(또는 닫았다 다시 연 같은 카드)로 열면 빈 창,
 *   닫으면 회차만 끝낸다(닫히는 동안 보이는 글은 그대로 두고, 다음에 열 때 버린다). 같은 카드로 열려 있는 동안은 그대로.
 */
export function lookFormFor(state: LookFormState, target: string | null): LookFormState {
  if (state.target === target) return state
  if (target === null) return { ...state, target: null, session: state.session + 1 }
  return { ...CLOSED_LOOK_FORM, target, session: state.session + 1 }
}

/** 단추를 눌러도 되는가 — 연 카드가 있고 이름 · 설명을 적었고 저장 중이 아니다. */
export function canSaveLook(state: LookFormState): boolean {
  return state.target !== null && !!state.label.trim() && !!state.text.trim() && !state.saving
}

export interface LookFormIO {
  /** 지금 창 상태(가장 최근 것). */
  read: () => LookFormState
  write: (next: LookFormState) => void
  /** 모습을 저장한다(그림은 저장 함수가 뒤에서 시작한다). 새 모습 열쇠를 돌려준다. */
  save: (draft: LookDraft) => Promise<string>
  /** 창을 닫는다 — 단추를 누른 그 회차가 아직 열려 있을 때만 부른다. */
  close: () => void
  /** 창을 닫았거나 다른 카드로 연 뒤에 저장이 실패했다 — 창 대신 알린다. */
  notifyLate: (message: string) => void
}

/**
 * [모습 추가하고 이미지 만들기]. 저장 중에는 다시 눌러도 아무 일도 하지 않는다(모습 · 그림이 둘 생기지 않게).
 *   저장되면 그 회차의 창을 닫는다. 실패하면 그 회차의 창에 이유를 보이고 쓴 글은 그대로 둔다 — 회차가 끝났으면 notifyLate.
 */
export async function submitLookForm(io: LookFormIO): Promise<void> {
  const start = io.read()
  if (!canSaveLook(start)) return
  const { session } = start
  io.write({ ...start, saving: true, error: null })
  try {
    await io.save({ label: start.label, time: start.time, text: start.text })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const now = io.read()
    if (now.session === session) io.write({ ...now, saving: false, error: message })
    else io.notifyLate(message)
    return
  }
  if (io.read().session === session) io.close()
}
