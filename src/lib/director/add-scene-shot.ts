// Director 씬 팝업의 [+ 샷](오너 2026-12-01 결정 13) — 채팅과 같은 길로 Storyboard 샷을 만든다: 서버에 샷이 생기고, 번호 · 보드 순서가 맞고,
//   다시 열어도 남고, 영상이 "Writer 와 연결되지 않은 샷"으로 보류되지 않는다. 예전에는 캔버스에만 만들어 번호가 없고 다시 열면 사라졌다.
//   - 단추에는 요청 글이 없다: 그 씬 맨 끝에, 이야기는 비우고 인물은 씬 인물을 물려받는다(보드 [+ 샷 추가]와 같음 — 혼자 정한 것 13a).
//   - 이야기가 비어 러프는 그리지 않고, Writer 콘티에서 이야기를 적으면 그린다고 알린다(13b — 서버도 빈 이야기는 건너뛴다).
//   - Director 에서 만든 씬(보드에 없는 씬)은 넣을 Storyboard 씬이 없어 지금처럼 캔버스 샷(13d).
//   약속: tests/director/scene-popup-add-shot.test.ts
import { toast } from 'sonner'
import { nextShotPosition, useDirectorCanvasStore } from '@/stores/director-store'
import { useWriterStore } from '@/stores/writer-store'
import { isSceneData } from '@/types/director'
import { boardShots } from '@/lib/writer/board-summary'
import { boardNodeNames } from '@/features/director/node-label'
import { adoptAddedShotNode } from '@/lib/director/writer-shot-node'
import { translate } from '@/lib/i18n/translate'
import type { AppLocale } from '@/lib/locale'

/** 그 씬에 샷을 하나 더하고 새 카드 노드 id 를 돌려준다. 저장이 실패하면 null(writer-store 가 실패를 알린다). */
export async function addSceneShotFromDirector(sceneNodeId: string, locale: AppLocale): Promise<string | null> {
  const director = useDirectorCanvasStore.getState()
  const sceneNode = director.nodes.find((node) => node.id === sceneNodeId)
  if (!sceneNode || !isSceneData(sceneNode.data)) return null
  const writer = useWriterStore.getState()
  const sceneId = sceneNode.data.writerSceneId
  if (!sceneId || !writer.sceneManifest?.scenes.some((scene) => scene.sceneId === sceneId)) {
    return director.addShotNode(sceneNodeId, nextShotPosition(director, sceneNodeId)) || null
  }
  const inScene = boardShots(writer.sceneManifest, writer.shots).filter((entry) => entry.shot.sceneId === sceneId)
  const shotId = await writer.addShot(sceneId, { afterShotId: inScene.at(-1)?.shot.shotId ?? null, origin: 'board' })
  if (!shotId) return null
  const after = useWriterStore.getState()
  const shot = after.shots.find((candidate) => candidate.shotId === shotId)
  const nodeId = shot && after.sceneManifest ? adoptAddedShotNode(shot, after.sceneManifest) : null
  const name = boardNodeNames(after.sceneManifest, after.shots, locale).shots.get(shotId)?.label ?? shotId
  toast.success(translate(locale, "Added the new shot as {shot}. Write its story in Writer's rough storyboard to draw it.", { shot: name }))
  return nodeId
}
