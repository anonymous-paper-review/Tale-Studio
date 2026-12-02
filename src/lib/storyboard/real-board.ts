// Storyboard 실사 보기(오너 2026-11-26 m1126 S2 · O1 · O7) — 카드가 보일 그림 · 카드 위 기다림 · [시작]이 만들 샷 · 진행 숫자를 정하는 순수 규칙.
//   처음엔 Writer 콘티의 목각 그림이 보이고, [시작]을 누르면 Director [이미지 만들기]와 같은 일괄이 실사를 만든다.
//   실사가 "있는가"는 실사 일괄 서버와 같은 판정(hasStoryboardImage)으로, 콘티 그림이 "있는가"는 러프 보드와 같은 판정(isRoughDrawn)으로 본다 —
//   화면이 만들 샷으로 센 것과 서버가 그릴 샷이 어긋나지 않게(서버는 실사 있는 샷 · 러프 없는 샷을 건너뛴다).
//   콘티 그림을 그리는 중인 샷(리드 2026-11-26 — Storyboard 가 빠진 콘티를 이어 그린다)은 [시작]이 빼고 이름을 알리며, 그 카드에만 기다림을 보인다.
//   Storyboard 화면이 있으면 Writer 콘티는 잠겨 있다(오너 2026-12-02) — 콘티 그림이 없는 샷은 그리러 Writer 로 보내지 않고, 이 화면이 저절로 그린다 ·
//   이야기가 빈 샷은 그릴 수 없다는 사실만 말한다(w-live 찾은 것 1, 리드 2026-12-02).
//   서버가 반복 실패로 멈춘 샷(이어 그리기 답의 gave_up)은 그리는 중으로 세지 않고, 저절로 그린다고도 하지 않는다 —
//   다시 그리는 곳은 Writer 콘티의 그 카드다(잠긴 콘티에서는 [패널 생성], 검토 rev-w-lock 중간 1).
//   약속: tests/writer/real-board.test.ts · tests/writer/storyboard-no-rough.test.ts · tests/writer/storyboard-gave-up.test.ts
import { activeShotIds, type ActiveJob } from '@/lib/generation-queue'
import { translate } from '@/lib/i18n/translate'
import type { AppLocale } from '@/lib/locale'
import type { GenerationJobKind } from '@/lib/generation-jobs'
import { storyboardImageStartFrame } from '@/lib/director/storyboard-image'
import { isRoughDrawn } from '@/lib/writer/rough-progress'
import type { RoughStoryboardImage } from '@/types/shot'

/** 카드에 그릴 실사 — RoughFrameCycle 이 그대로 받는 모양(url · generatedAt · 세 장). */
export interface RealPanel {
  url: string
  generatedAt: number
  frames?: { start: string; direction: string; end: string }
}

export type StoryboardCardPicture =
  | { kind: 'real'; panel: RealPanel }
  | { kind: 'conti'; panel: RoughStoryboardImage }
  | { kind: 'none' }

/** 실사 이미지 작업 — 일괄 시트(4샷 한 장)와 한 샷 다시 그리기. */
export const REAL_IMAGE_JOB_KINDS: readonly GenerationJobKind[] = ['storyboard_real_grid', 'shot_storyboard']

/** shots.storyboard_image 에서 카드에 그릴 지금 실사 — 없거나 끝나지 않았으면 null(서버 hasStoryboardImage 와 같은 판정). */
export function realPanelOf(raw: unknown): RealPanel | null {
  const start = storyboardImageStartFrame(raw)
  if (!start) return null
  const image = raw && typeof raw === 'object' ? (raw as { url?: unknown; generatedAt?: unknown; frames?: unknown }) : {}
  const f = image.frames && typeof image.frames === 'object' ? (image.frames as Record<string, unknown>) : null
  const frames =
    f && typeof f.start === 'string' && f.start && typeof f.direction === 'string' && f.direction && typeof f.end === 'string' && f.end
      ? { start: f.start, direction: f.direction, end: f.end }
      : undefined
  return {
    url: typeof image.url === 'string' && image.url ? image.url : start,
    generatedAt: typeof image.generatedAt === 'number' ? image.generatedAt : 0,
    ...(frames ? { frames } : {}),
  }
}

