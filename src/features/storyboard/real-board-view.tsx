'use client'

// Storyboard 실사 보기 보드(오너 2026-11-26 m1126 S1 · S2 · S4 · S5 · G3 · O7) — 지금 Storyboard 보드 모양(씬 머리 · 카드 격자 · 축척 · 끌어 넘기기 · 씬 접기) 그대로,
//   카드 그림만 실사 · 콘티(RealShotCard). 처음엔 Writer 콘티의 목각 그림이고, 머리의 [시작]이 Director [이미지 만들기]와 같은 일괄로 실사를 만든다.
//   들어오기만 해서는 실사를 만들지 않는다(8/27 오너). 빠진 콘티 그림(러프)은 화면이 열려 있는 동안 예전 Storyboard 와 같은 규칙으로 이어 그린다
//   (리드 2026-11-26, features/storyboard/use-rough-fill) — 보드 잠금 · 더한 샷 그리기 · 연출 점검 · 러프 다시 그리기는 Writer 콘티(/studio/conti)가 한다.
//   실사 · 콘티를 그리거나 다시 그리는 동안 화면 · 채팅은 그대로고 그 카드에만 기다림이 뜬다(S5 · O7) — 기다림의 진실은 작업 큐(lib/storyboard/real-board).
//   씬 · 샷을 나누는 동안(예전 흐름 프로젝트는 나누기 중에도 Artist [완료하기]로 넘어온다)은 예전 Storyboard 와 같은 잠금 표시를 띄우고,
//   끝나면 씬 · 샷을 다시 읽고, 멈췄으면 까닭과 [이어서 다시 시도]를 보인다(검토 2026-11-26 rev-flow, lib/storyboard/split-wait).
//   실사 작업이 큐에서 빠지면 실사 그림을 다시 읽어 카드가 새 그림을 보인다. 카드를 누르면 샷 상세(RealShotDialog), ⌘/Ctrl+클릭은 채팅 멘션(G3).
//   약속: tests/writer/real-board-view.test.ts
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ImageIcon, Loader2 } from 'lucide-react'
import { ScrollArea } from '@/components/ui/scroll-area'
import { AiBusyOverlay } from '@/components/ai-busy-overlay'
import { StageWaitCard } from '@/components/feedback/stage-wait'
import { WriterResumeButton } from '@/components/layout/writer-resume-button'
import { StoryboardZoomControls, storyboardColumns, useStoryboardZoom } from '@/components/generating-frame'
import { useBoardUiStore } from '@/features/writer/board-ui-store'
import { StoryboardDirectorDialog } from '@/features/writer/storyboard-director-dialog'
import { handOverToDirector } from '@/features/writer/storyboard-director'
import { RealShotCard } from '@/features/storyboard/real-shot-card'
import { VersionHistoryHover, HistoryBoxRoom, imageVersionCards } from '@/components/version-history/version-history-hover'
import { currentImageVersion, historyStrip, pastImageVersions } from '@/lib/version-history'
import type { StoryboardImage } from '@/types/director'
import { RealShotDialog } from '@/features/storyboard/real-shot-dialog'
import { StoryboardHeader } from '@/features/storyboard/storyboard-header'
import { StoryboardAddShot } from '@/features/storyboard/add-shot'
import { useStoryboardRoughFill } from '@/features/storyboard/use-rough-fill'
import { useModifierHeld } from '@/hooks/use-modifier-held'
import { sceneName, sceneShotName } from '@/lib/board-names'
import { takeCostForVideo, takeValuesShown } from '@/lib/billing/take-cost'
import { useTakeBalance } from '@/lib/billing/use-take-balance'
import { useActiveGenerationJobs, type ActiveJob } from '@/lib/generation-queue'
import { computeSettledJobs, reportUiReflected } from '@/lib/generation-ui-reflected'
import { translate, useT } from '@/lib/i18n'
import { mentionOnModifierClick, stopModifierPointerDown, storyboardMentionLabels, storyboardMentionRef } from '@/lib/storyboard/mention'
import {
  REAL_IMAGE_JOB_KINDS,
  realDrawingShotIds,
  realPanelOf,
  roughDrawingShotIds,
  storyboardRoughDrawing,
  storyboardCardPicture,
  storyboardCardWait,
  storyboardRealProgress,
} from '@/lib/storyboard/real-board'
import { useStoryboardRealImages } from '@/lib/storyboard/real-images-store'
import { useRoughFillGaveUp, useRoughFillPending, useRoughFillStore } from '@/lib/storyboard/rough-fill-store'
import { storyboardSplitState } from '@/lib/storyboard/split-wait'
import { STAGE_PERSONA } from '@/lib/lumi'
import { invalidateShots } from '@/lib/shots-cache'
import { isBoardRunActive } from '@/lib/writer/board-busy'
import { useWriterStatus } from '@/lib/writer/use-writer-status'
import { cn } from '@/lib/utils'
import { createWheelNotchStepper } from '@/lib/wheel-notch'
import { boardShots, boardTotalText, directorConfirmView, directorHandoffSummary, sceneStats, sceneStatsLabel } from '@/lib/writer/board-summary'
import { boardStoryFontSize, sceneHeadTitle } from '@/lib/writer/board-card'
import { manifestEntities, resolveEntityNames } from '@/lib/writer/resolve-entity-names'
import { DEFAULT_VIDEO_MODEL } from '@/lib/video-models'
import { useArtistStore } from '@/stores/artist-store'
import { useChatUiStore } from '@/stores/chat-ui-store'
import { useDirectorCanvasStore } from '@/stores/director-store'
import { useGlobalChatStore } from '@/stores/global-chat-store'
import { useLocaleStore } from '@/stores/locale-store'
import { useProjectStore } from '@/stores/project-store'
import { useWriterStore } from '@/stores/writer-store'
import { useShallow } from 'zustand/react/shallow'

