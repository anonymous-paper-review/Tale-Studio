import { create } from 'zustand'
import { writerRuntimeSeconds } from '@/lib/producer/runtime'
import type { ProjectSettings, ProjectFormat } from '@/types'
import type { Json } from '@/types/database'
import { createClient, createCatalogClient } from '@/lib/supabase/client'
import { useProjectStore } from '@/stores/project-store'
import { useProjectFormatStore } from '@/stores/project-format-store'
import { useGlobalChatStore } from '@/stores/global-chat-store'
import { depthLevelFromRuntime } from '@/lib/depth'
import { customStyleLabel } from '@/lib/custom-style-label'
import { isDemoSession } from '@/lib/demo/context'
import { assignCastSlugs, assignLocationSlugs } from '@/lib/cast-slug'
import { claimAction, releaseAction } from '@/lib/action-guard'
import { computeProducerSourceHash } from '@/lib/lifecycle'
import { createPendingProposal } from '@/lib/pending-proposal'
import { evaluateProducerGate } from '@/lib/producer-gate'
import { cardsForHandoff, syncTreatmentCast, type TreatmentCast } from '@/lib/producer/treatment-cast-sync'
import type { RecheckOp } from '@/lib/artist/recheck'

// 트리트먼트를 쓴 바탕 이름(넘길 때 낡았다는 안내) — 영어 원문 = 사전 키.
const DRAFT_BASIS_LABEL: Record<string, string> = { story: 'the story', runtime: 'the runtime', preserveScript: 'the keep-as-written choice' }
import { restartWriterStatus } from '@/lib/writer/use-writer-status'
// store 액션·순수 함수는 훅을 못 쓴다 — translate() + 현재 locale 직접 조회로 번역
//   (writer 배치의 #i18n-s5-batch3 패턴).
import { fixKoreanParticles } from '@/lib/korean-particles'
import { translate } from '@/lib/i18n'
import { useLocaleStore } from '@/stores/locale-store'
import { contentLocale } from '@/lib/i18n/content'
import type {
  CastMember,
  CastArc,
  CastMotivation,
  EntityType,
  BackgroundSource,
} from '@/lib/producer-gate'

// 영어 원문 = i18n 키(#i18n-s5) — 표시 지점에서 프로젝트 locale 로 완역(#i18n-content-voice).
//   api/writer/start 의 동명 상수와 같은 문장(그쪽은 409 참고 필드, 여기는 제안 카드 본문).
export const WRITER_RERUN_CONSENT_TEXT =
  'Shall I ask Writer again for a story and direction plan based on the chat so far? Your changes will be reflected naturally, but it may take a long time again.'

// 채팅이 스토리에서 추출한 캐스트 후보 (제안일 뿐 — 사용자가 카드에서 확정/수정).
export interface ExtractedCastMember {
  // 카드 안정 핸들(localId). 있으면 이름 대신 이 카드를 지정 — 이름 없는 빈 카드도 채울 수 있다.
  ref?: string
  name?: string
  entityType?: EntityType
  appearance?: string
  role?: string
  arc?: Partial<CastArc>
  motivation?: Partial<CastMotivation>
  // true 면 이름이 일치하는 기존 카드를 삭제(병합/중복 정리). 다른 필드는 무시된다.
  remove?: boolean
}

export interface ExtractedBackground {
  // 카드 안정 핸들(localId). 있으면 이름 대신 이 배경 카드를 지정.
  ref?: string
  name?: string
  visualDescription?: string
  purpose?: string
  // true 면 이름이 일치하는 기존 배경 카드를 삭제한다.
  remove?: boolean
}

export interface ExtractedSettings {
  playtime?: number
  genre?: string
  subGenre?: string
  format?: ProjectFormat
  tone?: string[]
  dialogueLanguage?: string
  storyText?: string
  storyReady?: boolean
  characters?: ExtractedCastMember[]
  backgrounds?: ExtractedBackground[]
  /** D12: 이름/느낌으로 고른 카탈로그 앵커 키(style_anchors.key) — 첨부 기반은 styleAnchorFromAttachment. */
  styleAnchorKey?: string
}

function newLocalId(prefix = 'cast'): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `${prefix}_${Math.random().toString(36).slice(2)}_${Date.now()}`
  }
}

// 추출 캐스트 병합: 양방향 동기화 (chat ↔ 보드). architecture §5 원천 공동편집.
//   - 이 함수는 "적용해도 되는" 패치만 받는다(사용자가 직접 손댄 값 덮어쓰기는 호출 전에
//     승인 게이트로 걸러진다). 따라서 여기서는 LLM 제안을 그대로 반영한다:
//   - remove=true → 이름이 같은 카드 삭제(병합/중복 정리).
//   - 이름이 같은 기존 멤버가 있으면 제시된 필드를 덮어쓴다(빈 칸 채우기 + 갱신).
//   - 없으면 신규 후보로 추가.
function mergeExtractedCast(
  existing: CastMember[],
  extracted: ExtractedCastMember[],
): CastMember[] {
  let next = existing.map((m) => ({ ...m }))
  for (const e of extracted) {
    const name = (e.name ?? '').trim()
    if (!name && !e.ref) continue
    const match = e.ref
      ? next.find((m) => m.localId === e.ref)
      : next.find((m) => m.name.trim().toLowerCase() === name.toLowerCase())
    if (e.remove) {
      if (match) next = next.filter((m) => m !== match)
      continue
    }
    if (match) {
      if (name) match.name = name
      if (e.appearance) match.appearance = e.appearance
      if (e.role) match.role = e.role
      if (e.entityType) match.entityType = e.entityType === 'object' ? 'object' : 'person'
      if (e.arc && (e.arc.start_state || e.arc.end_state || e.arc.arc_type))
        match.arc = { start_state: '', end_state: '', arc_type: '', ...match.arc, ...e.arc }
      if (e.motivation && e.motivation.want)
        match.motivation = { want: '', ...match.motivation, ...e.motivation }
    } else if (name) {
      next.push({
        localId: newLocalId(),
        name,
        entityType: e.entityType === 'object' ? 'object' : 'person',
        appearance: e.appearance ?? '',
        role: e.role,
        arc:
          e.arc && (e.arc.start_state || e.arc.end_state || e.arc.arc_type)
            ? { start_state: '', end_state: '', arc_type: '', ...e.arc }
            : undefined,
        motivation: e.motivation?.want ? { want: '', ...e.motivation } : undefined,
        origin: 'producer',
        userEdited: false,
      })
    }
  }
  return next
}

function mergeExtractedBackgrounds(
  existing: BackgroundSource[],
  extracted: ExtractedBackground[],
): BackgroundSource[] {
  let next = existing.map((background) => ({ ...background }))
  for (const e of extracted) {
    const name = (e.name ?? '').trim()
    if (!name && !e.ref) continue
    const match = e.ref
      ? next.find((background) => background.localId === e.ref)
      : next.find((background) => background.name.trim().toLowerCase() === name.toLowerCase())
    if (e.remove) {
      if (match) next = next.filter((background) => background !== match)
      continue
    }
    if (match) {
      if (name) match.name = name
      if (e.visualDescription) match.visualDescription = e.visualDescription
      if (e.purpose) match.purpose = e.purpose
    } else if (name) {
      next.push({
        localId: newLocalId('background'),
        name,
        visualDescription: e.visualDescription ?? '',
        purpose: e.purpose ?? '',
        origin: 'producer',
        userEdited: false,
      })
    }
  }
  return next
}

/** 스타일 앵커 프리셋 (style_anchors 테이블 — 실사/3D/2D애니 등 시각 스타일 카탈로그). */
export interface StyleAnchor {
  key: string
  label: string
  medium: string
  imageUrl: string | null
  /** 픽커 표시용 예시 이미지(preview_url) — I2I 레퍼런스(imageUrl)와 분리. */
  previewUrl: string | null
  /** 픽커 카드 영문 부제(표시 전용) — 없으면 UI 가 medium 표기로 폴백. 톤 프리셋 6종은
   *  medium 이 전부 live_action(생성 소비값)이라 구분용 부제를 DB 에 둔다(2026-07-22). */
  subtitle: string | null
}

/** projects.custom_style_anchor(jsonb) → 상태. url 이 문자열일 때만 앵커로 인정한다.
 *  lib/style-anchor.ts 의 동명 파서와 같은 규칙이지만, 그쪽은 supabaseAdmin 을 임포트해서
 *  클라 번들에 들일 수 없다 — 그래서 여기 별도로 둔다. */
function parseCustomAnchorRow(
  raw: unknown,
): { url: string; label: string; medium: string | null; locked?: boolean } | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  if (typeof record.url !== 'string' || !record.url) return null
  return {
    url: record.url,
    // 비었거나 기본 이름(예전 서버가 한국어로 박아 둔 "내 레퍼런스" 포함)이면 화면 언어의 기본 이름으로 보인다(2026-11-10).
    label: customStyleLabel(record.label, useLocaleStore.getState().locale),
    medium: typeof record.medium === 'string' ? record.medium : null,
    // 고정(2026-10-09 오너) — 사용자가 올린 그림을 "그림체"로 골라 정한 그림체. 바꾸지 못한다.
    ...(record.locked === true ? { locked: true } : {}),
  }
}

