'use client'

// Storyboard 공용 헤더 — 단계 이름 · 보드 숫자 · [다음: Director로 →], 인라인 탭, 뷰별 액션 슬롯.
//   O1(오너 2026-11-26): 같은 보드가 콘티(id conti)에서도 쓰인다 — 콘티 머리는 이름 "콘티"와 [Artist로 가기](다음 단계 단추와 같은 길)다.
//   리뉴얼 1차(2026-10-19, 프로토타입 S1): 이름은 단계 이름 Storyboard(예전 Writers' Room 은 지금 산문 단계 Writer 와 헷갈린다).
//   러닝타임은 목표가 아니라 지표 — 제목 옆에 "씬 3 · 샷 8 · 20초"만 작게 보이고 샷을 고치거나 더하면 같이 바뀐다.
//   v3(2026-11-03 오너 "v3로 적용", 시안 S1): 화면 머리(PageHeader — 큰 제목 · 메타 · 크림 단추) 아래 도구 줄 하나 —
//   알약 탭 · 탭 옆 도구(러프 보드의 [+ 씬 추가] · [+ 샷 추가]) · 오른쪽 액션(확대 · 축소 등). [마스터 시트]는 두지 않는다(오너 결정 3).
//   Storyboard 가 열린 프로젝트의 콘티(locked)는 보기만 된다(오너 2026-12-02 "producer가 잠긴 것처럼") — 머리에 "확정" 꼬리표와 잠금 안내 한 줄(산문 잠금과 같은 모양).

