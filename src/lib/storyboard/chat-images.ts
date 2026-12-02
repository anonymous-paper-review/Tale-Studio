'use client'

// Storyboard 채팅 답의 실사 그림 요청(generateImage)을 화면이 맡기는 길(오너 2026-11-26 m1126 O7 "채팅으로").
//   Director 채팅 generateImage 와 같은 뜻: 샷 하나 = 그 샷 한 장 다시 그리기(Director 상세 [이미지 고치기]와 같은 요청 — lib/storyboard/redraw-image),
//   샷 없음 = [시작]과 같은 샷들(실사 없음 · 콘티 있음)을 같은 일괄로(lib/storyboard/start-real).
//   못 맡기면 까닭을 채팅 한 줄(⚠)로 남긴다 — 그리는 중 · 콘티 그림 없음 · 없는 샷 · 시트 없음 · 맡긴 뒤 실패. 자리 부족 · 내용 규칙은 공용 안내가 이미 말한다.
//   카드 기다림은 작업 큐가 맡고, 큐에 오르기 전 틈(서버가 받는 몇 초)은 W5 공유 표시(board-ui-store cardDrawing)가 잇는다 — 다 그리거나 못 맡기면 내린다.
//   약속: tests/chat/storyboard-chat-images.test.ts
import { shotName } from '@/lib/board-names'
import { activeJobsSnapshot } from '@/lib/generation-queue'
import { translate } from '@/lib/i18n/translate'
import type { AppLocale } from '@/lib/locale'
import type { StoryboardImageUpdate } from '@/lib/storyboard/chat-image-tool'
import { noContiNotice, noStoryNotice, realDrawingShotIds, realPanelOf, roughDrawingNotice, roughGaveUpNotice, storyboardNoRoughReason, storyboardRoughDrawing, storyboardStartView } from '@/lib/storyboard/real-board'
import { useStoryboardRealImages } from '@/lib/storyboard/real-images-store'
import { roughFillGaveUpOf, roughFillPendingOf, useRoughFillStore } from '@/lib/storyboard/rough-fill-store'
import { redrawStoryboardImage } from '@/lib/storyboard/redraw-image'
import { startStoryboardReal } from '@/lib/storyboard/start-real'
import { boardShots } from '@/lib/writer/board-summary'
import { isRoughDrawn } from '@/lib/writer/rough-progress'
import { useBoardUiStore } from '@/features/writer/board-ui-store'
import { useDirectorCanvasStore } from '@/stores/director-store'
import { useWriterStore } from '@/stores/writer-store'