interface ProducerState {
  storyText: string
  storyReady: boolean
  /** #script-preserve: 대본 보존 결정. null = 아직 안 물었거나 글이 바뀜, true = 그대로 보존, false = 참고 자료(각색). */
  preserveScript: boolean | null
  projectSettings: ProjectSettings
  cast: CastMember[]
  backgrounds: BackgroundSource[]
  /** 스타일&톤 앵커 카탈로그(style_anchors) + 이 프로젝트의 선택 키(projects.style_anchor_key). */
  styleAnchors: StyleAnchor[]
  styleAnchorKey: string | null
  /** 유저가 올린 이미지로 만든 앵커(projects.custom_style_anchor). 있으면 카탈로그보다 우선한다.
   *  styleAnchorKey 는 custom_<uuid> 라 카탈로그에서 라벨을 못 찾는다 — 표시는 여기서 온다. */
  customStyleAnchor: { url: string; label: string; medium: string | null; locked?: boolean } | null
  syncing: boolean
  error: string | null
  /** 마지막 Writer 시작이 씬 스토리 확정 단계로 시작했는가(서버 응답 sceneGate) — 그렇다면 Producer 메인에 머문다(2026-10-01). */
  lastHandoffGated: boolean
  /** 트리트먼트 인물 · 장소를 카드로 맞춘 마지막 트리트먼트 버전(2026-10-02 시안 v04). 같은 버전은 다시 맞추지 않는다 —
   *  사람이 지운 카드가 되살아나지 않게. 초안(producer_draft)에 함께 저장한다. */
  treatmentSyncedVersion: string | null
  syncTreatmentCast: (treatment: TreatmentCast, version: string) => void
  /** 트리트먼트 초안 시작(새 프로젝트 · 다시 시도) — 넘기지 않고 Writer 앞단만 돌린다. Producer 는 잠그지 않는다.
   *  restart: 지금 값으로 다시 쓴다 — 확정을 기다리던 초안은 서버가 내려놓는다.
   *  onRefused: 서버가 거절하면 그 까닭(code)을 받는다 — 확정한 산문(prose_locked)이면 다시 시도할 일이 아니다. */
  startTreatment: (opts?: { restart?: boolean; onRefused?: (code: string | null) => void }) => Promise<boolean>
  restartTreatment: (opts?: { onRefused?: (code: string | null) => void }) => Promise<boolean>

  setStoryText: (text: string) => void
  setPreserveScript: (value: boolean | null) => void
  /** 앵커 카탈로그 + 현재 프로젝트 선택값 로드 (readiness board 진입 시). */
  loadStyleAnchors: () => Promise<void>
  /** 스타일 앵커 선택 — 낙관적 반영 + projects.style_anchor_key 저장. */
  setStyleAnchor: (key: string | null) => Promise<boolean>
  /** D12: 채팅이 이름/느낌으로 고른 카탈로그 앵커 키 적용 — 카탈로그 검증 후 setStyleAnchor.
   *  모델이 발명한 키는 unknown_key로 되돌려 호출부가 정직하게 말하게 한다. */
  applyStyleAnchorKeyFromChat: (key: string) => Promise<'applied' | 'unknown_key' | 'failed' | 'locked'>
  /** 올린 내 그림체를 지운다 — 고정된 그림체여도 지울 수 있고, 지우면 다른 스타일을 고를 수 있다(2026-10-27 QA #03 · 오너). */
  removeCustomStyleAnchor: () => Promise<boolean>
  /** 채팅이 해석한 화풍 의도를 반영 — 저장은 서버(api/produce/style-anchor)가 검증 후 한다. */
  applyCustomStyleAnchor: (anchor: {
    key: string
    url: string
    label: string
    medium: string | null
    /** 사용자가 올린 그림을 "그림체"로 골라 정한 그림체 — 이 뒤로는 바꾸지 못한다(2026-10-09 오너). */
    locked?: boolean
  }) => void
  updateSettings: (partial: Partial<ProjectSettings>) => void
  /** 현재 작업 초안을 저장하고 서버가 반환한 저장본을 확인한다. */
  saveDraftNow: () => Promise<boolean>
  /** 반환값은 trace 영수증용 실제 결과 — applied·pending(승인 카드)·rejected(카드 자리 점유됨)·noop·locked(Writer 로 넘겨 잠김). */
  applyExtractedSettings: (
    extracted: ExtractedSettings,
    traceId?: string | null,
  ) => 'applied' | 'pending' | 'rejected' | 'noop' | 'locked'
  applyProducerSourcePatch: (patch: ExtractedSettings) => void
  addCastMember: (entityType: EntityType) => string
  /** #image-to-artist: 채팅에 올린 그림으로 인물 카드를 만든다(그림만 붙고 글 칸은 채팅이 채운다). localId 를 돌려준다. */
  addCastFromImage: (sourceImageUrl: string) => string
  /** #image-to-artist: 채팅에 올린 그림으로 배경 카드를 만든다. */
  addBackgroundFromImage: (sourceImageUrl: string) => string
  /** 채팅에 올린 인물 사진을 고른 인물 카드에 잇는다(2026-11-11 오너 결정 2) — 새 카드를 만들지 않고 그 카드의 그림(시트의 출처)을 바꾼다.
   *  글을 고친 것이 아니라 userEdited 는 그대로 둔다. 카드가 없거나 고칠 수 없으면(잠김 · 데모) false. */
  attachCastImage: (localId: string, sourceImageUrl: string) => boolean
  updateCastMember: (localId: string, patch: Partial<CastMember>) => void
  removeCastMember: (localId: string) => void
  addBackground: () => string
  updateBackground: (localId: string, patch: Partial<BackgroundSource>) => void
  removeBackground: (localId: string) => void
  /** Artist 브레이크다운 레퍼런스(2026-10-27 오너) — 줄의 카드에 올린 그림을 붙인다(null 이면 뗀다). 넘길 때 그대로 그 카드의 그림이 된다.
   *  글을 고친 것이 아니라 userEdited 는 그대로 둔다. 목록을 고칠 수 없으면(만들기 뒤 · 데모) false. */
  setBreakdownImage: (kind: 'person' | 'background', localId: string, url: string | null) => boolean
  /** 산문 재점검(2026-10-27 오너)으로 새로 들어온 줄(localId) — 이 화면을 보는 동안만 "새로"로 보인다. 초안에는 저장하지 않는다. */
  recheckNewIds: string[]
  /** 산문 재점검 반영(2026-10-27 오너 · 프로토타입 WT [목록에 반영]) — 고치던 설명을 먼저 저장하고, 서버가 Writer 실행 기록과
   *  이 목록을 함께 고친 결과로 목록을 바꾼다. 받지 않으면 목록은 그대로이고 까닭(화면 언어)을 돌려준다. */
  applyRecheck: (ops: RecheckOp[], kept?: string[]) => Promise<{ ok: true } | { ok: false; error: string; reloaded?: true }>
  /** artistGate(리뉴얼 1차): Artist [만들기] — 확정 산문 초안을 이어 가며 Artist 화면에 머문다. 2026-10-20부터 디자인 뒤에도 멈추지 않고
   *  씬 · 샷까지 이어 만든다(서버에 멈춤 표시를 보내지 않는다 — 오너 "Artist 만들면서 씬 · 샷 · Storyboard 도 같이").
   *  conti(O1 오너 2026-11-26 "콘티를 Artist 앞에"): 산문 확정 뒤 확정 산문 초안을 이어 가 디자인 · 씬 · 샷 나누기를 건다 — 저장 단계는 콘티
   *  (확정이 이미 올렸다)에서 더 올리지 않고 콘티 화면에 머문다. 인물 · 배경 그림은 Artist [만들기]가 그린다(lib/artist/draft-trigger). */
  saveAndHandoff: (options?: { rerun?: boolean; artistGate?: boolean; conti?: boolean }) => Promise<boolean>
  loadProject: () => Promise<void>
  clearError: () => void
  reset: () => void
}

const DEFAULT_SETTINGS: ProjectSettings = {
  playtime: 0,
  genre: '',
  format: 'horizontal_16:9',
  tone: [],
  dialogueLanguage: '',
}

const SOURCE_SETTING_KEYS = [
  'playtime',
  'genre',
  'subGenre',
  'format',
  'tone',
  'dialogueLanguage',
] as const

function isMeaningfulExtractedValue(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0
  if (typeof value === 'number') return value > 0
  if (Array.isArray(value)) return value.length > 0
  return value != null
}

function normalizedComparable(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) return JSON.stringify([...value].sort())
  return JSON.stringify(value ?? null)
}

function findByName<T extends { name: string }>(list: T[], name?: string): T | undefined {
  const n = (name ?? '').trim().toLowerCase()
  if (!n) return undefined
  return list.find((x) => x.name.trim().toLowerCase() === n)
}

// ref(localId) 있으면 그 카드를, 없으면 이름으로 기존 카드를 찾는다 (승인 게이트 판정용).
function findForEntry<T extends { localId: string; name: string }>(
  list: T[],
  e: { ref?: string; name?: string },
): T | undefined {
  if (e.ref) return list.find((x) => x.localId === e.ref)
  return findByName(list, e.name)
}

// 한 캐스트 제안이 현재 상태를 바꾸는가 (추가/채움/덮어쓰기/삭제 모두 포함).
function castEntryAffects(existing: CastMember | undefined, e: ExtractedCastMember): boolean {
  if (e.remove) return !!existing
  if (!existing) return true
  return (
    (isMeaningfulExtractedValue(e.appearance) &&
      normalizedComparable(e.appearance) !== normalizedComparable(existing.appearance)) ||
    (isMeaningfulExtractedValue(e.role) &&
      normalizedComparable(e.role) !== normalizedComparable(existing.role)) ||
    (isMeaningfulExtractedValue(e.entityType) && e.entityType !== existing.entityType) ||
    (!!e.arc && normalizedComparable(e.arc) !== normalizedComparable(existing.arc)) ||
    (!!e.motivation?.want && normalizedComparable(e.motivation) !== normalizedComparable(existing.motivation))
  )
}

