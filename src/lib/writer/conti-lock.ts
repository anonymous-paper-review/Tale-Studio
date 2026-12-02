// Storyboard 가 열린 프로젝트의 Writer 콘티 채팅 입력(오너 2026-12-02 "storyboard 넘어오면 writer에서 수정 못 하게 막아줘. (producer가 잠긴 것처럼)") — 순수.
//   잠긴 콘티 채팅은 입력을 잠그고 어디서 하는지 자리 글로 알린다(산문 잠금의 채팅 칸과 같은 모양). 같은 프로젝트의 Storyboard · Director 채팅은 그대로다.
//   보내는 길(global-chat-store sendMessage)도 같은 조건으로 막는다 — 입력 밖에서 들어온 말도 모델로 보내지 않는다.
//   약속: tests/chat/conti-lock-chat.test.ts
import { contiLockedAt } from '@/lib/stage-gate'
import type { StageId } from '@/types'

/** 그 채팅(지금 단계)이 잠긴 Writer 콘티 채팅인가. */
export function contiChatLocked(stage: StageId, reached: StageId | null | undefined): boolean {
  return stage === 'conti' && contiLockedAt(reached)
}

/** 채팅 입력의 잠금과 자리 글(i18n 키) — 잠기지 않았으면 자리 글은 null(지금 자리 글 그대로). */
export function contiChatInput(stage: StageId, reached: StageId | null | undefined): { locked: boolean; placeholder: string | null } {
  return contiChatLocked(stage, reached)
    ? { locked: true, placeholder: 'The rough storyboard is confirmed. Edit dialogue and add shots in the Storyboard chat.' }
    : { locked: false, placeholder: null }
}