const NO_IMAGES: Readonly<Record<string, unknown>> = {}

export function RealBoardView() {
  const t = useT()
  const locale = useLocaleStore((s) => s.locale)
  const projectId = useProjectStore((s) => s.projectId)
  const sceneManifest = useWriterStore((s) => s.sceneManifest)
  const shots = useWriterStore((s) => s.shots)
  const loadProject = useWriterStore((s) => s.loadProject)
  const images = useStoryboardRealImages((s) => (s.projectId === projectId ? s.images : NO_IMAGES))
  const imagesLoaded = useStoryboardRealImages((s) => s.projectId === projectId && s.loaded)
  const imagesFailed = useStoryboardRealImages((s) => s.projectId === projectId && s.failed)
  const activeJobs = useActiveGenerationJobs(projectId)
  const batch = useDirectorCanvasStore(
    useShallow((s) => ({ busy: s.realBatchBusy, cancelled: s.realBatchCancelled, shotIds: s.realBatchShotIds })),
  )
  // 채팅이 맡긴 다시 그리기가 큐에 오르기 전 틈 — W5 공유 표시(콘티 보드와 같은 칸).
  const cardDrawing = useBoardUiStore((s) => s.cardDrawing)
  const detailShotId = useBoardUiStore((s) => s.shotEditId)
  const setDetailShotId = useBoardUiStore((s) => s.setShotEditId)
  const directorConfirmOpen = useBoardUiStore((s) => s.directorConfirmOpen)
  const setDirectorConfirmOpen = useBoardUiStore((s) => s.setDirectorConfirmOpen)
  const mentionedRefs = useChatUiStore((s) => s.mentionedRefs)
  const armed = useModifierHeld()
  const offerSuggestion = useGlobalChatStore((s) => s.offerSuggestion)
  const chatMessages = useGlobalChatStore((s) => s.messages)
  const chatHistoryLoaded = useGlobalChatStore((s) => s.messagesLoadedProjectId === projectId)
  const [zoomLevel, setZoomLevel] = useStoryboardZoom('storyboard:zoomLevel')
  const [collapsedScenes, setCollapsedScenes] = useState<ReadonlySet<string>>(new Set())
  const boardRef = useRef<HTMLDivElement>(null)
  const draggedRef = useRef(false)
  const briefedRef = useRef<string | null>(null)

  // 보드가 떨어지면 상세 · 넘김 창도 닫는다 — 다시 붙을 때 저절로 열리지 않게(지금 보드와 같다).
  useEffect(() => () => {
    useBoardUiStore.getState().setDirectorConfirmOpen(false)
    useBoardUiStore.getState().setShotEditId(null)
  }, [])

  // 씬 · 샷과 실사 그림을 읽는다 — 프로젝트를 열 때마다.
  useEffect(() => {
    if (!projectId) return
    void loadProject()
    void useStoryboardRealImages.getState().load(projectId)
  }, [projectId, loadProject])

  // 씬 · 샷 나누기(검토 2026-11-26 rev-flow) — Writer 실행 상태. 다시 나누기가 시작되면 다음 끝남에 또 읽는다.
  const { status, restart } = useWriterStatus(projectId)
  const splitRunning = isBoardRunActive(status)
  const [reloadSettled, setReloadSettled] = useState(false)
  const reloadedAfterSplitRef = useRef(false)
  useEffect(() => {
    if (!splitRunning) return
    reloadedAfterSplitRef.current = false
    setReloadSettled(false)
  }, [splitRunning])
  // 이 화면을 보는 중에 나누기가 끝나면 씬 · 샷과 실사 그림을 다시 읽는다(예전 보드와 같다) — 30초 사물함을 낡음으로 표시해 새 샷 행을 받고,
  //   같은 샷 id 에 남은 옛 실사가 새 샷 카드에 붙지 않게 실사 그림도 새로 읽는다. 다 읽을 때까지 빈 보드 안내 대신 기다림을 보인다.
  useEffect(() => {
    if (!projectId || !status?.pipeline_completed || reloadedAfterSplitRef.current) return
    reloadedAfterSplitRef.current = true
    void invalidateShots(projectId)
    void Promise.allSettled([loadProject(), useStoryboardRealImages.getState().load(projectId, { fresh: true })]).then(() => setReloadSettled(true))
  }, [projectId, status?.pipeline_completed, loadProject])
  // 다시 읽기가 멈춰도(네트워크 등) 기다림이 영영 남지 않게 — 15초 뒤에는 끝낸다(예전 보드와 같다).
  useEffect(() => {
    if (!status?.pipeline_completed || reloadSettled) return
    const timer = setTimeout(() => setReloadSettled(true), 15_000)
    return () => clearTimeout(timer)
  }, [status?.pipeline_completed, reloadSettled])

  // 실사 작업(일괄 시트 · 한 샷 다시 그리기)이 큐에서 빠지면(끝남 · 실패 · 멈춤) 실사 그림을 새로 읽는다 — finalize 는 그림을 먼저 쓰고 작업을 끝내므로
  //   빠진 뒤 첫 읽기가 새 그림이다. 사물함(30초)은 낡음으로 표시하고 받는다. deps 는 작업 id 서명(원시값)만 — 배열은 ref 로 나른다.
  const realJobs = activeJobs.filter((job) => REAL_IMAGE_JOB_KINDS.includes(job.kind))
  const realSignature = realJobs.map((job) => job.id).sort().join(',')
  const realJobsRef = useRef<readonly ActiveJob[]>([])
  realJobsRef.current = realJobs
  const prevRealJobsRef = useRef<readonly ActiveJob[]>([])
  useEffect(() => {
    const prev = prevRealJobsRef.current
    const current = realJobsRef.current
    prevRealJobsRef.current = current
    if (!projectId) return
    const settled = computeSettledJobs(prev, current)
    if (settled.length === 0) return
    void useStoryboardRealImages
      .getState()
      .load(projectId, { fresh: true })
      .then(() => reportUiReflected(projectId, settled, 'storyboard-real'))
      .catch(() => {})
  }, [realSignature, projectId])

  const board = boardShots(sceneManifest, shots)
  const hasShots = board.length > 0
  const drawing = realDrawingShotIds(activeJobs)
  for (const [shotId, owner] of Object.entries(cardDrawing)) if (owner === projectId) drawing.add(shotId)
  // 콘티 그림을 그리는 샷 — 큐 + 이어 그리기가 보내고 아직 다시 읽지 않은 샷. 빠진 콘티는 화면이 열려 있는 동안 이어 그린다(리드 2026-11-26).
  const roughPending = useRoughFillPending(projectId)
  const roughDrawing = roughDrawingShotIds(activeJobs, Object.keys(roughPending))
  const boardShotList = board.map((e) => e.shot)
  useStoryboardRoughFill({ projectId, shots: boardShotList, roughDrawing, activeJobs, locale })
  // 카드 · 진행 줄이 보이는 "콘티 그림을 그리는 중" — 이어 그리기가 서버에 고르게 보낸 동안의 빠진 샷도 넣는다(설계 10초 남짓은 큐에 없다, w-live 찾은 것 1).
  //   이어 그리기가 시작할 샷을 고르는 데는 위의 roughDrawing(큐 + 보낸 샷)을 그대로 쓴다.
  const fillRunning = useRoughFillStore((state) => state.running && state.projectId === projectId)
  //   반복 실패로 멈춘 샷(이어 그리기 답)은 서버가 건너뛰니 그리는 중으로 세지 않고, 카드는 저절로 그린다고 하지 않는다(검토 rev-w-lock 중간 1).
  const roughGaveUp = useRoughFillGaveUp(projectId)
  const roughShown = storyboardRoughDrawing({ jobs: activeJobs, pending: Object.keys(roughPending), fillRunning, shots: boardShotList, gaveUp: Object.keys(roughGaveUp) })
  const progress = storyboardRealProgress({ shots: boardShotList, realOf: (id) => images[id], drawing, batch, roughDrawing: roughShown })
  // 나누는 중 · 다시 읽는 틈 · 멈춤 · 빈 보드 중 무엇을 보일지(lib/storyboard/split-wait).
  const split = storyboardSplitState({ status, hasShots, reloadSettled, sceneCount: sceneManifest?.scenes.length ?? 0 }, locale)
  const splitBusy = split.kind === 'split' ? split.busy : null

  // 첫 진입 안내(혼자 정한 것) — 실사가 아직 하나도 없고 Storyboard 채팅 기록이 없으면 [시작]과 채팅으로 고치는 법을 먼저 알린다.
  //   채팅 기록을 다 읽은 뒤에만(기록이 비어 있는 동안 같은 안내를 또 남기지 않게 — 지금 보드와 같은 규칙).
  useEffect(() => {
    if (!projectId || !chatHistoryLoaded || briefedRef.current === projectId) return
    if (!hasShots || progress.real > 0 || progress.making > 0) return
    if (chatMessages.some((m) => m.stage === 'writer')) return
    briefedRef.current = projectId
    offerSuggestion({
      id: `storyboard-real-brief:${projectId}`,
      stage: 'writer',
      dismissible: false,
      action: null,
      content: translate(locale, 'The rough sketches are ready. Press Start to turn them into real images.\n\nTo change a card, tell me in the chat (e.g. "@Shot 2 make her look back").'),
    })
  }, [projectId, chatHistoryLoaded, hasShots, progress.real, progress.making, chatMessages, offerSuggestion, locale])

  // Ctrl + 휠 = 축척(지금 보드와 같은 규칙 — 노치 한 칸 = 한 단계).
  useEffect(() => {
    const el = boardRef.current
    if (!el) return
    const step = createWheelNotchStepper((dir) => setZoomLevel((z) => Math.max(1, Math.min(6, z + dir))))
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      step(e)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [hasShots, setZoomLevel])

  // 빈 곳을 잡고 끌면 넘겨 본다(지금 보드와 같다) — 단추 · 입력 위에서 시작한 끌기는 무시.
  const handleBoardPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('button, a, input, textarea, select')) return
    const viewport = (e.currentTarget as HTMLElement).closest('[data-slot="scroll-area-viewport"]') as HTMLElement | null
    if (!viewport) return
    const startX = e.clientX
    const startY = e.clientY
    const startLeft = viewport.scrollLeft
    const startTop = viewport.scrollTop
    draggedRef.current = false
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      if (!draggedRef.current && Math.hypot(dx, dy) > 5) {
        draggedRef.current = true
        document.body.style.cursor = 'grabbing'
        document.body.style.userSelect = 'none'
      }
      if (draggedRef.current) {
        viewport.scrollTop = startTop - dy
        viewport.scrollLeft = startLeft - dx
      }
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const openDetail = (shotId: string) => {
    if (draggedRef.current) return
    setDetailShotId(shotId)
  }
  // 기록 상자에서 누른 판으로 상세를 연다(S3) — 상세가 그 판을 먼저 보이고 [채택]을 단다.
  const openDetailVersion = (shotId: string, versionId: string) => useBoardUiStore.getState().openShotVersion(shotId, versionId)
  const toggleScene = (sceneId: string) =>
    setCollapsedScenes((prev) => {
      const next = new Set(prev)
      if (next.has(sceneId)) next.delete(sceneId)
      else next.add(sceneId)
      return next
    })

  // Director 넘김 창 — 머리의 [다음: Director로 →]가 연다. 러프 그리기는 콘티 일이라 [남은 컷 그리기]는 두지 않는다.
  const takeBalance = useTakeBalance()
  const artistCharacters = useArtistStore((s) => s.characterAssets.filter((c) => c.entityType !== 'object' && !!(c.portrait || c.views?.main || c.appearances?.some((a) => a.sheetUrl || a.portraitUrl))).length)
  const artistBackgrounds = useArtistStore((s) => s.worldAssets.filter((w) => !!w.wideShot).length)
  const directorSummary = directorHandoffSummary(sceneManifest, shots)
  const directorView = {
    ...directorConfirmView(directorSummary, locale, {
      characters: artistCharacters,
      backgrounds: artistBackgrounds,
      // 실사 그림을 아직 읽는 중이면 "세는 중", 읽지 못했으면 많아야 몇 개인지만(검토 b 낮음 7과 같은 규칙).
      imagesToMake: imagesFailed
        ? { atMost: directorSummary.movingShotIds.length }
        : !imagesLoaded
          ? 'counting'
          : directorSummary.movingShotIds.filter((id) => !realPanelOf(images[id])).length,
      takesPerShot: takeValuesShown(takeBalance) ? takeCostForVideo(DEFAULT_VIDEO_MODEL, '720p') : null,
    }),
    canDrawRemaining: false,
  }

  const header = (
    <StoryboardHeader
      description={t('Storyboard: press Start to turn the rough sketches into real images. To change a card, tell the chat.')}
      // [+ 샷 추가](오너 2026-12-02) — Storyboard 가 열리면 콘티가 잠겨 여기서 더한다. 씬 · 샷이 있을 때만(더할 씬이 있어야 한다).
      tabTools={hasShots ? <StoryboardAddShot /> : null}
      tools={hasShots ? <StoryboardZoomControls zoomLevel={zoomLevel} onZoomLevelChange={setZoomLevel} /> : null}
    />
  )
  const overlays = (
    <>
      {/* 씬 · 샷을 나누는 동안의 잠금 표시 — 예전 Storyboard 와 같은 덮개(단계 · 진행 · 큰 Lumi Storyboard 옷). 덮개는 스스로 document.body 로 뜬다. */}
      <AiBusyOverlay
        open={!!splitBusy}
        title={splitBusy?.title ?? ''}
        description={splitBusy?.description}
        steps={splitBusy?.steps}
        progress={splitBusy?.progress ?? null}
        progressLabel={splitBusy?.progressLabel}
        lumi={splitBusy?.lumi ? STAGE_PERSONA.writer : undefined}
      />
      <RealShotDialog shotId={detailShotId} onOpenChange={(open) => (open ? null : setDetailShotId(null))} />
      <StoryboardDirectorDialog
        open={directorConfirmOpen}
        view={directorView}
        onClose={() => setDirectorConfirmOpen(false)}
        onDrawRemaining={() => setDirectorConfirmOpen(false)}
        onConfirm={() => {
          setDirectorConfirmOpen(false)
          void handOverToDirector()
        }}
      />
    </>
  )

  if (!hasShots) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        {split.kind === 'split' ? (
          // 잠금 표시가 덮는다 — 뒤는 비워 둔다(예전 보드와 같다).
          <div className="flex-1" aria-hidden />
        ) : split.kind === 'reloading' ? (
          <StageWaitCard stage="writer" />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <ImageIcon className="size-10 text-subtle-foreground" />
            <p className="text-body font-semibold text-foreground">{split.kind === 'waiting' ? split.label : t('No scenes or shots generated yet')}</p>
            {split.kind === 'failed' ? (
              <>
                <p className="text-caption text-muted-foreground">
                  {t('Generation stopped')}
                  {split.error ? `: ${split.error}` : ''}
                </p>
                <WriterResumeButton projectId={projectId} onResumed={restart} />
              </>
            ) : split.kind === 'waiting' && split.detail ? (
              <p className="text-caption text-muted-foreground">{split.detail}</p>
            ) : null}
          </div>
        )}
        {overlays}
      </div>
    )
  }

  const cols = storyboardColumns(zoomLevel)
  const storyFontSize = boardStoryFontSize(cols)
  const entityNames = manifestEntities(sceneManifest)
  const characterNames = new Map((sceneManifest?.characters ?? []).map((c) => [c.characterId, c.name]))
  const mentionNames = [...characterNames.values()]
  const mentionLabels = storyboardMentionLabels(sceneManifest, shots, locale)
  const statsByScene = sceneStats(sceneManifest, shots)
  const shotNoById = new Map(board.map((entry) => [entry.shot.shotId, entry.shotNo]))
  const waitOf = (shotId: string) => {
    const shot = board.find((entry) => entry.shot.shotId === shotId)?.shot
    const hasReal = !!realPanelOf(images[shotId])
    const hasConti = !!shot && storyboardCardPicture(shot.roughStoryboard, null).kind === 'conti'
    return storyboardCardWait({ shotId, hasReal, hasConti, drawing, batch, roughDrawing: roughShown })
  }
  // 화면 읽기에 알리는 기다림 카드는 하나 — 보드 순서(씬 → 샷)로 첫 장, 접힌 씬은 건너뛴다(지금 보드와 같은 규칙).
  const announcedShotId = board.find((entry) => !collapsedScenes.has(entry.shot.sceneId) && waitOf(entry.shot.shotId) !== 'none')?.shot.shotId ?? null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header}
      <div role="status" aria-label={t('Storyboard progress')} className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 px-7 pt-3 font-num text-meta tabular-nums text-subtle-foreground">
        <span className="font-medium text-muted-foreground">{boardTotalText(t, progress.total)}</span>
        <span>{t('Real')} {progress.real}</span>
        <span className="inline-flex items-center gap-1">
          {progress.making > 0 && <Loader2 className="size-3 animate-spin" />}
          {t('Making')} {progress.making}
        </span>
        <span>{t('Not real yet')} {progress.noReal}</span>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div
          ref={boardRef}
          className="cursor-grab space-y-[18px] px-7 pb-7 pt-4"
          tabIndex={0}
          aria-label={t('Storyboard board')}
          onPointerDown={handleBoardPointerDown}
        >
          {(sceneManifest?.scenes ?? []).map((scene, sceneIdx) => {
            const sceneShots = shots.filter((s) => s.sceneId === scene.sceneId)
            const collapsed = collapsedScenes.has(scene.sceneId)
            const title = sceneHeadTitle(scene, entityNames, locale)
            const summary = resolveEntityNames(scene.narrativeSummary, entityNames).trim()
            const statsText = sceneStatsLabel(statsByScene.get(scene.sceneId) ?? { shots: sceneShots.length, seconds: 0 }, locale)
            const sceneLabel = mentionLabels.scenes.get(scene.sceneId)
            return (
              <section key={scene.sceneId} className="space-y-3">
                <button
                  type="button"
                  onClick={() => toggleScene(scene.sceneId)}
                  // ⌘/Ctrl+클릭은 접기 대신 채팅에 "@씬 N"(G3).
                  onPointerDownCapture={stopModifierPointerDown}
                  onClickCapture={(event) => {
                    mentionOnModifierClick(event, sceneLabel)
                  }}
                  aria-expanded={!collapsed}
                  className={cn(
                    'flex min-h-8 w-full min-w-0 items-center gap-2.5 rounded-md text-left [contain:inline-size] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring/50',
                    mentionedRefs.includes(storyboardMentionRef('scene', scene.sceneId)) && 'mention-flash bg-sky-400/10 ring-2 ring-sky-400/70',
                    armed && sceneLabel && 'cursor-copy',
                  )}
                >
                  <ChevronDown className={cn('size-3.5 shrink-0 text-subtle-foreground transition-transform', collapsed && '-rotate-90')} aria-hidden />
                  <span className="shrink-0 font-num text-micro font-semibold text-foreground">{sceneName(locale, sceneIdx + 1)}</span>
                  {title ? <span className="min-w-0 max-w-[45%] shrink-0 truncate text-body font-semibold text-foreground">{title}</span> : null}
                  <span className="flex min-w-0 items-baseline gap-1 text-caption text-subtle-foreground">
                    {summary ? <span className="min-w-0 truncate" title={summary}>{summary}</span> : null}
                    <span className="shrink-0 tabular-nums">{summary ? `· ${statsText}` : statsText}</span>
                  </span>
                </button>
                <div
                  className={cn('grid transition-[grid-template-rows] duration-300 ease-out', collapsed ? '[grid-template-rows:0fr]' : '[grid-template-rows:1fr]')}
                  aria-hidden={collapsed}
                >
                  <div className="min-h-0 overflow-hidden">
                    <div className="grid gap-3 p-0.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
                      {sceneShots.map((shot, shotIdx) => {
                        const label = sceneShotName(locale, sceneIdx + 1, shotNoById.get(shot.shotId) ?? shotIdx + 1)
                        const wait = waitOf(shot.shotId)
                        const picture = storyboardCardPicture(shot.roughStoryboard, images[shot.shotId])
                        // 기록 상자(S3 · 오너 12/01 · 12/02) — 실사가 있는 카드만(Director 와 같은 판 기록), 지금 판 + 지난 판 5칸까지. 한 번도 다시 만들지 않았으면
                        //   지금 판 한 칸. 콘티(러프)는 판 기록이 없어 뜨지 않는다. 지난 칸에 마우스를 올리면 카드 그림 칸이 그 판을 미리 보인다(real-shot-card).
                        const current = picture.kind === 'real' ? currentImageVersion(images[shot.shotId] as StoryboardImage | null, { arrowMiddleThumb: true }) : null
                        const history = picture.kind === 'real' ? historyStrip(pastImageVersions(images[shot.shotId] as StoryboardImage | null, { arrowMiddleThumb: true }), current) : null
                        return (
                          // 줄은 DOM 칸 하나를 기준으로 뜬다 — 카드 부품을 grid 칸으로 감싸 카드 높이는 지금처럼 줄 높이에 맞는다.
                          <VersionHistoryHover
                            key={shot.shotId}
                            cards={history ? imageVersionCards(history.shown, t, current?.id) : []}
                            more={history?.more ?? 0}
                            onOpen={(versionId) => openDetailVersion(shot.shotId, versionId)}
                            onMore={() => openDetail(shot.shotId)}
                          >
                          <div className="grid">
                          <RealShotCard
                            shot={shot}
                            label={label}
                            picture={picture}
                            wait={wait}
                            compact={cols >= 5}
                            announceWait={shot.shotId === announcedShotId}
                            storyFontSize={storyFontSize}
                            locale={locale}
                            entityNames={entityNames}
                            characterNames={characterNames}
                            mentionNames={mentionNames}
                            mentionLabel={mentionLabels.shots.get(shot.shotId)}
                            mentioned={mentionedRefs.includes(storyboardMentionRef('shot', shot.shotId))}
                            armed={armed}
                            onOpen={() => openDetail(shot.shotId)}
                            roughGaveUp={!!roughGaveUp[shot.shotId]}
                          />
                          </div>
                          </VersionHistoryHover>
                        )
                      })}
                    </div>
                  </div>
                </div>
              </section>
            )
          })}
          {/* 보드를 끝까지 내리면 마지막 줄 카드의 기록 상자도 카드 아래에 다 보이게, 보드 끝에 상자가 들어갈 빈 자리(검토 rev-director 3). */}
          <HistoryBoxRoom />
        </div>
      </ScrollArea>
      {overlays}
    </div>
  )
}
