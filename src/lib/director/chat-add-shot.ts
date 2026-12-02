// Director 채팅의 샷 만들기 — 말한 자리에 Storyboard 샷으로 넣는다(오너 2026-12-01 "기존에 있는 shot 앞에 만들어 달라고 하면 shot 번호 밀거나
//   땡기기는 것 그리고 잘못된 위치에 만들기도 하는데 확인해줘"). 운영 903c010a 에서 샷이 Director 캔버스에만 생겨 번호 없이 보드 맨 뒤에 붙었고,
//   샷 표에 없어 영상이 막혔고, 프로젝트를 다시 열 때 사라졌다.
//   - Storyboard 씬에 넣는 샷 = Storyboard 샷(보드 [+ 샷 추가] · 콘티 채팅과 같은 저장 — writer-store addShot). 뒤 샷 번호가 하나씩 밀리고, 다시 열어도 남는다.
//   - 자리는 앞 · 뒤로 댄 샷이 기준이다. 모델이 고른 씬에 그 자리가 있으면(씬 첫 샷 앞 = 앞 씬 끝 포함) 그 씬에, 없으면 댄 샷의 씬에 넣는다.
//     댄 샷을 못 찾거나 앞 · 뒤를 둘 다 주면 넣지 않고 그렇게 말한다 — 맨 뒤 추가로 바꾸지 않는다. 자리를 말하지 않으면 그 씬 맨 끝.
//   - 저장되면 러프를 바로 그리기 시작한다 — Director 에는 러프를 그리는 보드가 없어, 안 그리면 실사 그림이 러프를 20분 기다리다 멈춘다.
//   - 새 번호는 앱이 센 보드 이름으로 말한다(모델이 지은 이름 · 번호를 쓰지 않는다).
//   Director 에서 만든 씬(보드에 없는 씬)의 샷은 지금처럼 캔버스 샷 — 여기서는 그대로 넘긴다. 약속: tests/director/chat-add-shot.test.ts
import type { DirectorCanvasUpdate } from '@/stores/director-store'
import { useDirectorCanvasStore } from '@/stores/director-store'
import { useWriterStore } from '@/stores/writer-store'
import { isSceneData, isShotData, type DirectorNode } from '@/types/director'
import { boardShots } from '@/lib/writer/board-summary'
import { resolveChatShotRef } from '@/lib/writer/chat-id-resolve'
import { boardNodeNames } from '@/features/director/node-label'
import { adoptAddedShotNode } from '@/lib/director/writer-shot-node'
import { refreshGenerationQueue } from '@/lib/generation-queue'
import { notifyIfQuotaExceeded } from '@/lib/generation-quota-toast'
import { pollGenerationJob } from '@/lib/generation-jobs-client'
import { invalidateShots } from '@/lib/shots-cache'
import { translate } from '@/lib/i18n/translate'
import type { AppLocale } from '@/lib/locale'
import type { Shot } from '@/types'

type BoardShot = { shotId: string; sceneId: string }
type BoardManifest = { scenes: ReadonlyArray<{ sceneId: string }> } | null | undefined
type AddShotUpdate = Extract<DirectorCanvasUpdate, { type: 'addShot' }>

export interface SceneCastMember {
  id: string
  name: string
}

type CastManifest = {
  scenes: ReadonlyArray<{ sceneId: string; charactersPresent?: readonly string[] }>
  characters?: ReadonlyArray<{ characterId: string; name: string }>
} | null | undefined

/** 그 씬 등장 목록 중 인물 표(characters)에 있는 사람(id · 이름) — 등장 목록에 섞인 소품(휴대폰 · 쪽지 · 시계)은 뺀다(혼자 정한 것 12a). 없는 씬이면 null. */
function scenePeople(manifest: CastManifest, sceneId: string): SceneCastMember[] | null {
  const scene = manifest?.scenes.find((candidate) => candidate.sceneId === sceneId)
  if (!scene) return null
  const people = new Map((manifest?.characters ?? []).map((character) => [character.characterId, character.name]))
  return [...new Set(scene.charactersPresent ?? [])].flatMap((id) => (people.has(id) ? [{ id, name: people.get(id)! }] : []))
}

/**
 * 씬 노드 id → 그 씬 인물 목록(결정 12) — Director 채팅 맥락의 "cast:" 줄과 서버 거르기에 같이 싣는다.
 * 그 씬 등장 목록 중 인물 표(characters)에 있는 것만 — 등장 목록에 섞인 소품은 뺀다(혼자 정한 것 12a).
 * 목소리만 나오는 인물은 가를 자료가 없어 싣고, 화면에 보이는 사람만 고르라는 것은 모델 안내가 맡는다(12b).
 */
