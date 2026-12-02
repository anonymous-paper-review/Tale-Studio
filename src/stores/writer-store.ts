import { create } from 'zustand'
import type { ToolResult } from '@/lib/chat-tools/protocol'
import { toast } from 'sonner'
import type {
  Scene,
  SceneManifest,
  Character,
  Location,
  Shot,
  DialogueLine,
  RoughStoryboardImage,
} from '@/types'
import { createClient } from '@/lib/supabase/client'
import { pollGenerationJob } from '@/lib/generation-jobs-client'
import { classifyDialoguePatch } from '@/lib/writer-chat-updates'
import { resolveChatShotRef, type ChatShotRef } from '@/lib/writer/chat-id-resolve'
import { boardShotLabels } from '@/lib/writer/board-summary'
import { shotStageDesign } from '@/lib/writer/board-card'
import { activeJobsSnapshot, activeShotIds } from '@/lib/generation-queue'
import { useProjectStore } from '@/stores/project-store'
import { invalidateShots, loadShotsResult } from '@/lib/shots-cache'
import { isDemoSession } from '@/lib/demo/context'
import { notifyIfQuotaExceeded } from '@/lib/generation-quota-toast'
import type { AddedShotEvent, AddedShotOrigin } from '@/lib/writer/added-shot-draws'
import { requestAddedShotFill } from '@/lib/writer/added-shot-fill-client'
import { addedShotSizeBetween } from '@/lib/writer/add-shot-defaults'
import { inheritedShotPeople } from '@/lib/writer/scene-people'
import { ADDED_FILL_VERSION } from '@/lib/writer/pipeline/stage/added_fill_mark'
// store 액션은 훅을 못 쓴다 — translate() + 현재 locale 직접 조회로 useT() 없이 번역(#i18n-s5-batch3).
import { translate } from '@/lib/i18n'
import { useLocaleStore } from '@/stores/locale-store'


const DEFAULT_CAMERA = {
  horizontal: 0,
  vertical: 0,
  pan: 0,
  tilt: 0,
  roll: 0,
  zoom: 0,
}

const DEFAULT_LIGHTING = {
  position: 'front' as const,
  brightness: 50,
  colorTemp: 5000,
}

const sceneSaveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const shotSaveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const writerSaveChains = new Map<string, Promise<void>>()
// 샷 저장을 미뤄 둔 일(500ms 묶음) — flushShotSave 가 기다리지 않고 바로 돌린다.
const shotSaveRuns = new Map<string, () => Promise<void>>()
// 이번 묶음에서 사람이 바꾼 카메라 · 조명(2026-10-20 샷 고치기) — 바꾼 것만 저장한다. 손대지 않은 샷의 빈 칸을
//   화면 기본값으로 채우면 Director 가 그 값을 사람이 정한 것으로 읽는다.
const shotConfigDirty = new Map<string, { camera: boolean; lighting: boolean }>()
/** 샷 이야기 칸(action_description · _native)을 써야 하는 샷(리드 2026-11-27 결정 ② · 11/2부터 대사 탭 고장) — 이야기가 실제로 바뀌었을 때만 표시한다.
 *  이야기를 안 바꾼 저장(대사 · 길이 · 샷 타입 …)이 화면 말 글을 영어 주 칸에 쓰면, 방아쇠(shots_clear_director_prompt — 영어 이야기 칸이 바뀌면)가
 *  Director 에서 고친 프롬프트를 지웠다. 표시는 그 이야기를 쓴 저장이 성공해야 지운다 — 실패하면 남아 샷 고치기 창 [다시 저장]이 이야기를 쓴다.
 *  값 = 바뀐 차례(저장하는 사이 또 바뀌면 그 저장의 성공으로 지우지 않는다). 열쇠 = 프로젝트 + 샷 id(샷 id 는 프로젝트마다 겹친다). 약속: tests/writer/shot-save-story.test.ts */
const shotStoryDirty = new Map<string, number>()
const shotStoryKey = (projectId: string, shotId: string) => `${projectId}\u0000${shotId}`
/** Writer 자료를 다시 읽어 그 프로젝트 샷이 저장된 값으로 바뀌었다 — 이야기 표시를 지운다(검토 rev-flow-2-4 낮음 1).
 *  남겨 두면 이야기 저장이 실패한 뒤 다시 읽었을 때, 다음 저장(대사 등)이 다시 읽은 이야기(화면 말)를 영어 주 칸에 써 Director 고친 프롬프트를 또 지웠다.
 *  화면의 이야기는 이제 저장된 값이라 쓸 것이 없다 — 샷 고치기 창의 [다시 저장]은 창 글과 화면 값을 견줘 이야기를 다시 표시한다. */
function clearShotStoryMarks(projectId: string) {
  const prefix = shotStoryKey(projectId, '')
  for (const key of [...shotStoryDirty.keys()]) if (key.startsWith(prefix)) shotStoryDirty.delete(key)
}

// 샷을 더한 순간을 듣는 곳(Storyboard 보드의 더한 샷 바로 그리기) — onShotAdded 로 붙는다.
const shotAddedListeners = new Set<(event: AddedShotEvent) => void>()

/** 샷을 더한 순간(화면에 넣은 때)을 듣는다 — 보드 [+ 샷 추가] · 채팅 모두 addShot 을 거친다. 돌려준 함수로 그만 듣는다. */
export function onShotAdded(listener: (event: AddedShotEvent) => void): () => void {
  shotAddedListeners.add(listener)
  return () => {
    shotAddedListeners.delete(listener)
  }
}

// 샷을 지운 것을 듣는 곳(더한 샷 그리기 장부가 그 샷을 내려놓는다, 2026-11-02 리뷰 R1).
const shotsRemovedListeners = new Set<(event: { projectId: string; shotIds: string[] }) => void>()

/** 샷을 지웠다(씬을 지우면 그 씬의 샷 모두) — 지우기가 저장된 뒤에만 알린다. 돌려준 함수로 그만 듣는다. */
export function onShotsRemoved(listener: (event: { projectId: string; shotIds: string[] }) => void): () => void {
  shotsRemovedListeners.add(listener)
  return () => {
    shotsRemovedListeners.delete(listener)
  }
}

// 이 화면에서 지운 샷 번호(프로젝트마다) — 새 샷에 다시 주지 않는다. 지운 샷의 러프 작업이 아직 돌면 완료가 번호로 써지므로,
//   같은 번호의 새 샷에 지운 샷의 그림이 앉고 다시 그려지지 않았다(2026-11-02 리뷰 R1).
const retiredShotIds = new Map<string, Set<string>>()

function retireShots(projectId: string, shotIds: string[]) {
  if (!shotIds.length) return
  const retired = retiredShotIds.get(projectId) ?? new Set<string>()
  for (const id of shotIds) retired.add(id)
  retiredShotIds.set(projectId, retired)
  for (const listener of shotsRemovedListeners) {
    try {
      listener({ projectId, shotIds: [...shotIds] })
    } catch (err) {
      console.error('[writer-store] shots-removed listener failed:', err instanceof Error ? err.message : err)
    }
  }
}

/** 미뤄 둔 샷 저장을 지금 하고 끝날 때까지 기다린다(샷 고치기의 [적용] 뒤 다시 그리기 전에). 미뤄 둔 것이 없으면 진행 중인 저장만 기다린다. */
export async function flushShotSave(id: string): Promise<void> {
  const timer = shotSaveTimers.get(id)
  const run = shotSaveRuns.get(id)
  if (timer && run) {
    clearTimeout(timer)
    await run()
    return
  }
  const pending = writerSaveChains.get(`shots:${useProjectStore.getState().projectId}:${id}`)
  if (pending) await pending.catch(() => undefined)
}

async function serializeWriterSave(resource: string, projectId: string, id: string, save: () => Promise<void>) {
  const key = `${resource}:${projectId}:${id}`
  const previous = writerSaveChains.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(save)
  writerSaveChains.set(key, next)
  try { await next } finally { if (writerSaveChains.get(key) === next) writerSaveChains.delete(key) }
}

