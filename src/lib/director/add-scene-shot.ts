// Director 에서 [+ 샷]으로 샷을 더하는 길(오너 2026-12-01 결정 13) — 씬 팝업의 [+ 샷]과 빈 캔버스 우클릭 [샷 추가]((B), 누른 자리에서 가장 가까운 씬 샷 줄)가
//   채팅과 같은 길로 Storyboard 샷을 만든다: 서버에 샷이 생기고, 번호 · 보드 순서가 맞고, 다시 열어도 남고, 영상이 "Writer 와 연결되지 않은 샷"으로 보류되지 않는다.
//   예전에는 캔버스에만 만들어 번호가 없고 다시 열면 사라졌다.
//   - 2026-12-02(오너 Writer 잠금 · 리드 결정): 보드 씬이면 바로 더하지 않고 "이 샷에서 무슨 일이 일어나나요?" 창(features/director/canvas-popups/AddShotStoryDialog)을 연다 —
//     Storyboard 가 열리면 콘티가 잠겨 이야기를 적을 곳이 없다(예전 13b "이야기는 비우고 콘티에서 적으면 그린다"). 적은 이야기로 채팅과 같은 길(저장 · 빈 칸 채우기 ·
//     러프 바로 그리기)로 그 씬 맨 끝에 더하고, 채팅과 같은 번호 줄로 알린다. 빈 이야기로는 더하지 않는다(창을 그대로 둔다).
//   - 인물은 채팅에서 Lumi 가 고르지 않았을 때와 같은 규칙 — 그 씬 인물(사람만, 인물 표가 비면 씬 등장 목록)을 물려받는다(결정 12c · 12f).
//   - 크기는 묻지 않는다(창은 이야기 한 칸) — 비워 두면 앱이 정한다.
//   - Director 에서 만든 씬(보드에 없는 씬)은 넣을 Storyboard 씬이 없어 창 없이 지금처럼 캔버스 샷(13d).
//   - 우클릭은 씬이 하나도 없으면 아무것도 만들지 않고 알린다(13f). 넣은 카드는 고르지 않는다(13g).
//   - 저장이 실패하면 저장된 보드(DB)로 다시 읽는다 — 저장을 기다리는 사이 동기화가 화면에 먼저 넣은 샷으로 만든 카드를 남기지 않게(13h, 채팅 길과 같음).
//   약속: tests/director/scene-popup-add-shot.test.ts · tests/director/pane-add-shot.test.ts
import type { XYPosition } from '@xyflow/react'
import { useEffect } from 'react'
import { toast } from 'sonner'
import { create } from 'zustand'
import { nearestSceneRowAt, nextShotPosition, useDirectorCanvasStore } from '@/stores/director-store'
import { useWriterStore } from '@/stores/writer-store'
import { isSceneData } from '@/types/director'
import { boardShots } from '@/lib/writer/board-summary'
import { adoptAddedShotNode } from '@/lib/director/writer-shot-node'
import { addedShotNumberLines, inheritedShotPeople, startAddedShotRough } from '@/lib/director/chat-add-shot'
import { invalidateShots } from '@/lib/shots-cache'
import { translate } from '@/lib/i18n/translate'
import type { AppLocale } from '@/lib/locale'

interface DirectorShotStoryState {
  /** 이야기 창이 열린 씬 노드(보드 씬). 없으면 닫혀 있다. */
  sceneNodeId: string | null
  open: (sceneNodeId: string) => void
  close: () => void
}

/** [+ 샷] · 우클릭 [샷 추가]의 이야기 창 — 창은 Director 화면에 하나만 붙는다(두 보기 모두). */
export const useDirectorShotStoryStore = create<DirectorShotStoryState>((set) => ({
  sceneNodeId: null,
  open: (sceneNodeId) => set({ sceneNodeId }),
  close: () => set({ sceneNodeId: null }),
}))

// 프로젝트가 바뀌면 창을 닫는다(검토 rev-w-chat 낮음 4) — 다른 프로젝트 캔버스에는 그 씬 노드가 없어, 남은 창은 [샷 추가]를 눌러도 아무 일도 없었다.
useDirectorCanvasStore.subscribe((state, previous) => {
  if (state.projectId !== previous.projectId && useDirectorShotStoryStore.getState().sceneNodeId) useDirectorShotStoryStore.getState().close()
})

/** Director 화면(창을 붙이는 곳)이 내려가면 창을 닫는다(검토 rev-w-chat 낮음 4) — 남겨 두면 다음에 Director 를 열 때 창이 저절로 떴다. */
export function useCloseDirectorShotStoryOnLeave(): void {
  useEffect(() => () => useDirectorShotStoryStore.getState().close(), [])
}

type SceneTarget = { kind: 'board'; sceneId: string } | { kind: 'canvas' } | { kind: 'none' }

/** 그 씬 노드에 넣는 샷이 Storyboard 샷인가(보드 씬) · 캔버스 샷인가(Director 에서 만든 씬). */
function sceneTarget(sceneNodeId: string): SceneTarget {
  const sceneNode = useDirectorCanvasStore.getState().nodes.find((node) => node.id === sceneNodeId)
  if (!sceneNode || !isSceneData(sceneNode.data)) return { kind: 'none' }
  const sceneId = sceneNode.data.writerSceneId
  if (!sceneId || !useWriterStore.getState().sceneManifest?.scenes.some((scene) => scene.sceneId === sceneId)) return { kind: 'canvas' }
  return { kind: 'board', sceneId }
}

