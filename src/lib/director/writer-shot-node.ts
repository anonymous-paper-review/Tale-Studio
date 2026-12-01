// Storyboard(Writer) 샷 하나의 Director 노드 — Director 진입 동기화(use-writer-director-sync Pass 2)와 Director 채팅의 샷 만들기(오너 2026-12-01)가 같이 쓴다.
//   채팅으로 넣은 샷은 같은 답의 다음 고침(임시 id)이 바로 가리켜야 해서, 동기화가 다음에 돌 때까지 기다리지 않고 여기서 노드를 만든다.
//   동기화는 writerShotId 로 이미 있는 노드를 찾아 파생 칸만 새로 맞추므로 두 번 만들지 않는다.
import type { SceneManifest, Shot } from '@/types'
import type { CameraConfig, LightingConfig } from '@/types/shot'
import { isShotData, type ShotNodeData } from '@/types/director'
import { isWriterItemBeingDeleted, nextShotPosition, useDirectorCanvasStore } from '@/stores/director-store'
import { useAssetStorageStore } from '@/stores/asset-storage-store'
import { isDefaultCamera, isDefaultLighting } from '@/lib/writer/shot-config-from-design'

type WriterPromptSource = {
  prompt?: string | null
  actionDescription?: string | null
}

export function writerDirectorPromptSource(shot: WriterPromptSource): string {
  return shot.prompt || shot.actionDescription || ''
}

let historySuppressionRuns = 0

/**
 * Storyboard 샷에서 Director 노드를 만드는 것은 시스템 변경이라 되돌리기 기록을 남기지 않는다 — 진입 동기화와 채팅의 샷 만들기가 같이 쓴다.
 * 채팅으로 넣은 샷은 Storyboard 에 저장됐는데 되돌리기가 카드만 지우면 카드와 보드가 어긋난다(검토 rev-director 7). 돌려준 함수로 푼다(겹쳐 불러도 된다).
 */
export function suppressDirectorHistory(): () => void {
  historySuppressionRuns += 1
  useDirectorCanvasStore.setState({ _historySuppressed: true })
  let released = false
  return () => {
    if (released) return
    released = true
    historySuppressionRuns = Math.max(0, historySuppressionRuns - 1)
    if (historySuppressionRuns === 0) {
      useDirectorCanvasStore.setState({ _historySuppressed: false })
    }
  }
}

/** Director 진입 때 받은 shotDesign 파생 카메라 · 조명(샷 id → 값). */
export type WriterShotConfigs = Record<string, { camera_config: CameraConfig; lighting_config: LightingConfig }>

type AssetLookup = Pick<ReturnType<typeof useAssetStorageStore.getState>, 'getCharacter' | 'getWorld'>

/**
 * 등장 캐릭터 · 배경 에셋 바인딩 — Shot.characters 우선, 씬 캐스트 폴백은 미정의(null/undefined)일 때만.
 * #w-b(2026-08-31 오너 확정, 실측 sh_03_09): 빈 배열([])은 "이 샷에 인물 없음"이라는 명시적 사실이다 — length 로 판정해
 *   씬 캐스트로 폴백하면 순수 풍경 샷에 주연 시트가 동봉돼 모델이 빈 풍경에 인물을 그려 넣는다.
 * 등록(asset-storage, Pass 0 hydrate)된 것만 바인딩 — 어댑터가 id === characterId/locationId로 등록.
 */
export function writerShotAssetIds(
  shot: Pick<Shot, 'sceneId' | 'characters'>,
  manifest: Pick<SceneManifest, 'scenes'>,
  assets: AssetLookup = useAssetStorageStore.getState(),
): Pick<ShotNodeData, 'characterAssetIds' | 'worldAssetIds'> {
  const scene = manifest.scenes.find((s) => s.sceneId === shot.sceneId)
  const sourceCharIds = shot.characters ?? scene?.charactersPresent ?? []
  return {
    characterAssetIds: sourceCharIds.filter((cid) => assets.getCharacter(cid)),
    worldAssetIds: scene?.location && assets.getWorld(scene.location) ? [scene.location] : [],
  }
}

/**
 * 이 Writer 샷의 Director 노드를 그 씬 노드 아래에 만든다(Pass 2 와 같은 칸). 이미 있으면 그 노드 id, 부모 씬 노드가 아직 없으면 null.
 * 자리는 그 씬 샷 줄 맨 아래(nextShotPosition) — 번호와 보드 순서는 Writer 샷 순서가 정한다.
 */
export function addWriterShotNode(
  shot: Shot,
  manifest: Pick<SceneManifest, 'scenes'>,
  shotConfigs: WriterShotConfigs = {},
  assets: AssetLookup = useAssetStorageStore.getState(),
): string | null {
  const dir = useDirectorCanvasStore.getState()
  const existing = dir.nodes.find((n) => isShotData(n.data) && n.data.writerShotId === shot.shotId)
  if (existing) return existing.id
  // 지우는 중인 샷 — 카드는 먼저 지웠고 Writer 쪽 목록은 지우기가 저장된 뒤에 뺀다. 그 사이 다시 만들지 않는다(검토 rev-director 6).
  if (isWriterItemBeingDeleted(dir.projectId, 'shot', shot.shotId)) return null
  const parent = dir.nodes.find((n) => n.data.kind === 'scene' && n.data.writerSceneId === shot.sceneId)
  if (!parent) return null

  const { characterAssetIds, worldAssetIds } = writerShotAssetIds(shot, manifest, assets)
  const id = dir.addShotNode(parent.id, nextShotPosition(dir, parent.id), shot.shotId)
  if (!id) return null
  const derived = shotConfigs[shot.shotId]
  const patch: Partial<ShotNodeData> = {
    writerShotId: shot.shotId,
    // rich 생성 프롬프트 우선(구도·의상·인물 명시) → 없으면 actionDescription 폴백.
    derivedPrompt: writerDirectorPromptSource(shot),
    promptMigratedV2: true,
    characterAssetIds,
    worldAssetIds,
    camera: derived && isDefaultCamera(shot.camera) ? derived.camera_config : shot.camera,
    lighting: derived && isDefaultLighting(shot.lighting) ? derived.lighting_config : shot.lighting,
    // #4: Writer가 설계한 샷 길이를 노드로 전달 (영상 duration + Veo 트림의 근원)
    durationSeconds: shot.durationSeconds ?? 5,
  }
  if (shot.cameraPreset) patch.cameraPreset = shot.cameraPreset
  dir.updateNodeData<'shot'>(id, patch)
  return id
}

/**
 * 사람이 Director 에서 더한 Storyboard 샷(채팅 · 씬 팝업 [+ 샷])의 카드를 바로 만든다 — 같은 답 · 같은 단추의 다음 일이 그 카드를 가리킬 수 있게.
 * 되돌리기 기록은 남기지 않고(샷은 이미 저장 — 검토 rev-director 7), 놓인 자리는 그 카드 하나만 끌기와 같은 길로 저장한다
 * (안 하면 다시 열 때 처음 자리 규칙으로 옮겨졌다 — 통합 QA 2026-12-01 · 결정 14). 카드를 못 만들면 null.
 */
export function adoptAddedShotNode(shot: Shot, manifest: Pick<SceneManifest, 'scenes'>): string | null {
  const releaseHistory = suppressDirectorHistory()
  let nodeId: string | null = null
  try {
    nodeId = addWriterShotNode(shot, manifest)
  } finally {
    releaseHistory()
  }
  if (nodeId) useDirectorCanvasStore.getState().persistNodePosition(nodeId)
  return nodeId
}