// Includes in-flight callbacks: entries are removed only after their DB request settles.
export function hasPendingWriterEdit(resource: string, id: string): boolean {
  const table = resource === 'scenes' ? 'scenes' : 'shots'
  return (table === 'scenes' ? sceneSaveTimers : shotSaveTimers).has(id) ||
    writerSaveChains.has(`${table}:${useProjectStore.getState().projectId}:${id}`)
}

function nextShotId(sceneId: string, existingShotIds: string[]): string {
  const match = sceneId.match(/sc_(\d+)/)
  const sceneNum = match ? match[1] : '01'
  const prefix = `sh_${sceneNum}_`
  const max = existingShotIds
    .filter((id) => id.startsWith(prefix))
    .map((id) => parseInt(id.slice(prefix.length), 10))
    .filter((n) => !Number.isNaN(n))
    .reduce((a, b) => Math.max(a, b), 0)
  const next = String(max + 1).padStart(2, '0')
  return `${prefix}${next}`
}

function nextSceneId(existingSceneIds: string[]): string {
  const max = existingSceneIds
    .map((id) => parseInt(id.replace('sc_', ''), 10))
    .filter((n) => !Number.isNaN(n))
    .reduce((a, b) => Math.max(a, b), 0)
  const next = String(max + 1).padStart(2, '0')
  return `sc_${next}`
}

// writer 채팅(/api/writer/chat)이 내는 검증된 액션 — applyChatUpdates 가 기존 CRUD 로 실행한다.
export type WriterChatUpdate =
  | ({ type: 'addScene'; tempId?: string; beforeSceneId?: string; afterSceneId?: string | null } & Partial<Scene>)
  | ({ type: 'addShot'; sceneId: string; tempId?: string; beforeShotId?: string; afterShotId?: string | null } & Partial<Shot>)
  | { type: 'updateScene'; id: string; patch: Partial<Scene> }
  | { type: 'updateShot'; id: string; patch: Partial<Shot> }
  // #p4-understand B2: 대상 모호 시 임의 적용 대신 되묻기 — 채팅이 후보 버튼으로 렌더(CRUD 아님).
  | { type: 'clarify'; question: string; candidates: string[] }
  | { type: 'deleteShot'; id: string }
  | { type: 'deleteScene'; id: string }

export interface WriterDialogueShrinkProposal {
  shotId: string
  currentDialogueLines: DialogueLine[]
  dialogueLines: DialogueLine[]
}

export interface WriterApplyChatUpdatesResult {
  pendingDialogueShrinks: WriterDialogueShrinkProposal[]
  // #p4-understand B: 침묵 no-op 제거 — 채팅이 적용/건너뜀을 사용자에게 표면화한다.
  applied: number
  /** 적용된 고침 — 받은 목록에서의 차례(index)와 종류. 채팅이 "적용: 샷 2개 지움"처럼 센다(리뷰 4차 후속 L2). */
  appliedChanges: Array<{ index: number; type: string }>
  /** 못 한 고침 — index 는 받은 목록에서의 차례(전체를 막은 'all' 만 없다). 채팅은 이 차례로 고침과 짝짓는다(리뷰 4차 후속 L1). */
  skipped: Array<{ type: string; id?: string; index?: number; reason: string }>
}

// applyChatUpdates 보조 — update 에서 Scene/Shot 칸만 추린다(route 가 1차 검증, 여기선 타입 좁힘 + 잉여 키 제거).
function pickSceneFields(u: WriterChatUpdate): Partial<Scene> {
  const o = u as Record<string, unknown>
  const out: Partial<Scene> = {}
  if (typeof o.location === 'string') out.location = o.location
  if (typeof o.timeOfDay === 'string') out.timeOfDay = o.timeOfDay
  if (typeof o.mood === 'string') out.mood = o.mood
  if (typeof o.narrativeSummary === 'string') out.narrativeSummary = o.narrativeSummary
  if (typeof o.originalTextQuote === 'string') out.originalTextQuote = o.originalTextQuote
  if (Array.isArray(o.charactersPresent)) out.charactersPresent = o.charactersPresent as string[]
  if (typeof o.estimatedDurationSeconds === 'number')
    out.estimatedDurationSeconds = o.estimatedDurationSeconds
  return out
}
function pickShotFields(u: WriterChatUpdate): Partial<Shot> {
  const o = u as Record<string, unknown>
  const out: Partial<Shot> = {}
  if (typeof o.shotType === 'string') out.shotType = o.shotType as Shot['shotType']
  if (typeof o.actionDescription === 'string') out.actionDescription = o.actionDescription
  if (Array.isArray(o.characters)) out.characters = o.characters as string[]
  if (typeof o.durationSeconds === 'number') out.durationSeconds = o.durationSeconds
  if (Array.isArray(o.dialogueLines)) out.dialogueLines = o.dialogueLines as DialogueLine[]
  return out
}

// 기존 추가 폼과 같은 after 위치로 바꾼다. 지칭한 대상이 없으면 append로 대체하지 않는다.
function insertionAfter(
  orderedIds: string[],
  before: string | undefined,
  after: string | null | undefined,
): string | null | undefined {
  const anchor = before ?? after
  if (anchor != null && !orderedIds.includes(anchor)) {
    throw new Error(translate(useLocaleStore.getState().locale, "Insertion target '{id}' not found", { id: anchor }))
  }
  if (before !== undefined) {
    return orderedIds[orderedIds.indexOf(before) - 1] ?? null
  }
  return after
}

// 저장 실패 표면화(2026-08-25 store 감사) — error 필드를 읽는 UI 가 없어
// 토스트가 유일한 사용자 접점이다. 낙관 롤백과 함께 호출한다.
function notifySaveError(message: string, detail?: string) {
  toast.error(translate(useLocaleStore.getState().locale, message), {
    description: detail,
  })
}

/** 가장 나중에 시작한 Writer 자료 읽기의 상태(P1 검토 2026-11-27) — 다 읽으면 남기지 않는다. */
export type WriterLoadAttempt = { projectId: string; status: 'loading' | 'failed' }

interface WriterState {
  sceneManifest: SceneManifest | null
  shots: Shot[]
  error: string | null
  /** 지금 들고 있는 씬 · 샷이 어느 프로젝트를 다 읽은 것인지 — loadProject 가 씬 · 샷을 다 읽어 넣었을 때만 정하고, 비우면 null(P1 검토 2026-11-27).
   *  Director 샷 상세의 대사 칸은 이것이 캔버스 프로젝트일 때만 "대사 없음"이라고 말한다(lib/director/shot-detail writerLoadFor). */
  loadedProjectId: string | null
  /** 가장 나중에 시작한 loadProject 가 아직 읽는 중이거나 못 읽은 프로젝트 — 다 읽으면 null. 못 읽음 = 오류 · 씬 0개 · 샷 목록 오류. */
  loadAttempt: WriterLoadAttempt | null