export function directorSceneCast(nodes: readonly DirectorNode[], manifest: CastManifest): Map<string, SceneCastMember[]> {
  const cast = new Map<string, SceneCastMember[]>()
  for (const node of nodes) {
    if (!isSceneData(node.data) || !node.data.writerSceneId) continue
    const people = scenePeople(manifest, node.data.writerSceneId)
    if (people) cast.set(node.id, people)
  }
  return cast
}

/**
 * Lumi 가 인물을 주지 않았거나(서버가 목록 밖 이름을 모두 걸러 칸이 빠진 것 포함) 새 샷이 물려받는 인물 — 채팅에 실은 그 씬 인물 목록(사람만, 소품 빼고).
 * 인물 표가 비어 사람을 가를 수 없으면 undefined: 칸을 비워 보드 [+ 샷 추가]처럼 씬 등장 목록을 물려받는다(혼자 정한 것 12c · 12f, 검토 rev-director-r2 2-2).
 */
export function inheritedShotPeople(manifest: CastManifest, sceneId: string): string[] | undefined {
  if ((manifest?.characters ?? []).length === 0) return undefined
  return scenePeople(manifest, sceneId)?.map((member) => member.id)
}

export type DirectorShotPlace =
  /** Storyboard 샷으로 넣는다 — afterShotId 는 writer-store addShot 의 자리 인자(null = 씬 맨 앞). */
  | { kind: 'board'; writerSceneId: string; afterShotId: string | null }
  /** Director 에서 만든 씬 — 지금처럼 캔버스 샷. */
  | { kind: 'canvas' }
  /** 넣을 자리를 못 찾았다(없는 샷 · 캔버스에만 있는 샷 · 앞 · 뒤 둘 다). */
  | { kind: 'no_place' }

/** 자리로 댄 샷 → Storyboard 샷 id. 노드 id(캔버스에만 있는 샷이면 못 찾음) · 보드 샷 id · 보드 이름("샷 3")을 받는다. */
function anchorShotId(raw: string, nodes: readonly DirectorNode[], manifest: BoardManifest, shots: readonly BoardShot[]): string | null {
  const node = nodes.find((candidate) => candidate.id === raw)
  if (node) return isShotData(node.data) ? node.data.writerShotId ?? null : null
  const ref = resolveChatShotRef([...shots], raw, { manifest: manifest ?? null })
  return ref?.kind === 'shot' ? ref.shotId : null
}

/** 순수: 이 샷 만들기를 어디에 넣나. shots 는 지금 Writer 샷 목록(보드 순서는 boardShots 가 센다). */
export function planDirectorShotPlace(
  update: Pick<AddShotUpdate, 'sceneId' | 'beforeShotId' | 'afterShotId'>,
  nodes: readonly DirectorNode[],
  manifest: BoardManifest,
  shots: readonly BoardShot[],
): DirectorShotPlace {
  const sceneNode = nodes.find((node) => node.id === update.sceneId)
  if (!sceneNode || !isSceneData(sceneNode.data) || !sceneNode.data.writerSceneId) return { kind: 'canvas' }
  const sceneId = sceneNode.data.writerSceneId
  const sceneOrder = (manifest?.scenes ?? []).map((scene) => scene.sceneId)
  if (!sceneOrder.includes(sceneId)) return { kind: 'no_place' }
  const { beforeShotId: before, afterShotId: after } = update
  if (before !== undefined && after !== undefined) return { kind: 'no_place' }
  const board = boardShots(manifest, shots).map((entry) => entry.shot)
  const inScene = board.filter((shot) => shot.sceneId === sceneId)
  const raw = before ?? after
  if (raw === undefined) return { kind: 'board', writerSceneId: sceneId, afterShotId: inScene.at(-1)?.shotId ?? null }

  const anchor = anchorShotId(raw, nodes, manifest, shots)
  const index = anchor ? board.findIndex((shot) => shot.shotId === anchor) : -1
  if (index < 0) return { kind: 'no_place' }
  // 새 샷이 들어갈 보드 자리(0부터) — 앞이면 댄 샷 자리, 뒤면 그 다음.
  const slot = before !== undefined ? index : index + 1
  // 모델이 고른 씬의 샷은 보드에서 이어진 칸 [start, end) 를 차지한다. 그 경계까지(씬 끝 포함)는 그 씬 안의 자리다.
  const start = inScene.length > 0
    ? board.indexOf(inScene[0])
    : board.filter((shot) => sceneOrder.indexOf(shot.sceneId) < sceneOrder.indexOf(sceneId)).length
  const end = start + inScene.length
  if (slot >= start && slot <= end) {
    return { kind: 'board', writerSceneId: sceneId, afterShotId: slot === start ? null : board[slot - 1].shotId }
  }
  // 모델이 고른 씬에 그 자리가 없다 — 사람이 댄 샷이 기준이다. 그 샷의 씬에서 바로 앞 · 뒤.
  const anchorScene = board[index].sceneId
  const anchorSceneShots = board.filter((shot) => shot.sceneId === anchorScene)
  const at = anchorSceneShots.findIndex((shot) => shot.shotId === anchor)
  return {
    kind: 'board',
    writerSceneId: anchorScene,
    afterShotId: before !== undefined ? anchorSceneShots[at - 1]?.shotId ?? null : anchor,
  }
}