// 한 캐스트 제안이 "사용자가 직접 손댄" 비어있지 않은 값을 덮어쓰거나 삭제하는가.
function castEntryClobbersUser(existing: CastMember | undefined, e: ExtractedCastMember): boolean {
  if (!existing || !existing.userEdited) return false
  if (e.remove) return true
  return (
    (isMeaningfulExtractedValue(e.appearance) &&
      isMeaningfulExtractedValue(existing.appearance) &&
      normalizedComparable(e.appearance) !== normalizedComparable(existing.appearance)) ||
    (isMeaningfulExtractedValue(e.role) &&
      isMeaningfulExtractedValue(existing.role) &&
      normalizedComparable(e.role) !== normalizedComparable(existing.role)) ||
    (!!e.arc && !!existing.arc && normalizedComparable(e.arc) !== normalizedComparable(existing.arc)) ||
    (!!e.motivation?.want &&
      !!existing.motivation?.want &&
      normalizedComparable(e.motivation) !== normalizedComparable(existing.motivation))
  )
}

function backgroundEntryAffects(existing: BackgroundSource | undefined, e: ExtractedBackground): boolean {
  if (e.remove) return !!existing
  if (!existing) return true
  return (
    (isMeaningfulExtractedValue(e.visualDescription) &&
      normalizedComparable(e.visualDescription) !== normalizedComparable(existing.visualDescription)) ||
    (isMeaningfulExtractedValue(e.purpose) &&
      normalizedComparable(e.purpose) !== normalizedComparable(existing.purpose))
  )
}

function backgroundEntryClobbersUser(existing: BackgroundSource | undefined, e: ExtractedBackground): boolean {
  if (!existing || !existing.userEdited) return false
  if (e.remove) return true
  return (
    (isMeaningfulExtractedValue(e.visualDescription) &&
      isMeaningfulExtractedValue(existing.visualDescription) &&
      normalizedComparable(e.visualDescription) !== normalizedComparable(existing.visualDescription)) ||
    (isMeaningfulExtractedValue(e.purpose) &&
      isMeaningfulExtractedValue(existing.purpose) &&
      normalizedComparable(e.purpose) !== normalizedComparable(existing.purpose))
  )
}

// 핸드오프 이후 게이트용 — 채팅 제안이 현재 Producer 원천(스토리/설정/캐스트/배경)을 바꾸는가.
function extractedAffectsExisting(
  state: Pick<ProducerState, 'storyText' | 'projectSettings' | 'cast' | 'backgrounds'>,
  extracted: ExtractedSettings,
): string[] {
  const overwritten: string[] = []
  if (
    isMeaningfulExtractedValue(extracted.storyText) &&
    state.storyText.trim().length > 0 &&
    normalizedComparable(extracted.storyText) !== normalizedComparable(state.storyText)
  ) {
    overwritten.push('storyText')
  }

  for (const key of SOURCE_SETTING_KEYS) {
    const next = extracted[key]
    const current = state.projectSettings[key]
    if (
      isMeaningfulExtractedValue(next) &&
      isMeaningfulExtractedValue(current) &&
      normalizedComparable(next) !== normalizedComparable(current)
    ) {
      overwritten.push(key)
    }
  }

  if (
    Array.isArray(extracted.characters) &&
    extracted.characters.some((c) => castEntryAffects(findForEntry(state.cast, c), c))
  ) {
    overwritten.push('characters')
  }
  if (
    Array.isArray(extracted.backgrounds) &&
    extracted.backgrounds.some((b) => backgroundEntryAffects(findForEntry(state.backgrounds, b), b))
  ) {
    overwritten.push('backgrounds')
  }

  return overwritten
}

/** 잠긴 Producer 의 채팅 답 판정(2026-10-01) — 이 제안이 지금 보드를 바꾸는가(빈 칸 채우기·덮어쓰기·카드 추가·삭제·화풍 포함).
 *  바꾸는 제안이면 채팅은 모델 답 대신 "바꾸지 않았다"를 남긴다. 같은 값을 되읊는 질문 답은 바꾸는 제안이 아니다. */
export function extractedChangesProducer(
  state: Pick<ProducerState, 'storyText' | 'projectSettings' | 'cast' | 'backgrounds' | 'styleAnchorKey'>,
  extracted: unknown,
): boolean {
  if (!extracted || typeof extracted !== 'object') return false
  const e = extracted as ExtractedSettings & { styleAnchorFromAttachment?: unknown }
  if (isMeaningfulExtractedValue(e.storyText) && normalizedComparable(e.storyText) !== normalizedComparable(state.storyText)) return true
  for (const key of SOURCE_SETTING_KEYS) {
    const next = e[key]
    if (isMeaningfulExtractedValue(next) && normalizedComparable(next) !== normalizedComparable(state.projectSettings[key])) return true
  }
  if (Array.isArray(e.characters) && e.characters.some((c) => castEntryAffects(findForEntry(state.cast, c), c))) return true
  if (Array.isArray(e.backgrounds) && e.backgrounds.some((b) => backgroundEntryAffects(findForEntry(state.backgrounds, b), b))) return true
  if (typeof e.styleAnchorKey === 'string' && e.styleAnchorKey && e.styleAnchorKey !== state.styleAnchorKey) return true
  return !!e.styleAnchorFromAttachment
}

// 항상 적용되는 보호 게이트 — 채팅 제안이 사용자가 직접 손댄 카드 값을 덮어쓰거나 삭제하는가.
function extractedClobbersUserEdited(
  state: Pick<ProducerState, 'cast' | 'backgrounds'>,
  extracted: ExtractedSettings,
): string[] {
  const conflicts: string[] = []
  if (
    Array.isArray(extracted.characters) &&
    extracted.characters.some((c) => castEntryClobbersUser(findForEntry(state.cast, c), c))
  ) {
    conflicts.push('characters')
  }
  if (
    Array.isArray(extracted.backgrounds) &&
    extracted.backgrounds.some((b) => backgroundEntryClobbersUser(findForEntry(state.backgrounds, b), b))
  ) {
    conflicts.push('backgrounds')
  }
  return conflicts
}

// #script-preserve: 보존 중엔 줄거리 제안만 떼어 낸다(storyReady 는 setPreserveScript 가 이미 켰다).
function withoutStoryProposal(extracted: ExtractedSettings): ExtractedSettings {
  const copy = { ...extracted }
  delete copy.storyText
  return copy
}

function settingsPatchFromExtracted(patch: ExtractedSettings): Partial<ProjectSettings> {
  const next: Partial<ProjectSettings> = {}
  if (patch.playtime !== undefined) next.playtime = patch.playtime
  if (patch.genre !== undefined) next.genre = patch.genre
  if (patch.subGenre !== undefined) next.subGenre = patch.subGenre
  if (patch.format !== undefined) next.format = patch.format
  if (patch.tone !== undefined) next.tone = patch.tone
  if (patch.dialogueLanguage !== undefined) next.dialogueLanguage = patch.dialogueLanguage
  return next
}

function normalizeProducerSettings(settings: Partial<ProjectSettings> | null | undefined): ProjectSettings {
  const producerSettings = { ...(settings ?? {}) }
  delete producerSettings.targetEmotion
  return {
    ...DEFAULT_SETTINGS,
    ...producerSettings,
  }
}

const PRODUCER_DRAFT_VERSION = 1

// Writer 시작 계약(producer-story-gate §3) — 넘길 때와 트리트먼트 초안을 시작할 때(2026-10-02 시안 v04) 같은 모양을 쓴다.
function castContractOf(cast: CastMember[]) {
  return {
    characters: assignCastSlugs(cast).map((m) => ({
      character_id: m.character_id,
      name: m.name,
      entity_type: m.entityType,
      role: m.role,
      appearance: m.appearance,
      arc: m.arc,
      motivation: m.motivation,
      // #image-to-artist: 카드에 붙은 그림 — 서버가 대표 사진·시트 출처로 적는다(파이프라인 시드에서는 서버가 뗀다).
      ...(m.sourceImageUrl ? { source_image_url: m.sourceImageUrl } : {}),
      // Artist 브레이크다운 레퍼런스(2026-10-27) — 출처가 아니라 그대로 시트 · 대표 사진으로 적으라는 표시.
      ...(m.sourceImageUrl && m.sourceImageAsIs ? { source_image_as_is: true } : {}),
    })),
  }
}
function backgroundContractOf(backgrounds: BackgroundSource[]) {
  return {
    locations: assignLocationSlugs(backgrounds).map((background) => ({
      location_id: background.location_id,
      name: background.name,
      visual_description: background.visualDescription,
      purpose: background.purpose,
      user_edited: background.userEdited === true,
      ...(background.sourceImageUrl ? { source_image_url: background.sourceImageUrl } : {}),
      ...(background.sourceImageUrl && background.sourceImageAsIs ? { source_image_as_is: true } : {}),
    })),
  }
}
function genreContractOf(projectSettings: ProjectSettings) {
  return {
    genre: projectSettings.genre,
    subGenre: projectSettings.subGenre || undefined,
    tone: projectSettings.tone,
    targetEmotion: [],
    runtime_seconds: projectSettings.playtime,
    depth_level: depthLevelFromRuntime(projectSettings.playtime || 0),
    format: projectSettings.format,
  }
}

// 핸드오프 전 프로듀서 보드의 working-copy 스냅샷 (projects.producer_draft 에 자동저장).
export interface ProducerDraft {
  version: number
  savedAt: number
  storyText: string
  storyReady: boolean
  settings: ProjectSettings
  cast: CastMember[]
  backgrounds: BackgroundSource[]
  /** #script-preserve: 대본 보존 결정(true 보존 · false 참고 자료 · null 아직 안 물음). 옛 초안엔 없다 → null. */
  preserveScript?: boolean | null
  /** 트리트먼트 카드 맞춤 버전(2026-10-02 시안 v04). 옛 초안엔 없다 → null. */
  treatmentSyncedVersion?: string | null
}

export interface ProducerBoardState {
  storyText: string
  storyReady: boolean
  settings: ProjectSettings
  cast: CastMember[]
  backgrounds: BackgroundSource[]
  preserveScript?: boolean | null
  treatmentSyncedVersion?: string | null
}