import type { ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import { ArrowRight, Lock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/layout/page-header'
import { StageHelpBadge } from '@/components/stage-help-badge'
import { useBoardUiStore } from '@/features/writer/board-ui-store'
import { WriterTabs } from '@/features/writer/writer-tabs'
import { STAGE_LABEL } from '@/lib/constants'
import { useLocale, useT } from '@/lib/i18n'
import { boardStats, boardStatsLabel } from '@/lib/writer/board-summary'
import { useGlobalChatStore } from '@/stores/global-chat-store'
import { useProjectStore } from '@/stores/project-store'
import { useWriterStore } from '@/stores/writer-store'
import { boardStageAt } from '@/lib/writer/board-stage'
import { stageIndex } from '@/lib/stage-gate'
import { StoryboardHeader } from '@/features/storyboard/storyboard-header'

interface WriterHeaderProps {
  description?: string
  /** 탭 바로 옆 도구(러프 보드의 [+ 씬 추가] · [+ 샷 추가]). */
  tools?: ReactNode
  /** 도구 줄 오른쪽 액션(확대 · 축소 · 빠진 패널 그리기). */
  actions?: ReactNode
  /** Storyboard 가 열려 콘티가 보기만 된다(contiLockedAt) — 콘티 머리에 "확정" 꼬리표와 잠금 안내를 단다. 보드 · 대사 탭이 같이 넘긴다. */
  locked?: boolean
}

export function WriterHeader({ description, tools, actions, locked = false }: WriterHeaderProps) {
  const t = useT()
  const locale = useLocale()
  const sceneManifest = useWriterStore((state) => state.sceneManifest)
  const shots = useWriterStore((state) => state.shots)
  const stats = boardStats(sceneManifest, shots)
  // 머리 이름 · 다음 단추는 화면 주소의 단계를 따른다 — 지금 단계 값은 화면이 처음 붙는 순간 아직 앞 화면이다(검토 rev-flow 1번, board-stage.ts).
  const pathname = usePathname()
  const storeStage = useProjectStore((s) => s.currentStage)
  const boardStage = boardStageAt(pathname, storeStage)
  const handoffConfirmOpen = useGlobalChatStore((state) => state.handoffConfirm !== null)
  // Artist 가 이미 열렸으면(넘긴 뒤 돌아온 콘티 · 예전 흐름 프로젝트) [Artist로 가기]는 넘김 없이 Artist 로 가기만 한다 — 씬 · 샷이 없어도 켠다(검토 rev-flow 3번).
  const artistOpen = useProjectStore((state) => stageIndex(state.reachedStage) >= stageIndex('artist'))
  // [다음: Director로 →] — 일반 다음 단계 버튼은 이 단계에서 넘길 곳이 없어 아무것도 보이지 않았다. 넘김 창은 러프 보드가 그린다.
  const openDirectorConfirm = useBoardUiStore((state) => state.setDirectorConfirmOpen)
  const chatBusy = useGlobalChatStore((state) => state.loading)
  const handoffRunning = useGlobalChatStore(
    (state) => state.directorHandoff?.phase === 'checking' || state.directorHandoff?.phase === 'navigating',
  )

  // Storyboard(id writer, /studio/writer)는 실사 보기 머리를 쓴다(오너 2026-11-26 m1126 S1 · S2 · S4) — 탭 [스토리보드 | 대사] · [시작]/[멈추기] · [다음: Director로 →].
  //   대사 탭이 이 머리를 부르므로 여기서 넘긴다. 콘티는 아래 그대로.
  if (boardStage === 'writer') return <StoryboardHeader description={description} tools={actions} />

  // 도움말은 상시 설명문 대신 제목 옆 "?" 뱃지 호버로 (2026-08-06) — v3 에서도 제목 바로 옆에 둔다.
  return (
    <header className="shrink-0 px-7 pt-6">
      <PageHeader
        title={
          <span className="inline-flex items-center gap-1.5">
            {boardStage === 'conti' ? t('Rough storyboard') : STAGE_LABEL.writer}
            {description ? <StageHelpBadge text={description} /> : null}
          </span>
        }
        tag={locked ? <span className="inline-flex items-center gap-1"><Lock className="size-3" aria-hidden />{t('Confirmed')}</span> : undefined}
        meta={
          stats.shots > 0 ? (
            <span className="tabular-nums" title={t('Running time: the sum of the shot lengths')}>
              {boardStatsLabel(stats, locale)}
            </span>
          ) : undefined
        }
        actions={
          boardStage === 'conti' ? (
            // 콘티 → Artist(O1 · W4): 다음 단계 단추와 같은 길(넘김 문장을 채팅에 남기며 넘김). 씬 · 샷이 생기기 전에는 꺼진다 — 러프는 다 그리지 않아도 된다.
            <Button
              className="shrink-0"
              disabled={(stats.shots === 0 && !artistOpen) || chatBusy || handoffConfirmOpen}
              onClick={() => void useGlobalChatStore.getState().requestNextStep()}
              data-testid="conti-next-artist"
            >
              {t('Go to Artist')}
              <ArrowRight className="size-4" />
            </Button>
          ) : (
            <Button
              className="shrink-0"
              disabled={stats.shots === 0 || chatBusy || handoffRunning}
              onClick={() => openDirectorConfirm(true)}
              data-testid="storyboard-next-director"
            >
              {t('Next: Director')}
              <ArrowRight className="size-4" />
            </Button>
          )
        }
      />
      {locked ? (
        <div className="mt-3 flex items-start gap-2 rounded-xl bg-card px-4 py-3 text-label" role="status" data-testid="conti-locked-banner">
          <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p>{t('This project has moved on to Storyboard, so the rough storyboard is confirmed. You can view and export it, but not change it. Edit dialogue and add shots in Storyboard or Director.')}</p>
        </div>
      ) : null}
      <div className="mt-[18px] flex flex-wrap items-center gap-x-1.5 gap-y-2">
        <WriterTabs />
        {tools ? <div className="ml-2.5 flex flex-wrap items-center gap-1.5">{tools}</div> : null}
        {/* 관리자 전용 Writer 엔진(V1 · V2) 고르기는 뺐다(2026-12-01 오너 "ADMIN에만 뜨는 V1, V2 파이프라인 제거") — 누구나 V1. */}
        <div className="ml-auto flex shrink-0 items-center gap-3">
          {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
        </div>
      </div>
    </header>
  )
}