const TEMP_ID_KEYS = ['id', 'sceneId', 'shotId', 'sourceId', 'targetId', 'beforeShotId', 'afterShotId'] as const

/** 넣은 샷을 가리킨 임시 id(같은 답의 tempId)를 새 노드 id 로 바꾼다 — 뒤의 막이 · 적용이 진짜 노드를 본다. */
function withPlacedIds(update: DirectorCanvasUpdate, placed: ReadonlyMap<string, string>): DirectorCanvasUpdate {
  if (placed.size === 0) return update
  const swap = (value: unknown) => (typeof value === 'string' && placed.has(value) ? placed.get(value)! : value)
  const out: Record<string, unknown> = { ...update }
  for (const key of TEMP_ID_KEYS) if (key in out) out[key] = swap(out[key])
  if (Array.isArray(out.shotIds)) out.shotIds = out.shotIds.map(swap)
  return out as DirectorCanvasUpdate
}

/** 서버가 러프를 건너뛴 까닭 중 사람이 알아야 하는 것 — 이야기 없음 · 반복 실패로 멈춤(검토 rev-director 8). 이미 있음 · 그리는 중은 말하지 않는다.
 *  2026-12-02 Writer 잠금: Storyboard 가 열리면 샷 이야기는 어디서도 못 고친다 — 이야기 없는 샷은 지우고 이야기와 함께 다시 더하라고 한다.
 *  반복 실패의 다시 시도는 Writer 콘티 카드에 있다(잠긴 콘티에도 남는다 — w-lock). Storyboard 카드에는 러프 다시 시도가 없다. */
function roughSkipLine(reason: unknown, shot: string, locale: AppLocale): string | null {
  if (reason === 'no_info') return translate(locale, "The rough storyboard for {shot} wasn't drawn because the shot has no story. Delete the shot and add it again with what happens in it.", { shot })
  if (reason === 'gave_up') return translate(locale, "The rough storyboard for {shot} stopped after repeated failures. Press Retry on that card in Writer's rough storyboard.", { shot })
  return null
}

/**
 * 더한 샷의 러프를 그리기 시작한다 — 카드의 [다시 그리기]와 같은 요청 길(force 없이: 이미 그림이 있으면 서버가 건너뛴다).
 * 보드의 러프 그리기처럼 그 작업을 끝까지 지켜본다 — 웹훅이 늦거나 닿지 않아도 작업 조회가 결과를 거둔다. 끝나면 그 샷 러프를 다시 읽는다.
 * 서버가 그 샷을 건너뛰면(이야기 없음 · 반복 실패) 채팅에 그 샷 번호와 까닭을 알린다 — Director 에는 러프를 그릴 보드가 없다.
 */
export async function startAddedShotRough(projectId: string, shotId: string, locale: AppLocale, notify?: (line: string) => void): Promise<void> {
  try {
    const response = await fetch('/api/writer/rough-storyboard', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, shotIds: [shotId] }),
    })
    const body = (await response.json().catch(() => ({}))) as {
      data?: { submitted?: Array<{ shotId?: unknown; jobId?: unknown }>; skipped?: Array<{ shotId?: unknown; reason?: unknown }> }
    }
    if (!response.ok) {
      notifyIfQuotaExceeded(response.status, body)
      return
    }
    refreshGenerationQueue()
    const jobIds = (body.data?.submitted ?? []).flatMap((item) => (item.shotId === shotId && typeof item.jobId === 'string' ? [item.jobId] : []))
    if (jobIds.length === 0) {
      const skip = (body.data?.skipped ?? []).find((item) => item.shotId === shotId)
      if (!skip || !notify || useDirectorCanvasStore.getState().projectId !== projectId) return
      const writer = useWriterStore.getState()
      const name = boardNodeNames(writer.sceneManifest, writer.shots, locale).shots.get(shotId)?.label ?? shotId
      const line = roughSkipLine(skip.reason, name, locale)
      if (line) notify(line)
      return
    }
    await Promise.all(jobIds.map((jobId) => pollGenerationJob(jobId).catch(() => null)))
    // 그사이 다른 프로젝트로 옮겼으면 다시 읽지 않는다 — refreshShotMedia 는 샷 id 로만 맞추는데 sh_02_04 같은 id 는 프로젝트마다 겹친다.
    if (useDirectorCanvasStore.getState().projectId !== projectId) return
    await invalidateShots(projectId)
    await useWriterStore.getState().refreshShotMedia(projectId)
  } catch (err) {
    console.error('[director/chat-add-shot] rough request failed:', err instanceof Error ? err.message : err)
  }
}