// jsonb 값을 안전하게 ProducerDraft 로 파싱 (형태가 안 맞으면 null).
export function parseProducerDraft(raw: unknown): ProducerDraft | null {
  if (!raw || typeof raw !== 'object') return null
  const d = raw as Partial<ProducerDraft>
  if (!Array.isArray(d.cast) || !Array.isArray(d.backgrounds)) return null
  if (!d.settings || typeof d.settings !== 'object') return null
  return {
    version: typeof d.version === 'number' ? d.version : PRODUCER_DRAFT_VERSION,
    savedAt: typeof d.savedAt === 'number' ? d.savedAt : 0,
    storyText: typeof d.storyText === 'string' ? d.storyText : '',
    storyReady: d.storyReady === true,
    settings: normalizeProducerSettings(d.settings),
    cast: d.cast as CastMember[],
    backgrounds: d.backgrounds as BackgroundSource[],
    preserveScript: typeof d.preserveScript === 'boolean' ? d.preserveScript : null,
    treatmentSyncedVersion: typeof d.treatmentSyncedVersion === 'string' ? d.treatmentSyncedVersion : null,
  }
}

// 재진입 복원: 드래프트(프로듀서 working copy)를 우선하되, DB(characters/locations)에만 있는
//   카드(예: writer-origin)는 이름 기준으로 합쳐 누락 없이 보여준다.
export function mergeDraftWithDb(
  draft: ProducerDraft | null,
  db: ProducerBoardState,
): ProducerBoardState {
  if (!draft) return db
  const key = (name: string) => name.trim().toLowerCase()
  const draftCastNames = new Set(draft.cast.map((c) => key(c.name)).filter(Boolean))
  const extraCast = db.cast.filter((c) => {
    const k = key(c.name)
    return k.length > 0 && !draftCastNames.has(k)
  })
  const draftBgNames = new Set(draft.backgrounds.map((b) => key(b.name)).filter(Boolean))
  const extraBackgrounds = db.backgrounds.filter((b) => {
    const k = key(b.name)
    return k.length > 0 && !draftBgNames.has(k)
  })
  return {
    storyText: draft.storyText || db.storyText,
    storyReady: draft.storyReady || db.storyReady,
    settings: draft.settings,
    cast: [...draft.cast, ...extraCast],
    backgrounds: [...draft.backgrounds, ...extraBackgrounds],
    // 결정은 초안의 그 글에 대한 것이다 — 초안 글이 비어 DB 글로 복원되면 결정도 없다.
    preserveScript: draft.storyText ? (draft.preserveScript ?? null) : null,
    treatmentSyncedVersion: draft.treatmentSyncedVersion ?? null,
  }
}

function buildProducerDraft(state: ProducerBoardState): ProducerDraft {
  return {
    version: PRODUCER_DRAFT_VERSION,
    savedAt: Date.now(),
    storyText: state.storyText,
    storyReady: state.storyReady,
    settings: state.settings,
    cast: state.cast,
    backgrounds: state.backgrounds,
    preserveScript: state.preserveScript ?? null,
    treatmentSyncedVersion: state.treatmentSyncedVersion ?? null,
  }
}
function boardOf(
  s: Pick<ProducerState, 'storyText' | 'storyReady' | 'projectSettings' | 'cast' | 'backgrounds' | 'preserveScript' | 'treatmentSyncedVersion'>,
): ProducerBoardState {
  return {
    storyText: s.storyText,
    storyReady: s.storyReady,
    settings: s.projectSettings,
    cast: s.cast,
    backgrounds: s.backgrounds,
    preserveScript: s.preserveScript,
    treatmentSyncedVersion: s.treatmentSyncedVersion,
  }
}

// 늦은 비우기 막이(QA 2026-11-03 밤 유실 점검): 화면이 읽어 둔 지금 프로젝트를 store 비우기(reset)가 늦게 비우면,
//   그 프로젝트를 다시 읽기 전에는 초안을 저장하지 않는다 — 빈 화면에서 무엇이든 고치면 기본값에 그 한 줄을 더한 초안이
//   오너가 고른 설정 · 넘기기 전 이야기 · 초안에만 있던 카드를 덮었다. 다른 프로젝트로 바꾸며 비우는 것은 막지 않는다.
//   약속: tests/producer/late-reset-save.test.ts
let loadedProjectId: string | null = null
let wipedProjectId: string | null = null
// 여는 중 막이(QA 2026-12-19 웹툰 확정 뒤 대사 언어 유실): 프로젝트를 읽는 동안 끼어든 초안 저장은 다 읽을 때까지 기다렸다가
//   읽은 자료로 저장한다 — 먼저 저장하면 빈 화면 값(대사 언어 없음 · 원작 그대로 표시 없음)이 저장된 초안을 덮었다.
//   약속: tests/producer/save-while-opening.test.ts
let openingProject: { projectId: string; done: Promise<void> } | null = null

// 같은 프로젝트의 자동저장과 명시 저장은 순서를 지키고, 다른 프로젝트 저장은 기다리지 않는다.
const DRAFT_SAVE_DEBOUNCE_MS = 800
let draftSaveTimer: ReturnType<typeof setTimeout> | null = null
const draftSaveQueues = new Map<string, Promise<void>>()

function cancelDraftSave(): void {
  if (draftSaveTimer) clearTimeout(draftSaveTimer)
  draftSaveTimer = null
}

function scheduleDraftSave(): void {
  if (typeof window === 'undefined') return
  const projectId = useProjectStore.getState().projectId
  if (!projectId) return
  cancelDraftSave()
  draftSaveTimer = setTimeout(() => {
    draftSaveTimer = null
    if (useProjectStore.getState().projectId === projectId) {
      void useProducerStore.getState().saveDraftNow()
    }
  }, DRAFT_SAVE_DEBOUNCE_MS)
}

function persistDraft(projectId: string, draft: ProducerDraft): Promise<void> {
  const pending: Promise<void> = (draftSaveQueues.get(projectId) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const { data, error } = await createClient()
      .from('projects')
      .update({ producer_draft: draft as unknown as Json })
      .eq('id', projectId)
      .select('producer_draft')
      .single()
    if (error) throw new Error(error.message)
    // 성공 HTTP라도 저장본이 없거나 요청한 설정이 다르면 완료로 알리지 않는다.
    const saved = parseProducerDraft(data?.producer_draft)
    if (!saved || Object.entries(draft.settings).filter(([key]) => key !== 'targetEmotion').some(([key, value]) =>
      JSON.stringify(saved.settings[key as keyof ProjectSettings]) !== JSON.stringify(value)
    )) throw new Error('Saved settings did not match the requested settings')
  }).finally(() => {
    if (draftSaveQueues.get(projectId) === pending) draftSaveQueues.delete(projectId)
  })
  draftSaveQueues.set(projectId, pending)
  return pending
}

/** Writer 로 넘긴 프로젝트의 Producer 는 읽기 전용이다(2026-10-01 오너). 진실은 project-store.producerLocked(DB current_stage). */
function producerLocked(): boolean {
  return useProjectStore.getState().producerLocked
}

/** 리뉴얼 1차: 산문을 확정해도 Artist [만들기] 전(실행이 아직 산문 초안)에는 브레이크다운 목록(인물 · 배경 설명)과
 *  스타일을 고칠 수 있다. 산문 · 이야기 · 길이는 producerLocked 그대로 잠긴다. */
function castLocked(): boolean {
  const project = useProjectStore.getState()
  return project.producerLocked && !project.treatmentDraft
}