/** 카드가 보일 그림 — 실사가 있으면 실사, 없으면 콘티(목각 러프), 둘 다 없으면 없음. */
export function storyboardCardPicture(rough: RoughStoryboardImage | null | undefined, realRaw: unknown): StoryboardCardPicture {
  const panel = realPanelOf(realRaw)
  if (panel) return { kind: 'real', panel }
  if (rough && isRoughDrawn(rough)) return { kind: 'conti', panel: rough }
  return { kind: 'none' }
}

/** 지금 실사를 그리는 샷(큐에 떠 있는 실사 작업이 맡은 Writer 샷) — 화면에서 멈춘 작업은 세지 않는다(activeShotIds). */
export function realDrawingShotIds(jobs: readonly ActiveJob[]): Set<string> {
  return activeShotIds(jobs, REAL_IMAGE_JOB_KINDS)
}

/** 콘티 그림(목각 러프)을 그리는 작업. */
export const ROUGH_IMAGE_JOB_KINDS: readonly GenerationJobKind[] = ['shot_rough_storyboard']

/** 지금 콘티 그림을 그리는 샷 — 큐에 떠 있는 러프 작업이 맡은 샷 + Storyboard 이어 그리기가 보내고 아직 다시 읽지 않은 샷(pending). */
export function roughDrawingShotIds(jobs: readonly ActiveJob[], pending: Iterable<string> = []): Set<string> {
  const ids = activeShotIds(jobs, ROUGH_IMAGE_JOB_KINDS)
  for (const id of pending) ids.add(id)
  return ids
}

/** 실사 일괄의 진행 깃발(Director store 의 realBatch* — 한 탭에 일괄 하나). shotIds null = 실사 없는 샷 전부. */
export interface RealBatchFlags {
  busy: boolean
  cancelled: boolean
  shotIds: readonly string[] | null
}

/** 일괄이 맡았지만 아직 서버에 보내지 않은 샷인가 — Director 카드의 autoFillPending 과 같은 조건(실사 없음 · 콘티 있음 · 대상 · 멈추지 않음). */
function batchPending(shotId: string, hasReal: boolean, hasConti: boolean, batch: RealBatchFlags): boolean {
  if (!batch.busy || batch.cancelled || hasReal || !hasConti) return false
  return batch.shotIds === null || batch.shotIds.includes(shotId)
}

export type StoryboardCardWait = 'none' | 'drawing' | 'queued' | 'rough'

/** 카드 위 기다림 — drawing: 실사를 그리는 작업이 떠 있다 · rough: 실사가 없고 콘티 그림을 그리는 중이다 ·
 *  queued: [시작] 일괄의 차례를 기다린다 · none: 기다림 없음. 실사가 있는 카드는 콘티를 다시 그려도 실사를 그대로 보인다. */
export function storyboardCardWait(input: {
  shotId: string
  hasReal: boolean
  hasConti: boolean
  drawing: ReadonlySet<string>
  batch: RealBatchFlags
  roughDrawing?: ReadonlySet<string>
}): StoryboardCardWait {
  if (input.drawing.has(input.shotId)) return 'drawing'
  if (!input.hasReal && input.roughDrawing?.has(input.shotId)) return 'rough'
  return batchPending(input.shotId, input.hasReal, input.hasConti, input.batch) ? 'queued' : 'none'
}

export interface StoryboardBoardShot {
  shotId: string
  roughStoryboard?: RoughStoryboardImage | null
  /** 샷 이야기(액션) — 비어 있으면 콘티 그림을 그릴 수 없다(서버가 건너뛴다). 모르면(없는 칸) 있는 것으로 본다. */
  actionDescription?: string | null
}

/** 이야기가 빈 샷인가 — 글이 있는데 비었을 때만(칸을 모르면 아니다). 콘티 그림을 그릴 수 없다. */
export function storyMissing(shot: { actionDescription?: string | null }): boolean {
  return typeof shot.actionDescription === 'string' && !shot.actionDescription.trim()
}