export interface PlacedDirectorShots {
  /** 남은 고침 — Storyboard 샷으로 넣은 샷 만들기 · 넣지 못한 샷 만들기는 빼고, 넣은 샷을 가리킨 임시 id 는 새 노드 id 로 바꿨다. */
  updates: DirectorCanvasUpdate[]
  /** 앱이 채팅에 덧붙일 줄(새 번호 · 못 찾음 · 저장 실패) — 채팅 언어. */
  lines: string[]
}

/** 카드 이야기 — story, 없으면 prompt, 그것도 없으면 이름(label, "pick_up_phone" → "pick up phone"). 빈 이야기로 저장하면 서버가 러프를 건너뛴다(검토 8). */
function storyOf(update: AddShotUpdate): string {
  const label = update.label?.replace(/[_-]+/g, ' ').trim()
  return update.story ?? update.prompt ?? (label || '')
}

type PlaceEvent = { line: string } | { added: string }

/** 앱 줄 — 넣은 샷의 번호는 이 답의 넣기가 다 끝난 보드로 센다(검토 rev-director 4: 뒤 넣기가 앞에 들어가면 먼저 센 번호가 틀렸다). */
function placeLines(events: readonly PlaceEvent[], locale: AppLocale): string[] {
  const writer = useWriterStore.getState()
  const entries = boardShots(writer.sceneManifest, writer.shots)
  const names = boardNodeNames(writer.sceneManifest, writer.shots, locale)
  const added = new Set(events.flatMap((event) => ('added' in event ? [event.added] : [])))
  // 그 샷 뒤에 이번에 넣지 않은 샷이 있으면 그 샷들 번호가 밀렸다.
  const pushedOthers = (shotId: string) => {
    const at = entries.findIndex((entry) => entry.shot.shotId === shotId)
    return at >= 0 && entries.slice(at + 1).some((entry) => !added.has(entry.shot.shotId))
  }
  const lines: string[] = []
  const say = (line: string) => {
    if (!lines.includes(line)) lines.push(line)
  }
  for (const event of events) {
    if ('line' in event) {
      say(event.line)
      continue
    }
    const shot = names.shots.get(event.added)?.label ?? event.added
    // 여럿을 넣으면 뒤 샷이 하나씩만 밀린 것이 아니다 — 샷마다 번호만 말하고, 밀림은 끝에 한 줄로.
    say(added.size === 1 && pushedOthers(event.added)
      ? translate(locale, 'Added the new shot as {shot}. The shots after it each moved back one number.', { shot })
      : translate(locale, 'Added the new shot as {shot}.', { shot }))
  }
  if (added.size > 1 && [...added].some(pushedOthers)) say(translate(locale, 'The shots after the new shots were renumbered.'))
  return lines
}

/**
 * Storyboard 채팅이 더한 샷의 번호 줄 — Director 채팅과 같은 줄 · 같은 셈(오너 2026-12-02 "director와 storyboard에서도 샷 추가 가능하게 해줘").
 * shotIdsBefore = 더하기 전 Writer 샷 id. 그 뒤 보드에 새로 생긴 샷을 보드 순서로 센다. 약속: tests/chat/storyboard-add-shot.test.ts
 */
export function addedShotNumberLines(shotIdsBefore: ReadonlySet<string>, locale: AppLocale): string[] {
  const writer = useWriterStore.getState()
  const added = boardShots(writer.sceneManifest, writer.shots).map((entry) => entry.shot.shotId).filter((shotId) => !shotIdsBefore.has(shotId))
  return added.length > 0 ? placeLines(added.map((shotId) => ({ added: shotId })), locale) : []
}

