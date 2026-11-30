'use client'

// 모습 추가 창의 글 · 진행 · 안내 — 창 한 번 열기 = 한 회차(src/lib/artist/look-create-form.ts). 인물 · 배경 · 소품 창이 같이 쓴다.
//   약속: tests/artist/add-appearance-popup.test.ts
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { CLOSED_LOOK_FORM, canSaveLook, lookFormFor, submitLookForm, type LookDraft, type LookFormState } from '@/lib/artist/look-create-form'
import { useGlobalChatStore } from '@/stores/global-chat-store'
import { useProjectStore } from '@/stores/project-store'

export function useLookCreateForm({
  target,
  save,
  onClose,
  failureLabel,
}: {
  /** 창을 연 카드 — 닫혀 있으면 null. */
  target: string | null
  /** 모습을 저장한다(그림은 저장 함수가 뒤에서 그린다). 새 모습 열쇠를 돌려준다. */
  save: (draft: LookDraft) => Promise<string>
  onClose: () => void
  /** 창을 닫은 뒤 저장이 실패했을 때 채팅 안내에 쓰는 대상 이름(예: 캐릭터 이미지). */
  failureLabel: string
}) {
  const [state, setState] = useState<LookFormState>(CLOSED_LOOK_FORM)
  // 연 카드가 바뀌면 그리는 자리에서 바로 새 회차로 — 다른 카드의 글이 한 번도 보이지 않게(set-state-in-render 패턴).
  const form = lookFormFor(state, target)
  if (form !== state) setState(form)
  // 저장이 끝났을 때 읽는 "지금 창"과 최신 함수 — 그릴 때마다 맞춘다.
  const latest = useRef(form)
  const deps = useRef({ save, onClose, failureLabel })
  useLayoutEffect(() => {
    latest.current = form
    deps.current = { save, onClose, failureLabel }
  })
  const write = useCallback((next: LookFormState) => {
    latest.current = next
    setState(next)
  }, [])
  const edit = useCallback((patch: Partial<LookDraft>) => write({ ...latest.current, ...patch }), [write])
  const submit = useCallback(() => {
    // 저장을 누른 프로젝트 — 늦은 실패 안내는 그 프로젝트가 열려 있을 때만 그 채팅에 남긴다.
    const projectId = useProjectStore.getState().projectId
    void submitLookForm({
      read: () => latest.current,
      write,
      save: (draft) => deps.current.save(draft),
      close: () => deps.current.onClose(),
      // 닫힌 창 대신 남는 기록 — 다른 Artist 그림이 시작되지 못했을 때와 같은 채팅 줄(⚠).
      //   그사이 다른 프로젝트를 열었으면 그 프로젝트의 대화 기록에 남기지 않는다(리드 검토 rev-other #3, 배경 · 소품 그림 실패 알림과 같다).
      notifyLate: (message) => {
        if (useProjectStore.getState().projectId !== projectId) {
          console.warn('[artist] appearance save failed after the project changed:', message)
          return
        }
        useGlobalChatStore.getState().notifyActionError('artist', deps.current.failureLabel, message)
      },
    })
  }, [write])
  return { form, canSave: canSaveLook(form), edit, submit }
}