/** 콘티 그림이 없는 샷을 이 화면이 그리지 못하는 까닭 — 이야기가 빔 · 반복 실패로 멈춤(둘 다 서버가 건너뛴다, 서버와 같이 이야기를 먼저 본다).
 *  둘 다 아니면 이 화면이 열려 있는 동안 저절로 그린다(auto). gaveUp = 이어 그리기 답이 그 샷을 반복 실패로 건너뛰었다. */
export type StoryboardNoRoughReason = 'no_story' | 'gave_up' | 'auto'
export function storyboardNoRoughReason(shot: { actionDescription?: string | null }, gaveUp: boolean): StoryboardNoRoughReason {
  if (storyMissing(shot)) return 'no_story'
  return gaveUp ? 'gave_up' : 'auto'
}

/** Storyboard 가 그 샷의 콘티 그림을 그리는 중인가 — 큐의 콘티 작업 · 이어 그리기가 보낸 샷, 그리고 이어 그리기가 도는 동안의 빠진 샷(그림 없음 · 이야기 있음 · 멈춘 샷 아님).
 *  서버가 빠진 샷을 고르고 설계하는 동안(10초 남짓)은 작업이 아직 큐에 없다 — 그 사이 카드가 "그림이 없어요"만 보였다(w-live 찾은 것 1).
 *  반복 실패로 멈춘 샷(gaveUp)은 서버가 건너뛰니 넣지 않는다 — 큐에 작업이 있으면(Writer 콘티에서 다시 그리는 중) 그대로 그리는 중이다(검토 rev-w-lock 중간 1).
 *  이야기 칸을 모르는 샷은 이야기가 빈 샷 판정(storyMissing)처럼 이야기가 있는 것으로 본다(같은 검토 낮음 1). */
export function storyboardRoughDrawing(input: {
  jobs: readonly ActiveJob[]
  pending: Iterable<string>
  fillRunning: boolean
  shots: readonly StoryboardBoardShot[]
  gaveUp?: Iterable<string>
}): Set<string> {
  const ids = roughDrawingShotIds(input.jobs, input.pending)
  if (input.fillRunning) {
    const stopped = new Set(input.gaveUp ?? [])
    for (const shot of input.shots) if (!shot.roughStoryboard && !storyMissing(shot) && !stopped.has(shot.shotId)) ids.add(shot.shotId)
  }
  return ids
}

export interface StoryboardStartView {
  /** [시작]이 만들 샷(보드 순서) — 실사 없음 · 콘티 그림 있음 · 실사도 콘티도 그리는 중이 아님. */
  targets: string[]
  /** 실사가 없고 콘티 그림을 그리는 중이라 [시작]이 빼는 샷(보드 순서) — 다 그리면 다음 [시작]이 넣는다. 옛 콘티가 있어도 바뀌는 중이라 뺀다. */
  roughDrawing: string[]
  /** 실사도 콘티 그림도 없어 [시작]이 빼는 샷(보드 순서) — 이 화면이 저절로 그린다(이야기가 있다). */
  noConti: string[]
  /** 실사도 콘티 그림도 없고 이야기가 빈 샷(보드 순서) — 그릴 수 없어 뺀다. */
  noStory: string[]
  /** 실사도 콘티 그림도 없고 반복 실패로 멈춘 샷(보드 순서) — 이 화면이 저절로 그리지 않는다(다시 그리는 곳은 Writer 콘티의 그 카드). */
  gaveUp: string[]
  /** start = [시작] · stop = 일괄이 돌아 [멈추기] · stopping = 멈춘 판을 정리하는 중 · all-real = 실사가 다 있음 · nothing = 만들 수 있는 것이 없음(콘티 그림 없는 샷만 남음). */
  mode: 'start' | 'stop' | 'stopping' | 'all-real' | 'nothing'
  /** [다음: Director로 →]가 크림 단추인가 — [시작]이 보이면 [시작]이 크림이다(design §1 규칙 2 "크림은 화면에 하나"). */
  nextIsPrimary: boolean
}