/**
 * 답의 샷 만들기 중 Storyboard 씬에 넣는 것을 먼저 저장한다(차례대로 — 앞의 더하기가 민 번호를 다음 자리가 본다).
 * 나머지 고침(캔버스 샷 만들기 포함)은 그대로 돌려줘 applyUpdates 가 지금처럼 적용한다.
 * notify: 넣은 뒤 늦게 알게 되는 것(러프를 서버가 건너뜀)을 채팅에 한 줄로 알린다.
 */
export async function placeDirectorChatShots(
  updates: readonly DirectorCanvasUpdate[],
  ctx: { projectId: string; locale: AppLocale; notify?: (line: string) => void },
): Promise<PlacedDirectorShots> {
  const placed = new Map<string, string>()
  const rest: DirectorCanvasUpdate[] = []
  const events: PlaceEvent[] = []
  let saveFailed = false
  for (const original of updates) {
    const update = withPlacedIds(original, placed)
    if (update.type !== 'addShot') {
      rest.push(update)
      continue
    }
    const writer = useWriterStore.getState()
    const place = planDirectorShotPlace(update, useDirectorCanvasStore.getState().nodes, writer.sceneManifest, writer.shots)
    if (place.kind === 'canvas') {
      rest.push(update)
      continue
    }
    if (place.kind === 'no_place') {
      events.push({ line: translate(ctx.locale, "I couldn't find where to put the new shot, so I didn't add it. Tell me the shot number, like 'before shot 3'.") })
      continue
    }
    // 이야기 없는 샷은 더하지 않는다(2026-12-02 Writer 잠금 — Storyboard 가 열리면 이야기를 적을 곳이 없어 러프를 그릴 수 없는 채로 남는다).
    const story = storyOf(update).trim()
    if (!story) {
      events.push({ line: translate(ctx.locale, "I didn't add the shot because it has no story. Tell me what happens in it.") })
      continue
    }
    // 인물은 Lumi 가 고른 것(서버가 그 씬 인물 목록으로 거름 — 결정 12). 안 골랐거나 모두 목록 밖이었으면 그 씬 인물 목록(사람만, 소품 빼고)을 물려받는다(12c).
    //   인물 표가 비어 사람을 가를 수 없으면 칸을 비워 보드처럼 씬 등장 목록을 물려받는다(12f).
    const characters = update.characters ?? inheritedShotPeople(writer.sceneManifest, place.writerSceneId)
    // 크기 · 대사는 서버가 거른 것만 싣는다(2026-12-02). 크기를 말하지 않았으면 비워 둔다.
    const shotId = await writer.addShot(place.writerSceneId, {
      afterShotId: place.afterShotId,
      fields: {
        actionDescription: story,
        ...(characters ? { characters } : {}),
        ...(update.shotType ? { shotType: update.shotType as Shot['shotType'] } : {}),
        ...(update.dialogueLines ? { dialogueLines: update.dialogueLines as Shot['dialogueLines'] } : {}),
      },
      origin: 'chat',
    })
    if (!shotId) {
      events.push({ line: translate(ctx.locale, "Couldn't add the shot. The change was rolled back.") })
      saveFailed = true
      continue
    }
    const after = useWriterStore.getState()
    const shot = after.shots.find((candidate) => candidate.shotId === shotId)
    // 카드를 바로 만든다 — 되돌리기 기록 없이(검토 7), 그 카드 자리만 저장(통합 QA 2026-12-01: 안 하면 다시 열 때 오른쪽 위 새 줄로 옮겨졌다).
    const nodeId = shot && after.sceneManifest ? adoptAddedShotNode(shot, after.sceneManifest) : null
    if (nodeId && update.tempId) placed.set(update.tempId, nodeId)
    events.push({ added: shotId })
  }
  // 저장 실패가 있었으면 넣기가 다 끝난 뒤 한 번 기다려 저장된 보드(DB)로 다시 읽는다 — 저장을 기다리는 사이 동기화(Pass 2)가 화면에 먼저 넣은 샷으로
  //   만든 카드를 치운다. 실패 순간에 기다리지 않고 읽으면 그 읽기가 다음 새 샷의 카드를 지웠다(검토 5). 뒤에 성공한 샷은 이미 DB 에 있어 남는다.
  if (saveFailed) {
    await invalidateShots(ctx.projectId).catch(() => undefined)
    await useDirectorCanvasStore.getState().hydrateFromDb(ctx.projectId).catch(() => undefined)
  }
  for (const event of events) {
    if ('added' in event) void startAddedShotRough(ctx.projectId, event.added, ctx.locale, ctx.notify)
  }
  return { updates: rest, lines: placeLines(events, ctx.locale) }
}
