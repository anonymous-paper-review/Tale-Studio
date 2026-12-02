'use client'

// Storyboard 이어 그리기(빠진 콘티 그림)의 상태 — 보드 · 머리 [시작] · 채팅 고치기가 같은 "그리는 중"을 본다(리드 2026-11-26 m1126).
//   pending = 이어 그리기가 보냈고 아직 샷을 다시 읽지 않은 샷: 작업이 큐에 오르기 전 · 끝난 뒤 다시 읽는 동안에도 그 카드가 기다림을 보이게(깜박임 방지).
//   gaveUp = 이어 그리기 답에서 서버가 반복 실패로 건너뛴 샷(그 프로젝트 것) — 이 화면이 끝내 못 그리니 "그리는 중" · "저절로 그려요"라 하지 않고
//     다시 그리는 곳(Writer 콘티의 그 카드)을 알린다(검토 rev-w-lock 중간 1). 뒤 답이 그 샷을 보냈거나 그림이 있다고 하면 지운다(lib/storyboard/rough-fill).
//   running = 이어 그리기가 도는 중(한 번에 하나). 서버 요청 · 펌프는 lib/storyboard/rough-fill.
//   약속: tests/writer/real-rough-fill.test.ts · tests/writer/storyboard-gave-up-fill.test.ts
import { create } from 'zustand'

export interface RoughFillState {
  projectId: string | null
  pending: Readonly<Record<string, true>>
  gaveUp: Readonly<Record<string, true>>
  running: boolean
}

export const useRoughFillStore = create<RoughFillState>(() => ({ projectId: null, pending: {}, gaveUp: {}, running: false }))

const NO_PENDING: Readonly<Record<string, true>> = {}

/** 그 프로젝트의 pending — 다른 프로젝트 것은 보지 않는다. */
export function roughFillPendingOf(state: Pick<RoughFillState, 'projectId' | 'pending'>, projectId: string | null): Readonly<Record<string, true>> {
  return projectId && state.projectId === projectId ? state.pending : NO_PENDING
}

/** 그 프로젝트의 반복 실패로 멈춘 샷 — 다른 프로젝트 것은 보지 않는다. */
export function roughFillGaveUpOf(state: Pick<RoughFillState, 'projectId'> & { gaveUp?: RoughFillState['gaveUp'] }, projectId: string | null): Readonly<Record<string, true>> {
  return projectId && state.projectId === projectId ? state.gaveUp ?? NO_PENDING : NO_PENDING
}

/** 화면에서 읽는 pending(같은 참조를 돌려 다시 그리기를 부르지 않는다). */
export function useRoughFillPending(projectId: string | null): Readonly<Record<string, true>> {
  return useRoughFillStore((state) => roughFillPendingOf(state, projectId))
}

/** 화면에서 읽는 반복 실패로 멈춘 샷(같은 참조를 돌린다). */
export function useRoughFillGaveUp(projectId: string | null): Readonly<Record<string, true>> {
  return useRoughFillStore((state) => roughFillGaveUpOf(state, projectId))
}