function addCanvasShot(sceneNodeId: string): string | null {
  const director = useDirectorCanvasStore.getState()
  return director.addShotNode(sceneNodeId, nextShotPosition(director, sceneNodeId)) || null
}

/** 씬 팝업 [+ 샷] — 보드 씬이면 이야기 창을 열고 null, Director 에서 만든 씬이면 창 없이 지금처럼 캔버스 샷을 만들어 그 노드 id. */
export async function openSceneShotAdd(sceneNodeId: string): Promise<string | null> {
  const target = sceneTarget(sceneNodeId)
  if (target.kind === 'canvas') return addCanvasShot(sceneNodeId)
  if (target.kind === 'board') useDirectorShotStoryStore.getState().open(sceneNodeId)
  return null
}

/**
 * 빈 캔버스 우클릭 [샷 추가](결정 13 (B)) — 누른 자리(캔버스 좌표)에서 가장 가까운 씬 샷 줄에 [+ 샷]과 같은 길로 샷을 더한다(보드 씬이면 이야기 창을 연다).
 * 씬이 하나도 없으면 아무것도 만들지 않고 알린 뒤 null.
 */
export async function addShotNearPoint(point: XYPosition, locale: AppLocale): Promise<string | null> {
  const sceneNodeId = nearestSceneRowAt(useDirectorCanvasStore.getState(), point)
  if (!sceneNodeId) {
    toast.info(translate(locale, "There's no scene to add the shot to."))
    return null
  }
  return openSceneShotAdd(sceneNodeId)
}

/** 이야기 창의 [샷 추가] — 적은 이야기로 그 씬 맨 끝에 샷을 더하고 창을 닫는다. 빈 이야기 · 저장 실패면 null 이고 창은 그대로 둔다. */
export async function submitDirectorShotStory(story: string, locale: AppLocale): Promise<string | null> {
  const sceneNodeId = useDirectorShotStoryStore.getState().sceneNodeId
  if (!sceneNodeId || !story.trim()) return null
  const nodeId = await addSceneShotFromDirector(sceneNodeId, locale, story)
  if (nodeId && useDirectorShotStoryStore.getState().sceneNodeId === sceneNodeId) useDirectorShotStoryStore.getState().close()
  return nodeId
}

/**
 * 그 씬 맨 끝에 적은 이야기로 샷을 하나 더하고 새 카드 노드 id 를 돌려준다(채팅과 같은 저장 · 빈 칸 채우기 · 러프 바로 그리기 · 번호 줄).
 * 빈 이야기 · 저장 실패면 null(저장 실패는 writer-store 가 알린다). Director 에서 만든 씬이면 지금처럼 캔버스 샷.
 */
export async function addSceneShotFromDirector(sceneNodeId: string, locale: AppLocale, story: string): Promise<string | null> {
  const target = sceneTarget(sceneNodeId)
  if (target.kind === 'none') return null
  if (target.kind === 'canvas') return addCanvasShot(sceneNodeId)
  const text = story.trim()
  if (!text) return null
  const projectId = useDirectorCanvasStore.getState().projectId
  const writer = useWriterStore.getState()
  const before = new Set(writer.shots.map((shot) => shot.shotId))
  const inScene = boardShots(writer.sceneManifest, writer.shots).filter((entry) => entry.shot.sceneId === target.sceneId)
  const characters = inheritedShotPeople(writer.sceneManifest, target.sceneId)
  const shotId = await writer.addShot(target.sceneId, {
    afterShotId: inScene.at(-1)?.shot.shotId ?? null,
    fields: { actionDescription: text, ...(characters ? { characters } : {}) },
    origin: 'board',
  })
  if (!shotId) {
    // 저장된 보드(DB)로 다시 읽는다 — 저장을 기다리는 사이 동기화(Pass 2)가 화면에 먼저 넣은 샷으로 만든 카드를 치운다(검토 rev-director-r2 2-4).
    if (projectId && useDirectorCanvasStore.getState().projectId === projectId) {
      await invalidateShots(projectId).catch(() => undefined)
      await useDirectorCanvasStore.getState().hydrateFromDb(projectId).catch(() => undefined)
    }
    return null
  }
  // 저장하는 사이 프로젝트가 바뀌었다 — 샷은 원래 프로젝트에 맞게 저장됐다. 바뀐 프로젝트 캔버스에 카드를 만들거나 그 보드로 번호를 세지 않는다(검토 rev-w-chat 낮음 4).
  //   러프는 원래 프로젝트로 그리기 시작한다(그 함수가 프로젝트 id 로 맞춘다).
  if (useDirectorCanvasStore.getState().projectId !== projectId) {
    if (projectId) void startAddedShotRough(projectId, shotId, locale)
    return null
  }
  const after = useWriterStore.getState()
  const shot = after.shots.find((candidate) => candidate.shotId === shotId)
  const nodeId = shot && after.sceneManifest ? adoptAddedShotNode(shot, after.sceneManifest) : null
  for (const line of addedShotNumberLines(before, locale)) toast.success(line)
  // Director 에는 러프를 그리는 보드가 없다 — 채팅처럼 바로 그리기 시작한다(안 그리면 실사 그림이 러프를 기다리다 멈춘다). 건너뛰면 까닭을 알린다.
  if (projectId) void startAddedShotRough(projectId, shotId, locale, (line) => toast.info(line))
  return nodeId
}