/** 실사 그림 요청을 맡긴다. notify = 채팅 한 줄(그 채팅 언어로 지은 글), locale = 그 글의 언어. */
export async function runStoryboardImageUpdates(
  projectId: string,
  updates: readonly StoryboardImageUpdate[],
  opts: { locale: AppLocale; notify: (line: string) => void; traceId?: string },
): Promise<void> {
  const { locale, notify } = opts
  const writer = useWriterStore.getState()
  const board = boardShots(writer.sceneManifest, writer.shots)
  const stored = useStoryboardRealImages.getState()
  const images: Readonly<Record<string, unknown>> = stored.projectId === projectId ? stored.images : {}
  const jobs = activeJobsSnapshot(projectId)
  const drawing = realDrawingShotIds(jobs)
  // 콘티 그림을 그리는 샷(큐 + Storyboard 이어 그리기가 보낸 샷) — [시작]과 같이 빼고 알린다(리드 2026-11-26).
  //   이어 그리기가 서버에 고르게 보낸 동안의 빠진 샷도 그리는 중으로 센다(카드 · [시작]과 같은 판정, w-live 찾은 것 1).
  //   반복 실패로 멈춘 샷(이어 그리기 답)은 그리는 중이 아니다 — 카드와 같이 멈춘 까닭과 다시 그리는 곳을 알린다(검토 rev-w-lock 중간 1).
  const fill = useRoughFillStore.getState()
  const gaveUp = new Set(Object.keys(roughFillGaveUpOf(fill, projectId)))
  const roughDrawing = storyboardRoughDrawing({
    jobs,
    pending: Object.keys(roughFillPendingOf(fill, projectId)),
    fillRunning: fill.running && fill.projectId === projectId,
    shots: board.map((entry) => entry.shot),
    gaveUp,
  })
  const director = useDirectorCanvasStore.getState()
  const nameOf = (shotId: string) => shotName(locale, board.find((entry) => entry.shot.shotId === shotId)?.shotNo ?? shotId)
  for (const update of updates) {
    if (!update.id) {
      // [시작]과 같은 샷 — 실사 없음 · 콘티 있음 · 그리는 중 아님, 보드 순서.
      const view = storyboardStartView({
        shots: board.map((entry) => entry.shot),
        realOf: (shotId) => images[shotId],
        drawing,
        batch: { busy: director.realBatchBusy, cancelled: director.realBatchCancelled, shotIds: director.realBatchShotIds },
        roughDrawing,
        gaveUp,
      })
      // [시작]과 같은 알림 — 빠진 샷과 까닭을 채팅에 남긴다.
      for (const notice of [
        noStoryNotice(locale, view.noStory.map(nameOf)),
        roughGaveUpNotice(locale, view.gaveUp.map(nameOf)),
        roughDrawingNotice(locale, view.roughDrawing.map(nameOf)),
        noContiNotice(locale, view.noConti.map(nameOf)),
      ]) {
        if (notice) notify(`⚠ ${notice}`)
      }
      if (view.targets.length > 0) await startStoryboardReal(projectId, view.targets)
      continue
    }
    const entry = board.find((item) => item.shot.shotId === update.id)
    if (!entry) {
      notify(`⚠ ${translate(locale, "Couldn't find the shot to draw. Ask again with the shot name.")}`)
      continue
    }
    const name = shotName(locale, entry.shotNo)
    if (drawing.has(entry.shot.shotId)) {
      notify(`⚠ ${translate(locale, '{shot} is being drawn right now. Ask again when it is done.', { shot: name })}`)
      continue
    }
    // 실사가 없으면 콘티 그림으로 실사를 만든다 — 콘티가 아직 그려지는 중이면 맡기지 않는다(바뀌는 중인 콘티로 만들면 다시 만들어야 한다).
    if (!realPanelOf(images[entry.shot.shotId]) && roughDrawing.has(entry.shot.shotId)) {
      notify(`⚠ ${translate(locale, '{shot} is still getting its rough storyboard. Ask again when it is drawn.', { shot: name })}`)
      continue
    }
    // 콘티 그림이 없으면 실사를 못 만든다 — 그리러 Writer 로 보내지 않는다(Storyboard 가 열리면 콘티는 잠겨 있다, 리드 2026-12-02).
    //   이야기가 빈 샷은 그릴 수 없다고, 반복 실패로 멈춘 샷은 다시 그리는 곳(Writer 콘티의 그 카드)을, 아니면 이 화면이 저절로 그리니 그려지면 다시 부탁하라고 한다.
    if (!realPanelOf(images[entry.shot.shotId]) && !(entry.shot.roughStoryboard && isRoughDrawn(entry.shot.roughStoryboard))) {
      const reason = storyboardNoRoughReason(entry.shot, gaveUp.has(entry.shot.shotId))
      notify(`⚠ ${reason === 'no_story'
        ? translate(locale, "{shot} has no story, so its rough storyboard can't be drawn.", { shot: name })
        : reason === 'gave_up'
          ? translate(locale, "Drawing the rough storyboard for {shot} stopped after repeated failures. Press Generate panel on its card in Writer's rough storyboard.", { shot: name })
          : translate(locale, '{shot} has no rough storyboard yet. Ask again once it is drawn.', { shot: name })}`)
      continue
    }
    const shotId = entry.shot.shotId
    useBoardUiStore.getState().markCardDrawing(projectId, shotId)
    const outcome = await redrawStoryboardImage({ projectId, shot: entry.shot, change: update.change ?? '', traceId: opts.traceId })
    if (outcome.ok) {
      void outcome.done.then((done) => {
        useBoardUiStore.getState().clearCardDrawing(projectId, shotId)
        if (done === 'failed') notify(`⚠ ${translate(locale, "Couldn't redraw {shot}. Please ask again.", { shot: name })}`)
      })
      continue
    }
    useBoardUiStore.getState().clearCardDrawing(projectId, shotId)
    if (outcome.reason === 'busy') notify(`⚠ ${translate(locale, '{shot} is being drawn right now. Ask again when it is done.', { shot: name })}`)
    else if (outcome.reason === 'missing_sheets' || outcome.reason === 'error') notify(`⚠ ${outcome.message}`)
  }
}