export const useProducerStore = create<ProducerState>((set, get) => ({
  storyText: '',
  storyReady: false,
  preserveScript: null,
  projectSettings: { ...DEFAULT_SETTINGS },
  cast: [],
  backgrounds: [],
  styleAnchors: [],
  styleAnchorKey: null,
  customStyleAnchor: null,
  syncing: false,
  error: null,
  lastHandoffGated: false,
  treatmentSyncedVersion: null,
  recheckNewIds: [],

  syncTreatmentCast: (treatment, version) => {
    if (isDemoSession() || producerLocked()) return
    const current = get()
    if (current.treatmentSyncedVersion === version) return
    const next = syncTreatmentCast(
      { cast: current.cast, backgrounds: current.backgrounds, syncedVersion: current.treatmentSyncedVersion },
      treatment,
      version,
    )
    set({ cast: next.cast, backgrounds: next.backgrounds, treatmentSyncedVersion: next.syncedVersion })
    scheduleDraftSave()
  },

  restartTreatment: (opts) => get().startTreatment({ ...opts, restart: true }),

  startTreatment: async (opts) => {
    if (isDemoSession() || producerLocked()) return false
    const projectId = useProjectStore.getState().projectId
    const { storyText, projectSettings, cast, backgrounds, preserveScript } = get()
    if (!projectId || !storyText.trim()) return false
    const actionKey = `producer:treatment:${projectId}`
    if (!claimAction(actionKey)) return false
    try {
      const settings = normalizeProducerSettings(projectSettings)
      // 서버는 대사 언어 · 출력 언어를 DB 설정에서 읽는다 — 먼저 저장한다.
      const { error } = await createClient().from('projects').update({ story_text: storyText, settings }).eq('id', projectId)
      if (error) throw error
      const response = await fetch('/api/writer/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId,
          story: storyText,
          treatmentDraft: true,
          ...(opts?.restart ? { restartDraft: true } : {}),
          writerEngine: 'v1',
          ...(preserveScript === true ? { preserveScript: true } : {}),
          runtimeSeconds: writerRuntimeSeconds(settings.playtime, preserveScript),
          genre: genreContractOf(settings),
          cast: castContractOf(cardsForHandoff({ cast, backgrounds }).cast),
          backgrounds: backgroundContractOf(cardsForHandoff({ cast, backgrounds }).backgrounds),
        }),
      })
      if (!response.ok) {
        const refused = (await response.json().catch(() => null)) as { code?: unknown } | null
        opts?.onRefused?.(typeof refused?.code === 'string' ? refused.code : null)
        return false
      }
      if (useProjectStore.getState().projectId !== projectId) return false
      useProjectStore.getState().setTreatmentDraft(true)
      // 실패한 초안을 다시 시도했으면 화면의 진행 상태 읽기는 멈춰 있다(실패 = 끝난 상태) — 다시 읽어 새 초안으로 바꾼다.
      //   안 읽으면 새로 고칠 때까지 "산문을 쓰지 못했어요"가 남는다(2026-10-27 운영 확인).
      restartWriterStatus(projectId)
      return true
    } catch (err) {
      console.error('[producer-store] startTreatment failed:', err)
      return false
    } finally {
      releaseAction(actionKey)
    }
  },

  setStoryText: (text) => {
    if (isDemoSession() || producerLocked()) return
    // 글이 바뀌면 보존 결정은 그 글에 대한 것이 아니다 — 다시 묻는다(#script-preserve).
    set((s) => ({ storyText: text, preserveScript: s.storyText === text ? s.preserveScript : null }))
    scheduleDraftSave()
  },
  setPreserveScript: (value) => {
    if (producerLocked()) return
    // 보존을 고르면 대본 전체가 곧 이야기다 — "스토리 준비"를 채팅 판단 없이 켠다(#script-preserve).
    set((s) => ({ preserveScript: value, storyReady: value === true ? true : s.storyReady }))
    scheduleDraftSave()
  },

  loadStyleAnchors: async () => {
    const selectedKey = get().styleAnchorKey
    const selectedCustom = get().customStyleAnchor
    const projectId = useProjectStore.getState().projectId
    try {
      // style_anchors 는 전역 공개 카탈로그 → 데모(공유) 세션에서도 실 anon 으로 읽는다(스냅샷 미포함,
      //   프리뷰 등 최신 반영). 프로젝트의 선택 키(style_anchor_key)는 createClient()로 — 데모면 스냅샷.
      const catalog = createCatalogClient()
      const supabase = createClient()
      const [{ data: anchors }, projRes] = await Promise.all([
        catalog
          .from('style_anchors')
          .select('key, label, medium, image_url, preview_url, subtitle, sort_order')
          .eq('is_active', true)
          .order('sort_order'),
        projectId
          ? supabase
              .from('projects')
              .select('style_anchor_key, custom_style_anchor')
              .eq('id', projectId)
              .maybeSingle()
          : Promise.resolve({ data: null }),
      ])
      set({
        styleAnchors: (anchors ?? []).map((a) => ({
          key: a.key,
          label: a.label,
          medium: a.medium,
          imageUrl: a.image_url ?? null,
          previewUrl: a.preview_url ?? null,
          subtitle: a.subtitle ?? null,
        })),
        ...(useProjectStore.getState().projectId === projectId && get().styleAnchorKey === selectedKey && get().customStyleAnchor === selectedCustom ? {
          styleAnchorKey:
            (projRes.data as { style_anchor_key?: string | null } | null)?.style_anchor_key || null,
          customStyleAnchor: parseCustomAnchorRow(
            (projRes.data as { custom_style_anchor?: unknown } | null)?.custom_style_anchor,
          ),
        } : {}),
      })
    } catch (err) {
      console.error('[producer-store] style anchors load failed:', err)
    }
  },

  setStyleAnchor: async (key) => {
    if (isDemoSession() || castLocked()) return false
    // 고정된 그림체(그림체 추출로 정함, 2026-10-09 오너)는 다른 스타일로 바꾸지 않는다 — 화면 단추를 막아도 여기서 한 번 더 막는다.
    if (get().customStyleAnchor?.locked === true) return false
    const projectId = useProjectStore.getState().projectId
    const prev = get().styleAnchorKey
    const prevCustom = get().customStyleAnchor
    // 프리셋을 고르면 커스텀 앵커는 반드시 비운다 — 남겨 두면 resolveStyleAnchor 가 커스텀을
    //   우선해서, 카드를 바꿨는데 화풍이 안 바뀌는 조용한 고장이 된다.
    set({ styleAnchorKey: key, customStyleAnchor: null })
    if (!projectId) return false
    const current = () => useProjectStore.getState().projectId === projectId
    let written = false
    try {
      const db = createClient()
      const { error } = await db.from('projects').update({ style_anchor_key: key ?? '', custom_style_anchor: null }).eq('id', projectId)
      if (!current()) return false
      if (error) throw new Error(error.message)
      written = true
      const { data, error: readError } = await db.from('projects').select('style_anchor_key,custom_style_anchor').eq('id', projectId).maybeSingle()
      if (!current()) return false
      if (readError || !data || data.style_anchor_key !== (key ?? '') || data.custom_style_anchor != null) throw new Error(readError?.message ?? 'Saved style could not be verified')
      set({ error: null })
      return true
    } catch (error) {
      if (current()) set({
        ...(!written ? { styleAnchorKey: prev, customStyleAnchor: prevCustom } : {}),
        error: translate(useLocaleStore.getState().locale, 'Failed to save style: {message}', { message: error instanceof Error ? error.message : String(error) }),
      })
      return false
    }
  },

  removeCustomStyleAnchor: async () => {
    if (isDemoSession() || castLocked()) return false
    const projectId = useProjectStore.getState().projectId
    const prevKey = get().styleAnchorKey
    const prevCustom = get().customStyleAnchor
    if (!projectId || !prevCustom) return false
    set({ styleAnchorKey: null, customStyleAnchor: null })
    const current = () => useProjectStore.getState().projectId === projectId
    let written = false
    try {
      const db = createClient()
      const { error } = await db.from('projects').update({ custom_style_anchor: null, style_anchor_key: '' }).eq('id', projectId)
      if (!current()) return false
      if (error) throw new Error(error.message)
      written = true
      const { data, error: readError } = await db.from('projects').select('style_anchor_key,custom_style_anchor').eq('id', projectId).maybeSingle()
      if (!current()) return false
      if (readError || !data || data.custom_style_anchor != null) throw new Error(readError?.message ?? 'Removed style could not be verified')
      set({ error: null })
      return true
    } catch (error) {
      if (current()) set({
        ...(!written ? { styleAnchorKey: prevKey, customStyleAnchor: prevCustom } : {}),
        error: translate(useLocaleStore.getState().locale, 'Could not remove my art style: {message}', { message: error instanceof Error ? error.message : String(error) }),
      })
      return false
    }
  },

  applyCustomStyleAnchor: ({ key, url, label, medium, locked }) => {
    if (castLocked()) return
    if (get().customStyleAnchor?.locked === true) return
    set({ styleAnchorKey: key, customStyleAnchor: { url, label, medium, ...(locked === true ? { locked: true } : {}) } })
  },

  saveDraftNow: async () => {
    cancelDraftSave()
    const projectId = useProjectStore.getState().projectId
    const saveError = translate(contentLocale(), 'Could not save your changes. Please try again.')
    // 잠긴 Producer 는 바뀐 것이 없다 — 초안을 다시 쓰지 않는다.
    if (!projectId || isDemoSession() || castLocked()) return false
    // 그 프로젝트를 읽는 중이면 다 읽을 때까지 기다린다 — 읽은 자료 위에 저장한다.
    if (openingProject?.projectId === projectId) {
      await openingProject.done
      if (useProjectStore.getState().projectId !== projectId || castLocked()) return false
    }
    // 늦게 비워진 뒤 아직 다시 읽지 않은 자료 — 저장된 초안을 빈 상태로 덮지 않고, 저장하지 못했다고 알린다.
    if (wipedProjectId === projectId) {
      set({ error: saveError })
      return false
    }
    const draft = buildProducerDraft(boardOf(get()))
    try {
      await persistDraft(projectId, draft)
      if (useProjectStore.getState().projectId !== projectId) return false
      // 초안 저장과 만들기는 함께 실행될 수 있다. 저장 성공이 다른 작업의 실패 안내를 지우지 않는다.
      if (get().error === saveError) set({ error: null })
      return true
    } catch (err) {
      if (useProjectStore.getState().projectId === projectId) {
        set({ error: saveError })
      }
      console.error('[producer-store] draft save failed:', err)
      return false
    }
  },

  updateSettings: (partial) => {
    if (isDemoSession() || producerLocked()) return
    set((state) => ({
      projectSettings: { ...state.projectSettings, ...partial },
    }))
    scheduleDraftSave()
  },

  applyStyleAnchorKeyFromChat: async (key) => {
    if (get().customStyleAnchor?.locked === true) return 'locked'
    // 카탈로그가 아직 안 실렸으면(새로고침 직후 등) 먼저 불러서 검증 근거를 만든다.
    if (get().styleAnchors.length === 0) await get().loadStyleAnchors()
    const anchor = get().styleAnchors.find((a) => a.key === key)
    if (!anchor) return 'unknown_key'
    return await get().setStyleAnchor(anchor.key) ? 'applied' : 'failed'
  },

  applyExtractedSettings: (incoming, traceId) => {
    if (!incoming) return 'noop'
    // 모델이 무엇을 제안했든 잠긴 Producer 에는 적용하지 않는다 — 호출부가 잠겨 있다고 답한다.
    if (producerLocked()) return 'locked'
    const project = useProjectStore.getState()
    const current = get()
    // #script-preserve: 보존 중인 대본은 채팅이 제안한 줄거리로 덮지 않는다 — 모델은 제안만 하고
    //   제품 층이 화이트리스트로 적용한다(architecture.md). 인물·배경·설정 제안은 그대로 간다.
    const extracted: ExtractedSettings = current.preserveScript === true ? withoutStoryProposal(incoming) : incoming
    const afterHandoff = project.reachedStage !== 'producer'
    const affected = extractedAffectsExisting(current, extracted)
    const protectedConflicts = extractedClobbersUserEdited(current, extracted)
    // 게이트: (핸드오프 후 원천 변경) 또는 (사용자가 직접 손댄 카드 값 덮어쓰기/삭제).
    //   그 외(빈 칸 채우기·신규 추가·미정 갱신·핸드오프 전 변경)는 즉시 반영해 보드와 동기화한다.
    const needsApproval =
      (afterHandoff && affected.length > 0) || protectedConflicts.length > 0

    if (needsApproval) {
      // createPendingProposal/offerPendingProposal 은 범위 밖(global-chat-store.ts) — 그쪽
      //   렌더 지점이 아직 t() 를 안 태우므로(artist 단계의 같은 패턴도 미번역 확인, 2026-08-18
      //   실측), 여기서 미리 translate() 로 완역해 넘긴다(#i18n-s5-batch3).
      //   제안 카드는 챗 스트림 발화 → 콘텐츠 언어(#i18n-content-voice). error 배너는 크롬 → UI 언어.
      const locale = contentLocale()
      const impactFields = Array.from(new Set([...affected, ...protectedConflicts]))
      const accepted = useGlobalChatStore.getState().offerPendingProposal(
        createPendingProposal({
          traceId: traceId ?? undefined,
          stage: 'producer',
          kind: 'producerSourcePatch',
          target: 'Producer source',
          action: translate(locale, 'Apply story/settings/card changes suggested by chat'),
          impact: [
            translate(locale, 'Changed fields: {fields}', { fields: impactFields.join(', ') }),
            protectedConflicts.length > 0
              ? translate(locale, 'This overwrites or deletes card values you edited directly.')
              : translate(locale, 'Existing Writer/Artist output may become stale.'),
            translate(locale, 'Current Producer values stay in place until you approve.'),
          ],
          payload: { patch: extracted },
        }),
      )
      if (!accepted) {
        set({
          error: translate(
            useLocaleStore.getState().locale,
            'A proposal is already pending, so the new Producer change proposal was held back.',
          ),
        })
        return 'rejected'
      }
      return 'pending'
    }

    get().applyProducerSourcePatch(extracted)
    return 'applied'
  },

  applyProducerSourcePatch: (patch) => {
    if (producerLocked()) return
    set((state) => {
      const {
        storyText: nextStory,
        storyReady: nextReady,
        characters: extractedCast,
        backgrounds: extractedBackgrounds,
      } = patch
      const settingsPatch = settingsPatchFromExtracted(patch)
      return {
        projectSettings: {
          ...state.projectSettings,
          ...settingsPatch,
        },
        cast:
          extractedCast && extractedCast.length > 0
            ? mergeExtractedCast(state.cast, extractedCast)
            : state.cast,
        backgrounds:
          extractedBackgrounds && extractedBackgrounds.length > 0
            ? mergeExtractedBackgrounds(state.backgrounds, extractedBackgrounds)
            : state.backgrounds,
        storyText: nextStory ? nextStory : state.storyText,
        storyReady: nextReady === true ? true : state.storyReady,
      }
    })
    scheduleDraftSave()
  },

  addCastMember: (entityType) => {
    // 데모(공유) 세션: 읽기전용 — 카드 추가/편집/삭제 무시(로컬 상태도 안 바꿔 "삭제된 척" 방지).
    if (isDemoSession() || producerLocked()) return ''
    const localId = newLocalId()
    set((state) => ({
      cast: [
        ...state.cast,
        { localId, name: '', entityType, appearance: '', origin: 'producer', userEdited: true },
      ],
    }))
    scheduleDraftSave()
    return localId
  },

  updateCastMember: (localId, patch) => {
    if (isDemoSession() || castLocked()) return
    set((state) => ({
      cast: state.cast.map((m) => (m.localId === localId ? { ...m, ...patch, userEdited: true } : m)),
    }))
    scheduleDraftSave()
  },

  removeCastMember: (localId) => {
    if (isDemoSession() || producerLocked()) return
    set((state) => ({
      cast: state.cast.filter((m) => m.localId !== localId),
    }))
    scheduleDraftSave()
  },

  addCastFromImage: (sourceImageUrl) => {
    if (isDemoSession() || producerLocked()) return ''
    const localId = newLocalId()
    // userEdited 는 false — 글 칸이 비어 있으니 채팅이 바로 채운다(승인 게이트 없이).
    set((state) => ({
      cast: [...state.cast, { localId, name: '', entityType: 'person', appearance: '', origin: 'producer', userEdited: false, sourceImageUrl }],
    }))
    scheduleDraftSave()
    return localId
  },

  attachCastImage: (localId, sourceImageUrl) => {
    if (isDemoSession() || producerLocked()) return false
    if (!get().cast.some((member) => member.localId === localId)) return false
    // 채팅 "인물 카드"와 같은 쓰임 — 시트가 이 사진을 따른다(그대로 쓰기 표시는 뗀다). 그림이 있었으면 이 사진으로 바꾼다.
    set((state) => ({
      cast: state.cast.map((member) => {
        if (member.localId !== localId) return member
        const next = { ...member, sourceImageUrl }
        delete next.sourceImageAsIs
        return next
      }),
    }))
    scheduleDraftSave()
    return true
  },

  addBackgroundFromImage: (sourceImageUrl) => {
    if (isDemoSession() || producerLocked()) return ''
    const localId = newLocalId('background')
    set((state) => ({
      backgrounds: [...state.backgrounds, { localId, name: '', visualDescription: '', purpose: '', origin: 'producer', userEdited: false, sourceImageUrl }],
    }))
    scheduleDraftSave()
    return localId
  },

  addBackground: () => {
    if (isDemoSession() || producerLocked()) return ''
    const localId = newLocalId('background')
    set((state) => ({
      backgrounds: [
        ...state.backgrounds,
        { localId, name: '', visualDescription: '', purpose: '', origin: 'producer', userEdited: true },
      ],
    }))
    scheduleDraftSave()
    return localId
  },

  updateBackground: (localId, patch) => {
    if (isDemoSession() || castLocked()) return
    set((state) => ({
      backgrounds: state.backgrounds.map((background) =>
        background.localId === localId
          ? { ...background, ...patch, userEdited: true }
          : background,
      ),
    }))
    scheduleDraftSave()
  },

  removeBackground: (localId) => {
    if (isDemoSession() || producerLocked()) return
    set((state) => ({
      backgrounds: state.backgrounds.filter((background) => background.localId !== localId),
    }))
    scheduleDraftSave()
  },

  setBreakdownImage: (kind, localId, url) => {
    // 줄 설명 고치기와 같은 조건 — 산문 확정 뒤에도 [만들기] 전에만 고친다(castLocked).
    if (isDemoSession() || castLocked()) return false
    const list = kind === 'person' ? get().cast : get().backgrounds
    if (!list.some((card) => card.localId === localId)) return false
    const withImage = <T extends CastMember | BackgroundSource>(card: T): T => {
      if (card.localId !== localId) return card
      const next = { ...card }
      delete next.sourceImageUrl
      delete next.sourceImageAsIs
      return url ? { ...next, sourceImageUrl: url, sourceImageAsIs: true } : next
    }
    set((state) => (kind === 'person' ? { cast: state.cast.map(withImage) } : { backgrounds: state.backgrounds.map(withImage) }))
    // 올리기는 한 번의 일이다 — 기다리지 않고 바로 초안에 남긴다(새로 고쳐도 그림이 줄에 남게).
    void get().saveDraftNow()
    return true
  },

  applyRecheck: async (ops, kept = []) => {
    // 실패 까닭은 화면(크롬) 문구 → UI 언어.
    const fail = (text: string) => ({ ok: false as const, error: translate(useLocaleStore.getState().locale, text) })
    // 보낸 뒤 답을 못 받았다 — 서버가 반영했는지 모른다. 저장된 목록을 다시 읽고 창을 닫게 한다(reloaded): 창을 그대로 두고 다시 누르면
    //   먼저 옛 목록을 저장해 반영한 줄을 지우고 같은 인물을 한 번 더 넣는다(2026-10-27 검토).
    const unknownOutcome = async () => {
      await get().loadProject().catch(() => {})
      return { ...fail('Could not confirm that the list was updated. We reloaded the list, so check it and try again if something is missing.'), reloaded: true as const }
    }
    const projectId = useProjectStore.getState().projectId
    // 산문 초안인지 아직 모르면(새로 고침 직후) 목록 저장이 잠겨 있다 — 고치던 설명을 먼저 저장하지 못한 채 보내면 그 설명이 사라진다.
    if (!projectId || isDemoSession() || castLocked()) return fail('The list is not ready yet. Try again in a moment.')
    if (ops.length === 0) return { ok: true }
    const actionKey = `producer:recheck:${projectId}`
    if (!claimAction(actionKey)) return fail('Could not update the list. Please try again.')
    try {
      // 서버는 저장된 목록에 얹는다 — 늦게 도착한 자동저장이 재점검 결과를 덮지 않게 지금 목록을 먼저 저장한다.
      if (!(await get().saveDraftNow())) {
        releaseAction(actionKey)
        return fail('Could not update the list. Please try again.')
      }
      // 보관 줄(창에 보이지 않던 줄)도 함께 보낸다 — 서버가 창과 같은 목록으로 고친 것을 맞춰 본다.
      let response: Response
      try {
        response = await fetch('/api/writer/breakdown-recheck', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ projectId, ops, ...(kept.length ? { kept } : {}) }),
        })
      } catch (err) {
        console.error('[producer-store] applyRecheck request lost:', err)
        releaseAction(actionKey)
        if (useProjectStore.getState().projectId !== projectId) return fail('Could not update the list. Please try again.')
        return unknownOutcome()
      }
      const body = (await response.json().catch(() => null)) as { cast?: unknown; backgrounds?: unknown; newIds?: unknown; code?: unknown } | null
      if (useProjectStore.getState().projectId !== projectId) return fail('Could not update the list. Please try again.')
      if (!response.ok || !body || !Array.isArray(body.cast) || !Array.isArray(body.backgrounds)) {
        releaseAction(actionKey)
        // 서버가 까닭을 말하지 않은 실패(500 · 깨진 답)는 반영했는지 모른다.
        if (response.status >= 500 || (response.ok && !body?.code)) return unknownOutcome()
        // 다른 창에서 먼저 반영했으면 저장된 목록을 다시 읽는다 — 다시 연 창이 옛 목록에서 시작하지 않게.
        const listMoved = body?.code === 'list_changed' || body?.code === 'already_listed' || body?.code === 'name_taken'
        if (listMoved) await get().loadProject()
        return fail(
          body?.code === 'list_changed'
            ? 'The list changed in the meantime. Open the re-check again.'
            : body?.code === 'already_listed'
              ? 'A name you added is already in the list. Open the re-check again.'
              : body?.code === 'name_taken'
                ? 'A new name is already used by another row. Open the re-check again.'
                : body?.code === 'breakdown_closed'
                  ? 'Making the images has already started, so the list cannot be changed here.'
                  : 'Could not update the list. Please try again.',
        )
      }
      const newIds = Array.isArray(body.newIds) ? body.newIds.filter((id): id is string => typeof id === 'string') : []
      set((state) => ({
        cast: body.cast as CastMember[],
        backgrounds: body.backgrounds as BackgroundSource[],
        recheckNewIds: [...new Set([...state.recheckNewIds, ...newIds])],
      }))
      return { ok: true }
    } catch (err) {
      console.error('[producer-store] applyRecheck failed:', err)
      releaseAction(actionKey)
      return fail('Could not update the list. Please try again.')
    }
  },

  saveAndHandoff: async (options) => {
    if (isDemoSession()) return false
    const { storyText, projectSettings, cast, backgrounds } = get()
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return false

    // 핸드오프 하드게이트 — UI 버튼 비활성화뿐 아니라 모든 진입 경로(writer 재실행 제안 승인 등)에서
    //   동일하게 강제한다. 게이트(스토리/설정/캐스트/배경) 미충족이면 writer 를 시작하지 않는다.
    const gate = evaluateProducerGate({
      settings: normalizeProducerSettings(projectSettings),
      storyReady: get().storyReady,
      cast,
      backgrounds,
      styleAnchorKey: get().styleAnchorKey,
      locale: useLocaleStore.getState().locale,
      preserveScript: get().preserveScript,
    })
    if (!gate.canHandoff) {
      // gate.hardMissing[].label 은 src/lib/producer-gate.ts(범위 밖)가 하드코딩한 한국어 —
      //   래퍼 문장만 번역하고 목록 자체는 그대로 통과(ko 사용자는 회귀 없음, en 은 래퍼만 개선).
      set({
        error: translate(
          useLocaleStore.getState().locale,
          'Required items are empty before handoff: {fields}',
          { fields: gate.hardMissing.map((i) => i.label).join(', ') },
        ),
      })
      return false
    }

    // 연타 방어(#double-fire) — 핸드오프는 writer 파이프라인을 발사한다. 두 번 나가면 같은
    //   프로젝트에 실행이 겹친다. 버튼 disabled 와 별개인 최종 방어선.
    //   게이트 *뒤*에 둔다: 게이트 거절은 빠른 로컬 실패라, 앞에 두면 사용자가 빈 칸을 채우고
    //   바로 다시 눌렀을 때 아직 닫힌 창에 막힌다.
    const actionKey = `producer:handoff:${projectId}`
    if (!claimAction(actionKey)) return false

    set({ syncing: true, error: null, lastHandoffGated: false })
    let gated = false

    // 시간측정: 핸드오프 클릭 시각을 기록 → artist 가 "이미지 생성 가능"까지의 end-to-end 를 계산.
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.setItem(`handoffStartedAt:${projectId}`, String(Date.now()))
      } catch {}
    }

    try {
      const producerSettings = normalizeProducerSettings(projectSettings)
      const producerSourceHash = computeProducerSourceHash({
        storyText,
        settings: producerSettings,
        cast,
        backgrounds,
      })
      const supabase = createClient()
      const { error } = await supabase
        .from('projects')
        .update({
          story_text: storyText,
          settings: producerSettings,
        })
        .eq('id', projectId)

      if (error) throw error
      // Director 의 이미지·영상 틀이 새로고침 없이 이 포맷을 따르게(2026-09-30).
      useProjectFormatStore.getState().setFormat(producerSettings.format ?? null)

      // writer 파이프라인 백그라운드 시작 — 단일 생산자(§3 일원화). S0~L5 텍스트 단계가
      //   DB scenes/characters/locations/shots 를 채워 artist/director 가 읽는다(persist_manifest).
      //   옛 generate-scenes 는 제거됨. 2분 가량 걸리므로 await 하지 않음(fire-and-forget).
      try {
        // 대본 그대로 쓰기는 길이를 보내지 않는다 — Writer 가 대본 길이로 정한다(2026-10-09 오너 "영상 길이 제한을 없애줘").
        const runtimeSeconds = writerRuntimeSeconds(projectSettings.playtime, get().preserveScript)

        // producer-story-gate §3: 확정 장르(완성형) + 캐스트 계약 조립.
        //   slug 는 producer 가 부여(생성 후 불변). writer 는 이를 seed 로 받아 s0/s2 를 생략한다.
        // 손대지 않은 트리트먼트 카드는 싣지 않는다 — Writer 가 자기 인물 · 장소로 채운다(2026-10-02 시안 v04).
        const handoffCards = cardsForHandoff({ cast, backgrounds })
        const castContract = castContractOf(handoffCards.cast)
        const backgroundContract = backgroundContractOf(handoffCards.backgrounds)
        const genre = genreContractOf(projectSettings)

        // 트리트먼트 초안(2026-10-02 시안 v04) — 만들 때 이미 앞단을 돌려 확정을 기다리는 실행이 있으면 새로 시작하지 않고
        //   그 실행에 지금 Producer 값을 실어 이어 간다(넘김 = 트리트먼트 확정). 초안이 실패해 사라졌으면 처음부터 시작한다.
        const requestStart = (continueDraft: boolean) => fetch('/api/writer/start', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            projectId,
            ...(continueDraft ? { continueDraft: true } : {}),
            story: storyText,
            // #script-preserve: 사람이 고른 보존 결정(true 일 때만 실린다).
            ...(get().preserveScript === true ? { preserveScript: true } : {}),
            ...(options?.rerun === true ? { rerun: true } : {}),
            ...(options?.rerun === true
              ? {
                  chatHistory: useGlobalChatStore
                    .getState()
                    .messages.slice(-200)
                    .map((message) => ({
                      stage: message.stage,
                      role: message.role,
                      content: message.content,
                      created_at: null,
                    })),
                }
              : {}),
            // 누구나 V1 — 관리자 엔진 고르기를 뺐고 브라우저에 남은 예전 선택(V2)은 읽지 않는다(2026-12-01 오너 "V2는 앞으로 폐기").
            writerEngine: 'v1',
            runtimeSeconds,
            genre,
            cast: castContract,
            producerSourceHash,
            backgrounds: backgroundContract,
          }),
        })
        // Artist [만들기] · 산문 확정 뒤 콘티(O1)는 확정한 산문 초안을 늘 이어 간다(산문 확정이 화면의 초안 표시를 내렸어도).
        const continueDraft = options?.artistGate === true || options?.conti === true || (useProjectStore.getState().treatmentDraft && options?.rerun !== true)
        let writerResponse = await requestStart(continueDraft)
        if (continueDraft && writerResponse.status === 409) {
          const body = await writerResponse.clone().json().catch(() => ({}))
          if (body?.code === 'writer_draft_missing' && body?.status !== 'running') writerResponse = await requestStart(false)
        }
        if (writerResponse.status === 409) {
          const body = await writerResponse.json().catch(() => ({}))
          // 완료된 Writer 재실행은 반드시 별도 동의 후에만 허용한다. 첫 409에서
          // 연타 방어 창을 즉시 열어 승인 버튼이 곧바로 새 요청을 보낼 수 있게 한다.
          if (body?.code === 'writer_rerun_confirmation_required') {
            releaseAction(actionKey)
            // 제안 카드는 챗 스트림 발화 → 프로젝트 콘텐츠 언어(#i18n-content-voice).
            const voice = contentLocale()
            useGlobalChatStore.getState().offerPendingProposal(
              createPendingProposal({
                stage: 'producer',
                kind: 'producerWriterRerunRequest',
                target: 'Writer rerun',
                action: translate(voice, WRITER_RERUN_CONSENT_TEXT),
                impact: [
                  translate(voice, "The current Writer scene/shot story and chat history go into the new Writer input."),
                  translate(voice, 'The current Producer story, settings, cast, and background decisions are passed along too.'),
                  translate(voice, 'Re-running can take a long time. Nothing generates until you approve.'),
                ],
                payload: { rerun: true },
              }),
            )
            set({ syncing: false, error: null })
            return false
          }
          // throw 는 error 배너(크롬)로 흐른다 → UI 언어.
          const uiLocale = useLocaleStore.getState().locale
          const staleFields = (Array.isArray(body?.changed) ? body.changed : []).map((field: string) => translate(uiLocale, DRAFT_BASIS_LABEL[field] ?? field)).join(', ')
          const status =
            body?.code === 'treatment_draft_stale'
              ? fixKoreanParticles(translate(uiLocale, 'The treatment was written before {fields} changed. Rewrite it with the current values in the scene story, or change them back, then hand over.', { fields: staleFields }), [staleFields])
              : body?.code === 'scene_story_proposal_pending'
              ? translate(uiLocale, 'Apply or discard the rewrite versions or the AI proposal before handing over to Writer.')
              : body?.code === 'writer_draft_missing'
                ? translate(uiLocale, 'Writer is still writing the treatment. You can hand over once it is ready.')
                : body?.code === 'writer_gate_pending'
              ? translate(uiLocale, 'The current scene story draft is ready. Confirm it or request changes in the scene story on the Producer screen.')
              : body?.code === 'writer_run_active'
                ? translate(uiLocale, 'Writer is already running. Check progress in the Writer tab.')
                : translate(uiLocale, 'Writer start was rejected (HTTP 409)')
          throw new Error(status)
        }
        if (!writerResponse.ok) {
          let detail = writerResponse.statusText
          let code: unknown = null
          try {
            const body = await writerResponse.json()
            detail = body?.error ?? detail
            code = body?.code
          } catch {}
          // 올린 레퍼런스 그림을 적지 못해 서버가 멈췄다(2026-10-27) — 화면 언어로 다시 누르라고 알린다(다시 누르면 다시 적는다).
          if (code === 'reference_image_failed') throw new Error(translate(useLocaleStore.getState().locale, 'Could not attach the uploaded reference pictures. Please try again.'))
          throw new Error(`writer start failed: ${detail}`)
        }
        // 서버가 씬 스토리 확정 단계(#s3-gate)로 시작했으면 확정은 Producer 메인에서 한다(2026-10-01 오너).
        const started = (await writerResponse.json().catch(() => null)) as { sceneGate?: unknown } | null
        gated = started?.sceneGate === true
      } catch (writerErr) {
        throw writerErr
      }

      // 콘티(O1): 저장 단계는 산문 확정이 이미 conti 로 올렸다 — Artist 는 콘티의 [Artist로 가기]가 연다.
      if (options?.conti !== true) {
        const { error: stageError } = await supabase
          .from('projects')
          .update({
            // current_stage 는 MVP에서 "최고로 열린 단계"로 재사용한다.
            // Writer 시작 성공 후에만 DB unlock을 artist까지 올린다.
            current_stage: 'artist',
          })
          .eq('id', projectId)
        if (stageError) throw stageError
      }
      if (useProjectStore.getState().projectId !== projectId) return false

      useProjectStore.getState().unlockThrough(options?.conti === true ? 'conti' : 'artist')
      // Writer 가 시작됐고 DB 단계도 넘어갔다 — 이 순간부터 Producer 는 잠긴다(새 프로젝트만 새로 시작).
      useProjectStore.getState().lockProducer()
      // 확정 단계가 있으면 Producer 화면에 머문다(씬 스토리 확인·수정·확정 뒤 Writer 로).
      //   Artist [만들기](리뉴얼 1차)는 Artist 에 머문다 — Storyboard 는 [완료하기]가 연다.
      if (!gated && options?.artistGate !== true && options?.conti !== true) useProjectStore.getState().setStage('writer')
      set({ syncing: false, lastHandoffGated: gated })
      return true
    } catch (err) {
      if (useProjectStore.getState().projectId !== projectId) return false
      set({
        syncing: false,
        error: err instanceof Error ? err.message : 'Save failed',
      })
      return false
    }
  },

  loadProject: async () => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return
    // 재로드 중에는 이전 편집으로 예약된 자동저장이 끼어들지 않게 취소.
    cancelDraftSave()
    let finishOpening = () => {}
    const opening = { projectId, done: new Promise<void>((resolve) => { finishOpening = resolve }) }
    openingProject = opening

    try {
      const supabase = createClient()
      const { data: project } = await supabase
        .from('projects')
        // style_anchor_key/custom_style_anchor (#style-anchor-load 2026-08-23): 키를 픽커 로드
        //   (loadStyleAnchors)에만 실어 나르던 탓에, 프로젝트 전환(reset 이 키를 비움 + 전역
        //   카탈로그는 유지) 직후 "카탈로그 있음·키 null·storyReady" 창이 생겨 #style-timing
        //   자동 팝업이 저장된 스타일을 무시하고 재진입마다 다시 열렸다(webtoon_test 실측).
        //   보드 진실을 싣는 이 로드가 키도 storyReady 와 같은 set 으로 싣는다 — 창 자체가 없어진다.
        .select('story_text, settings, last_writer_run_id, producer_draft, style_anchor_key, custom_style_anchor')
        .eq('id', projectId)
        .single()

      // 캐스트는 characters 테이블이 단일 진실 (pull) — producer/writer/artist 공용.
      //   재진입 시 기존(producer·writer-origin 무관) 행을 카드로 복원.
      const { data: chars } = await supabase
        .from('characters')
        .select('id, character_id, name, role, entity_type, appearance, appearance_native, arc, motivation, origin')
        .eq('project_id', projectId)

      // 배경은 locations 테이블이 단일 진실 (pull) — producer/writer/artist 공용.
      const { data: locationRows } = await supabase
        .from('locations')
        .select('id, location_id, name, visual_description, visual_description_native, style_description, purpose, origin, user_edited, last_writer_run_id')
        .eq('project_id', projectId)

      if (project) {
        const dbBoard: ProducerBoardState = {
          storyText: project.story_text ?? '',
          // 이미 저장된 스토리가 있으면 "준비됨"으로 본다 — 핸드오프/재실행 버튼이
          //   storyReady 게이트에 막혀 비활성화되지 않도록 (writer 재실행 가능하게).
          storyReady: !!(project.story_text && project.story_text.trim().length > 0),
          settings: normalizeProducerSettings(project.settings as Partial<ProjectSettings>),
          cast: (chars ?? []).map((c): CastMember => ({
            localId: c.id as string,
            characterId: c.character_id as string,
            name: (c.name as string) ?? '',
            entityType: c.entity_type === 'object' ? 'object' : 'person',
            // 표시·편집은 유저 언어(appearance_native), 생성 base(EN)는 핸드오프 때 파생. draft 없는
            //   opencast(writer-origin) 인물이 외모를 영어로 표시하던 버그(2026-07-09). producer 인물은 draft(한국어) 우선.
            appearance: (c.appearance_native as string | null) ?? (c.appearance as string | null) ?? '',
            role: (c.role as string) ?? undefined,
            arc: (c.arc as CastArc) ?? undefined,
            motivation: (c.motivation as CastMotivation) ?? undefined,
            origin: c.origin === 'writer' ? 'writer' : 'producer',
            // DB 재로드 값은 파이프라인 산출(예: "미정")일 수 있어 보호 대상 아님.
            //   세션 내 카드 UI 편집 시에만 userEdited 가 true 로 올라간다.
            userEdited: false,
          })),
          backgrounds: (locationRows ?? []).map((location): BackgroundSource => {
            const origin = location.origin === 'writer' ? 'writer' : 'producer'
            return {
              localId: location.id as string,
              locationId: location.location_id as string,
              name: (location.name as string) ?? '',
              visualDescription: ((location.visual_description_native as string | null) ?? (location.visual_description as string | null) ?? (location.style_description as string | null) ?? ''),
              purpose: (location.purpose as string | null) ?? '',
              origin,
              userEdited: location.user_edited === true,
              stale: origin === 'writer' && !!project.last_writer_run_id && location.last_writer_run_id !== project.last_writer_run_id,
            }
          }),
        }

        // 핸드오프 전 세션에서 채운 보드는 producer_draft 에만 남는다 → 있으면 그걸로 복원.
        //   DB(characters/locations)에만 있는 writer-origin 카드는 이름 기준으로 합쳐 누락 없이 보여준다.
        const draft = parseProducerDraft((project as { producer_draft?: unknown }).producer_draft)
        const restored = mergeDraftWithDb(draft, dbBoard)
        // 이 프로젝트 자료를 다시 읽었다 — 늦은 비우기 막이를 푼다.
        loadedProjectId = projectId
        if (wipedProjectId === projectId) wipedProjectId = null
        set({
          storyText: restored.storyText,
          storyReady: restored.storyReady,
          preserveScript: restored.preserveScript ?? null,
          treatmentSyncedVersion: restored.treatmentSyncedVersion ?? null,
          projectSettings: restored.settings,
          cast: restored.cast,
          backgrounds: restored.backgrounds,
          styleAnchorKey:
            ((project as { style_anchor_key?: string | null }).style_anchor_key ?? '') || null,
          customStyleAnchor: parseCustomAnchorRow(
            (project as { custom_style_anchor?: unknown }).custom_style_anchor,
          ),
        })
      }
    } catch (err) {
      console.error('[producer-store] loadProject failed:', err)
    } finally {
      if (openingProject === opening) openingProject = null
      finishOpening()
    }
  },

  clearError: () => set({ error: null }),

  reset: () => {
    cancelDraftSave()
    // 읽어 둔 지금 프로젝트를 비우는 것(늦은 비우기)이면 다시 읽기 전까지 그 프로젝트 초안 저장을 막는다.
    const current = useProjectStore.getState().projectId
    if (loadedProjectId && loadedProjectId === current) wipedProjectId = current
    loadedProjectId = null
    set({
      storyText: '',
      storyReady: false,
      preserveScript: null,
      projectSettings: { ...DEFAULT_SETTINGS },
      cast: [],
      backgrounds: [],
      styleAnchorKey: null, // 카탈로그(styleAnchors)는 프로젝트 무관 — 유지
      customStyleAnchor: null, // 프로젝트 소속 — 반드시 비운다
      syncing: false,
      error: null,
      lastHandoffGated: false,
      treatmentSyncedVersion: null,
      recheckNewIds: [],
    })
  },
}))