  loadProject: () => Promise<void>
  /** Director 배선 2 (2026-09-06): 러프·previz 두 칸만 DB 로 다시 채운다 — 잡이 큐에서 빠진 순간 큐 훅이 부른다.
   *  다른 칸(타이핑 중인 설명 등)과 바뀌지 않은 샷의 객체는 그대로 둔다. */
  refreshShotMedia: (projectId: string) => Promise<void>
  /** 목각 previz 영상 생성(#previz-video) — 러프 START+END refs. 완료 시 shots 리로드.
   *  ⚠️ 2026-07-27 UI 에서 진입점 제거(유저 부담 완화 — 영상 생성은 SHOT VIDEO 하나로 통일).
   *  현재 호출자 없음. 백엔드(API/webhook/DB 컬럼)와 함께 남겨둔 휴면 경로 — 되살릴 때 UI 만 붙이면 된다. */
  generatePrevizVideo: (shotId: string) => Promise<void>
  updateScene: (id: string, changes: Partial<Scene>) => void
  updateShot: (id: string, changes: Partial<Shot>) => void
  // opts.afterShotId: undefined=씬 끝에 append(기존 동작), null=씬 맨 앞, shotId=그 샷 뒤에 삽입.
  // opts.origin: 누가 더했나(보드 [+ 샷 추가] = 'board' 기본 · 채팅 = 'chat') — 더한 순간 알림(onShotAdded)에 싣는다.
  addShot: (
    sceneId: string,
    opts?: {
      afterShotId?: string | null
      fields?: Partial<Shot>
      origin?: AddedShotOrigin
      /** [+ 샷 추가] 창에서 사람이 앵글을 일부러 골랐다(눈높이 포함) — 한 샷 설계가 높이를 바꾸지 않게 표시를 남긴다(검토 rev-w-addshot 낮음 4). */
      angleChosen?: boolean
    },
  ) => Promise<string | null>
  deleteShot: (shotId: string) => Promise<void>
  /** 다른 화면(Director)이 샷 표에서 지운 샷 · 씬을 이 목록에서도 뺀다(지우기가 저장된 뒤에만 부른다) — 보드 번호가 바로 당겨지고,
   *  지운 샷 id 는 새 샷에 다시 주지 않는다(오너 2026-12-01 "밀거나 땡기기"). 지금 프로젝트가 아니면 아무것도 안 한다. */
  forgetRemoved: (projectId: string, removed: { shotIds: readonly string[]; sceneIds: readonly string[] }) => void
  recomputeSceneDuration: (sceneId: string) => void
  // opts.afterSceneId: undefined=맨 끝 append(기존 동작), null=맨 앞, sceneId=그 씬 뒤에 삽입.
  addScene: (
    opts?: { afterSceneId?: string | null; fields?: Partial<Scene> },
  ) => Promise<string | null>
  deleteScene: (sceneId: string) => Promise<void>
  saveDialogueTranslation: (projectId: string, shot: Shot, lines: DialogueLine[]) => Promise<void>
  /** executeEdit 의 index = 받은 목록에서 그 고침의 차례 — 채팅이 저장 결과가 이미 있는 차례를 다시 적지 않게(리뷰 4차 후속). */
  applyChatUpdates: (updates: WriterChatUpdate[], options?: { executeEdit: (resource: 'scenes' | 'shots', id: string, patch: Record<string, unknown>, index?: number) => Promise<ToolResult> }) => Promise<WriterApplyChatUpdatesResult>
  clearError: () => void
  reset: () => void
}

/** loadProject 차례 — 겹쳐 읽으면 가장 나중에 시작한 읽기만 읽는 중 · 못 읽음 표시를 정한다. */
let loadSeq = 0

