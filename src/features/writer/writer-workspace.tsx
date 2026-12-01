'use client'

// Storyboard(id writer) 워크스페이스 — 탭 뷰를 동시에 마운트해 내부 상태를 보존한다.

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { DialogueView } from '@/features/writer/dialogue-view'
import { RoughStoryboardView } from '@/features/writer/rough-storyboard-view'
import { WriterGenerationView } from '@/features/writer/writer-generation-view'
import { StageWaitCard } from '@/components/feedback/stage-wait'
import { useStoryboardWait } from '@/hooks/use-stage-wait'
import { boardStageAt, boardStageOfPath } from '@/lib/writer/board-stage'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'
import { useWriterStatus } from '@/lib/writer/use-writer-status'
import { useProjectStore } from '@/stores/project-store'
import { useWriterUiStore } from '@/stores/writer-ui-store'
import { writerTabOrder } from '@/lib/writer/tab-order'

// 생성 화면 디버그 진입(#gen-debug 2026-07-21): ?debug=generation + admin 계정일 때만
//   실행 중이 아니어도 WriterGenerationView 를 강제 렌더 — 스트림/사이드바 UI 를
//   실제 run 없이 마지막 run 데이터로 디버깅한다. 표시 전용(파이프라인 무관).
//   admin 판별은 use-idle-timeout 의 이메일 화이트리스트 패턴과 동일.
const GENERATION_DEBUG_EMAILS = new Set(['admin@tale.studio'])

function useGenerationDebug(): boolean {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    // 디버그 전용이라 useSearchParams(Suspense 경계 필요) 대신 마운트 시 1회 직접 읽기.
    const requested =
      new URLSearchParams(window.location.search).get('debug') === 'generation'
    if (!requested) return
    let cancelled = false
    createClient()
      .auth.getUser()
      .then(({ data }) => {
        if (!cancelled && GENERATION_DEBUG_EMAILS.has(data.user?.email ?? '')) {
          setEnabled(true)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])
  return enabled
}

// 탭 순서 — 슬라이드 방향의 기준 (#c1 2026-08-03). 탭 줄과 같은 순서.
//   예전 V2 프로젝트의 맨 앞 'v2' 탭(#v2-tab)은 2026-12-01 V2 엔진과 함께 없앴다(오너 결정 1).
const TAB_ORDER = writerTabOrder()

export function WriterWorkspace() {
  const activeTab = useWriterUiStore((state) => state.activeTab)
  const projectId = useProjectStore((state) => state.projectId)
  const { status } = useWriterStatus(projectId)
  // 샷을 아직 다 읽기 전에는 "아직 생성된 씬·샷이 없어요" 대신 Storyboard 기다리는 카드(오너 2026-11-26 m1126 G1, hooks/use-stage-wait).
  const storyboardWait = useStoryboardWait()
  // 같은 보드를 콘티(/studio/conti)와 Storyboard 가 쓴다 — 기다리는 카드도 지금 단계 것(콘티는 Writer 옷 "콘티를 불러오는 중…", O1 · G1 2026-11-26).
  //   단계는 화면 주소로 정해 보드 · 대사 탭에 넘긴다 — 지금 단계 값은 보드가 처음 붙는 순간 아직 앞 화면이다(검토 rev-flow 1번, board-stage.ts).
  const pathname = usePathname()
  const storeStage = useProjectStore((state) => state.currentStage)
  const boardStage = boardStageAt(pathname, storeStage)
  // 빈 Artist 그림 채우기는 Storyboard 주소(/studio/writer)에 붙은 보드만 한다 — 콘티 주소면 지금 단계 값이 무엇이든 하지 않는다:
  //   붙는 첫 순간(값이 아직 앞 화면)도, [Artist로 가기]가 값을 artist 로 올린 떠나는 순간(화면을 옮기기 전)도(리드 2026-11-26, m-artist 재현).
  const artistFill = boardStageOfPath(pathname) === 'writer'
  const debugGeneration = useGenerationDebug()

  // 탭 전환 슬라이드(#c1) — 탭 뷰는 상태 보존을 위해 동시 마운트라 remount 연출을 못 쓴다.
  //   대신 보이는 컨테이너에만 animate-in 클래스를 얹는다: hidden → 표시로 바뀔 때 클래스가
  //   새로 적용되며 애니메이션이 재생된다. 방향은 탭 순서(왼→오른쪽 = forward) 기준.
  const [prevTab, setPrevTab] = useState(activeTab)
  const [slideDir, setSlideDir] = useState<'forward' | 'back' | 'none'>('none')
  if (activeTab !== prevTab) {
    setSlideDir(
      TAB_ORDER.indexOf(activeTab) > TAB_ORDER.indexOf(prevTab) ? 'forward' : 'back',
    )
    setPrevTab(activeTab)
  }
  const slideClass =
    slideDir === 'forward'
      ? 'animate-in fade-in-25 slide-in-from-right-6 duration-500 ease-out motion-reduce:animate-none'
      : slideDir === 'back'
        ? 'animate-in fade-in-25 slide-in-from-left-6 duration-500 ease-out motion-reduce:animate-none'
        : undefined

  // 리뉴얼 1차(2026-10-19, 프로토타입 S0): 씬 · 샷을 나누는 동안에도 탭 워크스페이스(보드)를 그대로 두고,
  //   러프 보드가 그 위에 잠금 표시(AiBusyOverlay)를 얹는다 — 다 그린 샷부터 뒤 보드에 보인다.
  //   예전 전체 화면 진행 보기(점진 스토리 + 인물 서랍, #story-stream)는 관리자 디버그 진입(#gen-debug)에서만 연다.
  if (debugGeneration && projectId) {
    const running = !!(
      status?.started &&
      !status.pipeline_completed &&
      !status.pipeline_failed
    )
    return (
      <WriterGenerationView
        projectId={projectId}
        status={status}
        debug={!running}
      />
    )
  }

  if (storyboardWait) return <StageWaitCard stage={boardStage} />

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        aria-hidden={activeTab !== 'storyboard'}
        className={cn(
          activeTab === 'storyboard' ? cn('flex min-h-0 flex-1 flex-col', slideClass) : 'hidden',
        )}
      >
        <RoughStoryboardView stage={boardStage} artistFill={artistFill} />
      </div>
      <div
        aria-hidden={activeTab !== 'dialogue'}
        className={cn(
          activeTab === 'dialogue' ? cn('flex min-h-0 flex-1 flex-col', slideClass) : 'hidden',
        )}
      >
        <DialogueView stage={boardStage} />
      </div>
    </div>
  )
}