/** 머리의 [시작] · [멈추기]와 [다음: Director로 →]의 모습. shots = 보드 순서(lib/writer/board-summary boardShots). */
export function storyboardStartView(input: {
  shots: readonly StoryboardBoardShot[]
  realOf: (shotId: string) => unknown
  drawing: ReadonlySet<string>
  batch: RealBatchFlags
  roughDrawing?: ReadonlySet<string>
  /** 이어 그리기 답이 반복 실패로 건너뛴 샷(rough-fill-store gaveUp). */
  gaveUp?: ReadonlySet<string>
}): StoryboardStartView {
  const targets: string[] = []
  const roughDrawing: string[] = []
  const noConti: string[] = []
  const noStory: string[] = []
  const gaveUp: string[] = []
  let allReal = true
  for (const shot of input.shots) {
    if (realPanelOf(input.realOf(shot.shotId))) continue
    allReal = false
    if (input.roughDrawing?.has(shot.shotId)) {
      roughDrawing.push(shot.shotId)
      continue
    }
    if (!shot.roughStoryboard || !isRoughDrawn(shot.roughStoryboard)) {
      const reason = storyboardNoRoughReason(shot, !!input.gaveUp?.has(shot.shotId))
      if (reason === 'no_story') noStory.push(shot.shotId)
      else if (reason === 'gave_up') gaveUp.push(shot.shotId)
      else noConti.push(shot.shotId)
      continue
    }
    if (!input.drawing.has(shot.shotId)) targets.push(shot.shotId)
  }
  const mode: StoryboardStartView['mode'] = input.batch.busy
    ? input.batch.cancelled ? 'stopping' : 'stop'
    : targets.length > 0
      ? 'start'
      : allReal
        ? 'all-real'
        : 'nothing'
  return { targets, roughDrawing, noConti, noStory, gaveUp, mode, nextIsPrimary: mode !== 'start' }
}

export interface StoryboardRealProgress {
  total: number
  /** 지금 실사가 있고 다시 그리는 중이 아닌 샷. */
  real: number
  /** 실사를 그리는 중 · [시작] 일괄의 차례를 기다리는 중 · 실사가 없고 콘티 그림을 그리는 중인 샷(카드에 기다림이 보이는 수). */
  making: number
  /** 실사가 없고 만드는 중도 아닌 샷. */
  noReal: number
}

/** 진행 줄 숫자 — 보드 전체 · 실사 · 만드는 중 · 실사 없음(셋을 더하면 전체). */
export function storyboardRealProgress(input: {
  shots: readonly StoryboardBoardShot[]
  realOf: (shotId: string) => unknown
  drawing: ReadonlySet<string>
  batch: RealBatchFlags
  roughDrawing?: ReadonlySet<string>
}): StoryboardRealProgress {
  let real = 0
  let making = 0
  for (const shot of input.shots) {
    const hasReal = !!realPanelOf(input.realOf(shot.shotId))
    const hasConti = !!shot.roughStoryboard && isRoughDrawn(shot.roughStoryboard)
    const wait = storyboardCardWait({ shotId: shot.shotId, hasReal, hasConti, drawing: input.drawing, batch: input.batch, roughDrawing: input.roughDrawing })
    if (wait !== 'none') making += 1
    else if (hasReal) real += 1
  }
  return { total: input.shots.length, real, making, noReal: input.shots.length - real - making }
}

/** 콘티 그림이 없는 샷 이름을 이만큼까지 적고 나머지는 수로 — 넘김 창(lib/writer/board-summary)과 같은 상한. */
const NO_CONTI_LABEL_LIMIT = 10

/** [시작] 때 콘티 그림이 없어 빠지는 샷 알림(혼자 정한 것 f) — 없으면 null. names = 보드 이름("샷 3"), 그 글의 언어로 지은 것.
 *  그리러 Writer 로 보내지 않는다(Storyboard 가 열리면 콘티는 잠겨 있다) — 콘티 그림은 이 화면이 저절로 그리니 그려지면 다시 누르라고 한다(리드 2026-12-02). */