export const useWriterStore = create<WriterState>((set, get) => ({
  sceneManifest: null,
  shots: [],
  error: null,
  loadedProjectId: null,
  loadAttempt: null,

  updateScene: (id, changes) => {
    if (isDemoSession()) return
    set((state) => {
      if (!state.sceneManifest) return state
      return {
        sceneManifest: {
          ...state.sceneManifest,
          scenes: state.sceneManifest.scenes.map((s) =>
            s.sceneId === id ? { ...s, ...changes } : s,
          ),
        },
      }
    })

    const existing = sceneSaveTimers.get(id)
    if (existing) clearTimeout(existing)
    const projectId = useProjectStore.getState().projectId
    const scene = get().sceneManifest?.scenes.find(s => s.sceneId === id)
    if (!projectId || !scene) return
    const timer = setTimeout(async () => {
      try { await serializeWriterSave('scenes', projectId, id, async () => {
        const supabase = createClient()
        await supabase
          .from('scenes')
          .update({
            // 편집은 유저 언어 → primary·_native 둘 다 native 기록(생성측은 러프 라우트가 EN skip-or-derive). (S3b)
            narrative_summary: scene.narrativeSummary,
            narrative_summary_native: scene.narrativeSummary,
            original_text_quote: scene.originalTextQuote,
            location: scene.location,
            time_of_day: scene.timeOfDay,
            mood: scene.mood,
            mood_native: scene.mood,
            characters_present: scene.charactersPresent,
            estimated_duration_seconds: scene.estimatedDurationSeconds,
          })
          .eq('project_id', projectId)
          .eq('scene_id', id)
      }) } finally { if (sceneSaveTimers.get(id) === timer) sceneSaveTimers.delete(id) }
    }, 500)
    sceneSaveTimers.set(id, timer)
  },

  updateShot: (id, changes) => {
    if (isDemoSession()) return
    // 이야기가 실제로 바뀌었나 — 바꾸기 전 값과 견준다(같은 글을 함께 보내는 저장은 이야기 칸을 쓰지 않는다).
    const storyProjectId = useProjectStore.getState().projectId
    const before = get().shots.find((s) => s.shotId === id)
    if (storyProjectId && before && 'actionDescription' in changes && changes.actionDescription !== before.actionDescription) {
      const key = shotStoryKey(storyProjectId, id)
      shotStoryDirty.set(key, (shotStoryDirty.get(key) ?? 0) + 1)
    }
    set((state) => ({
      shots: state.shots.map((s) =>
        s.shotId === id ? { ...s, ...changes } : s,
      ),
    }))

    // duration 변경 시 해당 scene 길이를 재계산 (CRUD 동기화)
    if ('durationSeconds' in changes) {
      const shot = get().shots.find((s) => s.shotId === id)
      if (shot) get().recomputeSceneDuration(shot.sceneId)
    }

    const existing = shotSaveTimers.get(id)
    if (existing) clearTimeout(existing)
    const projectId = useProjectStore.getState().projectId
    const shot = get().shots.find(s => s.shotId === id)
    if (!projectId || !shot) return
    const dirty = shotConfigDirty.get(id) ?? { camera: false, lighting: false }
    shotConfigDirty.set(id, { camera: dirty.camera || 'camera' in changes, lighting: dirty.lighting || 'lighting' in changes })
    const run = async () => {
      if (shotSaveRuns.get(id) === run) shotSaveRuns.delete(id)
      if (shotSaveTimers.get(id) === timer) shotSaveTimers.delete(id)
      const configs = shotConfigDirty.get(id)
      shotConfigDirty.delete(id)
      await serializeWriterSave('shots', projectId, id, async () => {
        // 같은 프로젝트에서는 완료된 대사 저장을 포함한 최신 보드를 읽는다.
        const savedShot = useProjectStore.getState().projectId === projectId
          ? get().shots.find(current => current.shotId === id) ?? shot : shot
        const storyKey = shotStoryKey(projectId, id)
        const storyMark = shotStoryDirty.get(storyKey)
        const supabase = createClient()
        const { error } = await supabase
          .from('shots')
          .update({
            shot_type: savedShot.shotType,
            // 이야기 칸은 이야기가 실제로 바뀌었을 때만(리드 결정 ② — shotStoryDirty). 쓸 때는 지금처럼:
            //   편집은 유저 언어 → primary·_native 둘 다 native. 러프 라우트가 EN skip-or-derive. (S3b)
            ...(storyMark !== undefined
              ? { action_description: savedShot.actionDescription, action_description_native: savedShot.actionDescription }
              : {}),
            characters: savedShot.characters,
            duration_seconds: savedShot.durationSeconds,
            dialogue_lines: savedShot.dialogueLines,
            generation_method: savedShot.generationMethod,
            // 샷 고치기(2026-10-20)에서 사람이 바꾼 카메라 · 조명만 — 불러온 값 위에 고친 값을 얹은 그대로 쓴다(addShot 과 같은 모양).
            ...(configs?.camera ? { camera_config: savedShot.camera } : {}),
            ...(configs?.lighting ? { lighting_config: savedShot.lighting } : {}),
          })
          .eq('project_id', projectId)
          .eq('shot_id', id)
        // 저장 실패는 기다리던 쪽(flushShotSave — 샷 고치기의 [적용])에 알린다. 그래야 옛 내용으로 다시 그리지 않는다.
        //   이야기 표시는 남는다 — [다시 저장]이 이야기를 쓴다.
        if (error) throw new Error(error.message)
        if (storyMark !== undefined && shotStoryDirty.get(storyKey) === storyMark) shotStoryDirty.delete(storyKey)
        void invalidateShots(projectId) // 사물함 표시 — 다른 화면의 다음 읽기가 새로 받게
      })
    }
    const timer = setTimeout(() => {
      void run().catch((err) => console.error('[writer-store] shot save failed:', err instanceof Error ? err.message : err))
    }, 500)
    shotSaveTimers.set(id, timer)
    shotSaveRuns.set(id, run)
  },

  addShot: async (sceneId, opts) => {
    if (isDemoSession()) return null
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return null
    const prevShots = get().shots
    // 새 번호는 지금 있는 샷 · 이 화면에서 지운 샷 · 러프를 그리는 중인 번호를 모두 피한다(리뷰 R1).
    const shotId = nextShotId(sceneId, [
      ...prevShots.map((s) => s.shotId),
      ...(retiredShotIds.get(projectId) ?? []),
      ...activeShotIds(activeJobsSnapshot(projectId), ['shot_rough_storyboard']),
    ])

    // 삽입 sort_order — 이웃의 실제 sort_order 기준(배열 index 아님: 기존 데이터에 gap 이 있어도 안전).
    //   append=맨 뒤(시프트 불요), 그 외(맨 앞/특정 샷 뒤)=신규 order 이상을 전부 +1 밀어 자리 확보.
    const after = opts?.afterShotId
    const orders = prevShots.map((s) => s.sortOrder ?? 0)
    const maxOrder = orders.length ? Math.max(...orders) : -1
    let newOrder: number
    let shift = false
    if (after === undefined) {
      newOrder = maxOrder + 1
    } else if (after === null) {
      const first = prevShots.find((s) => s.sceneId === sceneId)
      if (first) {
        newOrder = first.sortOrder ?? 0
        shift = true
      } else {
        newOrder = maxOrder + 1
      }
    } else {
      const x = prevShots.find((s) => s.shotId === after)
      newOrder = (x?.sortOrder ?? maxOrder) + 1
      shift = true
    }

    // 새 샷 기본 등장인물 = 씬 등장인물 상속. 빈 배열이면 rough-storyboard db_fallback 이
    //   "인물 없는 빈 풍경(empty landscape)"으로 그려 사용자가 의도한 인물 샷이 안 나온다(2026-06-24).
    //   상속은 사람만(w1202 A) — 씬 등장 목록에 섞인 소품 id 를 받으면 채우기가 자리를 못 잡고 실사 일괄 전체가 409 로 멈췄다.
    //   인물 표가 비어 가를 수 없으면 지금처럼 등장 목록 그대로(lib/writer/scene-people).
    const manifest = get().sceneManifest
    const scene = manifest?.scenes.find((s) => s.sceneId === sceneId)
    const f = opts?.fields
    // 크기를 주지 않았으면(단추 · Director 채팅) 같은 씬 바로 앞 · 뒤 샷과 다른 크기로(w1202 B4, 파이프라인 크기 문법) — 사람이 준 크기는 그대로.
    const sceneOrder = prevShots.filter((s) => s.sceneId === sceneId).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    const prevInScene = sceneOrder.filter((s) => (s.sortOrder ?? 0) < newOrder).at(-1)
    const nextInScene = sceneOrder.find((s) => (s.sortOrder ?? 0) >= newOrder)
    const newShot: Shot = {
      shotId,
      sceneId,
      shotType: f?.shotType ?? addedShotSizeBetween(prevInScene?.shotType, nextInScene?.shotType),
      actionDescription: f?.actionDescription ?? '',
      characters: f?.characters ?? inheritedShotPeople(manifest, sceneId) ?? scene?.charactersPresent ?? [],
      durationSeconds: f?.durationSeconds ?? 5,
      generationMethod: f?.generationMethod ?? 'T2V',
      dialogueLines: f?.dialogueLines ?? [],
      camera: f?.camera ?? { ...DEFAULT_CAMERA },
      lighting: f?.lighting ?? { ...DEFAULT_LIGHTING },
      sortOrder: newOrder,
    }

    // optimistic: tail 시프트 + 신규 삽입, sort_order 기준 재정렬
    const shifted = shift
      ? prevShots.map((s) =>
          (s.sortOrder ?? 0) >= newOrder ? { ...s, sortOrder: (s.sortOrder ?? 0) + 1 } : s,
        )
      : prevShots
    const nextShots = [...shifted, newShot].sort(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0),
    )
    set({ shots: nextShots })
    // 더한 순간을 알린다(보드 [+ 샷 추가] · 채팅) — Storyboard 보드가 그 샷을 바로 맡아 러프를 그린다(2026-11-02 오너 "더할 때마다 자동").
    //   화면에 넣는 그 순간 알려야 카드가 처음부터 그리는 중이다. saved 는 저장(자리 밀기까지)이 끝나면 성공 여부로 풀린다.
    let markSaved: (ok: boolean) => void = () => {}
    const saved = new Promise<boolean>((resolve) => { markSaved = resolve })
    for (const listener of shotAddedListeners) {
      try {
        listener({ projectId, shotId, origin: opts?.origin ?? 'board', saved })
      } catch (err) {
        console.error('[writer-store] shot-added listener failed:', err instanceof Error ? err.message : err)
      }
    }

    try {
      const supabase = createClient()
      // 자리 확보를 먼저 한다(검토 rev-director 9): 신규 order 이상이던 기존 샷을 +1 로 다 밀어 저장한 뒤에만 새 샷을 넣는다.
      //   예전에는 넣은 뒤 밀기 결과를 보지 않아, 밀기가 하나라도 실패하면 새 샷과 원래 샷의 sort_order 가 같아진 채 성공으로 알렸다
      //   (다시 열면 동점이라 새 샷이 원래 샷 뒤로 갈 수 있다). 밀기나 넣기가 실패하면 민 것을 되돌리고 되돌렸다고 알린다 —
      //   되돌리기마저 실패해도 빈 번호만 남아 순서는 그대로다(sort_order 는 빈 번호에 안전하다).
      const moved = shift ? prevShots.filter((s) => (s.sortOrder ?? 0) >= newOrder) : []
      const saveOrder = (s: Shot, order: number) =>
        supabase.from('shots').update({ sort_order: order }).eq('project_id', projectId).eq('shot_id', s.shotId)
      const moveResults = await Promise.all(moved.map((s) => saveOrder(s, (s.sortOrder ?? 0) + 1)))
      const undoMoves = () =>
        Promise.all(moved.filter((_, i) => !moveResults[i]?.error).map((s) => saveOrder(s, s.sortOrder ?? 0))).catch(() => undefined)
      const moveError = moveResults.find((result) => result?.error)?.error
      if (moveError) {
        await undoMoves()
        set({ shots: prevShots, error: moveError.message })
        notifySaveError("Couldn't add the shot. The change was rolled back.", moveError.message)
        return null
      }
      // 편집(추가 폼)은 유저 언어 → primary·_native 둘 다 native 로 기록(러프 라우트가 EN skip-or-derive). (S3b)
      const { error } = await supabase.from('shots').insert({
        project_id: projectId,
        scene_id: sceneId,
        shot_id: shotId,
        source: 'manual', // #F-003 R3 — 사람의 글: 파이프라인 재런의 DELETE 에서 살아남는다
        shot_type: newShot.shotType,
        action_description: newShot.actionDescription,
        action_description_native: newShot.actionDescription,
        characters: newShot.characters,
        duration_seconds: newShot.durationSeconds,
        generation_method: newShot.generationMethod,
        dialogue_lines: newShot.dialogueLines,
        camera_config: newShot.camera,
        lighting_config: newShot.lighting,
        sort_order: newOrder,
        // G4 스키마 계약: NOT NULL — 수동 샷도 전 등장인물→'current' 스냅샷을 기록한다.
        character_appearance_keys: Object.fromEntries(
          (newShot.characters ?? []).map((c) => [c, 'current']),
        ),
        // 창에서 일부러 고른 앵글(눈높이 포함)은 표시로 남긴다 — 처음 값 눈높이와 구분해 한 샷 설계가 덮지 않게(검토 rev-w-addshot 낮음 4).
        //   채우기 표시(added_fill)와 같은 칸이라 채우기가 곧 자리 · 빛으로 채우며 이 표시를 잇는다.
        ...(opts?.angleChosen
          ? { static_spec: { shot_id: shotId, added_fill: { version: ADDED_FILL_VERSION, from: null, side: null, beat: null, lighting_from: null, height_chosen: true } } }
          : {}),
      })

      if (error) {
        await undoMoves()
        set({ shots: prevShots, error: error.message })
        notifySaveError("Couldn't add the shot. The change was rolled back.", error.message)
        return null
      }
      markSaved(true)
      void invalidateShots(projectId)
      get().recomputeSceneDuration(sceneId)
      // 빈 칸 채우기(오너 2026-11-27 N2): 저장이 끝나면 서버가 같은 씬 앞뒤 샷 · 씬 무대로 인물 자리 · 자세 · 모습 · 빛을 채운다.
      //   기다리지 않는다 — 더한 샷 러프는 바로 그리고, 러프 길이 그리기 직전에 같은 계산을 다시 한다. 돌아온 칩(앵글 · 색온도)만 카드에 싣는다.
      void requestAddedShotFill(projectId, shotId).then((stageDesign) => {
        if (stageDesign === undefined || useProjectStore.getState().projectId !== projectId) return
        set((state) => ({ shots: state.shots.map((s) => (s.shotId === shotId ? { ...s, stageDesign } : s)) }))
      })
      return shotId
    } finally {
      // 저장하지 못했다(되돌림 · 예외) — 먼저 풀린 성공은 그대로다.
      markSaved(false)
    }
  },

  deleteShot: async (shotId) => {
    if (isDemoSession()) return
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return
    const prev = get().shots
    const target = prev.find((s) => s.shotId === shotId)
    if (!target) return

    set((state) => ({
      shots: state.shots.filter((s) => s.shotId !== shotId),
    }))

    const supabase = createClient()
    const { error } = await supabase
      .from('shots')
      .delete()
      .eq('project_id', projectId)
      .eq('shot_id', shotId)

    if (error) {
      set({ shots: prev, error: error.message })
      notifySaveError("Couldn't delete the shot. It was restored.", error.message)
      return
    }
    retireShots(projectId, [shotId])
    void invalidateShots(projectId)
    get().recomputeSceneDuration(target.sceneId)
  },

  forgetRemoved: (projectId, removed) => {
    if (useProjectStore.getState().projectId !== projectId) return
    const shotIds = new Set(removed.shotIds)
    const sceneIds = new Set(removed.sceneIds)
    const gone = get().shots.filter((s) => shotIds.has(s.shotId) || sceneIds.has(s.sceneId))
    const sceneGone = (get().sceneManifest?.scenes ?? []).some((s) => sceneIds.has(s.sceneId))
    if (gone.length === 0 && !sceneGone) return
    set((state) => ({
      shots: state.shots.filter((s) => !shotIds.has(s.shotId) && !sceneIds.has(s.sceneId)),
      sceneManifest: state.sceneManifest && sceneGone
        ? { ...state.sceneManifest, scenes: state.sceneManifest.scenes.filter((s) => !sceneIds.has(s.sceneId)) }
        : state.sceneManifest,
    }))
    retireShots(projectId, gone.map((s) => s.shotId))
    // 남은 씬의 길이는 Writer 지우기(deleteShot)와 같이 다시 센다. 지운 씬은 셀 것이 없다.
    for (const sceneId of new Set(gone.map((s) => s.sceneId))) {
      if (!sceneIds.has(sceneId)) get().recomputeSceneDuration(sceneId)
    }
  },

  // shot 변경 후 해당 scene 길이를 shot duration 합으로 재계산 (persistShotsToDb 와 동일 규칙 — CRUD 동기화).
  //   updateScene 경유라 state 즉시 갱신 + 500ms 디바운스로 scenes.estimated_duration_seconds 저장.
  recomputeSceneDuration: (sceneId) => {
    const sum = get()
      .shots.filter((s) => s.sceneId === sceneId)
      .reduce((acc, s) => acc + (s.durationSeconds ?? 5), 0)
    get().updateScene(sceneId, { estimatedDurationSeconds: sum })
  },

  addScene: async (opts) => {
    if (isDemoSession()) return null
    const projectId = useProjectStore.getState().projectId
    const manifest = get().sceneManifest
    if (!projectId || !manifest) return null

    const prevScenes = manifest.scenes
    const sceneId = nextSceneId(prevScenes.map((s) => s.sceneId))

    // 삽입 sort_order — 이웃의 실제 sort_order 기준(샷과 동일 규칙). append=맨 뒤, 그 외=신규 order 이상 +1.
    const after = opts?.afterSceneId
    const orders = prevScenes.map((s) => s.sortOrder ?? 0)
    const maxOrder = orders.length ? Math.max(...orders) : -1
    let newOrder: number
    let shift = false
    if (after === undefined) {
      newOrder = maxOrder + 1
    } else if (after === null) {
      newOrder = orders.length ? Math.min(...orders) : 0
      shift = orders.length > 0
    } else {
      const x = prevScenes.find((s) => s.sceneId === after)
      newOrder = (x?.sortOrder ?? maxOrder) + 1
      shift = true
    }

    const f = opts?.fields
    const newScene: Scene = {
      sceneId,
      narrativeSummary: f?.narrativeSummary ?? '',
      originalTextQuote: f?.originalTextQuote ?? '',
      location: f?.location ?? manifest.locations[0]?.locationId ?? '',
      timeOfDay: f?.timeOfDay ?? 'day',
      mood: f?.mood ?? '',
      charactersPresent: f?.charactersPresent ?? [],
      estimatedDurationSeconds: f?.estimatedDurationSeconds ?? 30,
      sortOrder: newOrder,
    }

    const shifted = shift
      ? prevScenes.map((s) =>
          (s.sortOrder ?? 0) >= newOrder ? { ...s, sortOrder: (s.sortOrder ?? 0) + 1 } : s,
        )
      : prevScenes
    const nextScenes = [...shifted, newScene].sort(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0),
    )
    set((state) => ({
      sceneManifest: state.sceneManifest
        ? { ...state.sceneManifest, scenes: nextScenes }
        : state.sceneManifest,
    }))

    const supabase = createClient()
    // 편집(추가 폼)은 유저 언어 → primary·_native 둘 다 native 로 기록. (S3b)
    const { error } = await supabase.from('scenes').insert({
      project_id: projectId,
      scene_id: sceneId,
      source: 'manual', // #F-003 R3 — 사람의 글: 파이프라인 재런의 DELETE 에서 살아남는다
      narrative_summary: newScene.narrativeSummary,
      narrative_summary_native: newScene.narrativeSummary,
      original_text_quote: newScene.originalTextQuote,
      location: newScene.location,
      time_of_day: newScene.timeOfDay,
      mood: newScene.mood,
      mood_native: newScene.mood,
      characters_present: newScene.charactersPresent,
      estimated_duration_seconds: newScene.estimatedDurationSeconds,
      sort_order: newOrder,
      // G4 스키마 계약: NOT NULL — 수동 씌도 기본 서사 시점 'present' 로 기록한다.
      narrative_time: 'present',
    })

    if (error) {
      set((state) => ({
        sceneManifest: state.sceneManifest
          ? { ...state.sceneManifest, scenes: prevScenes }
          : state.sceneManifest,
        error: error.message,
      }))
      notifySaveError("Couldn't add the scene. The change was rolled back.", error.message)
      return null
    }
    if (shift) {
      await Promise.all(
        prevScenes
          .filter((s) => (s.sortOrder ?? 0) >= newOrder)
          .map((s) =>
            supabase
              .from('scenes')
              .update({ sort_order: (s.sortOrder ?? 0) + 1 })
              .eq('project_id', projectId)
              .eq('scene_id', s.sceneId),
          ),
      )
    }
    return sceneId
  },

  deleteScene: async (sceneId) => {
    if (isDemoSession()) return
    const projectId = useProjectStore.getState().projectId
    const prevManifest = get().sceneManifest
    const prevShots = get().shots
    if (!projectId || !prevManifest) return

    set((state) => ({
      sceneManifest: state.sceneManifest
        ? {
            ...state.sceneManifest,
            scenes: state.sceneManifest.scenes.filter(
              (s) => s.sceneId !== sceneId,
            ),
          }
        : state.sceneManifest,
      shots: state.shots.filter((s) => s.sceneId !== sceneId),
    }))

    const supabase = createClient()
    const [{ error: shotErr }, { error: sceneErr }] = await Promise.all([
      supabase
        .from('shots')
        .delete()
        .eq('project_id', projectId)
        .eq('scene_id', sceneId),
      supabase
        .from('scenes')
        .delete()
        .eq('project_id', projectId)
        .eq('scene_id', sceneId),
    ])

    if (shotErr || sceneErr) {
      set({
        sceneManifest: prevManifest,
        shots: prevShots,
        error: (shotErr ?? sceneErr)?.message ?? 'Delete failed',
      })
      notifySaveError("Couldn't delete the scene. It was restored.", (shotErr ?? sceneErr)?.message)
      return
    }
    retireShots(projectId, prevShots.filter((s) => s.sceneId === sceneId).map((s) => s.shotId))
    void invalidateShots(projectId)
  },

  // 채팅(/api/writer/chat)이 낸 검증된 updates 를 기존 CRUD 로 실행한다.
  //   LLM 은 add(scene→shot) → update → delete 순으로 배치하고, 같은 배치의 새 노드는 tempId 로 참조한다.
  //   각 update 는 best-effort — 하나 실패해도 나머지는 진행(에러는 store.error 로 표면화).
  saveDialogueTranslation: async (projectId, original, lines) => {
    if (isDemoSession()) throw new Error(translate(useLocaleStore.getState().locale, 'Editing is unavailable in a shared preview'))
    const current = get().shots.find(shot => shot.shotId === original.shotId)
    if (projectId !== useProjectStore.getState().projectId || !current) throw new Error(translate(useLocaleStore.getState().locale, 'The project or shot changed'))
    if (JSON.stringify(current.dialogueLines) !== JSON.stringify(original.dialogueLines)) throw new Error(translate(useLocaleStore.getState().locale, 'The dialogue changed while translation was running'))
    // 기존 화면 편집의 예약 저장도 같은 대사를 읽게 하되, 실제 성공 판정은 저장 응답까지 기다린다.
    set(state => ({ shots: state.shots.map(shot => shot.shotId === current.shotId ? { ...shot, dialogueLines: lines } : shot) }))
    try {
      await serializeWriterSave('shots', projectId, current.shotId, async () => {
        const { data, error } = await createClient().from('shots').update({ dialogue_lines: lines })
          .eq('project_id', projectId).eq('shot_id', current.shotId).select('shot_id').maybeSingle()
        if (error) throw new Error(error.message)
        if (!data) throw new Error(translate(useLocaleStore.getState().locale, 'The project or shot changed'))
      })
    } catch (error) {
      if (projectId === useProjectStore.getState().projectId) {
        set(state => ({ shots: state.shots.map(shot => shot.shotId === current.shotId && JSON.stringify(shot.dialogueLines) === JSON.stringify(lines)
          ? { ...shot, dialogueLines: original.dialogueLines } : shot) }))
      }
      throw error
    }
    if (projectId !== useProjectStore.getState().projectId) return
    if (JSON.stringify(get().shots.find(shot => shot.shotId === current.shotId)?.dialogueLines) !== JSON.stringify(lines)) throw new Error(translate(useLocaleStore.getState().locale, 'The dialogue changed while translation was saving'))
    await invalidateShots(projectId)
  },

  applyChatUpdates: async (updates, options) => {
    if (updates.some((u) => u.type === 'clarify')) {
      return { applied: 0, appliedChanges: [], skipped: [], pendingDialogueShrinks: [] }
    }
    const tempMap = new Map<string, string>() // tempId → 실제 id
    const pendingDialogueShrinks: WriterDialogueShrinkProposal[] = []
    // #p4-understand: 침묵 no-op 제거 — 적용/건너뜀을 집계해 호출자(채팅)가 표면화한다.
    let applied = 0
    const appliedChanges: Array<{ index: number; type: string }> = []
    const skipped: Array<{ type: string; id?: string; index?: number; reason: string }> = []

    // 활성 런 가드(#F-003 R2 2026-08-12) — 런이 도는 동안(씬 게이트 대기 포함) 채팅 CRUD 를
    //   막는다. 실측(dc531572): 런 중 채팅이 씬 4개·샷 16개를 병행 생성했다. persistShots 는
    //   프로젝트 전체 shots 를 DELETE 후 재삽입하므로, 순서가 반대였다면(채팅 먼저 → persist)
    //   유저 작업물이 소리 없이 사라졌다. UI 게이트(#run-chat-gate)는 1선 방어일 뿐 — 씬 게이트
    //   대기 창은 UI 가 열어두므로(피드백 채널) 최종 방어는 여기다. 상태는 writer_runs 가 진실
    //   (architecture §0 — 새 플래그 없이 기존 status 라우트를 pull). 상태 확인 실패 시엔 막지
    //   않는다 — 네트워크 블립으로 편집이 잠기는 것이 더 나쁘고, 이 가드는 심층 방어다.
    const mutating = updates.some((u) => u.type !== 'clarify')
    const guardProjectId = useProjectStore.getState().projectId
    if (mutating && guardProjectId) {
      try {
        const r = await fetch(`/api/writer/status/${guardProjectId}`)
        if (r.ok) {
          const st = (await r.json()) as {
            started?: boolean
            pipeline_completed?: boolean
            pipeline_failed?: boolean
          }
          if (st.started && !st.pipeline_completed && !st.pipeline_failed) {
            return {
              applied: 0,
              appliedChanges: [],
              skipped: [
                {
                  type: 'all',
                  reason: translate(
                    useLocaleStore.getState().locale,
                    'Draft generation is in progress. You can edit once scene confirmation and generation finish',
                  ),
                },
              ],
              pendingDialogueShrinks: [],
            }
          }
        }
      } catch {
        /* 상태 확인 불가 — 가드 없이 진행(심층 방어) */
      }
    }
    // 샷 id 관용 해석(A2): tempMap → 실재 → 레거시/위치형 폴백. 실패는 null.
    //   "씬2 샷5"가 보드 번호와 씬 안 자리로 다른 두 샷이면 고르지 않고 어느 샷인지 묻는다(2026-11-02 리뷰 M3).
    //   번호는 보드 순서(씬 목록 → 그 씬의 샷)로 센다 — 끼워 넣은 씬의 샷이 목록 맨 뒤에 있어도(리뷰 3차 M1).
    //   지우기는 정확한 id 나 보드 이름으로만 찾는다(되돌릴 수 없다 — 리뷰 3차 L4).
    //   한 답의 모든 샷 이름(지우기 · 고치기 · 끼울 자리)은 답을 받기 전 보드 하나로 풀고 정확한 id 로 적용한다(리뷰 4차) — 하나씩
    //   적용하며 그때의 보드로 풀면 앞의 지우기 · 더하기가 번호를 밀어 "Shot 3" + "Shot 4" 지우기가 Shot 3 과 Shot 5 를 지웠다.
    //   같은 답에서 더한 샷은 받은 임시 id(tempId)로만 가리킨다 — 아직 보드 번호가 없다. 같은 답에서 지운 샷은 그 고침만 못 찾음이다.
    const boardBefore = {
      manifest: get().sceneManifest,
      shots: get().shots.map((s) => ({ shotId: s.shotId, sceneId: s.sceneId })),
    }
    const shotRef = (rawId: string, strict = false): ChatShotRef | null => {
      const created = tempMap.get(rawId)
      if (created) return { kind: 'shot', shotId: created }
      return resolveChatShotRef(boardBefore.shots, rawId, { manifest: boardBefore.manifest, strict })
    }
    const shotNotResolved = (rawId: string, strict = false): string => {
      const ref = shotRef(rawId, strict)
      const locale = useLocaleStore.getState().locale
      if (ref?.kind !== 'ambiguous') return translate(locale, "Shot '{id}' not found", { id: rawId })
      // 두 샷 이름도 이 문장의 말로(오너 2026-11-14 답 7).
      const labels = boardShotLabels(boardBefore.manifest, boardBefore.shots, locale)
      const [first, second] = ref.shotIds.map((shotId) => labels.get(shotId) ?? shotId)
      return translate(locale, 'Which shot do you mean: {first} or {second}?', { first, second })
    }
    const resolveShot = (rawId: string, strict = false): string | null => {
      const ref = shotRef(rawId, strict)
      if (ref?.kind !== 'shot') return null
      return get().shots.some((s) => s.shotId === ref.shotId) ? ref.shotId : null
    }
    for (const [index, u] of updates.entries()) {
      const markApplied = () => {
        applied += 1
        if (!appliedChanges.some((change) => change.index === index)) appliedChanges.push({ index, type: u.type })
      }
      try {
        if (u.type === 'addScene') {
          const before = u.beforeSceneId === undefined ? undefined : tempMap.get(u.beforeSceneId) ?? u.beforeSceneId
          const after = u.afterSceneId == null ? u.afterSceneId : tempMap.get(u.afterSceneId) ?? u.afterSceneId
          const afterSceneId = insertionAfter(
            (get().sceneManifest?.scenes ?? []).map((s) => s.sceneId), before, after,
          )
          const newId = await get().addScene({ afterSceneId, fields: pickSceneFields(u) })
          if (!newId) continue
          if (u.tempId) tempMap.set(u.tempId, newId)
          markApplied()
        } else if (u.type === 'addShot') {
          const realSceneId = tempMap.get(u.sceneId) ?? u.sceneId
          const before = u.beforeShotId === undefined ? undefined : resolveShot(u.beforeShotId) ?? u.beforeShotId
          const after = u.afterShotId == null ? u.afterShotId : resolveShot(u.afterShotId) ?? u.afterShotId
          const afterShotId = insertionAfter(
            get().shots.filter((s) => s.sceneId === realSceneId).map((s) => s.shotId), before, after,
          )
          const newId = await get().addShot(realSceneId, { afterShotId, fields: pickShotFields(u), origin: 'chat' })
          if (!newId) continue
          if (u.tempId) tempMap.set(u.tempId, newId)
          markApplied()
        } else if (u.type === 'updateScene') {
          if (options) {
            const result = await options.executeEdit('scenes', tempMap.get(u.id) ?? u.id, u.patch, index)
            if (result.status === 'ok') markApplied()
            else if (result.status !== 'approval_required') skipped.push({ type: u.type, id: u.id, index, reason: result.message ?? result.status })
            continue
          }
          get().updateScene(tempMap.get(u.id) ?? u.id, u.patch)
          markApplied()
        } else if (u.type === 'updateShot') {
          const shotId = resolveShot(u.id)
          if (!shotId) {
            skipped.push({ type: u.type, id: u.id, index, reason: shotNotResolved(u.id) })
            continue
          }
          const nextDialogueLines = u.patch.dialogueLines
          if (options) {
            const currentShot = get().shots.find(shot => shot.shotId === shotId)
            const shrinking = Array.isArray(nextDialogueLines) && currentShot && classifyDialoguePatch(currentShot.dialogueLines, nextDialogueLines) === 'confirm'
            const rest = { ...u.patch }
            if (shrinking) delete rest.dialogueLines
            const patches = [rest, ...(shrinking ? [{ dialogueLines: nextDialogueLines }] : [])].filter(patch => Object.keys(patch).length)
            for (const patch of patches) {
              const result = await options.executeEdit('shots', shotId, patch, index)
              if (result.status === 'ok') markApplied()
              else if (result.status !== 'approval_required') skipped.push({ type: u.type, id: shotId, index, reason: result.message ?? result.status })
            }
            continue
          }
          if (Array.isArray(nextDialogueLines)) {
            const currentShot = get().shots.find((shot) => shot.shotId === shotId)
            if (
              currentShot &&
              classifyDialoguePatch(currentShot.dialogueLines, nextDialogueLines) === 'confirm'
            ) {
              const restPatch = { ...u.patch }
              delete restPatch.dialogueLines
              if (Object.keys(restPatch).length > 0) get().updateShot(shotId, restPatch)
              pendingDialogueShrinks.push({
                shotId,
                currentDialogueLines: currentShot.dialogueLines,
                dialogueLines: nextDialogueLines,
              })
            } else {
              get().updateShot(shotId, u.patch)
            }
          } else {
            get().updateShot(shotId, u.patch)
          }
          markApplied()
        } else if (u.type === 'deleteShot') {
          const delId = resolveShot(u.id, true)
          if (!delId) {
            skipped.push({ type: u.type, id: u.id, index, reason: shotNotResolved(u.id, true) })
            continue
          }
          await get().deleteShot(delId)
          markApplied()
        } else if (u.type === 'deleteScene') {
          await get().deleteScene(tempMap.get(u.id) ?? u.id)
          markApplied()
        }
      } catch (e) {
        // 어느 고침이었는지 남긴다(더하기는 임시 id) — 채팅이 실행 결과에 못 한 것을 하나하나 적는다(리뷰 4차 후속).
        const target = 'id' in u && typeof u.id === 'string' ? u.id : 'tempId' in u && typeof u.tempId === 'string' ? u.tempId : undefined
        skipped.push({ type: u.type, ...(target ? { id: target } : {}), index, reason: e instanceof Error ? e.message : 'chat update failed' })
        set({ error: e instanceof Error ? e.message : 'chat update failed' })
      }
    }
    return { pendingDialogueShrinks, applied, appliedChanges, skipped }
  },

  clearError: () => set({ error: null }),

  reset: () =>
    set({
      sceneManifest: null,
      shots: [],
      error: null,
      loadedProjectId: null,
      loadAttempt: null,
    }),

  generatePrevizVideo: async (shotId) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return
    // 낙관 상태 — 카드가 즉시 '생성 중' 표시
    set((state) => ({
      shots: state.shots.map((sh) =>
        sh.shotId === shotId
          ? {
              ...sh,
              previzVideo: {
                url: sh.previzVideo?.url ?? '',
                status: 'generating',
                errorMessage: null,
                generatedAt: sh.previzVideo?.generatedAt ?? 0,
              },
            }
          : sh,
      ),
    }))
    try {
      const res = await fetch('/api/director/generate-previz-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, writerShotId: shotId }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        // 상한(429)이면 안내하고, 위에서 낙관적으로 걸어둔 generating 표시를 pending 으로 되돌린다.
        //   안 되돌리면 생성이 시작되지도 않았는데 화면은 계속 도는 것처럼 보인다.
        if (notifyIfQuotaExceeded(res.status, body)) {
          set((state) => ({
            shots: state.shots.map((sh) =>
              sh.shotId === shotId
                ? {
                    ...sh,
                    previzVideo: {
                      url: sh.previzVideo?.url ?? '',
                      status: 'pending',
                      errorMessage: null,
                      generatedAt: sh.previzVideo?.generatedAt ?? 0,
                    },
                  }
                : sh,
            ),
          }))
          return
        }
        throw new Error(body.error ?? `HTTP ${res.status}`)
      }
      const { jobId } = (await res.json()) as { jobId: string }
      // 잡 폴링은 best-effort — 폴링이 일시 오류로 던져도(webhook 이 이미 완료한 경쟁 등)
      //   아래 진실 폴링이 shots.previz_video 를 회수한다(새로고침 불필요, 2026-07-22).
      await pollGenerationJob(jobId).catch(() => {})
      // 진실 폴링: previz_video 가 terminal(completed/failed)로 보일 때까지 리로드.
      for (let i = 0; i < 30; i++) {
        // #shots-cache-invalidate: 완료를 기다리는 리로드는 사물함(30초 신선)을 매 회 뚫는다 —
        //   안 뚫으면 완료 반영이 캐시 만료까지(최대 30초) 늦는다.
        void invalidateShots(projectId)
        await get().loadProject()
        const st = get().shots.find((sh) => sh.shotId === shotId)?.previzVideo?.status
        if (st === 'completed' || st === 'failed') return
        await new Promise((r) => setTimeout(r, 10_000))
      }
      throw new Error(
        translate(useLocaleStore.getState().locale, 'Previz video did not finish within the time limit'),
      )
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : translate(useLocaleStore.getState().locale, 'Previz video generation failed')
      set((state) => ({
        shots: state.shots.map((sh) =>
          sh.shotId === shotId
            ? {
                ...sh,
                previzVideo: {
                  url: sh.previzVideo?.url ?? '',
                  status: 'failed',
                  errorMessage: message,
                  generatedAt: 0,
                },
              }
            : sh,
        ),
      }))
      throw err
    }
  },

  refreshShotMedia: async (projectId) => {
    if (!projectId || get().shots.length === 0) return
    const { data } = await loadShotsResult(projectId)
    if (!data) return
    const byId = new Map(data.map((r) => [r.shot_id as string, r]))
    const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
    set((state) => {
      let changed = false
      const shots = state.shots.map((sh) => {
        const row = byId.get(sh.shotId)
        if (!row) return sh
        const rough = (row.rough_storyboard as RoughStoryboardImage | null) ?? null
        const previz = (row.previz_video as RoughStoryboardImage | null) ?? null
        // 더한 샷은 러프 길이 그리기 직전에 칸을 다시 채운다(한 샷 설계 — 앵글 · 색온도가 바뀔 수 있다) — 카드 칩도 지금 칸으로(검토 rev-w-addshot 낮음 6).
        const stageDesign = row.source === 'manual' ? shotStageDesign(row.static_spec, row.dynamic_spec) : sh.stageDesign
        if (same(sh.roughStoryboard, rough) && same(sh.previzVideo, previz) && same(sh.stageDesign, stageDesign)) return sh
        changed = true
        return { ...sh, roughStoryboard: rough, previzVideo: previz, ...(row.source === 'manual' ? { stageDesign } : {}) }
      })
      return changed ? { shots } : {}
    })
  },

  loadProject: async () => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return
    // 읽는 중 · 못 읽음 표시(P1 검토 2026-11-27) — 표시만 더했다. 돌려주는 값(없음)과 오류 삼키기는 그대로다.
    const seq = ++loadSeq
    const settle = (status: 'failed' | null) => {
      if (seq === loadSeq) set({ loadAttempt: status ? { projectId, status } : null })
    }
    set({ loadAttempt: { projectId, status: 'loading' } })

    try {
      const supabase = createClient()
      const [
        { data: scenes },
        { data: characters },
        { data: locations },
        { data: shotsData, error: shotsError },
      ] = await Promise.all([
        supabase
          .from('scenes')
          .select('*')
          .eq('project_id', projectId)
          .order('sort_order'),
        supabase
          .from('characters')
          .select('*')
          .eq('project_id', projectId),
        supabase
          .from('locations')
          .select('*')
          .eq('project_id', projectId),
        loadShotsResult(projectId),
      ])

      // 읽는 사이 다른 프로젝트로 바뀌었으면 늦게 온 옛 자료를 넣지 않는다(검토 2번) — 비운 뒤 옛 씬 · 샷이 다시 들어와 같은 이름 샷의 남의 대사가 보였다.
      if (useProjectStore.getState().projectId !== projectId) {
        settle(null)
        return
      }
      // 씬이 0개면 넣지 않고 끝난다(전과 같음) — 로그인이 끊겨 빈 목록이 온 것과 가를 수 없어 못 읽음으로 남긴다.
      if (!scenes?.length) {
        settle('failed')
        return
      }

      const manifest: SceneManifest = {
        scenes: scenes.map((s, i) => ({
          sceneId: s.scene_id,
          // 표시는 유저 언어(_native), 생성은 주 컬럼(EN). (language boundary S3b)
          narrativeSummary: s.narrative_summary_native ?? s.narrative_summary ?? '',
          originalTextQuote: s.original_text_quote ?? '',
          location: s.location ?? '',
          timeOfDay: s.time_of_day ?? '',
          mood: s.mood_native ?? s.mood ?? '',
          charactersPresent: s.characters_present ?? [],
          estimatedDurationSeconds: s.estimated_duration_seconds ?? 30,
          sortOrder: s.sort_order ?? i, // 정렬은 .order('sort_order') → i 는 값 없을 때 안전 폴백
        })),
        characters: (characters ?? []).map((c) => ({
          characterId: c.character_id,
          name: c.name,
          role: c.role as Character['role'],
          description: c.description ?? '',
          fixedPrompt: c.appearance ?? '',
          referenceImages: [],
        })),
        locations: (locations ?? []).map((l) => ({
          locationId: l.location_id,
          name: l.name,
          visualDescription: l.visual_description_native ?? l.visual_description ?? '',
          timeOfDay: l.time_of_day ?? '',
          lightingDirection: l.lighting_direction ?? '',
        })),
      }

      const shots: Shot[] = (shotsData ?? []).map((s, i) => ({
        shotId: s.shot_id,
        sceneId: s.scene_id,
        sortOrder: s.sort_order ?? i, // 정렬은 .order('sort_order') → i 는 값 없을 때 안전 폴백
        shotType: s.shot_type as Shot['shotType'],
        actionDescription: s.action_description_native ?? s.action_description ?? '',
        prompt: (s.prompt as string | null) ?? undefined,
        characters: s.characters ?? [],
        durationSeconds: s.duration_seconds ?? 5,
        generationMethod: (s.generation_method ?? 'T2V') as Shot['generationMethod'],
        dialogueLines: (s.dialogue_lines ?? []) as unknown as DialogueLine[],
        camera: {
          ...DEFAULT_CAMERA,
          ...(s.camera_config as Partial<Shot['camera']> ?? {}),
        },
        lighting: {
          ...DEFAULT_LIGHTING,
          ...(s.lighting_config as Partial<Shot['lighting']> ?? {}),
        },
        // 러프 스토리보드 패널 (writer 탭). 마이그레이션 016 이전 DB 에선 undefined → null.
        roughStoryboard: (s.rough_storyboard as RoughStoryboardImage | null) ?? null,
        // 목각 previz 영상 (director storyboard 뷰, #previz-video)
        previzVideo: (s.previz_video as RoughStoryboardImage | null) ?? null,
        // 러프가 따르는 무대 설계(카드 칩, v3 2026-11-03) — 읽기만 한다. 옛 프로젝트는 null, 직접 더한 샷은 앞뒤 샷으로 채운 칸에서(N2 2026-11-27).
        stageDesign: shotStageDesign(s.static_spec, s.dynamic_spec),
      }))

      set({
        sceneManifest: manifest,
        shots,
        // 샷 목록을 못 읽으면 빈 샷 목록이 들어간다(전과 같음) — 다 읽은 것으로 남기지 않아 대사 칸이 거짓 "대사 없음"을 말하지 않게 한다.
        loadedProjectId: shotsError ? null : projectId,
      })
      clearShotStoryMarks(projectId)
      settle(shotsError ? 'failed' : null)
    } catch (err) {
      console.error('[writer-store] loadProject failed:', err)
      settle('failed')
    }
  },
}))

// Suppress unused type warning
export type { Location }