export function noContiNotice(locale: AppLocale, names: readonly string[]): string | null {
  if (names.length === 0) return null
  const shots = names.slice(0, NO_CONTI_LABEL_LIMIT).join(', ')
  const more = names.length - NO_CONTI_LABEL_LIMIT
  if (more > 0) {
    return translate(locale, '{shots} and {count} more have no rough storyboards yet, so they are left out. Press Start again once they are drawn.', { shots, count: more })
  }
  return names.length === 1
    ? translate(locale, '{shots} has no rough storyboard yet, so it is left out. Press Start again once it is drawn.', { shots })
    : translate(locale, '{shots} have no rough storyboards yet, so they are left out. Press Start again once they are drawn.', { shots })
}

/** [시작] 때 이야기가 빈 샷 알림 — 그릴 수 없어 뺀다(리드 2026-12-02 — 카드와 같은 사실). 없으면 null. 이름 상한은 콘티 없음 알림과 같다. */
export function noStoryNotice(locale: AppLocale, names: readonly string[]): string | null {
  if (names.length === 0) return null
  const shots = names.slice(0, NO_CONTI_LABEL_LIMIT).join(', ')
  const more = names.length - NO_CONTI_LABEL_LIMIT
  if (more > 0) {
    return translate(locale, "{shots} and {count} more have no story, so they can't be drawn and are left out.", { shots, count: more })
  }
  return names.length === 1
    ? translate(locale, "{shots} has no story, so it can't be drawn and is left out.", { shots })
    : translate(locale, "{shots} have no story, so they can't be drawn and are left out.", { shots })
}

/** [시작] 때 반복 실패로 멈춘 샷 알림 — 이 화면이 저절로 그리지 않으니 다시 그리는 곳(Writer 콘티의 그 카드 [패널 생성])을 알린다(검토 rev-w-lock 중간 1). 없으면 null.
 *  잠긴 콘티에서 그 카드는 [패널 생성]을 보인다 — 사람이 누른 그리기라 서버의 반복 실패 멈춤을 넘는다. 이름 상한은 콘티 없음 알림과 같다. */
export function roughGaveUpNotice(locale: AppLocale, names: readonly string[]): string | null {
  if (names.length === 0) return null
  const shots = names.slice(0, NO_CONTI_LABEL_LIMIT).join(', ')
  const more = names.length - NO_CONTI_LABEL_LIMIT
  if (more > 0) {
    return translate(locale, "Drawing the rough storyboards for {shots} and {count} more stopped after repeated failures, so they are left out. Press Generate panel on their cards in Writer's rough storyboard.", { shots, count: more })
  }
  return names.length === 1
    ? translate(locale, "Drawing the rough storyboard for {shots} stopped after repeated failures, so it is left out. Press Generate panel on its card in Writer's rough storyboard.", { shots })
    : translate(locale, "Drawing the rough storyboards for {shots} stopped after repeated failures, so they are left out. Press Generate panel on their cards in Writer's rough storyboard.", { shots })
}

/** [시작] 때 콘티 그림을 그리는 중이라 빠지는 샷 알림(리드 2026-11-26, (f)와 같은 꼴) — 없으면 null. names = 보드 이름("샷 3"). */
export function roughDrawingNotice(locale: AppLocale, names: readonly string[]): string | null {
  if (names.length === 0) return null
  const shots = names.slice(0, NO_CONTI_LABEL_LIMIT).join(', ')
  const more = names.length - NO_CONTI_LABEL_LIMIT
  if (more > 0) {
    return translate(locale, '{shots} and {count} more are still getting their rough storyboards, so they are left out. Press Start again when they are drawn.', { shots, count: more })
  }
  return names.length === 1
    ? translate(locale, '{shots} is still getting its rough storyboard, so it is left out. Press Start again when it is drawn.', { shots })
    : translate(locale, '{shots} are still getting their rough storyboards, so they are left out. Press Start again when they are drawn.', { shots })
}
