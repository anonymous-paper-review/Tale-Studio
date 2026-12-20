import { summarizeChatUsage, type ChatLlmUsage } from '@/lib/chat-trace'
import { create } from 'zustand'
import type { VideoModelKey, VideoResolution } from '@/lib/video-models'
import type { ContinueFrom, VideoMode } from '@/lib/director/video-modes'
import { createChatRequestSession, ChatResponseError } from '@/lib/chat-response'
import { runChatToolLoop } from '@/lib/chat-tools/loop'
import { writerInputRoute } from '@/lib/chat-harness'
import { executeProjectInspection } from '@/lib/chat-tools/inspect'
import { createChatToolExecutor, sameToolValue, type ToolResource } from '@/lib/chat-tools/executor'
import type { ArtistSourceSnapshot } from '@/lib/artist/source-snapshot'
import { createStudioToolResources } from '@/stores/chat-tool-bindings'
import { createStudioWorkflow } from '@/stores/chat-workflow-bindings'
import { DIALOGUE_EDIT_NOTE, chatToolReceipt, dialogueEditNote, guardChatToolReply, latestEdits, omitRepeatedToolEdits, requestsImageInspection, requestsSupportedChatEdit } from '@/lib/chat-tools/receipt'
import type { ToolCall, ToolMessage, ToolOutcome, ToolResult } from '@/lib/chat-tools/protocol'
import { STORYBOARD_EDIT_REFUSAL, toolCallAllowedOnStage } from '@/lib/chat-tools/protocol'
import { isImageModelKey } from '@/lib/image-models'
import { toast } from 'sonner'
import type { DialogueLine, StageId } from '@/types'
import type { PendingProposal } from '@/lib/pending-proposal'
import { createPendingProposal, combinePendingProposals, isApprovalUtterance, isCancellationUtterance, isDeferralUtterance } from '@/lib/pending-proposal'
import { useChatUiStore } from '@/stores/chat-ui-store'
import { detectScript, parseScript } from '@/lib/writer/script/parse'
import { useProjectStore } from '@/stores/project-store'
import { extractedChangesProducer, useProducerStore, type ExtractedSettings } from '@/stores/producer-store'
import { evaluateProducerGate } from '@/lib/producer-gate'
import { selectedProducerDialogueLanguage } from '@/lib/producer-dialogue-language'
import { fixKoreanParticles } from '@/lib/korean-particles'
import { coerceCardFill, matchImageUseAnswer, matchImageUseInText, matchYesNo, type CardFill, type ImageUseAnswer } from '@/lib/producer/image-role'
import { comicCutNotice } from '@/lib/producer/comic-script'
import { MAX_COMIC_PAGES, comicRewriteQuestion, comicStyleQuestion, imageBatchQuestion, matchBatchImageAnswer, matchComicAnswer, matchComicIntentInText, matchComicStyleAnswer, sortComicPages } from '@/lib/producer/comic-intake'
import { answersRestoredImageQuestion, characterPickOptions, imageRoleOptions, isImageQuestionId, matchCharacterPick, matchWriterBatch, matchWriterComicRewrite, matchWriterComicStyle, matchWriterImageUse, matchWriterStyleAttachment, styleAttachmentOptions } from '@/lib/producer/chip-answer'
import { CHAT_IMAGE_ROLE_CONSENT, CHAT_STYLE_CONFIRM_CONSENT, CHAT_STYLE_REQUEST_CONSENT, COMIC_ANALYSIS_CONSENT, CREATION_ANALYSIS_CONSENT, STYLE_PICKER_CONSENT } from '@/lib/style-facets/consent'
import type { PendingCreation } from '@/stores/pending-creation-store'
import { producerBusyKind, type BoardBusy } from '@/lib/producer/busy'
import { backgroundMentions, castMentions } from '@/lib/card-mention'
import {
  requireDefaultAppearanceKey,
  useArtistStore,
  type ArtistUpdate,
} from '@/stores/artist-store'
import {
  useDirectorCanvasStore,
  serializeDirectorCanvasContext,
  videoLimitRefusal,
  videoModeRefusal,
  type DirectorCanvasUpdate,
} from '@/stores/director-store'
import { videoModeRefusalText } from '@/lib/generation-quota-toast'
import { isShotData, isVideoData, type DirectorNode, type VideoOverride } from '@/types/director'
import { directorHasFinishedVideo, type DirectorShotState } from '@/lib/director/shot-state'
import { editorHandoverView, type RemakeResult } from '@/lib/director/editor-handover'
import { useWriterStore, type WriterChatUpdate } from '@/stores/writer-store'
import {
  buildScriptLines,
  resolveLineRefs,
  serializeWriterScriptContext,
} from '@/lib/script-lines'
import { matchHandoffIntent, nextStepAction, resolveDirectorHandoffIntent, type HandoffSpec } from '@/lib/handoff-intent'
import { loadDirectorReadiness } from '@/lib/director-readiness-loader'
import type { DirectorReadinessReport } from '@/lib/director-readiness'
import { sceneGatePhase } from '@/lib/writer/scene-gate'
import { REWRITE_LEVELS, rewriteLevelOf, type RewriteLevel } from '@/lib/producer/scene-story-rewrite'
import type { ProseConditions } from '@/lib/writer/prose-conditions'
import { writerChatIntent } from '@/lib/prose/writer-chat'
import { answerToNextStep } from '@/lib/prose/next-answer'
import { paragraphLabel } from '@/lib/prose/paragraph-pick'
import { styleReturnCard, styleReturnRequest, versionStyleLabel } from '@/lib/artist/style-versions'
import { artistPropContextLines } from '@/lib/artist/props'
import { styleAnchorName } from '@/lib/style-anchor-name'
import { contiLockedAt, stageIndex } from '@/lib/stage-gate'
import { contiChatLocked } from '@/lib/writer/conti-lock'
import { useArtistVersionStore } from '@/stores/artist-version-store'
import { useWriterRoomStore } from '@/stores/writer-room-store'
import { restartWriterStatus } from '@/lib/writer/use-writer-status'
import { completeKoreanDialogue, dialogueHandoffTarget } from '@/lib/writer/dialogue-handoff'
import { roughRedrawCandidates, roughRedrawChangedScenes, roughRedrawOfferHere, roughVisibleState, type RoughVisibleState } from '@/lib/writer/chat-rough-redraw'
import { isStoryboardImageUpdate } from '@/lib/storyboard/chat-image-tool'
import { useBoardUiStore } from '@/features/writer/board-ui-store'
import { boardNodeNames } from '@/features/director/node-label'
import { currentDirectorText, directorShotRefs, directorTextEditLines, remakeTakeCosts, shotLabelOf, shotListLabel, splitDirectorTextEdits, textBoundShotIds, type DirectorTextEdit } from '@/lib/director/lumi-chat-runs'
import { answeredShotNumbers, askedBackShotNumbers, asksRemake, groundVideoRequest, namedShotNumbers, saysMakeIt, type VideoGrounding } from '@/lib/director/chat-video-targets'
import { addedShotNumberLines, directorSceneCast, placeDirectorChatShots } from '@/lib/director/chat-add-shot'
import { directorPendingContext, directorProgressLine, directorQuickChipOf, directorShotStatesNow, quickChipTargets, type DirectorQuickChip } from '@/lib/director/lumi-quick-chips'
import { activeJobsSnapshot } from '@/lib/generation-queue'
import { handoffToStage } from '@/lib/stage-nav'
import {
  loadLatestChatTrace,
  saveChatMessage,
  saveChatTrace,
  saveChatTracePatch,
} from '@/lib/chat-persistence'
import {
  choiceSuggestionMarker,
  isPersistedChatMarker,
  parseAttachmentMarker,
  parseChoiceSuggestionMarker,
  withAttachmentMarker,
} from '@/lib/chat-blocks'
import { isDemoSession, getDemoSnapshot, withDemoShare } from '@/lib/demo/context'
import { cannedFor } from '@/lib/demo/canned'
import { editorChatContext } from '@/lib/editor/chat-context'
import { useEditorStore } from '@/stores/editor-store'
import { handoffMarker } from '@/lib/chat-blocks'
import {
  buildChatTrace,
  createChatTraceId,
  type ChatGenerationJobTrace,
  type ChatTrace,
} from '@/lib/chat-trace'
import {
  pollGenerationJob,
  type GenerationJobReceipt,
  type GenerationJobObserver,
} from '@/lib/generation-jobs-client'
import { stripLegacyStageMarkers } from '@/lib/display-names'
// store 액션·순수 함수는 훅을 못 쓴다 — translate() + locale 직접 조회로 번역.
//   이 파일의 산출물은 전부 챗 스트림(발화·제안·알림)이라 UI 언어가 아니라 **프로젝트 콘텐츠
//   언어**를 따른다(#i18n-content-voice 2026-08-23) — 챗 응답(서버가 프로젝트 locale 강제)과
//   같은 대화창에서 언어가 섞이지 않게. 미조회 시 UI 언어 폴백은 contentLocale() 안에 있다.
import { translate } from '@/lib/i18n'
import { countText } from '@/lib/i18n/count-text'
import { contentLocale } from '@/lib/i18n/content'
import { parseAppLocale, type AppLocale } from '@/lib/locale'
import { useLocaleStore } from '@/stores/locale-store'
import {
  STAGE_LABEL,
  CHAT_HISTORY_WINDOW,
  CHAT_HISTORY_CHAR_BUDGET,
  HANDOFF_INVITE_NAVIGATE_MS,
  isBoardStage,
} from '@/lib/constants'

/** 잠긴 Producer 에 바꿔 달라고 했을 때의 답(2026-10-01 오너 "잠금을 풀 수 없게 해줘"). Storyboard 가 열려 Writer 콘티가 잠긴 뒤에는
 *  "장면과 대사는 Writer 에서"가 거짓이라 대사는 Storyboard · Director 에서 고친다고 한다(오너 2026-12-02 Writer 잠금 — 그 전에는 지금 말 그대로). */
function producerLockedReply(): string {
  return translate(
    contentLocale(),
    contiLockedAt(useProjectStore.getState().reachedStage)
      ? "Producer was confirmed when it went to Writer, so I didn't change it. To change it, start a new project. You can still edit dialogue in Storyboard and Director, and character and background pictures in Artist."
      : "Producer was confirmed when it went to Writer, so I didn't change it. To change it, start a new project. You can still edit scenes and dialogue in Writer, and character and background pictures in Artist.",
  )
}

export interface GlobalChatMessage {
  id: string
  stage: StageId
  role: 'user' | 'model'
  content: string
}

/**
 * 프로액티브 코파일럿 — 시스템이 먼저 거는 제안 (chat-proactive-copilot Phase 1).
 *   유저 입력 없이 채팅 패널에 actionable 버블로 표시된다. 한 번에 하나만 떠 있고,
 *   본문은 최초 제안 시 대화에 저장한다. `action`이 있으면 승인 버튼을 별도로 표시한다.
 *   나중에는 프로젝트별 보류 목록으로 옮기며, 명시적으로 다시 열기 전에는 재등장하지 않는다.
 *   비용이 드는 생성은 별도의 PendingProposal 승인 경로를 따른다.
 */
export interface ChatSuggestion {
  id: string
  stage: StageId
  content: string
  /** false면 dismiss(나중에) 버튼을 숨긴다 — 온보딩 인사처럼 넘길 필요 없는 제안. */
  dismissible?: boolean
  action:
    | { kind: 'navigate'; targetStage: StageId; label: string }
    | { kind: 'artist-refresh-look'; label: string }
    // 핸드오프(#handoff-to-chat) — 누르면 utterance 를 채팅에 그대로 입력해 보낸다.
    //   버튼이 직접 이동시키지 않는 이유: 타이핑 경로와 갈리면 두 벌을 유지해야 한다.
    | { kind: 'handoff'; utterance: string; label: string }
    | { kind: 'message'; utterance: string; label: string; answeringProducerQuestion?: boolean }
    // #s3-gate P3b: 씬 게이트 확정 버튼 — 클릭 시 /api/writer/scene-gate confirm (수정 요청은 게이트 패널이 주 경로)
    | { kind: 'confirmScenes'; label: string }
    // #p4-choices: 다중 선택지 — 클릭 = 그 문구를 채팅 입력(핸드오프 패턴, 직접 입력과 동일 경로)
    | { kind: 'choices'; options: Array<{ label: string; utterance: string }>; answeringProducerQuestion?: true }
    // 리뉴얼 1차 Writer — 적용 · 저장 뒤 "다음 단계로 넘어갈까요?"(ask) / "무엇을 더 해 볼까요?"(more) 카드(프로토타입 WP · WN).
    | { kind: 'writerNext'; step: 'ask' | 'more' }
    // 작품 스타일 기록(2026-10-28, 프로토타입 AY) — "이전 스타일로 돌아갈까요?": 버전마다 [v{n} · 스타일 불러오기], 없으면 [재생성하기].
    | { kind: 'artistVersions'; options: Array<{ n: number; label: string }>; regenerate: boolean }
    // Storyboard 채팅 고치기 뒤(2026-10-31 QA) — 글만 바뀌어 낡은 러프를 그 샷들만 다시 그린다. 누를 때만 그린다(채팅은 그림을 만들지 않는다).
    | { kind: 'roughRedraw'; projectId: string; shotIds: string[]; label: string }
    | null
  /** 새로고침으로 복원한 선택지는 표시 전용이며 action을 복원하지 않는다. */
  restoredChoices?: { options: string[] }
}

interface GlobalChatState {
  messages: GlobalChatMessage[]
  loading: boolean
  /** 직접 수정 팝업이 열려 있는 동안에만 채팅 입력을 막는다. */
  sceneStoryEdit: { projectId: string; mode: 'manual'; busy: boolean } | null
  beginSceneStoryEdit: (mode: 'manual' | 'ai') => boolean
  endSceneStoryEdit: () => void
  setSceneStoryEditBusy: (busy: boolean) => void
  sceneStoryRefresh: number
  refreshSceneStory: () => void
  sceneStoryProposalPending: { projectId: string; id: string | null } | null
  /** 산문 고치기 요청이 안 간 까닭(리드 2026-11-14 C) — 'pending' = 고치기 안이 [적용]을 기다려 새 말이 튕겼다. 부른 쪽이 쓴 글을 입력칸으로 되돌리는 데 읽는다. */
  reviseRefused: 'pending' | null
  syncSceneStoryProposal: (projectId: string, id: string | null) => void
  /** 마지막으로 적용 · 버린 수정안(디자이너 QA 1차 관찰 26) — 미리 보기를 다시 읽기 전에도 그 카드를 내린다(unresolvedSceneStoryProposal). */
  sceneStoryResolved: { projectId: string; id: string } | null
  /** 지금 정하는 중인 수정안(오너 2026-11-16) — 서버 답을 기다리는 동안만 있다. 채팅 [적용] · [적용 안 함]과 산문 상자 [적용] · [버리기]가 같이 읽어 함께 꺼진다. */
  sceneStoryResolving: { projectId: string; id: string } | null
  /** variantId — 다시 쓰기의 세 안 중 고른 안(2026-10-02 시안 v04). AI 수정안 하나면 비운다. */
  resolveSceneStoryProposal: (action: 'apply' | 'discard', proposalId: string, variantId?: string) => Promise<boolean>
  /**
   * Writer 산문 수정안을 적용하지 않는다(오너 2026-11-16 채팅 [적용 안 함] · 산문 상자 [버리기]) — 수정안을 버리고 채팅에 "적용하지 않았어요. 원래 글은 그대로예요."를 저장해 남긴다.
   * 다시 제안 · 바꿀 곳 없음 · 세 가지 안 버리기는 이 길이 아니라 resolveSceneStoryProposal('discard') 그대로다(이 말을 남기지 않는다). 버리지 못했으면 아무 말도 남기지 않는다.
   */
  declineProseProposal: (proposalId: string) => Promise<boolean>
  /** 바꿀 곳이 없었던 수정안(디자이너 QA 1차 #01)을 카드 없이 버리고 채팅에 한 줄 알린다. 수정안 하나에 한 번. */
  settleUnchangedSceneStoryProposal: (proposalId: string) => Promise<boolean>
  /** 산문 확정 창을 확정하지 않고 닫은 프로젝트([아니오] · X · Esc, 디자이너 QA 1차 #08) — 그 뒤 적용 · 저장은 다음 단계를 다시 묻지 않는다. */
  proseConfirmDeclined: string | null
  /** 산문 확정 창의 [아니오] · 닫기 — 아무것도 넘기지 않고 창을 닫으며 위 기록을 남긴다. 확정한 뒤 닫기는 closeConfirm 이다. */
  declineProseConfirm: () => void
  /** 다시 쓰기(시안 v04) — 정도 하나로 세 가지 안을 요청한다. 조건(리뉴얼 1차 Writer)을 주면 그 길이 · 장르 · 소재로 쓴다. */
  rewriteSceneStory: (level: RewriteLevel | null, conditions?: ProseConditions) => Promise<boolean>
  /** 리뉴얼 1차 Writer — 적용 · 저장 뒤 다음 단계를 묻는 카드(ask), 아니요면 할 일 버튼(more). */
  offerWriterNext: (step: 'ask' | 'more') => void
  /** 리뉴얼 1차 Writer [브레이크다운하기] 확정 — 산문을 잠그고 Artist 를 연다. 이동은 부른 쪽이 한다. */
  confirmProse: () => Promise<{ ok: boolean; code?: string }>
  /** 셋 다 별로 · 다시 만들기 — 지금 안들을 버리고 같은 정도로 다시 요청한다. */
  regenerateSceneStoryRewrite: (proposalId: string, level: RewriteLevel) => Promise<boolean>
  /** 트리트먼트 초안을 다 썼다고 채팅에 한 줄 남긴다(시안 v04). runKey(실행) 하나에 한 번, 넘기기 단추 없이. */
  announceTreatmentReady: (projectId: string, runKey: string) => boolean
  /** 리뉴얼 1차 Writer — 산문을 처음 열 때 Writer 의 첫 한 줄. 이 프로젝트 Writer 채팅이 비어 있을 때만 남긴다. */
  announceProseReady: (projectId: string, sceneCount: number, preserved: boolean) => boolean
  /** 시작 화면에서 만화 쪽을 그대로로 시작한 프로젝트면 Writer 산문이 나온 뒤 채팅에서 채팅 길과 같은 그림체 질문을 칩으로 묻는다(2026-11-11 오너).
   *  물었으면 true. 이미 답했거나 확정했거나 서버가 물을 쪽이 없다고 하면(다듬기 · 만화 아님 · 그림체 있음) 묻지 않는다. */
  offerStartComicStyle: (projectId: string) => Promise<boolean>
  /** 트리트먼트에 미리 보이는 안(v1 · v2 · v3). 채팅 카드와 트리트먼트가 같은 값을 읽는다. */
  sceneStoryVariantPreview: { projectId: string; proposalId: string; variantId: string } | null
  previewSceneStoryVariant: (proposalId: string, variantId: string) => void
  /** 적용한 안 되돌리기 · 그대로 두기. */
  resolveSceneStoryUndo: (action: 'undo' | 'keep', undoId: string) => Promise<boolean>
  recoveryProgress: 'continue' | 'retry' | null
  error: string | null
  /** 마지막 채팅 요청의 입력·출력·적용 경계 계측. 화면 하단에 표시한다. */
  lastTrace: ChatTrace | null
  suggestion: ChatSuggestion | null
  dismissedSuggestionIds: string[]
  pendingProposal: PendingProposal | null
  /** #script-preserve: 대본 보존 질문에 답하기 전까지 붙들어 둔 턴 — 결정이 나면 숨은 요청으로 모델에 이어 보낸다. */
  scriptPreserveHeld: ScriptPreserveHeld | null
  /** #image-to-artist: 올린 그림의 쓰임새(인물·배경·참고)를 답하기 전까지 붙들어 둔 턴. 장마다 묻고 다 답하면 한꺼번에 처리한다. */
  imageRoleGate: ImageRoleGate | null
  /** 만화 원고 받기(2026-10-09): 여러 장을 올렸을 때 한 번에 묻는 질문(만화 그대로 · 그림마다 · 모두 참고)에 답하기 전까지 붙들어 둔 턴. */
  imageBatchGate: ImageBatchGate | null
  /** 새 프로젝트가 넘긴 일을 하는 중인 프로젝트 — 그동안 보드의 트리트먼트 쓰기 단추를 숨긴다(카드를 채운 뒤 바로 쓴다). */
  creationPlanFor: string | null
  /** 만화를 대본으로 옮기지 못했을 때 다시 옮길 거리(같은 쪽 · 같은 동의 · 이어서 할 일). */
  comicRetry: ComicRetry | null
  /** 만화를 고른 뒤 그림체(만화 그림체로 고정 · 실사 등으로 각색)를 묻는 중 — 답하면 옮기기를 시작한다(2026-10-09 오너). rewriteDraft = 옮긴 뒤 산문 초안을 새로 쓴다. */
  comicStyleGate: { images: ChatImageInput[]; plan?: ImageRoleGate; rewriteDraft?: boolean } | null
  /** 확정 전 Writer 화면에서 만화를 고른 뒤 산문을 만화로 다시 쓸지 묻는 중(2026-11-10 오너) — 다시 쓰기면 그림체 질문으로, 참고로만이면 참고 자료로 보낸다. */
  comicRewriteGate: ComicRewriteGate | null
  /** 시작 화면에서 만화 쪽을 그대로로 시작한 프로젝트 — Writer 채팅에서 시작 때 올린 쪽으로 그림체(고정 · 각색 · 그만두기)를 묻는 중(2026-11-11 오너). */
  startComicStyleGate: { projectId: string; page: ChatImageInput } | null
  /** 채팅 모델이 첨부 그림을 그림체로 쓰자고 해 묻는 중(2026-10-10 오너 결정) — 답하면 같은 길(runMaterialPlan)로 정하고, 다른 말이면 내린다. */
  styleAttachmentGate: { projectId: string; image: ChatImageInput } | null
  /** Director 에서 Lumi 가 영상을 되물은 중(재검토 b 보통 A · 낮음 3) — 목록이면 같은 단계에서 "응 · 좋아 · yes"일 때 그 목록 그대로 만들고,
   *  번호를 물었으면 다음 말의 "3번" · 맨 숫자를 샷 번호로 읽는다. 다른 말이면 버린다. */
  /** named — 그 부탁에서 사람이 번호로 댄 샷(영상이 있어도 다시 만들기로 새 Take 를 만든다, 리드 11/14). */
  directorVideoAsk: { projectId: string; shotIds: string[]; remake?: boolean; named?: string[]; fixes?: Record<string, DirectorVideoFix> } | { projectId: string; numbers: true; remake?: boolean; change?: string; intent?: DirectorVideoFixIntent } | null
  /** 샷 상세 영상 고치기가 Lumi 에게 보낸 그 부탁의 설정(고른 모델 · 해상도 · 보던 Take, 검토 rev-director 2번) — 그 답을 처리할 때 한 번 쓰고 비운다. */
  directorVideoFixIntent: DirectorVideoFixIntent | null
  /** 그림에서 그림체를 정하는 중인 프로젝트(매체 고르기 · 저장) — 그동안 스타일 선택 창을 자동으로 띄우지 않는다. */
  styleSettingFor: string | null
  /** Producer 본문을 막고 로딩 원을 보일 일 — 새 프로젝트가 넘긴 일 · 만화 옮기기(2026-10-09 오너, lib/producer/busy.ts). */
  boardBusy: BoardBusy | null
  deferredProposals: PendingProposal[]
  deferredSuggestions: ChatSuggestion[]
  recordedSuggestionIds: string[]
  executingProposalIds: string[]
  cancelledProposalIds: string[]
  /** 크로스스테이지 완료 알림 배지 카운트 (chat-proactive-copilot Phase 2). 사이드바가 읽는다. */
  stageBadges: Partial<Record<StageId, number>>
  /** 핸드오프 성공 후 이동할 경로 — 라우팅은 컴포넌트 몫이라 GlobalChat 이 소비하고 비운다. */
  pendingNavigatePath: string | null
  workflowNavigation: { projectId: string; stage: StageId } | null
  finishWorkflowNavigation: (arrived: boolean) => void
  directorHandoff: { id: string; projectId: string; phase: 'checking' | 'waiting' | 'navigating'; notice?: string } | null
  /** 다음 단계 버튼·채팅 넘김이 연 확인 창(2026-10-01 오너). producerLock = Writer 로 넘기기 전 확정(넘기면 Producer 잠금),
   *  directorReadiness = 준비가 덜 된 샷 목록과 "그래도 진행". Writer→Artist·Director→Editor 는 창이 없다. */
  handoffConfirm: HandoffConfirm | null
  /** 단계 화면 오른쪽 위 "다음 단계" 버튼 — 버튼 = 넘김 문장 타이핑. 확인 창이 필요한 넘김은 창을 먼저 연다. */
  requestNextStep: () => Promise<void>
  /** 채팅 승인 카드(Writer 첫 넘김)의 승인 버튼 — 바로 승인하지 않고 같은 확정 창을 연다. */
  openProducerLock: (proposalId?: string) => void
  /** Producer 확정 창의 "확정하고 넘기기" — 넘김 문장을 채팅에 남기고 Writer 를 시작한다(카드에서 열었으면 그 카드를 승인). */
  confirmProducerLock: () => Promise<void>
  /** Director 준비 창의 "그래도 진행" — 준비가 덜 된 샷이 있어도 Director 로 넘긴다. */
  proceedToDirectorAnyway: () => Promise<void>
  /** Editor 넘기기 창(D8)의 [○ 빼고 넘기기] — 영상 있는 샷만 Editor 로 넘긴다(Editor 는 영상 있는 샷만 컷으로 만든다). */
  proceedToEditorWithVideos: () => Promise<void>
  /** Editor 넘기기 창(D8)의 [다시 만들기] — 그 샷의 영상을 만들기 시작하고 창은 그대로 둔다(이미지가 없으면 이미지부터).
   *  시작했는지, 못 했으면 왜인지 돌려준다 — 창이 그 줄에 까닭을 보인다. */
  remakeMissingVideo: (shotNodeId: string) => Promise<RemakeResult>
  /** 확인 창 닫기("더 고칠게요"·"채우러 가기") — 아무것도 넘기지 않는다. */
  closeHandoffConfirm: () => void
  /** Editor 넘기기 창(D8)의 [바꾸기] — 창을 닫고 그 샷 상세를 영상 탭(Take 고르기, ★ 최종)으로 연다. 노드 보기는 왼쪽 패널,
   *  스토리보드 보기는 팝업이 같은 샷 상세를 따른다. 고른 뒤 [다음: Editor로]를 다시 누르면 된다. */
  changeHandoverTake: (shotNodeId: string) => void
  /** 씬 스토리 확정(2026-10-01 오너 — 확정 단계는 Producer 메인). 성공하면 나머지 생성이 이어지고 Writer 화면으로 간다.
   *  null = 이미 보내는 중(두 번 누름) — 아무 안내도 하지 않는다. */
  confirmSceneGate: () => Promise<boolean | null>
  /** 씬 스토리 수정 요청 — 초안을 다시 쓰고 다시 확정을 기다린다. */
  reviseSceneGate: (feedback: string) => Promise<boolean>
  requestDirectorHandoff: (mode: 'check' | 'move' | 'whenReady', resumeId?: string) => Promise<void>
  resumeDirectorHandoff: () => Promise<void>
  confirmDirectorHandoff: (projectId: string, pathname: string) => void
  failDirectorHandoff: () => void
  /** loadMessages 가 이 프로젝트로 완료됨(성공·실패 불문) — hydrate 는 suggestion 슬롯을
   *  통째로 덮어쓰므로, 로드 전에 띄운 프로액티브 제안(프로듀서 웰컴 등)은 소리 없이 지워진다.
   *  제안을 띄우는 쪽은 이 마커를 기다려야 한다(#welcome-race 2026-08-23). */
  messagesLoadedProjectId: string | null

  loadMessages: (projectId: string) => Promise<void>
  /**
   * attachments.imageUrls: 판독용 슬라이스 URL — 이번 턴 LLM 호출에만 실린다.
   *   히스토리는 DB 에서 텍스트로 재조립되므로 다음 턴에 자연히 빠진다.
   * attachments.thumbUrls: 스레드에 남길 원본 URL — 본문 마커로 영속화되어 새로고침 후에도
   *   "이 턴에 뭘 올렸는지"가 보인다. LLM 히스토리에서는 제거된다(URL 은 모델에 무의미).
   */
  sendMessage: (
    content: string,
    /** images: 보낸 그림(조각 · 원본) — 모델이 짚은 조각을 그 그림의 원본으로 되돌릴 때 쓴다. */
    attachments?: { imageUrls?: string[]; thumbUrls?: string[]; images?: ChatImageInput[] },
    /** consentedHandoff: 명시적 핸드오프 버튼("Writer 호출하기")에서 온 호출 — 버튼이 곳 동의라
     *  승인 카드를 다시 띄우지 않고 바로 실행한다(D12, 2026-08-31 오너). */
    /** acceptIncomplete: Director 준비 창에서 "그래도 진행"을 고른 넘김 — 준비가 덜 된 샷이 있어도 막지 않는다(Writer 미완료는 그대로 막는다). */
    /** acceptMissingVideos: Editor 넘기기 창(D8)을 지난 넘김 — 영상 없는 샷이 있어도 창을 다시 열지 않는다. */
    /** askOnly: 문단을 붙인 채 보낸 물음(오너 2026-11-14 B ①) — Writer 산문 고치기 길을 타지 않고 AI 가 답한다. */
    opts?: { consentedHandoff?: boolean; stageOverride?: StageId; silentUser?: boolean; cardFill?: CardFill; acceptIncomplete?: boolean; acceptMissingVideos?: boolean; answeringProducerQuestion?: boolean; askOnly?: boolean },
  ) => Promise<void>
  /** 진행 중인 LLM 응답 중단 (#oiioii-chat) — Stop 버튼. 대기 중이 아니면 no-op. */
  stopGeneration: () => void
  /** LLM 을 태우지 않는 로컬 문답 한 쌍 — 실행 중 가드 등 결정론 즉답(#run-chat-gate). DB 에도 남긴다. */
  appendLocalExchange: (stage: StageId, userText: string, modelText: string) => void
  /** 사람이 한 말만 남긴다(답은 나중에 — 예: 산문 수정안이 오면 Writer 화면이 "고쳐 봤어요"를 남긴다). */
  appendLocalUser: (stage: StageId, userText: string) => void
  /** D8 Lumi 알림 카드 단추(11/13 시안, 오너 2026-11-14 "추천대로") — 누른 단추 글을 채팅에 남기고 그 샷들 영상을 바로 만든다(Take 셈 · 말로 부탁한 영상과 같은 길). */
  /** 알림 카드 단추 — 누른 말을 채팅에 남기고 그 샷 영상을 Take 를 세어 바로 만든다. remake 면 [다시 만들기](가장 최근 Take 설정 이어받기). */
  startDirectorVideos: (shotIds: string[], userText: string, opts?: { remake?: boolean }) => Promise<void>
  /** preempt: 떠 있는 제안(선택지 등)을 밀어내고 이 제안을 세운다 — 핸드오프처럼 "지금이 그 순간"인 것만. */
  offerSuggestion: (suggestion: ChatSuggestion, opts?: { preempt?: boolean }) => void
  /** implicit: 유저가 다른 말을 해서 내려간 것 — id 를 기록하지 않아 나중에 다시 뜰 수 있다. */
  dismissSuggestion: (opts?: { implicit?: boolean }) => void
  offerPendingProposal: (proposal: PendingProposal) => boolean
  cancelDeferredProposal: (id: string) => void
  deferPendingProposal: (id?: string) => void
  restorePendingProposal: (id: string) => boolean
  deferSuggestion: () => void
  restoreSuggestion: (id: string) => boolean
  /** 보드가 [러프 다시 그리기]를 실제로 그리기 시작했다 — 그 프로젝트 · 그 샷들의 카드를 내린다(2026-11-02 리뷰 L7). */
  settleRoughRedraw: (projectId: string, shotIds: readonly string[]) => void
  dismissPendingProposal: (id?: string) => void
  /** #script-preserve: 붙여 넣은 글이 대본이면 그 글을 그대로 스토리로 두고 "그대로 보존할까요" 카드를 띄운다. 대본이 아니면 false(종전 경로). */
  offerScriptPreserve: (text: string, opts?: { traceId?: string; held?: ScriptPreserveHeld }) => boolean
  /** #script-preserve: 카드를 내리고 결정을 "참고 자료(각색)" 로 기록한다. */
  declineScriptPreserve: () => void
  /** #image-to-artist: 올린 그림의 쓰임새를 정한다 — 말이 분명하면 바로, 아니면 장마다 선택지로 묻는다. 그림이 없으면 false. */
  offerImageRoles: (images: ChatImageInput[], opts: { typed: string; msg: string }) => boolean
  /** 새 프로젝트 화면에서 고른 대로 이어서 한다 — 그림 카드 · 그림체 · 원작(대본 · 만화) 채우기 뒤 트리트먼트(2026-10-09 오너). 묻지 않는다. */
  runCreationPlan: (plan: PendingCreation) => Promise<void>
  /** 스타일 선택 창의 "내 그림체 올리기"로 올린 그림을 그림체로 쓴다 — 채팅의 "그림체"와 같은 규칙(2026-10-10 오너).
   *  stage = 말풍선 · 안내를 남길 채팅 단계(기본 producer). Artist 스타일 창은 artist 로 부른다(2026-10-27 디자이너 QA 1차 관찰 49). */
  applyUploadedStyle: (image: ChatImageInput, opts?: { stage?: StageId }) => Promise<void>
  approvePendingProposal: (id?: string) => Promise<boolean>
  /** 백그라운드 생성 완료 통지 — 다른 stage에 있을 때만 배지 bump + 스로틀된 채팅 메시지. */
  notifyCompletion: (stage: StageId, label: string) => void
  /** 생성 트리거 실패 통지 — 사유를 채팅에 남긴다 (#double-fire). 완료와 달리 즉시. */
  notifyActionError: (stage: StageId, label: string, message: string) => void
  /** 완성된 상태 행(⚠/✓ prefix 포함)을 그대로 채팅에 남긴다 — 문구를 호출부가 정할 때. */
  notifyIssue: (stage: StageId, content: string) => void
  clearStageBadge: (stage: StageId) => void
  clearError: () => void
  reset: () => void
}

type SavedConversationState = Pick<GlobalChatState, 'pendingProposal' | 'deferredProposals' | 'deferredSuggestions' | 'dismissedSuggestionIds' | 'recordedSuggestionIds' | 'suggestion' | 'cancelledProposalIds'>
// 늦은 비우기 막이(QA 2026-11-03 밤 유실 점검): 화면이 읽어 둔 지금 프로젝트의 채팅 기억을 store 비우기(reset)가 늦게 비우면,
//   그 프로젝트 채팅을 다시 읽기 전에는 이 브라우저에 저장해 둔 기억을 덮지 않는다 — 빈 채팅에서 무엇이든 하면 빈 기억이 답을 기다리던
//   승인 카드 · 미뤄 둔 제안 · 닫은 제안 기록을 덮었다. 저장해 둔 기억이 없으면 잃을 것이 없어 막이를 풀고 쓴다.
//   다른 프로젝트로 바꾸며 비우는 것은 막지 않는다. 약속: tests/chat/late-reset-memory.test.ts
let conversationProjectId: string | null = null
let wipedConversationProjectId: string | null = null
function persistConversationState(state: SavedConversationState, projectId = useProjectStore.getState().projectId): void {
  if (!projectId) return
  if (projectId === wipedConversationProjectId) {
    if (storedConversationExists(projectId)) return
    wipedConversationProjectId = null
  }
  writeConversationState(state, projectId)
}
function storedConversationExists(projectId: string): boolean {
  if (typeof localStorage === 'undefined') return false
  try { return localStorage.getItem(`tale:chat-actions:${projectId}`) !== null } catch { return false }
}
/** 저장된 기억에 합쳐 쓰는 길(지금 store 가 아닌 저장본 기준)은 늦은 비우기 막이를 거치지 않는다. */
function writeConversationState(state: SavedConversationState, projectId: string): void {
  if (typeof localStorage === 'undefined') return
  const { pendingProposal, deferredProposals, deferredSuggestions, dismissedSuggestionIds, recordedSuggestionIds, suggestion, cancelledProposalIds } = state
  try { localStorage.setItem(`tale:chat-actions:${projectId}`, JSON.stringify({ pendingProposal, deferredProposals, deferredSuggestions, dismissedSuggestionIds, recordedSuggestionIds, suggestion: suggestion?.action?.kind === 'choices' || suggestion?.restoredChoices ? null : suggestion, cancelledProposalIds })) } catch { /* 대화 자체는 서버에 남는다. */ }
}
function loadConversationState(projectId: string): Partial<SavedConversationState> {
  if (typeof localStorage === 'undefined') return {}
  try {
    const value = JSON.parse(localStorage.getItem(`tale:chat-actions:${projectId}`) ?? 'null')
    if (!value || !Array.isArray(value.deferredProposals) || !Array.isArray(value.deferredSuggestions)) return {}
    return value
  } catch { return {} }
}

/** 채팅이 알아듣는 스타일 이름 — 카탈로그의 한국어 · 영어 이름과 직접 올린 그림체 이름("실사로 돌아가고 싶어"). */
function artistStyleNames(): string[] {
  const producer = useProducerStore.getState()
  return [
    ...producer.styleAnchors.flatMap((anchor) => [anchor.label, styleAnchorName(anchor, 'en')]),
    ...(producer.customStyleAnchor?.label ? [producer.customStyleAnchor.label] : []),
  ]
}

/** "이전 스타일로 돌아갈까요?" 카드(프로토타입 AY) — 버전 기록을 새로 읽고, 이전 버전마다 불러오기(없으면 재생성하기). */
async function offerStyleReturn(get: () => GlobalChatState, projectId: string, said: string): Promise<void> {
  const locale = contentLocale()
  // 사람의 말은 바로 남긴다 — 기록을 다시 읽는 동안 말이 사라진 것처럼 보이지 않게.
  useGlobalChatStore.setState((state) => ({ messages: [...state.messages, { id: makeId(), stage: 'artist', role: 'user', content: said }] }))
  saveChatMessage(projectId, 'artist', 'user', said)
  const versionStore = useArtistVersionStore.getState()
  const fresh = await versionStore.refresh()
  if (useProjectStore.getState().projectId !== projectId) return
  const versions = fresh?.versions ?? (versionStore.projectId === projectId ? versionStore.versions : [])
  const completed = fresh?.completed === true || stageIndex(useProjectStore.getState().reachedStage) >= stageIndex('writer')
  const card = styleReturnCard({ versions, completed })
  if (card.kind === 'completed') {
    get().notifyIssue('artist', translate(locale, 'The style cannot be changed after Storyboard opens.'))
    return
  }
  const anchors = useProducerStore.getState().styleAnchors
  const options = card.kind === 'versions'
    ? card.versions.map((summary) => {
        const version = versions.find((item) => item.n === summary.n)
        const style = version ? versionStyleLabel(version, anchors, locale) : ''
        return { n: summary.n, label: translate(locale, 'Load v{n} · {style}', { n: summary.n, style }) }
      })
    : []
  const body = card.kind === 'versions'
    ? translate(locale, 'You can load an earlier version instead of remaking it. Loading it also switches the work style to that version.')
    : translate(locale, 'There is no earlier version yet. To make it in another style, regenerate it.')
  get().offerSuggestion({
    id: `artist-versions:${projectId}:${makeId()}`,
    stage: 'artist',
    content: `${translate(locale, 'Shall we go back to an earlier style?')}\n${body}`,
    dismissible: true,
    action: { kind: 'artistVersions', options, regenerate: card.kind === 'none' },
  }, { preempt: true })
}

function makeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function generationStatusOf(
  status: GenerationJobReceipt['status'],
): ChatTrace['generationStatus'] {
  if (status === 'queued') return 'queued'
  if (status === 'completed') return 'completed'
  if (status === 'failed') return 'failed'
  if (status === 'skipped') return 'skipped'
  if (status === 'deduped') return 'deduped'
  return 'timed_out'
}

function dialogueKey(line: DialogueLine): string {
  return `${line.characterId}\u0000${line.text}`
}

function deletedDialoguePreview(current: DialogueLine[], next: DialogueLine[]): string {
  const remaining = new Map<string, number>()
  for (const line of next) {
    const key = dialogueKey(line)
    remaining.set(key, (remaining.get(key) ?? 0) + 1)
  }

  const deleted: DialogueLine[] = []
  for (const line of current) {
    const key = dialogueKey(line)
    const count = remaining.get(key) ?? 0
    if (count > 0) {
      remaining.set(key, count - 1)
    } else {
      deleted.push(line)
    }
  }

  const previewLines = (deleted.length > 0 ? deleted : current.slice(next.length))
    .slice(0, 3)
    .map((line) => `${line.characterId}: "${line.text.slice(0, 80)}${line.text.length > 80 ? '…' : ''}"`)
  const locale = contentLocale()
  const suffix =
    deleted.length > 3
      ? ` ${translate(locale, 'and {count} more', { count: deleted.length - 3 })}` // copy-ok: fragment
      : ''
  return previewLines.length > 0
    ? `${translate(locale, 'Dialogue to delete: {lines}', { lines: previewLines.join(' / ') })}${suffix}`
    : translate(locale, 'Dialogue to delete: {count} lines', {
        count: Math.max(0, current.length - next.length),
      })
}

// 완료 알림 코얼레싱 — 같은 stage+label 완료를 짧은 윈도우로 모아 한 줄("N개 생성 완료")로 emit.
//   배치 이미지(웹훅 다발) 스팸 방지. 창 안에 이어지면 누적, 조용해지면 1개 메시지로 flush.
type PendingCompletion = { count: number; timer: ReturnType<typeof setTimeout> }
const pendingCompletions: Record<string, PendingCompletion> = {}
const completionKey = (stage: StageId, label: string) => `${stage}::${label}`

// 진행 중인 LLM 응답의 abort 컨트롤러 (#oiioii-chat) — 한 번에 한 요청만 뜨므로(loading 가드) 단일 슬롯.
let activeGeneration: AbortController | null = null
let chatSession = 0
let chatHistoryLoad = 0

/** #script-preserve: 대본 보존 질문 동안 붙들어 둔 사용자 턴(붙여 넣은 글·첨부). */
export type ScriptPreserveHeld = { msg: string; imageUrls?: string[]; thumbUrls?: string[] }

// 결정 뒤 붙들어 둔 턴을 숨은 요청으로 이어 보낸다 — 보존이면 카드(인물·배경·설정)만 채우게, 참고 자료면 종전대로
//   새 이야기를 만들게. setTimeout(0): 타이핑 승인 경로(sendMessage → approvePendingProposal)는 loading 이 켜져 있어
//   즉시 부르면 무시되므로 그 턴이 닫힌 뒤에 보낸다. 붙들어 둔 턴이 없으면(카드만 있던 경우) 보낼 것도 없다.
function resumeScriptPreserveHeld(
  get: () => GlobalChatState,
  set: (patch: Partial<GlobalChatState>) => void,
  decision: 'preserve' | 'reference',
): void {
  const held = get().scriptPreserveHeld
  if (!held) return
  set({ scriptPreserveHeld: null })
  const voice = contentLocale()
  const text =
    decision === 'preserve'
      ? translate(voice, 'Keep my script exactly as written. Do not rewrite or summarize it. Fill in only the cast, background and project setting cards it supports.')
      : translate(voice, 'Use my text as reference material and draft a new story from it.')
  const attachments = held.imageUrls?.length ? { imageUrls: held.imageUrls } : undefined
  setTimeout(() => {
    void get().sendMessage(text, attachments, { silentUser: true })
  }, 0)
}

/** #image-to-artist: 채팅에 올린 그림 한 장 — 원본(thumbUrl)과 판독용 슬라이스. */
export interface ChatImageInput {
  id: string
  name: string
  thumbUrl: string
  sliceUrls: string[]
}

/** 다른 그림 질문이 열려 있는가 — 답해야 끝나는 질문(쓰임새 · 어느 인물 · 여러 장 · 만화 그림체 · 다시 쓰기)이 있거나 그림 질문이 지금 떠 있다.
 *  그동안 시작 화면 만화의 그림체 질문은 묻지 않는다 — 끝나면 Writer 화면이 다시 부른다(2026-11-11 검토 a 보통 1). */
export function imageQuestionOpen(state: Pick<GlobalChatState, 'imageRoleGate' | 'imageBatchGate' | 'comicStyleGate' | 'comicRewriteGate' | 'suggestion'>): boolean {
  if (state.imageRoleGate || state.imageBatchGate || state.comicStyleGate || state.comicRewriteGate) return true
  return !!state.suggestion && isImageQuestionId(state.suggestion.id)
}

/** 그림체를 묻거나 정하는 중인가(2026-10-10) — 그동안 스타일 선택 창을 자동으로 띄우지 않고 기다린다. */
export function styleChoiceBusy(state: { styleAttachmentGate: { projectId: string } | null; styleSettingFor: string | null }, projectId: string | null): boolean {
  return !!projectId && (state.styleAttachmentGate?.projectId === projectId || state.styleSettingFor === projectId)
}
interface ImageRoleGate {
  /** character — 인물 카드로 고른 그림이 어느 인물인지(2026-11-11 오너 결정 2): 산문 인물 카드 localId · 'new'(새 카드) · 아직 안 물음(undefined). */
  items: Array<{ image: ChatImageInput; role: ImageUseAnswer | null; character?: string }>
  typed: string
  msg: string
  /** 사용자가 읽고 고른 분석 안내의 판 — 없으면 채팅 그림마다 질문(chat-image-role-v1). */
  consent?: string
  /** 그림체 안내를 남길 채팅 단계 — 없으면 producer(Artist 스타일 창은 artist, 2026-10-27 디자이너 QA 1차 관찰 49). */
  stage?: StageId
  /** 확정 전 Writer 화면에서 "만화로 다시 쓰기"를 골랐다 — 만화 원고를 옮긴 뒤 그 대본으로 산문 초안을 새로 쓴다(2026-11-10 오너). */
  rewriteDraft?: boolean
}

interface ImageBatchGate {
  images: ChatImageInput[]
  typed: string
  msg: string
}

/** 만화로 산문을 다시 쓸지 묻는 중인 것 — 그림마다 고른 계획(plan)에서 왔으면 그 계획, 아니면 만화 원고와 사용자가 쓴 말. */
interface ComicRewriteGate {
  images: ChatImageInput[]
  plan?: ImageRoleGate
  typed: string
  msg: string
}

interface ComicRetry {
  pages: ChatImageInput[]
  consent: string
  /** 새 프로젝트에서 왔으면 다시 옮긴 뒤 이어서 트리트먼트를 쓴다. */
  then: { startTreatment: boolean; locale: AppLocale } | null
  /** Writer 화면에서 만화로 산문을 다시 쓰던 중이면 다시 옮긴 뒤 이어서 산문 초안을 새로 쓴다. */
  rewriteDraft?: boolean
}

/** 여러 장을 한 번에 묻는 질문을 세운다 — 닫을 수 없다(올린 그림이 조용히 사라지면 안 된다). */
function askImageBatch(get: () => GlobalChatState): void {
  const gate = get().imageBatchGate
  if (!gate || gate.images.length === 0) return
  const question = imageBatchQuestion(contentLocale(), gate.images.length)
  get().offerSuggestion(
    { id: `image-batch:${gate.images[0].id}`, stage: 'producer', content: question.content, dismissible: false, action: { kind: 'choices', options: question.options } },
    { preempt: true },
  )
}

/** 사용자 말풍선을 그림과 함께 남긴다(질문을 세우기 전 · 묻지 않고 바로 쓸 때). stage 기본은 producer. */
function recordImageTurn(set: (fn: (state: GlobalChatState) => Partial<GlobalChatState>) => void, msg: string, images: ChatImageInput[], stage: StageId = 'producer'): void {
  const projectId = useProjectStore.getState().projectId
  const content = withAttachmentMarker(msg, images.map((image) => image.thumbUrl))
  set((state) => ({ messages: [...state.messages, { id: makeId(), stage, role: 'user' as const, content }] }))
  if (projectId) saveChatMessage(projectId, stage, 'user', content)
}

const comicPageUrls = (page: ChatImageInput) => (page.sliceUrls.length ? page.sliceUrls : [page.thumbUrl])

/**
 * 채팅이 다른 요청을 처리하는 중이면 끝날 때까지 기다렸다가 보낸다 — sendMessage 는 바쁘면 보내지 않고 돌아가서,
 *   사용자 말과 겹친 숨은 요청(카드 채우기 등)이 조용히 버려졌다(10/9 검토).
 */
async function sendWhenIdle(get: () => GlobalChatState, ...args: Parameters<GlobalChatState['sendMessage']>): Promise<void> {
  for (;;) {
    if (!get().loading) return get().sendMessage(...args)
    await new Promise<void>((resolve) => {
      const unsubscribe = useGlobalChatStore.subscribe((state) => {
        if (!state.loading) {
          unsubscribe()
          resolve()
        }
      })
    })
  }
}

/** 새 프로젝트가 넘긴 일 끝에 트리트먼트를 쓴다 — Writer 가 언어를 잠그면 화면도 맞춘다(beginTreatment 와 같은 규칙). */
async function startCreationTreatment(locale: AppLocale): Promise<void> {
  const started = await useProducerStore.getState().startTreatment()
  if (started && !useProjectStore.getState().projectLocaleLocked) useProjectStore.getState().adoptProjectLocale(locale, true)
}

/** 만화를 대본으로 옮기지 못했으면 "다시 옮기기"를 고를 수 있게 한다 — 만화 전부를 다시 올리지 않아도 된다(10/9 검토). */
function offerComicRetry(get: () => GlobalChatState, retry: ComicRetry): void {
  const voice = contentLocale()
  useGlobalChatStore.setState({ comicRetry: retry })
  get().offerSuggestion(
    {
      id: `comic-retry:${retry.pages[0]?.id ?? 'pages'}:${Date.now()}`,
      stage: 'producer',
      content: translate(voice, 'Try reading the comic again?'),
      dismissible: true,
      action: { kind: 'choices', options: [{ label: translate(voice, 'Read the comic again'), utterance: translate(voice, 'Turn the comic into a script again') }] },
    },
    { preempt: true },
  )
}

function isComicRetryAnswer(text: string, voice: AppLocale): boolean {
  return text === translate(voice, 'Turn the comic into a script again') || text === translate(voice, 'Read the comic again')
}

/**
 * Writer 화면 채팅(넘기기 전 산문 초안)에서 이 말을 산문 고침보다 그림 쪽이 먼저 받는가(2026-11-10 점검 C05~C09 — 쓰임새 답이 "산문을 고쳐 봤어요"로 빠졌다).
 *   그림이 실린 말(쓰임새를 정한 뒤 이어지는 카드 채우기 · 만화 대본 · 참고 자료 요청 포함)과 떠 있는 그림 질문의 답이면 그렇다.
 *   쓰임새 · 여러 장 · 만화 그림체 · 만화로 다시 쓰기 질문은 닫을 수 없는 질문이라 답이 아닌 말도 그 질문이 받아 다시 묻는다(예전 Producer 채팅과 같다).
 *   그림체로 쓸지 묻는 질문은 닫을 수 있어 칩 말 · 짧은 답일 때만 그렇다(2026-11-10 오너).
 *   그림 없이 말만 오면 산문 고침이다. 숨은 요청은 그림 질문의 답이 아니다.
 */
function imageTurnFirst(state: GlobalChatState, input: { text: string; hasImages: boolean; hidden: boolean; projectId: string | null }): boolean {
  if (input.hasImages) return true
  if (input.hidden) return false
  if (state.imageRoleGate || state.imageBatchGate || state.comicStyleGate || state.comicRewriteGate) return true
  if (state.startComicStyleGate && state.startComicStyleGate.projectId === input.projectId && state.suggestion?.id === `start-comic-style:${input.projectId}`) return true
  if (state.comicRetry && isComicRetryAnswer(input.text, contentLocale())) return true
  const styleAsk = state.styleAttachmentGate
  if (!styleAsk || styleAsk.projectId !== input.projectId) return false
  return styleAttachmentAnswer(input.text) !== null
}

/** 첨부 그림을 그림체로 쓸지 묻는 질문의 답 — Writer 화면은 칩 말 · 짧은 답만(2026-11-10 오너), 예전 Producer 화면은 쓰임새 낱말 · 예 · 아니오. */
function styleAttachmentAnswer(text: string): 'style' | 'reference' | null {
  if (writerProseLive()) return matchWriterStyleAttachment(text)
  const yesNo = matchYesNo(text)
  const use = matchImageUseAnswer(text) ?? (yesNo === 'yes' ? 'style' : yesNo === 'no' ? 'reference' : null)
  return use === 'style' || use === 'reference' ? use : null
}

/** 같은 쪽으로 다시 옮긴다(그림체는 이미 정했으니 다시 하지 않는다). 새 프로젝트에서 왔으면 이어서 트리트먼트. */
async function retryComicScript(get: () => GlobalChatState, retry: ComicRetry): Promise<void> {
  const comic = await runComicAdaptation(get, retry.pages, { consent: retry.consent, skipStyle: true, then: retry.then, ...(retry.rewriteDraft ? { rewriteDraft: true } : {}) })
  if (comic.scriptSet && retry.then?.startTreatment) await startCreationTreatment(retry.then.locale)
}

/**
 * 만화를 고르면 대본을 옮기기 전에 그림체를 묻는다(2026-10-09 오너 "그림체로 고정할지 실사와 같은 각색을 할지 물어봐줘").
 *   닫을 수 없는 선택지다. 이미 그림체가 고정된 프로젝트면 물을 것이 없어 대본만 옮긴다.
 *   rewriteDraft = Writer 화면에서 "만화로 다시 쓰기"를 골랐다 — 옮긴 뒤 산문 초안을 새로 쓴다.
 */
function askComicStyle(get: () => GlobalChatState, images: ChatImageInput[], plan?: ImageRoleGate, rewriteDraft = plan?.rewriteDraft === true): void {
  if (useProducerStore.getState().customStyleAnchor?.locked === true) {
    if (plan) void runChatImagePlan(get, plan, null)
    else void runMaterialPlan(get, comicOnlyPlan(images, null, rewriteDraft))
    return
  }
  useGlobalChatStore.setState({ comicStyleGate: { images, ...(plan ? { plan } : {}), ...(rewriteDraft ? { rewriteDraft: true } : {}) } })
  offerComicStyle(get)
}

/** 그림체 질문을 (다시) 띄운다 — 다시 물을 때 앞서 고른 것(그림마다 고른 쓰임새 · 다시 쓰기)을 잊지 않는다. Writer 화면이면 그만두기 칩을 둔다(2026-11-10 오너). */
function offerComicStyle(get: () => GlobalChatState): void {
  const gate = get().comicStyleGate
  if (!gate) return
  const question = comicStyleQuestion(contentLocale(), { stop: writerProseLive() })
  get().offerSuggestion(
    { id: `comic-style:${gate.images[0]?.id ?? 'pages'}`, stage: 'producer', content: question.content, dismissible: false, action: { kind: 'choices', options: question.options } },
    { preempt: true },
  )
}

/** 시작 화면에서 만화 쪽 그대로로 시작한 프로젝트의 그림체 질문을 (다시) 띄운다 — 채팅 길과 같은 질문 · 칩, 그만두기 포함(2026-11-11 오너). */
function offerStartComicStyleQuestion(get: () => GlobalChatState): void {
  const gate = get().startComicStyleGate
  if (!gate) return
  const question = comicStyleQuestion(contentLocale(), { stop: true })
  const suggestion: ChatSuggestion = { id: `start-comic-style:${gate.projectId}`, stage: 'producer', content: question.content, dismissible: false, action: { kind: 'choices', options: question.options } }
  // 새로 고침 뒤 칩만 돌아온 같은 질문은 산 질문으로 바꾼다 — 같은 id 라 offerSuggestion 은 이미 떠 있다고 보고 그대로 둔다.
  const current = get().suggestion
  if (current?.id === suggestion.id && current.restoredChoices) useGlobalChatStore.setState({ suggestion })
  else get().offerSuggestion(suggestion, { preempt: true })
}

/** 시작 화면 만화의 그림체 질문에서 각색 · 그만두기를 골랐을 때 Writer 가 하는 말 — 그림을 만들 때 Artist 에서 고른다(검토 a 낮음 3). */
function startComicReply(voice: AppLocale, mode: 'adapt' | 'stop'): string {
  return mode === 'adapt'
    ? translate(voice, "I won't use the comic art style. Pick the style in Artist when you make the images.")
    : translate(voice, "Okay, I won't set the art style now. You can pick it in Artist when you make the images.")
}

/** 만화 그림체 질문의 답에 Writer 가 하는 말(시작 길 · 채팅 길) — 이 말이 채팅에 있으면 그 질문에 답한 것이다.
 *  채팅 길의 그만두기("만화 원고는 쓰지 않았어요")는 새로 올린 쪽을 쓰지 않겠다는 답이라 넣지 않는다(검토 a 낮음 R3b). */
function comicStyleReplies(voice: AppLocale): string[] {
  return [
    translate(voice, 'Set the art style to this comic. Analyzing the art style now.'),
    translate(voice, "I won't use the comic art style. Choose the style to make it in."),
    startComicReply(voice, 'adapt'),
    startComicReply(voice, 'stop'),
  ]
}

/**
 * 이 채팅에 만화 그림체 질문의 답이 이미 있는가 — 시작 화면 만화의 그림체 질문은 한 번만 묻는다.
 *   그 질문의 칩이 보내는 문장이나, 그 답에 Writer 가 한 말(영어 · 한국어)만 답으로 본다. 칩 낱말로 가리면 질문과 상관없는
 *   짧은 말(취소 · 그만 · keep)에도 걸려 영영 묻지 않았다(검토 a 낮음 2). 저장 형식은 바꾸지 않는다.
 */
function comicStyleAnswered(messages: readonly GlobalChatMessage[]): boolean {
  const voices: AppLocale[] = ['en', 'ko']
  const chipSays = new Set(voices.flatMap((voice) => comicStyleQuestion(voice, { stop: true }).options.map((option) => option.utterance)))
  const replies = new Set(voices.flatMap(comicStyleReplies))
  const chatStops = new Set(voices.map((voice) => translate(voice, 'Stopped. I did not use the comic pages, and the prose is unchanged.')))
  const said = messages.filter((m) => m.stage === 'producer')
  return said.some((m, i) => {
    if (m.role !== 'user') return replies.has(m.content)
    if (!chipSays.has(m.content.trim())) return false
    // 채팅으로 더 올린 만화의 [그만두기] — 바로 뒤 Writer 말이 채팅 길 그만두기면 시작 쪽 그림체의 답이 아니다(검토 a 낮음 R3b).
    const next = said[i + 1]
    return !(next?.role === 'model' && chatStops.has(next.content))
  })
}

/** 시작 화면 만화의 그림체 질문을 거둔다 — 답하지 않은 것으로 두고(다시 물을 수 있게) 질문 자리를 비운다. */
function yieldStartComicStyle(): void {
  const state = useGlobalChatStore.getState()
  const showing = !!state.suggestion?.id.startsWith('start-comic-style:')
  if (!state.startComicStyleGate && !showing) return
  useGlobalChatStore.setState({ startComicStyleGate: null, ...(showing ? { suggestion: null } : {}) })
}
// 시작 화면 만화의 그림체를 물으러 서버를 읽는 중인 프로젝트 — 화면이 두 번 불러도 한 번만 읽고, 같은 결과를 기다린다.
const startComicStyleAsking = new Map<string, Promise<boolean>>()

/**
 * 만화(그대로 영상화)를 고른 뒤의 한 곳 — 확정 전 Writer 화면이면 바꾸기 전에 산문을 만화로 다시 쓸지 묻고(2026-11-10 오너),
 *   아니면 그림체 질문으로 간다. 묻지 않고 화면만 만화 대본으로 바꾸면 확정 · 이어 만들기는 옛 산문을 썼다(검토 a 심각 1).
 */
function chooseComic(get: () => GlobalChatState, images: ChatImageInput[], said: { typed: string; msg: string }): void {
  if (writerProseLive()) askComicRewrite(get, { images, ...said })
  else askComicStyle(get, images)
}

/** 산문을 만화로 다시 쓸지 묻는다 — 닫을 수 없는 선택지(다시 쓰기 · 참고로만). 올린 만화가 조용히 사라지면 안 된다. */
function askComicRewrite(get: () => GlobalChatState, gate: ComicRewriteGate): void {
  useGlobalChatStore.setState({ comicRewriteGate: gate })
  offerComicRewrite(get)
}

function offerComicRewrite(get: () => GlobalChatState): void {
  const gate = get().comicRewriteGate
  if (!gate) return
  const question = comicRewriteQuestion(contentLocale())
  get().offerSuggestion(
    { id: `comic-rewrite:${gate.images[0]?.id ?? 'pages'}`, stage: 'producer', content: question.content, dismissible: false, action: { kind: 'choices', options: question.options } },
    { preempt: true },
  )
}

/** 다시 쓰기를 골랐다 — 그림마다 고른 계획이면 그 계획대로(그림체 그림이 없으면 그림체를 묻는다), 아니면 그림체 질문으로. 옮긴 뒤 산문 초안을 새로 쓴다. */
function rewriteFromComic(get: () => GlobalChatState, gate: ComicRewriteGate): void {
  if (gate.plan) void finishImageRoles(get, { ...gate.plan, rewriteDraft: true })
  else askComicStyle(get, gate.images, undefined, true)
}

/** 참고로만 — 산문은 두고 만화는 그림마다 묻는 질문의 "참고 자료만"처럼 사용자의 말과 함께 채팅으로 보낸다. 같이 고른 다른 그림은 고른 대로. */
async function sendComicAsReference(get: () => GlobalChatState, gate: ComicRewriteGate): Promise<void> {
  if (gate.plan) {
    await runChatImagePlan(get, { ...gate.plan, items: gate.plan.items.map((it) => (it.role === 'comic' ? { ...it, role: 'reference' as const } : it)) }, null)
    return
  }
  await runMaterialPlan(get, { ...NO_MATERIALS, references: gate.images, typed: gate.typed, referenceMsg: gate.msg })
}

const postJson = (url: string, body: unknown) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/** Producer 한 줄을 채팅에 남긴다 — 보던 프로젝트가 바뀌었으면 남기지 않는다. stage 를 주면 그 단계 이름으로 남긴다(Artist 스타일 창). */
function producerSpeaker(projectId: string, stage: StageId = 'producer'): (content: string) => void {
  return (content) => {
    if (useProjectStore.getState().projectId !== projectId) return
    useGlobalChatStore.setState((state) => ({
      messages: [...state.messages, { id: makeId(), stage, role: 'model' as const, content }],
    }))
    saveChatMessage(projectId, stage, 'model', content)
  }
}

// 그림체 기준 쪽(2026-12-20 좀비 웹툰 QA): 여러 쪽이면 인물이 가장 잘 보이는 쪽을 모델이 고른다. 실패하면 첫 쪽.
//   약속: tests/producer/comic-style-page-chat.test.ts
async function pickComicStylePage(projectId: string, pages: ChatImageInput[], consent: string): Promise<ChatImageInput> {
  if (pages.length < 2) return pages[0]
  try {
    const res = await postJson('/api/produce/comic-style-page', { projectId, imageUrls: pages.map((page) => page.thumbUrl), consent })
    const picked = (await res.json().catch(() => ({}))) as { index?: unknown }
    const index = typeof picked.index === 'number' ? picked.index : -1
    return res.ok && pages[index] ? pages[index] : pages[0]
  } catch {
    return pages[0]
  }
}

/**
 * 그림 한 장을 이 프로젝트 그림체(사용자 앵커)로 정하고 그림체 분석기로 분석한다(2026-10-09 — 만화 원고 · 새 프로젝트의 그림체 그림).
 *   그림체 등록은 매체(애니 · 카툰 · 실사 등)가 있어야 받는다 — 먼저 허용 목록에서 고르고, 못 고르면 정하지 않는다.
 *   분석이 실패해도 그림은 그림체로 남는다. consent = 사용자가 읽고 고른 분석 안내의 판.
 *   stage = 안내를 남길 채팅 단계(기본 producer · Artist 스타일 창은 artist — 2026-10-27 디자이너 QA 1차 관찰 49).
 */
async function runStyleFromImage(image: ChatImageInput, kind: 'comic' | 'picture', consent: string, stage: StageId = 'producer'): Promise<void> {
  const projectId = useProjectStore.getState().projectId
  if (!projectId) return
  const voice = contentLocale()
  const speak = producerSpeaker(projectId, stage)
  const sameProject = () => useProjectStore.getState().projectId === projectId
  const comic = kind === 'comic'
  // 고정된 그림체(그림체 추출로 정함)는 바꾸지 않는다 — 분석 모델도 부르지 않는다(2026-10-09 오너).
  if (useProducerStore.getState().customStyleAnchor?.locked === true) {
    speak(translate(voice, 'The art style is fixed to the picture you chose, so I kept it.'))
    return
  }
  const label = translate(voice, comic ? 'Comic art style' : 'My art style')
  const notSet = comic ? translate(voice, "Couldn't set the comic as the art style.") : translate(voice, "Couldn't set {name} as the art style.", { name: image.name })
  const analysisFailed = translate(voice, comic
    ? "The art style analysis didn't work, so new pictures follow the comic page image only."
    : "The art style analysis didn't work, so new pictures follow the picture only.")
  // 매체를 고르고 저장하는 동안은 스타일 선택 창을 자동으로 띄우지 않는다(2026-10-10) — 그림체가 서면 풀린다.
  useGlobalChatStore.setState({ styleSettingFor: projectId })
  const settled = () => {
    if (useGlobalChatStore.getState().styleSettingFor === projectId) useGlobalChatStore.setState({ styleSettingFor: null })
  }
  try {
    const mediumRes = await postJson('/api/produce/anchor-medium', { projectId, imageUrl: image.thumbUrl, consent })
    const picked = (await mediumRes.json().catch(() => ({}))) as { medium?: string }
    if (!sameProject()) return
    if (!mediumRes.ok || !picked.medium) {
      speak(notSet)
      return
    }
    // 그림에서 그림체를 뽑는 것은 언제나 사용자가 고른 일이다(그림을 "그림체"로 고름 · 만화 그림체로 고정을 고름) — 고정한다.
    const anchorRes = await postJson('/api/produce/style-anchor', { projectId, imageUrl: image.thumbUrl, label, medium: picked.medium, lock: true })
    const anchor = (await anchorRes.json().catch(() => ({}))) as { key?: string; imageUrl?: string; label?: string; medium?: string | null; locked?: boolean }
    if (!sameProject()) return
    if (!anchorRes.ok || !anchor.key || !anchor.imageUrl) {
      speak(notSet)
      return
    }
    useProducerStore.getState().applyCustomStyleAnchor({ key: anchor.key, url: anchor.imageUrl, label: anchor.label ?? label, medium: anchor.medium ?? null, locked: anchor.locked === true })
    settled()
    speak(comic
      ? translate(voice, 'Set the art style to this comic. Analyzing the art style now.')
      : translate(voice, 'Set the art style to {name}. Analyzing the art style now.', { name: image.name }))
    const facetRes = await postJson('/api/produce/style-facets', { projectId, consent })
    const facet = (await facetRes.json().catch(() => ({}))) as { facets?: boolean }
    if (!sameProject()) return
    speak(facetRes.ok && facet.facets
      ? translate(voice, comic
        ? 'Finished analyzing the art style. New pictures will follow the comic art style description too.'
        : 'Finished analyzing the art style. New pictures will follow the art style description too.')
      : analysisFailed)
  } catch (error) {
    console.error('[style] failed:', error)
    speak(analysisFailed)
  } finally {
    settled()
  }
}

interface ComicAdaptationOptions {
  /** 그림체로 따로 고른 그림 — 있으면 첫 쪽 대신 이 그림이 그림체가 된다(새 프로젝트). */
  styleImage?: ChatImageInput | null
  /** 사용자가 읽고 고른 분석 안내의 판 — 채팅 질문(comic-choice-v1) · 새 프로젝트(creation-choice-v1). */
  consent?: string
  /** 대본을 넣은 뒤 카드 채우기 요청 전에 기다릴 일(새 프로젝트의 그림 카드 채우기 — 채팅은 한 번에 한 요청). */
  beforeFill?: Promise<unknown>
  /** 다시 옮기기 — 그림체는 이미 정했으니 대본만 옮긴다. */
  skipStyle?: boolean
  /** 만화 그림체 — lock = 첫 쪽 그림체로 고정, adapt = 만화 그림을 그림체로 쓰지 않고 스타일을 고르게 한다,
   *  keep = 그림체를 건드리지 않는다(이미 고정됨). 그림체 그림(styleImage)이 있으면 그 그림이 그림체다. */
  styleMode?: 'lock' | 'adapt' | 'keep'
  /** 옮기기에 실패해 다시 옮길 때 이어서 할 일(새 프로젝트의 트리트먼트). */
  then?: ComicRetry['then']
  /** 확정 전 Writer 화면에서 "만화로 다시 쓰기"를 골랐다 — 대본을 넣은 뒤 그 대본으로 산문 초안을 새로 쓴다(2026-11-10 오너). */
  rewriteDraft?: boolean
}

/**
 * 만화 원고로 그대로 영상화(2026-10-09 오너) — 두 일을 함께 돌린다.
 *   ① 대본: 쪽 순서(파일 이름 숫자 순)대로 /api/produce/comic-script 에 읽혀 대본으로 옮기고, 이야기에 넣은 뒤 대본 그대로 쓰기를 켠다.
 *      이어서 그대로 쓰기와 같은 숨은 요청으로 인물 · 배경 · 설정 카드를 채우되 만화 그림도 함께 보낸다(모습은 그림이 정확하다).
 *   ② 그림체: 첫 쪽(따로 고른 그림체 그림이 있으면 그 그림)을 그림체로 정하고 분석한다(runStyleFromImage).
 *   어느 쪽이 실패해도 다른 쪽은 이어 가고, 실패는 채팅에 한 줄로 알린다.
 *   대본 쪽이 끝나면 돌아온다(scriptSet = 대본을 넣었는가). 그림체 분석은 1~2분 더 걸려 styleDone 으로 따로 기다린다 —
 *   트리트먼트는 분석 결과를 쓰지 않으므로 기다리지 않는다(10/9 로컬 시험).
 */
async function runComicAdaptation(
  get: () => GlobalChatState,
  images: ChatImageInput[],
  opts: ComicAdaptationOptions = {},
): Promise<{ scriptSet: boolean; styleDone: Promise<void> }> {
  const projectId = useProjectStore.getState().projectId
  if (!projectId) return { scriptSet: false, styleDone: Promise.resolve() }
  const voice = contentLocale()
  const speak = producerSpeaker(projectId)
  const pages = sortComicPages(images)
  if (pages.length > MAX_COMIC_PAGES) {
    speak(translate(voice, 'I can read up to {max} comic pages at once. Please upload {max} pages or fewer.', { max: String(MAX_COMIC_PAGES) }))
    return { scriptSet: false, styleDone: Promise.resolve() }
  }
  const styleMode = opts.styleImage ? 'lock' : opts.styleMode ?? 'lock'
  speak(opts.skipStyle
    ? translate(voice, 'Reading the {n} comic pages again.', { n: String(pages.length) })
    : styleMode === 'lock'
      ? translate(voice, 'Reading the {n} comic pages. I will turn them into a script and analyze the art style. This takes a minute or two.', { n: String(pages.length) })
      : translate(voice, 'Reading the {n} comic pages. I will turn them into a script. This takes about a minute.', { n: String(pages.length) }))
  const sameProject = () => useProjectStore.getState().projectId === projectId
  const consent = opts.consent ?? COMIC_ANALYSIS_CONSENT
  // 대본을 옮기는 동안 Producer 본문을 막는다 — 새 프로젝트의 일(runCreationPlan)이 이미 막았으면 그쪽이 걷는다.
  const ownsBusy = !useGlobalChatStore.getState().boardBusy
  if (ownsBusy) useGlobalChatStore.setState({ boardBusy: { projectId, kind: 'comic' } })
  const releaseBusy = () => {
    if (ownsBusy && useGlobalChatStore.getState().boardBusy?.projectId === projectId) useGlobalChatStore.setState({ boardBusy: null })
  }

  const script = (async (): Promise<boolean> => {
    const failed = translate(voice, "Couldn't turn the comic into a script. Please try again in a moment.")
    try {
      const res = await postJson('/api/produce/comic-script', {
        projectId,
        pages: pages.map((page) => ({ name: page.name, urls: comicPageUrls(page) })),
        actionLanguage: voice === 'en' ? 'en' : 'ko',
      })
      const body = (await res.json().catch(() => ({}))) as { script?: unknown; stats?: { scenes?: number; dialogue_lines?: number }; reason?: unknown; pagesRead?: unknown; pageCount?: unknown }
      if (!sameProject()) return false
      if (!res.ok || typeof body.script !== 'string' || !body.script.trim()) {
        // 읽다 끊겼으면 몇 쪽까지 읽었는지 알린다 — 잘린 대본은 쓰지 않는다(2026-12-19 오너 "끊김 알림").
        speak(body.reason === 'cut' && typeof body.pagesRead === 'number' && typeof body.pageCount === 'number'
          ? comicCutNotice({ pagesRead: body.pagesRead, pageCount: body.pageCount }, voice)
          : failed)
        offerComicRetry(get, { pages, consent, then: opts.then ?? null, ...(opts.rewriteDraft ? { rewriteDraft: true } : {}) })
        return false
      }
      const producer = useProducerStore.getState()
      // 산문을 다시 쓰지 못하면 되돌릴 이야기 — 화면(대본)과 확정 · 이어 만들기(옛 산문 초안)가 다시 어긋나지 않게.
      const before = { storyText: producer.storyText, preserveScript: producer.preserveScript }
      producer.setStoryText(body.script)
      producer.setPreserveScript(true)
      speak(
        translate(voice, 'Turned the comic into a script: {scenes} scenes and {lines} lines of dialogue. I will keep it exactly as written.', {
          scenes: String(body.stats?.scenes ?? 0),
          lines: String(body.stats?.dialogue_lines ?? 0),
        }),
      )
      if (opts.rewriteDraft) {
        // 만화로 산문 다시 쓰기(2026-11-10 오너) — 이 대본으로 산문 초안을 새로 써서 화면 · 확정 · 이어 만들기가 같은 글을 보게 한다.
        //   옛 초안은 서버가 내려놓는다(지금 값으로 다시 쓰기와 같은 길). 못 쓰면 넣은 대본을 거두고 다시 옮기기를 고르게 한다.
        //   그사이 산문을 확정했으면(prose_locked) 다시 옮겨도 또 막힌다 — 다시 옮기기 대신 참고로만 쓴다고 알린다(검토 a 낮음 1).
        let refused: string | null = null
        const restarted = await useProducerStore.getState().restartTreatment({ onRefused: (code) => { refused = code } })
        if (!sameProject()) return false
        if (!restarted) {
          const now = useProducerStore.getState()
          now.setStoryText(before.storyText)
          if (before.preserveScript !== null) now.setPreserveScript(before.preserveScript)
          if (refused === 'prose_locked' || useProjectStore.getState().producerLocked) {
            speak(translate(voice, 'The prose is already confirmed, so I will use the comic only as reference.'))
            return false
          }
          speak(translate(voice, "Couldn't rewrite the prose from the comic. The prose draft is unchanged. Please try again in a moment."))
          offerComicRetry(get, { pages, consent, then: opts.then ?? null, rewriteDraft: true })
          return false
        }
        speak(translate(voice, 'Rewriting the prose from the comic script. This takes a minute or two.'))
      }
      if (opts.beforeFill) await opts.beforeFill.catch(() => null)
      if (!sameProject()) return true
      await sendWhenIdle(
        get,
        translate(voice, 'Keep my comic script exactly as written. Do not rewrite or summarize it. The attached pictures are the comic pages it came from. Fill in only the cast, background and project setting cards, and use the pictures for how the characters and places look.'),
        { imageUrls: pages.flatMap(comicPageUrls) },
        { silentUser: true },
      )
      return true
    } catch (error) {
      console.error('[comic] script failed:', error)
      if (!sameProject()) return false
      speak(failed)
      offerComicRetry(get, { pages, consent, then: opts.then ?? null, ...(opts.rewriteDraft ? { rewriteDraft: true } : {}) })
      return false
    } finally {
      releaseBusy()
    }
  })()

  let styleDone: Promise<void> = Promise.resolve()
  if (!opts.skipStyle && opts.styleImage) styleDone = runStyleFromImage(opts.styleImage, 'picture', consent)
  else if (!opts.skipStyle && styleMode === 'lock') styleDone = pickComicStylePage(projectId, pages, consent).then((page) => runStyleFromImage(page, 'comic', consent))
  else if (!opts.skipStyle && styleMode === 'adapt') {
    // 각색: 만화 그림을 그림체로 쓰지 않는다 — 만들 스타일(실사 등)을 사용자가 고르게 스타일 고르기 창을 띄운다.
    speak(translate(voice, "I won't use the comic art style. Choose the style to make it in."))
    useChatUiStore.getState().requestStylePicker(projectId)
  }
  return { scriptSet: await script, styleDone }
}

/** "어느 인물의 그림인가요?" 칩으로 고를 수 있는 산문 인물(2026-11-11 오너 결정 2) — 이름 있는 사람 카드. 사물 · 이름 없는 카드는 뺀다.
 *  시리즈 다음 화가 앞 화에서 이어받은 인물도 뺀다 — 사진을 이으면 넘길 때 앞 화에서 만든 시트를 이 화에 적지 않는다(오너 2026-11-11 "이어받은 인물은 빼 둔다"). */
function characterChoices(): Array<{ localId: string; name: string }> {
  return useProducerStore.getState().cast
    .filter((member) => member.entityType !== 'object' && member.name.trim() && member.inherited !== true)
    .map((member) => ({ localId: member.localId, name: member.name.trim() }))
}

/** 인물 카드로 고른 그림 — 고를 산문 인물이 있으면 어느 인물인지 묻고(character 비움), 없으면 지금처럼 새 카드('new'). */
function asCharacterItem(item: { image: ChatImageInput }): ImageRoleGate['items'][number] {
  return characterChoices().length > 0 ? { image: item.image, role: 'character' } : { image: item.image, role: 'character', character: 'new' }
}

/** 어느 인물인지 아직 묻지 않은 인물 카드 그림의 자리 — 없으면 -1. */
function pendingCharacterPick(gate: ImageRoleGate): number {
  return gate.items.findIndex((it) => it.role === 'character' && it.character === undefined)
}

/** 외모 채우기 답에서 고른 카드의 항목을 이름으로도 찾게 — 사진을 이은 산문 인물 카드의 이름(그 밖에는 없음). */
function cardFillName(fill: CardFill): string | undefined {
  if (fill.kind !== 'character' || !fill.appearanceOnly) return undefined
  return useProducerStore.getState().cast.find((member) => member.localId === fill.ref)?.name
}

/** 그림마다 다 정했는가 — 쓰임새를 다 고르고, 인물 카드로 고른 그림은 어느 인물인지도 골랐다. */
function imageRolesDone(gate: ImageRoleGate): boolean {
  return gate.items.every((it) => it.role !== null) && pendingCharacterPick(gate) < 0
}

// 아직 답하지 않은 첫 그림의 질문을 세운다. 닫을 수 없는 선택지(dismissible:false) — 올린 그림이 조용히 사라지면 안 된다.
//   인물 카드로 고른 그림은 다음 그림으로 가기 전에 어느 인물인지부터 묻는다(산문 인물 칩 + 새 인물).
function askImageRole(get: () => GlobalChatState): void {
  const gate = get().imageRoleGate
  if (!gate) return
  const voice = contentLocale()
  const pickIdx = pendingCharacterPick(gate)
  if (pickIdx >= 0) {
    const item = gate.items[pickIdx]
    const content =
      gate.items.length > 1
        ? translate(voice, 'Picture {i} of {n}: {name}. Which character is this picture of?', { i: String(pickIdx + 1), n: String(gate.items.length), name: item.image.name })
        : translate(voice, 'Which character is this picture of? ({name})', { name: item.image.name })
    get().offerSuggestion(
      { id: `image-character:${item.image.id}`, stage: 'producer', content, dismissible: false, action: { kind: 'choices', options: characterPickOptions(voice, characterChoices()) } },
      { preempt: true },
    )
    return
  }
  const idx = gate.items.findIndex((it) => it.role === null)
  if (idx < 0) return
  const item = gate.items[idx]
  const content =
    gate.items.length > 1
      ? translate(voice, 'Picture {i} of {n}: {name}. How should I use it? If you choose art style or comic page, the picture goes to an analysis model.', { i: String(idx + 1), n: String(gate.items.length), name: item.image.name })
      : translate(voice, 'How should I use this picture? ({name}) If you choose art style or comic page, the picture goes to an analysis model.', { name: item.image.name })
  get().offerSuggestion(
    { id: `image-role:${item.image.id}`, stage: 'producer', content, dismissible: false, action: { kind: 'choices', options: imageRoleOptions(voice) } },
    { preempt: true },
  )
}

// 다 답한 그림들을 정한 대로 쓴다 — 인물·배경은 카드를 만들고 그림을 붙인 뒤 숨은 요청으로 글 칸을 채우게 하고,
//   참고 자료는 사용자의 말과 함께 종전대로 채팅에 보낸다. 순서대로 기다린다(채팅은 한 번에 한 요청).
async function runImageRolePlan(get: () => GlobalChatState, plan: ImageRoleGate): Promise<void> {
  const voice = contentLocale()
  const projectId = useProjectStore.getState().projectId
  const speak = (content: string) => {
    useGlobalChatStore.setState((state) => ({
      messages: [...state.messages, { id: makeId(), stage: 'producer' as const, role: 'model' as const, content }],
    }))
    if (projectId) saveChatMessage(projectId, 'producer', 'model', content)
  }
  const userSaid = plan.typed ? `\n${translate(voice, 'The user said: {text}', { text: plan.typed })}` : ''
  for (const it of plan.items) {
    // 산문 인물 칩을 골랐으면 새 카드를 만들지 않고 그 카드에 사진을 잇는다 — 외모 글만 사진으로 다시 채운다(2026-11-11 오너 결정 2).
    const linked = it.role === 'character' && it.character && it.character !== 'new'
      ? useProducerStore.getState().cast.find((member) => member.localId === it.character)
      : undefined
    if (linked && useProducerStore.getState().attachCastImage(linked.localId, it.image.thumbUrl)) {
      const label = castMentions(useProducerStore.getState().cast, voice).find((m) => m.ref === linked.localId)?.label ?? linked.name
      speak(translate(voice, 'Linked {name} to {character}. I will update the appearance from the picture.', { name: it.image.name, character: linked.name }))
      const ask = translate(
        voice,
        'The attached picture is the character on card @{label}. Look at it and rewrite only the appearance on that card to match the picture. Keep the name. Do not write a story.',
        { label },
      )
      await sendWhenIdle(get, `${ask}${userSaid}`, { imageUrls: it.image.sliceUrls }, { silentUser: true, cardFill: { kind: 'character', ref: linked.localId, appearanceOnly: true } })
      continue
    }
    if (it.role === 'character') {
      const localId = useProducerStore.getState().addCastFromImage(it.image.thumbUrl)
      if (!localId) continue
      const label = castMentions(useProducerStore.getState().cast, voice).find((m) => m.ref === localId)?.label ?? localId
      speak(translate(voice, 'Added a character card with {name}. I will fill in the appearance from the picture.', { name: it.image.name }))
      const ask = translate(
        voice,
        'The attached picture is the character on card @{label}. Look at it and fill in only that card: a detailed appearance, and the name if it is obvious from the picture. Do not write a story.',
        { label },
      )
      await sendWhenIdle(get, `${ask}${userSaid}`, { imageUrls: it.image.sliceUrls }, { silentUser: true, cardFill: { kind: 'character', ref: localId } })
    } else if (it.role === 'background') {
      const localId = useProducerStore.getState().addBackgroundFromImage(it.image.thumbUrl)
      if (!localId) continue
      const label = backgroundMentions(useProducerStore.getState().backgrounds, voice).find((m) => m.ref === localId)?.label ?? localId
      speak(translate(voice, 'Added a background card with {name}. I will fill in the description from the picture.', { name: it.image.name }))
      const ask = translate(
        voice,
        'The attached picture is the background on card @{label}. Look at it and fill in only that card: a name for the place, a detailed visual description, and its purpose in a story. Do not write a story.',
        { label },
      )
      await sendWhenIdle(get, `${ask}${userSaid}`, { imageUrls: it.image.sliceUrls }, { silentUser: true, cardFill: { kind: 'background', ref: localId } })
    }
  }
  const refs = plan.items.filter((it) => it.role === 'reference')
  if (refs.length > 0) {
    await sendWhenIdle(get, plan.msg, {
      imageUrls: refs.flatMap((r) => r.image.sliceUrls),
      thumbUrls: refs.map((r) => r.image.thumbUrl),
      images: refs.map((r) => r.image),
    })
  }
}

/**
 * 그림마다 다 답했다(2026-10-10 오너) — 만화 원고가 있고 그림체 그림이 없으면 그림체(고정 · 각색)부터 묻고,
 *   아니면 바로 쓴다. 웹툰 원고 + 다른 그림체 그림이면 대본은 원고에서, 그림체는 그 그림으로.
 */
async function finishImageRoles(get: () => GlobalChatState, plan: ImageRoleGate): Promise<void> {
  const hasComic = plan.items.some((it) => it.role === 'comic')
  const hasStyle = plan.items.some((it) => it.role === 'style')
  const comicImages = plan.items.filter((it) => it.role === 'comic').map((it) => it.image)
  // 확정 전 Writer 화면이면 만화로 산문을 다시 쓸지부터 묻는다(2026-11-10 오너).
  if (hasComic && writerProseLive() && plan.rewriteDraft !== true) {
    askComicRewrite(get, { images: comicImages, plan, typed: plan.typed, msg: plan.msg })
    return
  }
  if (hasComic && !hasStyle && useProducerStore.getState().customStyleAnchor?.locked !== true) {
    askComicStyle(get, comicImages, plan)
    return
  }
  await runChatImagePlan(get, plan, null)
}

/**
 * 고른 쓰임새대로 그림을 쓰는 한 곳(2026-10-10 오너 "프로젝트 생성 시 입력하는 플로우랑 채팅으로 나중에 입력하는 플로우 모두
 *   똑같은 기능으로 관리해줘") — 새 프로젝트 · 채팅(그림마다 질문 · 말로 고름 · 여러 장 한 번에) · 스타일 선택 창이 모두 이리로 온다.
 *   만화 원고 → 대본으로 옮기고 그림체(고정이면 첫 쪽, 그림체 그림이 있으면 그 그림 · 각색이면 스타일 고르기),
 *   그림체 그림 → 매체 고르기 · 고정 · 분석, 인물 · 배경 → 카드를 만들고 그림으로 채우기, 참고 자료 → 사용자의 말과 함께 채팅으로.
 *   카드 · 대본이 끝나면 돌아온다. 그림체 분석은 1~2분 더 걸려 styleDone 으로 따로 기다린다.
 */
interface MaterialPlan {
  comicPages: ChatImageInput[]
  /** 만화 원고의 그림체 — lock(첫 쪽으로 고정) · adapt(다른 스타일로) · null(lock). 이미 고정된 그림체면 그대로 둔다. */
  comicStyle: 'lock' | 'adapt' | null
  styleImage: ChatImageInput | null
  /** 그림체 그림이 만화 쪽인가 — comic 이면 만화 그림체로 정한다(이름 · 안내가 만화). 시작 화면 만화의 그림체 질문(2026-11-11 오너). 없으면 picture. */
  styleKind?: 'comic' | 'picture'
  /** character — 인물 카드로 고른 그림을 이을 산문 인물 카드(localId) · 'new'(2026-11-11 오너 결정 2). */
  cards: Array<{ image: ChatImageInput; role: 'character' | 'background'; character?: string }>
  references: ChatImageInput[]
  /** 사용자가 그림과 함께 쓴 말 — 카드 채우기 요청에 덧붙인다. */
  typed: string
  /** 참고 자료와 함께 채팅으로 보낼 말. */
  referenceMsg: string
  /** 사용자가 읽고 고른 분석 안내의 판. */
  consent: string
  /** 만화를 다시 옮길 때 이어서 할 일(새 프로젝트의 트리트먼트). */
  then?: ComicRetry['then']
  /** 그림체 안내를 남길 채팅 단계 — 없으면 producer. */
  stage?: StageId
  /** 확정 전 Writer 화면에서 만화로 산문을 다시 쓴다 — 대본을 옮긴 뒤 그 대본으로 산문 초안을 새로 쓴다(2026-11-10 오너). */
  rewriteDraft?: boolean
}

async function runMaterialPlan(get: () => GlobalChatState, plan: MaterialPlan): Promise<{ scriptSet: boolean; styleDone: Promise<void> }> {
  const items = [...plan.cards, ...plan.references.map((image) => ({ image, role: 'reference' as const }))]
  // 카드 · 참고 자료와 그림체는 함께 돌린다(채팅은 한 번에 한 요청이라 카드끼리는 차례로).
  const cardsDone = items.length ? runImageRolePlan(get, { items, typed: plan.typed, msg: plan.referenceMsg }) : Promise.resolve()
  if (plan.comicPages.length) {
    const locked = useProducerStore.getState().customStyleAnchor?.locked === true
    const comic = await runComicAdaptation(get, plan.comicPages, {
      styleImage: plan.styleImage,
      styleMode: locked ? 'keep' : plan.comicStyle ?? 'lock',
      consent: plan.consent,
      beforeFill: cardsDone,
      then: plan.then ?? null,
      ...(plan.rewriteDraft ? { rewriteDraft: true } : {}),
    })
    await cardsDone
    return { scriptSet: comic.scriptSet, styleDone: comic.styleDone }
  }
  const styleDone = plan.styleImage ? runStyleFromImage(plan.styleImage, plan.styleKind ?? 'picture', plan.consent, plan.stage) : Promise.resolve()
  await cardsDone
  return { scriptSet: false, styleDone }
}

const NO_MATERIALS: MaterialPlan = { comicPages: [], comicStyle: null, styleImage: null, cards: [], references: [], typed: '', referenceMsg: '', consent: CHAT_IMAGE_ROLE_CONSENT }

/** 그림마다 고른 쓰임새(채팅 질문 · 말 · 스타일 선택 창)를 한 계획으로. */
function materialPlanFromRoles(plan: ImageRoleGate, comicStyle: 'lock' | 'adapt' | null): MaterialPlan {
  return {
    comicPages: plan.items.filter((it) => it.role === 'comic').map((it) => it.image),
    comicStyle,
    styleImage: plan.items.find((it) => it.role === 'style')?.image ?? null,
    cards: plan.items.flatMap((it) => (it.role === 'character' || it.role === 'background' ? [{ image: it.image, role: it.role, ...(it.character ? { character: it.character } : {}) }] : [])),
    references: plan.items.filter((it) => it.role === 'reference').map((it) => it.image),
    typed: plan.typed,
    referenceMsg: plan.msg,
    consent: plan.consent ?? CHAT_IMAGE_ROLE_CONSENT,
    ...(plan.stage ? { stage: plan.stage } : {}),
    ...(plan.rewriteDraft ? { rewriteDraft: true } : {}),
  }
}

/** 만화 원고만 — 여러 장을 "만화 그대로"로 골랐거나 말로 만화라고 했을 때(안내는 만화 질문의 판). */
const comicOnlyPlan = (pages: ChatImageInput[], comicStyle: 'lock' | 'adapt' | null, rewriteDraft = false): MaterialPlan => ({ ...NO_MATERIALS, comicPages: pages, comicStyle, consent: COMIC_ANALYSIS_CONSENT, ...(rewriteDraft ? { rewriteDraft: true } : {}) })

/** 채팅에서 그림마다 고른 대로 쓴다 — 쓰는 일은 새 프로젝트와 같은 곳(runMaterialPlan)이 한다. */
async function runChatImagePlan(get: () => GlobalChatState, plan: ImageRoleGate, comicStyle: 'lock' | 'adapt' | null): Promise<void> {
  const result = await runMaterialPlan(get, materialPlanFromRoles(plan, comicStyle))
  await result.styleDone
}

function projectChatStage(): { projectId: string | null; stage: StageId } {
  const project = useProjectStore.getState()
  return { projectId: project.projectId, stage: project.currentStage }
}

function isProducerChoice(suggestion: ChatSuggestion | null): boolean {
  return suggestion?.stage === 'producer' && (suggestion.action?.kind === 'choices' || !!suggestion.restoredChoices)
}

function saveChoiceStateMarker(suggestion: ChatSuggestion | null): void {
  if (!suggestion || (!suggestion.restoredChoices && suggestion.action?.kind !== 'choices')) return
  const { projectId } = projectChatStage()
  if (!projectId) return
  const marker = suggestion
    ? suggestion.restoredChoices
      ? choiceSuggestionMarker({
          id: suggestion.id,
          stage: suggestion.stage,
          content: suggestion.content,
          labels: suggestion.restoredChoices.options,
        })
      : choiceSuggestionMarker({
          id: suggestion.id,
          stage: suggestion.stage,
          content: suggestion.content,
          labels: suggestion.action?.kind === 'choices'
            ? suggestion.action.options.map((option) => option.label)
            : [],
        })
    : choiceSuggestionMarker(null)
  saveChatMessage(projectId, suggestion.stage, 'model', marker)
}

function saveChoiceClearMarker(stage: StageId): void {
  const { projectId } = projectChatStage()
  if (projectId) saveChatMessage(projectId, stage, 'model', choiceSuggestionMarker(null))
}

function flushCompletion(stage: StageId, label: string): void {
  const key = completionKey(stage, label)
  const entry = pendingCompletions[key]
  if (!entry) return
  delete pendingCompletions[key]
  const projectId = useProjectStore.getState().projectId
  // ✓ prefix 는 상태 행 판별(chat-blocks.classifyChatMessage)이 읽는 고정 마커다 — 번역 밖에 둔다.
  const locale = contentLocale()
  const content =
    entry.count > 1
      ? `✓ ${translate(locale, '{count} {label} generations finished. Check the {stage} tab.', {
          count: entry.count,
          label,
          stage: STAGE_LABEL[stage],
        })}`
      : `✓ ${translate(locale, '{label} generation finished. Check the {stage} tab.', {
          label,
          stage: STAGE_LABEL[stage],
        })}`
  useGlobalChatStore.setState((state) => ({
    messages: [...state.messages, { id: makeId(), stage, role: 'model', content }],
  }))
  if (projectId) saveChatMessage(projectId, stage, 'model', content)
}

// ── 스테이지 핸드오프 (#handoff-to-chat 2026-07-31) ──────────────────────────
// 탭 하단 버튼을 걷어내고 채팅으로 옮겼다. 제안 버튼은 utterance 를 입력창에 넣어 보낼 뿐이라,
//   버튼과 타이핑이 아래 같은 함수로 수렴한다(경로가 갈리지 않는다).

/** 핸드오프 가부 — 코드 게이트가 판정한다(모델 아님, architecture §3). 막혔으면 사유 목록. */
/**
 * 채팅이 해석한 "이 그림체로 가줘" 의도를 프로젝트 스타일 앵커로 확정한다.
 *
 * 모델은 imageIndex 만 준다 — 이번 턴에 붙인 이미지 목록에서 URL 을 꺼내는 건 우리 몫이다.
 * 실제 저장·검증(우리 스토리지 경로인지, medium 이 카탈로그에 있는지)은 서버가 한다.
 *
 * 반환: 실패 사유(사용자에게 보일 문장) 또는 null(적용했거나 의도가 없었음).
 */
/** 이번 턴 첨부에서 모델이 짚은 그림 — 조각이면 그 그림의 원본으로(긴 그림은 조각으로 잘려 모델에 간다). */
function attachmentImageAt(attachments: { imageUrls?: string[]; thumbUrls?: string[]; images?: ChatImageInput[] } | undefined, index: number): ChatImageInput | null {
  const url = attachments?.imageUrls?.[index]
  if (!url) return null
  const owner = attachments?.images?.find((image) => image.thumbUrl === url || image.sliceUrls.includes(url))
  if (owner) return owner
  const name = translate(contentLocale(), 'this picture') // copy-ok: fragment
  const thumbs = attachments?.thumbUrls ?? []
  // 그림마다 조각이 하나면 순서가 같다 — 원본 주소를 쓴다.
  if (thumbs.length === (attachments?.imageUrls?.length ?? 0) && thumbs[index]) return { id: thumbs[index], name, thumbUrl: thumbs[index], sliceUrls: [url] }
  return { id: url, name, thumbUrl: url, sliceUrls: [url] }
}

/**
 * #p1-attach: 채팅 모델이 첨부 그림을 그림체로 쓰자고 했다 — 바로 정하지 않고 묻는다(2026-10-10 오너 결정 "묻고 정한다").
 *   고르면 새 프로젝트 · 채팅과 같은 길(runMaterialPlan → 매체 고르기 · 고정 · 분석)로 정한다. 모델은 인덱스만 주고 그림은
 *   이번 턴 첨부에서 꺼낸다 — 모델이 뱉은 주소는 나중에 이미지 생성 프로바이더가 직접 가져가므로 믿지 않는다.
 *   돌려주는 값 = 사용자에게 알릴 문제(어느 그림인지 모름 · 고정된 그림체), 없으면 null.
 */
function offerStyleFromAttachment(
  get: () => GlobalChatState,
  intent: unknown,
  attachments: { imageUrls?: string[]; thumbUrls?: string[]; images?: ChatImageInput[] } | undefined,
  projectId: string | null,
): string | null {
  if (!intent || typeof intent !== 'object' || !projectId) return null
  const { imageIndex } = intent as Record<string, unknown>
  if (typeof imageIndex !== 'number' || !Number.isInteger(imageIndex)) return null
  // 고정된 그림체(2026-10-09 오너)는 다른 그림으로 바꾸지 않는다 — 저장 창구도 409 로 막는다.
  if (useProducerStore.getState().customStyleAnchor?.locked === true) return translate(contentLocale(), "The art style comes from the picture you chose, so it can't be changed.")
  const image = attachmentImageAt(attachments, imageIndex)
  // 모델이 없는 인덱스를 짚었다. 조용히 넘기면 "화풍 잡았어요"만 남는다.
  if (!image) return translate(contentLocale(), "I couldn't tell which image you meant. Please tell me again.")
  const voice = contentLocale()
  const id = `style-attachment:${makeId()}`
  get().offerSuggestion(
    {
      id,
      stage: 'producer',
      content: translate(voice, 'Use this picture as the art style? If you do, the picture goes to an analysis model and the art style is then fixed.'),
      dismissible: true,
      action: { kind: 'choices', options: styleAttachmentOptions(voice) },
    },
    { preempt: true },
  )
  // 질문이 떠야 답을 기다린다 — 내릴 수 없는 다른 단계가 떠 있으면 묻지 않는다(그림은 참고 자료로 남는다).
  if (get().suggestion?.id === id) useGlobalChatStore.setState({ styleAttachmentGate: { projectId, image } })
  return null
}

/** 씬 스토리 확정을 보내는 중인 프로젝트 — 두 번 누름 방지(2026-10-01). */
const sceneGateInFlight = new Set<string>()

/** Director 의 보드 이름(씬 · 샷 전체 번호) — 채팅이 샷을 부르는 이름과 같다(오너 2026-11-02 "전체 번호로 통일").
 *  말은 그 이름이 들어갈 채팅 줄의 언어(오너 2026-11-14 답 7) — 번호만 쓰는 곳도 같은 이름표를 쓴다. */
function directorBoardNames(locale: AppLocale) {
  const writerBoard = useWriterStore.getState()
  return boardNodeNames(writerBoard.sceneManifest, writerBoard.shots, locale)
}

/** 지금 고른 샷(노드 id) — "고른 샷 영상 만들어 줘"가 쓴다. */
function selectedShotNodeIds(): string[] {
  const canvas = useDirectorCanvasStore.getState()
  const node = canvas.nodes.find((item) => item.id === canvas.selectedNodeId)
  return node && isShotData(node.data) ? [node.id] : []
}

/**
 * 채팅의 영상 부탁이 겨누는 샷을 정한다(오너 2026-11-14 9번 "루미에게 부탁하면 바로 실행해줘" — 확인 카드가 없다).
 *   막이: 사용자가 분명히 말한 샷만(번호 · 생성 말과 붙은 묶음 말), 모호하면 묻고, 만들지 말라면 만들지 않는다(lib/director/chat-video-targets).
 *   이미 영상이 있거나 만드는 중인 샷은 뺀다. 시작은 startVideosFor(Take 셈 뒤 버튼과 같은 일괄 실행 길).
 */
/** 보드가 보이는 샷 상태 그대로 — 캔버스 노드 + 큐에 떠 있는 작업 + 일괄이 맡아 아직 내지 않은 샷(빠른 칩 · 채팅 "실패한 샷"이 같이 쓴다). */
function directorBoardStates(nodes: readonly DirectorNode[], projectId: string | null): Map<string, DirectorShotState> {
  const canvas = useDirectorCanvasStore.getState()
  return directorShotStatesNow(nodes, activeJobsSnapshot(projectId), directorPendingContext({
    nodes,
    realBatchBusy: canvas.realBatchBusy,
    realBatchCancelled: canvas.realBatchCancelled,
    realBatchShotIds: canvas.realBatchShotIds,
    writerShots: useWriterStore.getState().shots ?? [],
    videoBatchCancelled: canvas.videoBatchCancelled,
    videoPendingShotIds: canvas.videoBatchQueue?.pendingShotIds ?? [],
  }))
}

/** 다시 만들 수 있는 샷(노드 id, 캔버스 순서) — 영상이 이미 있어도 되고 보드에서 영상을 만드는 중인 샷만 뺀다(리드 결정 · 샷 상세 [다시 만들기]는 늘 새 Take). */
function directorRemakableShots(nodes: readonly DirectorNode[], projectId: string | null): string[] {
  const states = directorBoardStates(nodes, projectId)
  return [...states].filter(([, state]) => state !== 'video_generating').map(([id]) => id)
}

/** 이 샷들 중 보드에서 영상이 이미 있는 샷(노드 id) — "다시" 없이 번호로 댔을 때 "이미 영상이 있어요"라고 말한다(리드 11/14). */
function directorShotsWithVideo(shotIds: readonly string[]): string[] {
  const { nodes, projectId } = useDirectorCanvasStore.getState()
  const states = directorBoardStates(nodes, projectId)
  return shotIds.filter((id) => states.get(id) === 'video_done')
}

/** "샷 1에는 이미 영상이 있어요. 새 Take 로 다시 만들려면 "샷 1 영상 다시 만들어줘"라고 말해 주세요." — 영어는 샷 수에 따라 단수 · 복수. Take 를 쓰지 않는다. */
function alreadyHasVideoLine(locale: AppLocale, shotIds: readonly string[], shots: string): string {
  return shotIds.length === 1
    ? translate(locale, '{shots} already has a video. To make a new Take, say "Make the video for {shots} again".', { shots })
    : translate(locale, '{shots} already have videos. To make new Takes, say "Make the videos for {shots} again".', { shots })
}

/** 영상을 만들 이미지가 있는지(키 = 샷 노드 id) — 'ready' 이미지 완료 · 'drawing' 그리는 중(이미지 일괄이 맡아 차례를 기다리는 샷도 — 보드와 같음) ·
 *  'missing' 없음 · 실패. 서버 영상 묶음도 이미지가 없는 샷은 건너뛰고(missing_storyboard) 그 까닭은 화면에 안 보인다 — 보내기 전에 거른다(리드 11/14 B1). */
/** 샷 목록 줄의 단수 · 복수 — 샷이 여럿이면 영어는 복수 문장(리드 11/14 영어 재점검 B4). 한국어는 두 키가 같은 꼴. */
function shotsLine(locale: AppLocale, count: number, one: string, many: string, vars: Record<string, string | number>): string {
  return countText((key, params) => translate(locale, key, params), count, one, many, vars)
}

/** Lumi 에게 보내는 보드 맥락의 샷 줄 이미지 표시(있음 · 그리는 중 · 없음) — 앱은 이미지가 있는 샷만 영상을 만든다(리드 11/14 영어 재점검 B3).
 *  그리는 중은 보드처럼 이미지 일괄이 맡아 차례를 기다리는 샷도. 노드 트리의 샷 줄에 붙여 노드 id 를 두 번 싣지 않는다(검토 a — 맥락 크기). */
function directorShotImages(): Map<string, 'ready' | 'drawing' | 'missing'> {
  return shotImageReadiness(useDirectorCanvasStore.getState().nodes.filter((node) => isShotData(node.data)).map((node) => node.id))
}

/** 프롬프트 규칙이 가리키는 "### Shot images" 머리 — 샷마다의 표시는 노드 트리의 샷 줄에 있다고 샷 수와 상관없이 한 번만 알린다. */
const SHOT_IMAGES_NOTE = '### Shot images\nEach shot line in the node tree shows its image in the parentheses: image ready, image being made or no image. The app makes a video only for a shot whose image is ready.'

function shotImageReadiness(shotIds: readonly string[]): Map<string, 'ready' | 'drawing' | 'missing'> {
  const { nodes, projectId } = useDirectorCanvasStore.getState()
  const states = directorBoardStates(nodes, projectId)
  return new Map(shotIds.map((id) => {
    const node = nodes.find((n) => n.id === id)
    const status = node && isShotData(node.data) ? node.data.storyboardImage?.status ?? null : null
    if (status === 'generating' || states.get(id) === 'image_generating') return [id, 'drawing'] as const
    return [id, status === 'completed' ? 'ready' : 'missing'] as const
  }))
}

/** 이미지가 있는 샷만 남긴다 — 그리는 중이면 "이미지를 만드는 중이에요", 없으면 "이미지가 먼저 필요해요"를 먼저 말하고 뺀다(리드 11/14 B1).
 *  영상을 보내기 전(startVideosFor)과 되묻기 전(목록 · Take 수, B1 ③)이 같이 쓴다. */
function withImagesOnly(shotIds: readonly string[], locale: AppLocale, say: (line: string) => void): string[] {
  const readiness = shotImageReadiness(shotIds)
  const nodes = useDirectorCanvasStore.getState().nodes
  const names = directorBoardNames(locale)
  const shotsLabel = (ids: readonly string[]) => shotListLabel(locale, ids.map((id) => shotLabelOf(nodes.find((node) => node.id === id), names)))
  const drawing = shotIds.filter((id) => readiness.get(id) === 'drawing')
  const missing = shotIds.filter((id) => readiness.get(id) === 'missing')
  if (drawing.length > 0) say(shotsLine(locale, drawing.length, 'The image for {shots} is being made. You can make the video once it is done.', 'The images for {shots} are being made. You can make the videos once they are done.', { shots: shotsLabel(drawing) }))
  if (missing.length > 0) say(shotsLine(locale, missing.length, 'The video for {shots} needs an image first.', 'The videos for {shots} need an image first.', { shots: shotsLabel(missing) }))
  return shotIds.filter((id) => readiness.get(id) === 'ready')
}

/** 이 샷들 중 보드에서 영상을 만드는 중인 샷(노드 id) — 다시 부탁했는데 만드는 중이라 뺄 때 "지금 만드는 중이에요"라고 말한다. */
function directorShotsBeingMade(shotIds: readonly string[]): string[] {
  const { nodes, projectId } = useDirectorCanvasStore.getState()
  const states = directorBoardStates(nodes, projectId)
  return shotIds.filter((id) => states.get(id) === 'video_generating')
}

async function groundChatVideos(input: { userText: string; requested: string[] | null }): Promise<VideoGrounding> {
  // 러너는 지연 로드 — video-batch-client 가 이 스토어를 import 하므로 정적 import 는 순환이 된다.
  const { eligibleVideoBatchShotIds } = await import('@/lib/director/video-batch-client')
  const { nodes, projectId } = useDirectorCanvasStore.getState()
  return groundVideoRequest({
    text: input.userText,
    requested: input.requested,
    // "실패한 샷"은 보드가 빨강(영상 실패)으로 보이는 샷 그대로 — 멈춘 Take 규칙까지 같은 판단(리드 검토 a).
    shots: directorShotRefs(nodes, directorBoardNames(contentLocale()), directorBoardStates(nodes, projectId)),
    // 다시 만들기 부탁이면 번호로 댄 샷은 영상이 있어도 겨눈다(묶음 말은 지금처럼 — 리드 결정).
    remakable: asksRemake(input.userText) ? directorRemakableShots(nodes, projectId) : undefined,
    eligible: eligibleVideoBatchShotIds(nodes),
    selected: selectedShotNodeIds(),
  })
}

/** 막이가 만들지 않기로 한 영상 부탁에 Lumi 가 하는 말 — 묻기 · 만들지 않음 · 그런 샷 없음. 시작하거나 목록으로 되물을 샷이 있으면 null. */
function groundingReply(grounding: VideoGrounding, t: (key: string) => string): string | null {
  if (grounding.kind === 'ask') return t("Which shots should get videos? Tell me the numbers, like 'shot 3'. Videos use Takes, so I only make the shots you name.")
  if (grounding.kind === 'none') return t('I did not make any videos.')
  return grounding.kind === 'run' && grounding.shotIds.length === 0 ? t('There are no such shots right now.') : null
}

/** 실제로 제출할 수 없는 샷이 끼어 있으면 그 까닭(Writer 에 없는 샷 · 준비 안 된 연결 · 없는 샷), 아니면 null — 시작 전 · 되묻기 전에 본다. */
async function videoHoldReason(shotIds: readonly string[]): Promise<string | null> {
  const { buildVideoBatchInputs } = await import('@/lib/director/video-batch-inputs')
  const { projectId, nodes } = useDirectorCanvasStore.getState()
  const reason = buildVideoBatchInputs(projectId, nodes, [...shotIds]).skipped[0]?.reason
  if (!reason) return null
  return translate(contentLocale(), reason === 'missing_writer_shot_id'
    ? 'Video generation is on hold because a shot is not linked to Writer. Please request videos for shots created in Writer.'
    : reason === 'unresolvable_manual_wiring'
      ? 'Video generation is on hold because a connected image or previous video is not ready. Check the image connections or wait for the previous video to finish.'
      : 'Video generation is on hold because a shot could not be found. Check the current shots and try again.')
}

/** 번호를 묻기 전에 — 모델이 고른 샷(칸이 비었으면 같은 답에서 더한 샷)에 제출할 수 없는 샷이 끼면 그 까닭, 아니면 null(검토 b efac9881).
 *  칸이 비었을 때 보드 전체를 보면 보드에 원래 있던 낼 수 없는 샷 때문에 번호 대신 엉뚱한 까닭을 말한다(재검토 낮음 3). */
async function askHoldReason(requested: readonly string[] | null, addedShotIds: readonly string[]): Promise<string | null> {
  const { eligibleVideoBatchShotIds } = await import('@/lib/director/video-batch-client')
  const eligible = eligibleVideoBatchShotIds(useDirectorCanvasStore.getState().nodes)
  const candidates = requested ?? addedShotIds
  return videoHoldReason(eligible.filter((id) => candidates.includes(id)))
}

/** 되묻는 말 — "샷 1·3·4 영상 3개(Take 15)를 만들까요? '응'이라고 하면 시작해요." Take 를 안 쓰는 계정이면 Take 수는 뺀다. */
async function confirmVideosLine(shotIds: readonly string[], locale: AppLocale, remake = false, fixes?: Readonly<Record<string, DirectorVideoFix>>): Promise<string> {
  const t = (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars)
  const nodes = useDirectorCanvasStore.getState().nodes
  const names = directorBoardNames(locale)
  const shots = shotListLabel(locale, shotIds.map((id) => shotLabelOf(nodes.find((node) => node.id === id), names)))
  // 지연 로드 — Take 계산기 · 잔액 훅(영상 러너와 같은 까닭).
  const [{ videoBatchTakeCosts }, { fetchTakeBalance }] = await Promise.all([import('@/lib/director/video-batch-plan'), import('@/lib/billing/use-take-balance')])
  const takes = await fetchTakeBalance()
  const cost = (remake ? remakeTakeCosts(nodes, shotIds, fixes) : videoBatchTakeCosts(nodes, shotIds)).reduce((sum, n) => sum + n, 0)
  const free = takes.mode === 'off' && !takes.failed
  if (shotIds.length === 1) {
    return free ? t('Shall I make the video for {shots}? Say yes to start.', { shots }) : countText(t, cost, 'Shall I make the video for {shots} (1 Take)? Say yes to start.', 'Shall I make the video for {shots} ({takes} Takes)? Say yes to start.', { shots, takes: cost })
  }
  return free
    ? t('Shall I make {count} videos for {shots}? Say yes to start.', { count: shotIds.length, shots })
    : t('Shall I make {count} videos for {shots} ({takes} Takes)? Say yes to start.', { count: shotIds.length, shots, takes: cost })
}

/** Take 를 쓰는 생성이 묶인 카드 — 옛 영상 일괄 카드 · 영상이 묶인 글 카드. 이런 카드는 그 카드를 낸 단계에서만 말로 승인한다. */
function proposalUsesTakes(proposal: PendingProposal): boolean {
  if (proposal.kind === 'directorGenerateVideoBatch') return true
  const held = proposal.kind === 'directorTextEdit' ? (proposal.payload.then as HeldDirectorWork | undefined) : undefined
  return !!held && (held.videos.length > 0 || (held.remakes ?? []).length > 0)
}

/** Lumi 가 되물은 목록에 "그래" — 승인 말(좋아 · 진행 · yes …)에 짧은 대답(응 · 네 · 어 · ㅇㅇ · yeah)을 더한다. 되묻기에서만 쓴다. */
function saysYes(text: string): boolean {
  // "네?" · "좋아?"는 되묻는 말이다 — 물음표가 있으면 "그래"가 아니다(재재검토 b 보통 D).
  if (/[?？]/.test(text)) return false
  const said = text.trim().replace(/[.!,~…]+/g, '').trim()
  return isApprovalUtterance(said) || /^(?:응|웅|어|ㅇㅇ|네|예|넵|sure|yep|yeah|yes please)$/i.test(said) // i18n-ok: 사용자 대답을 알아듣는 낱말 목록 자체
}

/** "네?" · "응?" · "yes?" · "좋아?" — 물음표가 붙은 짧은 "그래". 시작하지 않고 다시 묻는다. */
function asksBackYes(text: string): boolean {
  return /[?？]/.test(text) && saysYes(text.replace(/[?？]+/g, ''))
}

/** 이 프로젝트의 기다리는 글 카드와 그 카드가 건 샷(그 샷 · 그 씬) — 그 샷의 그림 · 영상은 카드 [적용]을 기다린다(재검토 b 보통 B). */
function waitingTextCard(projectId: string | null | undefined): { proposal: PendingProposal; bound: Set<string> } | null {
  const proposal = useGlobalChatStore.getState().pendingProposal
  if (!projectId || proposal?.kind !== 'directorTextEdit' || proposal.payload.projectId !== projectId) return null
  const edits = Array.isArray(proposal.payload.edits) ? (proposal.payload.edits as DirectorTextEdit[]) : []
  return { proposal, bound: textBoundShotIds(edits, useDirectorCanvasStore.getState().nodes) }
}

/** 기다리는 글 카드에 그림 · 영상을 더 묶는다 — 카드의 묶음 · 안내 줄을 고치고, Lumi 가 "글 고침 카드를 [적용]하면 그 글로 만들어요"라고 말한다. */
async function holdOnTextCard(
  card: { proposal: PendingProposal },
  more: HeldDirectorWork,
  say: (content: string) => void,
): Promise<void> {
  const locale = contentLocale()
  const t = (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars)
  // 묶는 영상은 지금 이미지가 있는 샷만 — 없거나 그리는 중이면 그 자리에서 말하고 묶지 않는다([적용]은 카드 줄이 말한 그 목록만, 리드 11/14).
  const videos = withImagesOnly(more.videos, locale, say)
  const remakes = withImagesOnly(more.remakes ?? [], locale, say)
  more = { ...more, videos, remakes, named: (more.named ?? []).filter((id) => videos.includes(id) || remakes.includes(id)) }
  if (!more.allBlankImages && more.images.length === 0 && videos.length === 0 && remakes.length === 0) return
  const names = directorBoardNames(locale)
  const nodes = useDirectorCanvasStore.getState().nodes
  const before = (card.proposal.payload.then as HeldDirectorWork | undefined) ?? { images: [], allBlankImages: false, videos: [] }
  const then: HeldDirectorWork = {
    images: [...new Set([...before.images, ...more.images])],
    allBlankImages: before.allBlankImages || more.allBlankImages,
    videos: [...new Set([...before.videos, ...more.videos])],
    remakes: [...new Set([...(before.remakes ?? []), ...(more.remakes ?? [])])],
    named: [...new Set([...(before.named ?? []), ...(more.named ?? [])])],
    ...(mergeChanges(before.imageChanges, more.imageChanges) ? { imageChanges: mergeChanges(before.imageChanges, more.imageChanges) } : {}),
    ...(mergeChanges(before.videoFixes, more.videoFixes) ? { videoFixes: mergeChanges(before.videoFixes, more.videoFixes) } : {}),
  }
  const edits = Array.isArray(card.proposal.payload.edits) ? (card.proposal.payload.edits as DirectorTextEdit[]) : []
  const impact = [...directorTextEditLines(locale, edits, nodes, names), ...(await heldWorkLines(then, locale, names))]
  // 묶는 사이(잔액을 읽는 동안) 사람이 그 카드를 적용하거나 버렸으면 카드를 되살리지 않는다 — 버린 글이 다시 [적용]될 수 있었다(검토 a 통합).
  if (useGlobalChatStore.getState().pendingProposal?.id !== card.proposal.id) {
    say(t("The text card closed in the meantime, so I didn't start what was waiting for it. Please ask again."))
    return
  }
  useGlobalChatStore.getState().offerPendingProposal({
    ...card.proposal,
    impact,
    payload: { ...card.proposal.payload, then },
  })
  const shots = (ids: readonly string[]) => shotListLabel(locale, ids.map((id) => shotLabelOf(nodes.find((node) => node.id === id), names)))
  if (more.allBlankImages) say(t('Applying the text card makes the live-action images with the new text.'))
  if (more.images.length > 0) say(shotsLine(locale, more.images.length, 'Applying the text card makes the image for {shots} with the new text.', 'Applying the text card makes the images for {shots} with the new text.', { shots: shots(more.images) }))
  const moreVideos = [...more.videos, ...(more.remakes ?? [])]
  if (moreVideos.length > 0) say(shotsLine(locale, moreVideos.length, 'Applying the text card makes the video for {shots} with the new text.', 'Applying the text card makes the videos for {shots} with the new text.', { shots: shots(moreVideos) }))
}

/** 글 카드 [적용]에 묶인 생성(검토 b 보통 1) — [적용]이면 글을 바꾼 뒤 만들고, [버리기]면 만들지 않는다. 샷은 노드 id. */
interface HeldDirectorWork {
  images: string[]
  /** "이미지 필요한 샷 전부" 그림(글이 걸린 빈 샷이 끼어 있어 통째로 묶음). */
  allBlankImages: boolean
  videos: string[]
  /** 다시 만들기("다시 만들어줘" · 알림 카드 [다시 만들기]) — [적용] 뒤 그 샷의 가장 최근 Take 설정을 이어받아 만든다(리드 낮음 6). */
  remakes?: string[]
  /** 그 부탁에서 번호로 댄 샷 — [적용] 뒤에도 영상이 있으면 다시 만들기로 새 Take(리드 11/14). 그 밖은 그사이 영상이 생기면 뺀다. */
  named?: string[]
  /** 그림 고치기의 바꿀 점(샷 노드 id → 글, 오너 2026-11-26 O8 (a)) — [적용] 뒤 지금 그림을 바탕으로 바꿀 점만 고친다. */
  imageChanges?: Record<string, string>
  /** 영상 다시 만들기의 고치기(샷 노드 id → 바꿀 점 · 고른 모델 · 해상도 · 보던 Take, 오너 O8 (e)(f) · 검토 rev-director 2번) — [적용] 뒤 새 Take 에 싣는다. */
  videoFixes?: Record<string, DirectorVideoFix>
}

/** 그 샷의 그림을 지금 그리는 중인가 — 스토어가 같은 샷의 진행 중 작업에 새 부탁을 조용히 버린다(generateStoryboardImage 의 deduped). */
function shotImageDrawing(nodes: readonly DirectorNode[], shotNodeId: string): boolean {
  const node = nodes.find((n) => n.id === shotNodeId)
  return !!node && isShotData(node.data) && node.data.storyboardImage?.status === 'generating'
}

/** 영상 다시 만들기의 고치기 한 샷 몫 — 바꿀 점(Lumi 가 담은 글)과, 샷 상세 영상 고치기에서 고른 모델 · 해상도 · 보던 Take. */
export interface DirectorVideoFix {
  change?: string
  fromTakeId?: string
  provider?: VideoModelKey
  resolution?: VideoResolution
  /** 샷 상세에서 고른 영상 방식(오너 2026-11-27 N4a) — 없으면 이어받는 Take 의 방식. */
  videoMode?: VideoMode
  /** 이어서면 누를 때 잡은 앞 영상 마지막 장면. */
  continueFrom?: ContinueFrom
}
/** 샷 상세 영상 고치기가 맡긴 그 부탁의 설정(askLumiToFix 가 적는다). */
export interface DirectorVideoFixIntent {
  projectId: string
  shotNodeId: string
  fromTakeId: string | null
  provider: VideoModelKey
  resolution: VideoResolution
  videoMode?: VideoMode
  continueFrom?: ContinueFrom
}

/** 맡긴 고치기 설정 → 다시 만들기의 새 Take 설정(모델 · 해상도 · 방식 · 이어서 출처). 얹을 것이 없으면 undefined(지금처럼 이어받은 설정 그대로). */
export function fixVideoOverride(fix: DirectorVideoFix | undefined): VideoOverride | undefined {
  if (!fix) return undefined
  const override: VideoOverride = {
    ...(fix.provider ? { provider: fix.provider } : {}),
    ...(fix.resolution ? { resolution: fix.resolution } : {}),
    ...(fix.videoMode ? { videoMode: fix.videoMode } : {}),
    ...(fix.videoMode === 'continue' && fix.continueFrom ? { continueFrom: fix.continueFrom } : {}),
  }
  return Object.keys(override).length > 0 ? override : undefined
}

/** 그 샷들의 고치기 — 바꿀 점은 모두에, 맡긴 설정은 그 샷에만. 아무것도 없으면 undefined(옛 모양 그대로). */
function fixesFor(ids: readonly string[], change: string | undefined, intent: DirectorVideoFixIntent | null | undefined): Record<string, DirectorVideoFix> | undefined {
  const out: Record<string, DirectorVideoFix> = {}
  for (const id of ids) {
    const fix: DirectorVideoFix = {
      ...(change ? { change } : {}),
      ...(intent && intent.shotNodeId === id
        ? {
            ...(intent.fromTakeId ? { fromTakeId: intent.fromTakeId } : {}),
            provider: intent.provider,
            resolution: intent.resolution,
            ...(intent.videoMode ? { videoMode: intent.videoMode } : {}),
            ...(intent.videoMode === 'continue' && intent.continueFrom ? { continueFrom: intent.continueFrom } : {}),
          }
        : {}),
    }
    if (Object.keys(fix).length > 0) out[id] = fix
  }
  return Object.keys(out).length > 0 ? out : undefined
}
/** 두 목록을 합친다 — 뒤(새 부탁)가 이긴다. 둘 다 없으면 undefined. */
function mergeChanges<T>(a: Record<string, T> | undefined, b: Record<string, T> | undefined): Record<string, T> | undefined {
  return a || b ? { ...a, ...b } : undefined
}

/** 글 카드에 싣는 줄 — "적용하면 샷 1 영상을 바로 만들어요 · Take 5". 영상은 그 샷의 지금 모델 · 해상도로 센 Take 다. */
async function heldWorkLines(held: HeldDirectorWork, locale: AppLocale, names: ReturnType<typeof directorBoardNames>): Promise<string[]> {
  const t = (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars)
  const nodes = useDirectorCanvasStore.getState().nodes
  const shots = (ids: readonly string[]) => shotListLabel(locale, ids.map((id) => shotLabelOf(nodes.find((node) => node.id === id), names)))
  const lines: string[] = []
  if (held.allBlankImages) lines.push(t('Applying also makes the live-action images for the shots that need one right away · No Takes used.'))
  if (held.images.length > 0) lines.push(shotsLine(locale, held.images.length, 'Applying also makes the live-action image for {shots} right away · No Takes used.', 'Applying also makes the live-action images for {shots} right away · No Takes used.', { shots: shots(held.images) }))
  // 영상 수 · Take 수는 이미지가 있는 샷만 센다 — 없는 샷은 [적용] 뒤 "이미지가 먼저 필요해요"로 빠진다(리드 11/14, 되묻기 B1 ③ 과 같은 셈).
  const readiness = shotImageReadiness([...held.videos, ...(held.remakes ?? [])])
  const videos = held.videos.filter((id) => readiness.get(id) === 'ready')
  const remakes = (held.remakes ?? []).filter((id) => readiness.get(id) === 'ready')
  if (videos.length > 0 || remakes.length > 0) {
    // 지연 로드 — Take 계산기 · 잔액 훅(영상 러너와 같은 까닭).
    const [{ videoBatchTakeCosts }, { fetchTakeBalance }] = await Promise.all([import('@/lib/director/video-batch-plan'), import('@/lib/billing/use-take-balance')])
    const takes = await fetchTakeBalance()
    const ids = [...videos, ...remakes]
    const cost = [...videoBatchTakeCosts(nodes, videos), ...remakeTakeCosts(nodes, remakes, held.videoFixes)].reduce((sum, n) => sum + n, 0)
    lines.push(takes.mode === 'off' && !takes.failed
      ? shotsLine(locale, ids.length, 'Applying also makes the video for {shots} right away.', 'Applying also makes the videos for {shots} right away.', { shots: shots(ids) })
      : shotsLine(locale, ids.length, cost === 1 ? 'Applying also makes the video for {shots} right away · 1 Take.' : 'Applying also makes the video for {shots} right away · {takes} Takes.', 'Applying also makes the videos for {shots} right away · {takes} Takes.', { shots: shots(ids), takes: cost }))
  }
  return lines
}

/** 글 카드 [적용] 뒤 — 묶어 둔 그림 · 영상을 바뀐 글로 만든다(그림은 버튼과 같은 길로 Take 없이, 영상은 Take 셈 뒤). */
async function runHeldDirectorWork(held: HeldDirectorWork, ctx: {
  projectId: string
  traceId?: string | null
  say: (content: string) => void
  onJob: GenerationJobObserver
  isCurrent: () => boolean
}): Promise<void> {
  const locale = contentLocale()
  const t = (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars)
  const canvas = useDirectorCanvasStore.getState()
  const options = { ...(ctx.traceId ? { traceId: ctx.traceId } : {}), onJob: ctx.onJob }
  if (held.allBlankImages || held.images.length > 0) {
    if (canvas.realBatchBusy) {
      ctx.say(t('Batch live-action generation is running. Try again after it finishes.'))
    } else if (held.allBlankImages) {
      const count = canvas.nodes.filter((node) => isShotData(node.data) && node.data.storyboardImage?.status !== 'completed' && node.data.storyboardImage?.status !== 'generating').length
      const { runRealBatch } = await import('@/lib/director/real-batch-client')
      if (!ctx.isCurrent()) return
      void runRealBatch(ctx.projectId, options)
      ctx.say(t('Started making live-action images for {count} shots · No Takes used. Progress shows on the line above the cards.', { count }))
    } else {
      const names = directorBoardNames(locale)
      const label = (ids: readonly string[]) => shotListLabel(locale, ids.map((id) => shotLabelOf(canvas.nodes.find((node) => node.id === id), names)))
      // 그사이 그리기가 시작된 샷은 보내지 않고 그렇다고 말한다(검토 rev-director 3번 — 스토어가 조용히 버린다).
      const drawing = held.images.filter((id) => shotImageDrawing(canvas.nodes, id))
      const toMake = held.images.filter((id) => !drawing.includes(id))
      // 그림 고치기의 바꿀 점(오너 O8 (a))이 있으면 실어 지금 그림을 바탕으로 고친다.
      for (const id of toMake) void canvas.generateStoryboardImage(id, held.imageChanges?.[id] ? { ...options, changeNote: held.imageChanges[id] } : options)
      if (toMake.length > 0) {
        ctx.say(t('Started making live-action images for {shots} · No Takes used. Progress shows on the line above the cards.', { shots: label(toMake) }))
      }
      if (drawing.length > 0) {
        ctx.say(shotsLine(locale, drawing.length, 'The image for {shots} is being made right now. Ask again when it is done.', 'The images for {shots} are being made right now. Ask again when they are done.', { shots: label(drawing) }))
      }
    }
  }
  if (held.videos.length > 0) await startVideosFor({ shotIds: held.videos, say: ctx.say, onJob: ctx.onJob, isCurrent: ctx.isCurrent, named: held.named })
  if ((held.remakes ?? []).length > 0) await startVideosFor({ shotIds: held.remakes ?? [], say: ctx.say, onJob: ctx.onJob, isCurrent: ctx.isCurrent, remake: true, named: held.named, fixes: held.videoFixes })
}

/**
 * 고른 샷(노드 id)의 영상을 바로 시작한다 — 말로 부탁한 영상(startChatVideos)과 빠른 칩이 같이 쓴다.
 *   버튼과 같은 일괄 실행 길(runVideoBatch)을 타고, 그 전에 Take 를 센다 — 모자라면 하나도 시작하지 않고 필요한 Take · 가진 Take 를 말한다.
 *   시작하면 무엇을 몇 Take 로 시작했는지 되짚는다.
 */
async function startVideosFor(input: {
  shotIds: string[]
  say: (content: string) => void
  onJob?: GenerationJobObserver
  isCurrent: () => boolean
  /** 다시 만들기 — 샷마다 그 샷의 가장 최근 Take 설정을 이어받는 새 Take(넘기기 창 · 샷 상세 [다시 만들기]와 같은 remakeShotVideo, 리드 낮음 6 · (a)). */
  remake?: boolean
  /** 그 부탁에서 사람이 번호로 댄 샷 — 다시 만들기면 영상이 있어도 새 Take(리드 11/14). 알림 카드 · 칩 · 묶음 말은 넘기지 않는다
   *  (그사이 영상이 생긴 샷을 빼는 옛 규칙 그대로). "이미 영상이 있어요" 줄은 부탁을 받은 자리(답 가지 · 번호 대답)가 먼저 말한다. */
  named?: readonly string[]
  /** 다시 만들기의 고치기(샷 노드 id → 바꿀 점 · 고른 모델 · 해상도 · 보던 Take, 오너 O8 (e)(f) · 검토 rev-director 2번) — 그 샷의 새 Take 에 싣는다. 새 영상(다시 만들기 아님)에는 쓰지 않는다. */
  fixes?: Readonly<Record<string, DirectorVideoFix>>
}): Promise<void> {
  const locale = contentLocale()
  const t = (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars)
  if (!useDirectorCanvasStore.getState().projectId) return
  // 기다리는 글 카드가 건 샷은 옛 글로 만들지 않고 그 카드 [적용]에 묶는다(재검토 b 보통 B) — 채팅 · 칩 · 알림 카드 · 되묻기 "응" 모두 여기를 지난다.
  const card = waitingTextCard(useDirectorCanvasStore.getState().projectId)
  const waiting = card ? input.shotIds.filter((id) => card.bound.has(id)) : []
  if (card && waiting.length > 0) {
    const waitingNamed = waiting.filter((id) => input.named?.includes(id))
    await holdOnTextCard(card, input.remake
      ? { images: [], allBlankImages: false, videos: [], remakes: waiting, named: waitingNamed, ...(input.fixes ? { videoFixes: { ...input.fixes } } : {}) }
      : { images: [], allBlankImages: false, videos: waiting, named: waitingNamed }, input.say)
    input = { ...input, shotIds: input.shotIds.filter((id) => !card.bound.has(id)) }
    if (input.shotIds.length === 0) return
  }
  if (useDirectorCanvasStore.getState().videoBatchBusy) {
    input.say(t('A video batch is already running. Ask again when it finishes.'))
    return
  }
  // 러너 · 잔액 훅은 지연 로드 — video-batch-client 가 이 스토어를 import 하므로 정적 import 는 순환이 된다.
  const [{ runVideoBatch, eligibleVideoBatchShotIds }, { fetchTakeBalance }, { planVideoBatch, videoBatchTakeCosts, describeVideoBatchPlan }] =
    await Promise.all([
      import('@/lib/director/video-batch-client'),
      import('@/lib/billing/use-take-balance'),
      import('@/lib/director/video-batch-plan'),
    ])
  // 그사이 다른 길로 영상이 생겼거나 만드는 중인 샷은 뺀다 — 낼 것이 없는데 "시작했어요"라고 하지 않는다(재검토 b 낮음 1).
  //   영상 있는 샷의 새 Take 는 그 부탁에서 사람이 번호로 댄 때만(리드 11/14) — 다시 만들기의 번호로 댄 샷은 영상이 있어도 받는다(만드는 중만 뺀다).
  //   만드는 중이라 뺀 샷은 "지금 만드는 중이에요"라고 말한다.
  const { nodes: nodesNow, projectId: projectNow } = useDirectorCanvasStore.getState()
  const eligibleNow = new Set(eligibleVideoBatchShotIds(nodesNow))
  const remakableNow = new Set(directorRemakableShots(nodesNow, projectNow))
  const namedNow = new Set(input.named ?? [])
  const open = new Set(input.shotIds.filter((id) => eligibleNow.has(id) || (input.remake && namedNow.has(id) && remakableNow.has(id))))
  const making = directorShotsBeingMade(input.shotIds.filter((id) => !open.has(id)))
  if (making.length > 0) input.say(shotsLine(locale, making.length, 'The video for {shots} is being made right now.', 'The videos for {shots} are being made right now.', { shots: shotListLabel(locale, making.map((id) => shotLabelOf(nodesNow.find((node) => node.id === id), directorBoardNames(locale)))) }))
  input = { ...input, shotIds: input.shotIds.filter((id) => open.has(id)) }
  if (input.shotIds.length === 0) {
    if (making.length === 0) input.say(t('There are no such shots right now.'))
    return
  }
  const hold = await videoHoldReason(input.shotIds)
  if (!input.isCurrent()) return
  if (hold) {
    input.say(hold)
    return
  }
  const names = directorBoardNames(locale)
  const shotsLabel = (ids: readonly string[]) => shotListLabel(locale, ids.map((id) => shotLabelOf(useDirectorCanvasStore.getState().nodes.find((node) => node.id === id), names)))
  // 이미지가 없는 샷은 보내지 않는다 — 그리는 중이면 기다리고(옛 그림 · 그림 없이 만들지 않게), 없으면 먼저 그리라고 한다.
  //   다시 만들기 · 새 영상 모두 같다(넘기기 창 [다시 만들기] · 툴바 "영상 만들기는 이미지가 먼저 있어야 해요"와 같은 규칙, 리드 11/14 영어 재점검 B1).
  input = { ...input, shotIds: withImagesOnly(input.shotIds, locale, input.say) }
  if (input.shotIds.length === 0) return
  const { projectId: pid, nodes } = useDirectorCanvasStore.getState()
  const takes = await fetchTakeBalance()
  if (!input.isCurrent()) return
  // 잔액을 못 읽은 것은 "과금 꺼짐"이 아니다 — Take 셈 없이 시작하지 않는다(검토 b 낮음 4).
  if (takes.failed) {
    input.say(t("I couldn't check your Takes, so I didn't start. Please ask again in a moment."))
    return
  }
  const costs = input.remake ? remakeTakeCosts(nodes, input.shotIds, input.fixes) : videoBatchTakeCosts(nodes, input.shotIds)
  const plan = planVideoBatch(costs, takes.balance, takes.mode)
  if (plan.mode === 'enforce' && plan.short) {
    input.say(`${describeVideoBatchPlan(plan, t)[0]} ${t('I did not start any videos. Add Takes or ask for fewer shots.')}`)
    return
  }
  // Take 를 세는 사이 다른 묶음(다른 부탁 · 툴바)이 시작됐으면 러너는 아무것도 하지 않는다 — 시작했다고 말하지 않는다(검토 b 낮음 5).
  if (useDirectorCanvasStore.getState().videoBatchBusy) {
    input.say(t('A video batch is already running. Ask again when it finishes.'))
    return
  }
  const startedLine = (ids: readonly string[], takesUsed: number) => (plan.mode === 'off'
    ? t('Started making videos for {shots}. Progress shows on the line above the cards.', { shots: shotsLabel(ids) })
    : countText(t, takesUsed, 'Started making videos for {shots} · 1 Take. Progress shows on the line above the cards.', 'Started making videos for {shots} · {takes} Takes. Progress shows on the line above the cards.', { shots: shotsLabel(ids), takes: takesUsed }))
  if (input.remake) {
    // 샷마다 같은 다시 만들기 하나(remakeShotVideo)로 보낸다. 내 영상 동시 한도에 걸리면 뒤 샷도 같은 한도에 걸리니 더 보내지 않는다.
    const started: string[] = []
    const failed: string[] = []
    const uncertain: string[] = []
    let limited: string[] = []
    // 고른 영상 방식 때문에 서버가 막은 샷(앞 샷 영상이 바뀜 등) — 까닭별로 모은다. 잠시 뒤 다시 부탁해도 같은 까닭으로 막히니 "잠시 뒤 다시"라고 하지 않는다(검토 rev-video 8 ②).
    const modeBlocked = new Map<string, string[]>()
    for (const [index, id] of input.shotIds.entries()) {
      if (!input.isCurrent()) return
      const refusedBefore = videoLimitRefusal()
      const modeRefusedBefore = videoModeRefusal()
      // 접수(서버가 2xx 로 받아 jobId 를 줌)되면 그 샷은 시작한 것으로 치고 다음 샷을 보낸다 — 영상이 끝나기를(5초마다 확인)
      //   기다리지 않는다(검토 b (a)~(g) 보통 1). 접수 없이 부른 것이 끝나면 시작하지 못한 것이다 — 실패해도 노드 id 를 돌려주는 길이 있다.
      const outcome = await new Promise<{ accepted: true } | { accepted: false; takeId: string | null }>((resolve) => {
        const fix = input.fixes?.[id]
        useDirectorCanvasStore.getState().remakeShotVideo(id, {
          onJob: input.onJob,
          onAccepted: () => resolve({ accepted: true }),
          ...(fix?.change ? { changeNote: fix.change } : {}),
          ...(fix?.fromTakeId ? { fromTakeId: fix.fromTakeId } : {}),
          ...(fixVideoOverride(fix) ? { videoOverride: fixVideoOverride(fix) } : {}),
        })
          .then((takeId) => resolve({ accepted: false, takeId }), () => resolve({ accepted: false, takeId: null }))
      })
      if (outcome.accepted) {
        started.push(id)
        continue
      }
      const refused = videoLimitRefusal()
      if (refused && refused !== refusedBefore && refused.shotNodeId === id) {
        limited = input.shotIds.slice(index)
        break
      }
      const modeRefused = videoModeRefusal()
      if (modeRefused && modeRefused !== modeRefusedBefore && modeRefused.shotNodeId === id && videoModeRefusalText(modeRefused.code)) {
        modeBlocked.set(modeRefused.code, [...(modeBlocked.get(modeRefused.code) ?? []), id])
        continue
      }
      // 2xx 가 아닌데 몸에 jobId · queued 가 실려 와 이번 새 Take 가 보드에서 만드는 중으로 남았다(503 결과 모름 · 409 영수증 필요 · 400 …) —
      //   시작(Take 수)도 실패(다시 부탁하면 두 번 낼 수 있음)도 아닌 "아직 몰라요"(리드 결정). 그 샷의 다른 Take 가 아니라 이번 새 Take 하나만 본다.
      const take = outcome.takeId ? useDirectorCanvasStore.getState().nodes.find((node) => node.id === outcome.takeId) : undefined
      if (take && isVideoData(take.data) && take.data.lastAttemptStatus === 'generating' && !take.data.cancelledAt) uncertain.push(id)
      else failed.push(id)
    }
    if (started.length > 0) input.say(startedLine(started, started.reduce((sum, id) => sum + costs[input.shotIds.indexOf(id)], 0)))
    if (uncertain.length > 0) input.say(shotsLine(locale, uncertain.length, "I can't tell yet whether the video for {shots} was accepted. You can see the result on the card.", "I can't tell yet whether the videos for {shots} were accepted. You can see the results on the cards.", { shots: shotsLabel(uncertain) }))
    if (limited.length > 0) input.say(shotsLine(locale, limited.length, "Too many videos are being made at once, so I didn't start the video for {shots}. Ask again once one is done.", "Too many videos are being made at once, so I didn't start the videos for {shots}. Ask again once one is done.", { shots: shotsLabel(limited) }))
    for (const [code, ids] of modeBlocked) {
      input.say(`${shotsLine(locale, ids.length, "I didn't start the video for {shots}.", "I didn't start the videos for {shots}.", { shots: shotsLabel(ids) })} ${translate(locale, videoModeRefusalText(code)!)}`)
    }
    if (failed.length > 0) input.say(shotsLine(locale, failed.length, "I couldn't start the video for {shots}. Please ask again in a moment.", "I couldn't start the videos for {shots}. Please ask again in a moment.", { shots: shotsLabel(failed) }))
    return
  }
  const runBefore = useDirectorCanvasStore.getState().videoBatchRunId
  void runVideoBatch(pid, { onJob: input.onJob, shotIds: input.shotIds })
  // 러너는 시작하면 그 자리에서 새 묶음 표시를 단다 — 그대로면 시작하지 않은 것이다.
  if (useDirectorCanvasStore.getState().videoBatchRunId === runBefore) {
    input.say(t("I couldn't start the videos. Please ask again in a moment."))
    return
  }
  input.say(startedLine(input.shotIds, plan.requiredTakes))
}

/**
 * Director 빠른 칩(11/13 시안 D5, 오너 2026-11-14 "추천대로") — AI 를 거치지 않고 지금 보드 상태로 바로 한다(잘못 읽을 일 · 채팅 비용이 없다).
 *   이미지는 버튼과 같은 길로 Take 없이(빈 샷 전부 = runRealBatch, 실패한 샷 = 샷마다 generateStoryboardImage), 영상은 startVideosFor
 *   (Take 셈 뒤 runVideoBatch). 해당 샷이 없으면 아무것도 만들지 않고 그렇다고 말한다. 약속: tests/director/lumi-quick-chips.test.ts
 */
async function runDirectorQuickChip(input: {
  chip: DirectorQuickChip
  projectId: string
  say: (content: string) => void
  isCurrent: () => boolean
}): Promise<void> {
  const locale = contentLocale()
  const t = (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars)
  const canvas = useDirectorCanvasStore.getState()
  // 보드를 아직 안 읽었거나 다른 프로젝트 보드면 샷이 없는 것으로 본다(엉뚱한 보드의 샷을 만들지 않는다).
  const nodes = canvas.projectId === input.projectId ? canvas.nodes : []
  const names = directorBoardNames(locale)
  const labelOf = (id: string) => shotLabelOf(nodes.find((node) => node.id === id), names)
  // 보드처럼 일괄이 맡아 차례를 기다리는 샷 · 영상 묶음이 아직 내지 않은 샷도 만드는 중으로 센다(set c19f8008 — 칩이 그 샷을 다시 겨누지 않게).
  const states = directorBoardStates(nodes, input.projectId)
  if (input.chip === 'status') {
    input.say(directorProgressLine(locale, states, labelOf))
    return
  }
  const targets = quickChipTargets(input.chip, states)
  if (targets.images.length === 0 && targets.videos.length === 0) {
    input.say(t('There are no such shots right now.'))
    return
  }
  // 기다리는 글 카드가 건 샷의 그림은 옛 글로 만들지 않고 그 카드 [적용]에 묶는다(재검토 b 보통 B — 영상은 startVideosFor 가 묶는다).
  const card = waitingTextCard(input.projectId)
  if (card && targets.images.some((id) => card.bound.has(id))) {
    const waiting = targets.images.filter((id) => card.bound.has(id))
    // 빈 샷 전부(일괄)는 샷을 골라 보낼 수 없어 통째로 묶는다.
    await holdOnTextCard(card, input.chip === 'images' ? { images: [], allBlankImages: true, videos: [] } : { images: waiting, allBlankImages: false, videos: [] }, input.say)
    targets.images = input.chip === 'images' ? [] : targets.images.filter((id) => !card.bound.has(id))
  }
  if (targets.images.length > 0) {
    if (canvas.realBatchBusy) {
      input.say(t('Batch live-action generation is running. Try again after it finishes.'))
    } else {
      if (input.chip === 'images') {
        // 빈 샷 전부 — 위쪽 [이미지 만들기]와 같은 일괄 길. 러너는 지연 로드(이 스토어를 import 해 정적 import 는 순환).
        const { runRealBatch } = await import('@/lib/director/real-batch-client')
        if (!input.isCurrent()) return
        void runRealBatch(input.projectId)
      } else {
        // 실패한 샷만 — 카드의 [다시 만들기]와 같은 샷 하나 길.
        for (const id of targets.images) void canvas.generateStoryboardImage(id)
      }
      input.say(targets.images.length === 1
        ? t('Started making live-action images for {shots} · No Takes used. Progress shows on the line above the cards.', { shots: shotListLabel(locale, targets.images.map(labelOf)) })
        : t('Started making live-action images for {count} shots · No Takes used. Progress shows on the line above the cards.', { count: targets.images.length }))
    }
  }
  // "실패한 샷 다시 만들어 줘"의 영상은 다시 만들기 — 알림 카드 · 넘기기 창 [다시 만들기]와 같은 설정(가장 최근 Take 이어받기).
  if (targets.videos.length > 0) await startVideosFor({ shotIds: targets.videos, say: input.say, isCurrent: input.isCurrent, remake: input.chip === 'failed' })
}

/**
 * Director 에서 AI 를 거치지 않고 바로 하는 한 턴(빠른 칩 · 알림 카드 단추) — 누른 말을 채팅에 남기고, 하는 동안 입력을 잠그고,
 *   Lumi 답을 남긴다(같은 세션 · 같은 프로젝트일 때만).
 */
async function runDirectorTurn(
  projectId: string,
  userText: string,
  isCurrent: () => boolean,
  work: (say: (content: string) => void) => Promise<void>,
): Promise<void> {
  useGlobalChatStore.setState((state) => ({
    messages: [...state.messages, { id: makeId(), stage: 'director' as const, role: 'user' as const, content: userText }],
    loading: true,
    error: null,
  }))
  saveChatMessage(projectId, 'director', 'user', userText)
  const say = (content: string) => {
    if (!isCurrent()) return
    useGlobalChatStore.setState((state) => ({ messages: [...state.messages, { id: makeId(), stage: 'director' as const, role: 'model' as const, content }] }))
    saveChatMessage(projectId, 'director', 'model', content)
  }
  try {
    await work(say)
  } finally {
    if (isCurrent()) useGlobalChatStore.setState({ loading: false })
  }
}

/** 리뉴얼 1차 Writer(id producer) 산문을 고칠 수 있는 때 — 확정 전 산문 초안이 있고 지금 Writer 화면이다. */
function writerProseLive(): boolean {
  const project = useProjectStore.getState()
  return project.currentStage === 'producer' && !project.producerLocked && project.treatmentDraft
}
const sceneStoryRequests = new Map<string, symbol>()
// 트리트먼트를 다 썼다고 알린 실행(프로젝트:실행) — 화면이 다시 그려져도 같은 말을 두 번 남기지 않는다.
const announcedTreatments = new Set<string>()
// 바꿀 곳이 없어 버린 수정안(프로젝트:수정안) — 두 탭 · 다시 그리기가 같은 수정안을 또 버리거나 같은 말을 두 번 남기지 않는다.
const settledUnchangedProposals = new Set<string>()

/** 넘김 확인 창(2026-10-01 오너). via = 창을 연 곳 — 채팅에서 연 창은 진행할 때 넘김 문장을 다시 남기지 않는다. */
export type HandoffConfirm =
  | { kind: 'producerLock'; projectId: string; proposalId?: string }
  | { kind: 'directorReadiness'; projectId: string; report: DirectorReadinessReport; gateGaps: string[]; via: 'button' | 'chat' }
  // Editor 넘기기 창(D8) — 샷 목록은 창이 Director 캔버스에서 그때그때 읽는다(다시 만들기로 바뀌는 상태를 따라가게).
  | { kind: 'editorMissingVideos'; projectId: string; via: 'button' | 'chat' }

/** Director 의 영상 없는 샷(D8) — 보드 순서 · 이름은 Director 화면과 같은 셈(boardNodeNames). 여기서는 수만 쓴다(이름은 창이 화면 언어로). */
function directorMissingVideos() {
  const writer = useWriterStore.getState()
  return editorHandoverView(useDirectorCanvasStore.getState().nodes, boardNodeNames(writer.sceneManifest, writer.shots ?? [], contentLocale())).missing
}

/** Director 게이트 막힘 중 Writer 쪽(씬·샷 미완성) — "그래도 진행"으로도 넘기지 않는다. 나머지(Artist 이미지)는 창에서 고른다. */
function writerSideBlockers(): string[] {
  const gate = useProjectStore.getState().lifecycleStatus.director
  if (gate?.ready !== false) return []
  return gate.blockers.filter((b) => b.field.startsWith('writer:')).map((b) => b.label)
}

function artistSideBlockers(): string[] {
  const gate = useProjectStore.getState().lifecycleStatus.director
  if (gate?.ready !== false) return []
  return gate.blockers.filter((b) => !b.field.startsWith('writer:')).map((b) => b.label)
}

/** 샷별 준비 판정. 재료를 못 읽으면(네트워크 등) 단계 게이트의 Artist 막힘만으로 판정한다. */
async function directorReadinessOf(projectId: string): Promise<{ report: DirectorReadinessReport; gateGaps: string[]; incomplete: boolean }> {
  const gateGaps = artistSideBlockers()
  try {
    const report = await loadDirectorReadiness(projectId)
    return { report, gateGaps, incomplete: report.incompleteCount > 0 || gateGaps.length > 0 }
  } catch {
    return { report: { scenes: [], readyCount: 0, incompleteCount: 0 }, gateGaps, incomplete: gateGaps.length > 0 }
  }
}

interface HandoffBlockers {
  /** 비워있으면 핸드오프를 차단한다 (기존 동작 불변). */
  hard: string[]
  /** 비워있어도 진행하되, 품질(퀴얼리티) 경고를 함께 보여준다(오너 확정 2026-08-28). */
  soft: string[]
}

function currentProducerGate() {
  const p = useProducerStore.getState()
  return evaluateProducerGate({ settings: p.projectSettings, storyReady: p.storyReady, cast: p.cast, backgrounds: p.backgrounds, styleAnchorKey: p.styleAnchorKey, locale: contentLocale(), preserveScript: p.preserveScript })
}

/** 도구 저장 뒤 다음 응답도 최신 보드와 같은 필수 항목을 보도록 매 호출마다 만든다. */
function producerChatContext() {
  const p = useProducerStore.getState()
  const gate = currentProducerGate()
  return {
    currentSettings: p.projectSettings,
    storyText: p.storyText,
    preserveScript: p.preserveScript === true,
    currentCast: p.cast,
    currentBackgrounds: p.backgrounds,
    gate: {
      canHandoff: gate.canHandoff,
      hardMissing: gate.hardMissing.map((i) => (i.detail ? `${i.label} (${i.detail})` : i.label)),
      softMissing: gate.softMissing.map((i) => (i.detail ? `${i.label} (${i.detail})` : i.label)),
    },
  }
}

function handoffBlockers(spec: HandoffSpec, opts?: { acceptIncomplete?: boolean }): HandoffBlockers {
  const locale = contentLocale()
  if (spec.from === 'producer') {
    const p = useProducerStore.getState()
    const gate = evaluateProducerGate({
      settings: p.projectSettings,
      storyReady: p.storyReady,
      cast: p.cast,
      backgrounds: p.backgrounds,
      styleAnchorKey: p.styleAnchorKey,
      // label/detail 은 게이트가 완역해 돌려준다(#i18n-s5-batch4) — 여기서 다시 번역하지 않는다.
      locale,
      preserveScript: p.preserveScript,
    })
    return {
      hard: gate.canHandoff
        ? []
        : gate.hardMissing.map((i) => (i.detail ? `${i.label} (${i.detail})` : i.label)),
      soft: gate.softMissing.map((i) => (i.detail ? `${i.label} (${i.detail})` : i.label)),
    }
  }
  if (spec.from === 'conti') {
    // 콘티 → Artist(O1 2026-11-26): 씬 · 샷을 나눠야 넘긴다(나누는 중 · 실패면 넘길 콘티가 없다). 러프는 다 그리지 않아도 된다 — 빠진 러프는 콘티로 돌아오면 다시 그린다 — Storyboard 는 러프를 그리지 않는다(m-storyboard).
    return useWriterStore.getState().shots.length > 0
      ? { hard: [], soft: [] }
      : { hard: [translate(locale, 'Scenes and shots are not split yet. You can move on once the split finishes.')], soft: [] }
  }
  if (spec.from === 'writer') {
    // writer → artist: 씨 매니페스트/샷이 비어 있으면(0개) artist 도 그릴 거리가 없다 — 하드는 아니고(오너 확정) 경고로만.
    const w = useWriterStore.getState()
    const soft: string[] = []
    if ((w.sceneManifest?.scenes.length ?? 0) === 0) {
      soft.push(translate(locale, 'No scenes yet'))
    }
    if (w.shots.length === 0) {
      soft.push(translate(locale, 'No shots yet'))
    }
    return { hard: [], soft }
  }
  if (spec.from === 'artist') {
    const gate = useProjectStore.getState().lifecycleStatus.director
    // "그래도 진행"(acceptIncomplete)은 Artist 쪽 빈 곳만 넘어간다 — Writer 가 안 끝났으면 넘길 샷이 없다.
    const hard = opts?.acceptIncomplete ? writerSideBlockers() : gate?.ready === false ? gate.blockers.map((b) => b.label) : []
    // 넘어간 뒤에도 무엇이 비어 있는지는 남긴다(품질 경고 줄).
    const incomplete = opts?.acceptIncomplete ? artistSideBlockers() : []
    // artist → director soft: 옛 "뒷모습·측면 없음" 경고는 약속 C9(2026-09-04)로 뺐다 — 시트 1장에 모든 각도가 있어
    //   따로 만들 뒷모습·측면이 없다(개별 방향 뷰 생성은 2026-07-11 폐기).
    const soft: string[] = [...incomplete]
    return { hard, soft }
  }
  if (spec.from === 'director') {
    // director → editor: 완성 영상이 하나라도 있어야 넘긴다 — [다음: Editor로] · 사이드바 Editor 와 같은 조건 · 같은 말
    //   (1110 확정 시안 R, 리드 검토 a 낮음 7). soft: final 마킹 영상 없는 샷 수.
    const nodes = useDirectorCanvasStore.getState().nodes
    if (!directorHasFinishedVideo(nodes)) return { hard: [translate(locale, 'A finished video lets you move on.')], soft: [] }
    const shotNodeIds = nodes.filter((n) => isShotData(n.data)).map((n) => n.id)
    const missingFinalCount = shotNodeIds.filter(
      (id) => !nodes.some((n) => isVideoData(n.data) && n.data.parentShotNodeId === id && n.data.final),
    ).length
    const soft =
      missingFinalCount > 0
        ? [
            translate(locale, '{count} shots have no video marked final', {
              count: missingFinalCount,
            }),
          ]
        : []
    return { hard: [], soft }
  }
  return { hard: [], soft: [] }
}

/** 게이트 통과 후 실제 전이. producer 는 writer 파이프라인 발사까지 포함한다. */
async function runHandoff(spec: HandoffSpec): Promise<{ ok: boolean; path: string | null; error?: string; existing?: boolean; gated?: boolean }> {
  const projectId = useProjectStore.getState().projectId
  if (projectId && ['producer', 'writer'].includes(spec.from)) {
    try {
      const response = await fetch(`/api/writer/status/${projectId}${spec.to === 'artist' ? '?assets=1&strict=1' : ''}`, { cache: 'no-store' })
      const status = await response.json()
      if (!response.ok || typeof status.started !== 'boolean') throw new Error('Could not check the handoff requirements. Please try again.')
      if (useProjectStore.getState().projectId !== projectId) return { ok: false, path: null }
      if (spec.to === 'artist') {
        if (status.assets?.images_ready !== true) return { ok: false, path: null, error: translate(contentLocale(), 'Artist images are not ready. Check project status for the remaining work.') }
        useProjectStore.getState().setArtistAssetGate(status.assets)
      }
      // 트리트먼트 초안(아직 넘기지 않은 실행)은 이어 가는 넘김이 아니다 — 아래 saveAndHandoff 가 그 초안을 Producer 값으로 이어 간다.
      if (spec.from === 'producer' && status.started && status.draft !== true) {
        useProjectStore.getState().unlockThrough('writer')
        // Writer 가 이미 시작됐다 — 이어 가는 넘김도 Producer 를 잠근다(단계 저장만 실패했던 경우 포함).
        useProjectStore.getState().lockProducer()
        // 씬 스토리를 쓰는 중이거나 확정을 기다리면 그 일은 Producer 메인에서 한다 — Writer 로 보내지 않는다.
        const phase = sceneGatePhase(status)
        if (phase === 'writing' || phase === 'gate') return { ok: true, path: null, existing: true, gated: true }
        return { ok: true, path: await handoffToStage('writer', { verify: true }), existing: true }
      }
    } catch (error) { return { ok: false, path: null, error: translate(contentLocale(), error instanceof Error ? error.message : 'Could not check the handoff requirements. Please try again.') } }
  }
  if (spec.from === 'producer') {
    const ok = await useProducerStore.getState().saveAndHandoff()
    if (useProjectStore.getState().projectId !== projectId) return { ok: false, path: null }
    if (!ok && projectId && useProjectStore.getState().projectId === projectId) {
      // Submission may have succeeded before the stage save failed. Reconnect; never start again here.
      try {
        const response = await fetch(`/api/writer/status/${projectId}`, { cache: 'no-store' })
        const status = await response.json()
        if (response.ok && status.started === true && status.draft !== true && useProjectStore.getState().projectId === projectId) {
          useProjectStore.getState().unlockThrough('writer')
          useProjectStore.getState().lockProducer()
          const phase = sceneGatePhase(status)
          if (phase === 'writing' || phase === 'gate') return { ok: true, path: null, existing: true, gated: true }
          return { ok: true, path: await handoffToStage('writer', { verify: true }), existing: true }
        }
      } catch { /* Keep the original failure when the execution cannot be confirmed. */ }
    }
    // 서버가 씬 스토리 확정 단계로 시작했다고 알리면(2026-10-01 오너) Producer 메인에 머문다 — 확정 뒤에 Writer 로 간다.
    if (ok && useProducerStore.getState().lastHandoffGated) return { ok: true, path: null, gated: true }
    const path = ok ? await handoffToStage(spec.to, { verify: true }) : null
    return { ok: ok && !!path, path }
  }
  // 콘티 → Artist(O1 2026-11-26)도 저장된 단계를 올린 뒤 그 단계가 확인되면 연다.
  if ((spec.from === 'writer' || spec.from === 'conti') && spec.to === 'artist') {
    const path = await handoffToStage(spec.to, { verify: true })
    return { ok: !!path, path, ...(!path ? { error: translate(contentLocale(), 'Could not save the stage change. Please try again.') } : {}) }
  }
  return { ok: true, path: await handoffToStage(spec.to) }
}

export const useGlobalChatStore = create<GlobalChatState>((set, get) => ({
  messages: [],
  loading: false,
  recoveryProgress: null,
  error: null,
  lastTrace: null,
  suggestion: null,
  dismissedSuggestionIds: [],
  pendingProposal: null,
  scriptPreserveHeld: null,
  imageRoleGate: null,
  imageBatchGate: null,
  creationPlanFor: null,
  comicRetry: null,
  comicStyleGate: null,
  comicRewriteGate: null,
  startComicStyleGate: null,
  styleAttachmentGate: null,
  directorVideoAsk: null,
  directorVideoFixIntent: null,
  styleSettingFor: null,
  boardBusy: null,
  deferredProposals: [],
  deferredSuggestions: [],
  recordedSuggestionIds: [],
  executingProposalIds: [],
  cancelledProposalIds: [],
  stageBadges: {},
  pendingNavigatePath: null,
  workflowNavigation: null,
  finishWorkflowNavigation: arrived => {
    const pending = get().workflowNavigation
    if (!pending) return
    set({ workflowNavigation: null })
    if (useProjectStore.getState().projectId !== pending.projectId) return
    get().notifyIssue(pending.stage, translate(contentLocale(), arrived ? '{stage} is now open.' : 'Could not open {stage}. Your saved work is preserved.', { stage: STAGE_LABEL[pending.stage] }))
  },
  directorHandoff: null,
  handoffConfirm: null,
  messagesLoadedProjectId: null,
  sceneStoryEdit: null,
  sceneStoryRefresh: 0,
  sceneStoryProposalPending: null,
  reviseRefused: null,
  sceneStoryResolved: null,
  sceneStoryResolving: null,
  proseConfirmDeclined: null,
  sceneStoryVariantPreview: null,
  refreshSceneStory: () => set((state) => ({ sceneStoryRefresh: state.sceneStoryRefresh + 1 })),
  previewSceneStoryVariant: (proposalId, variantId) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return
    set({ sceneStoryVariantPreview: { projectId, proposalId, variantId } })
  },
  syncSceneStoryProposal: (projectId, id) => {
    if (projectId !== useProjectStore.getState().projectId || sceneStoryRequests.has(projectId)) return
    const current = get().sceneStoryProposalPending
    if (current?.projectId === projectId && current.id === id) return
    if (!current && !id) return
    set({ sceneStoryProposalPending: id ? { projectId, id } : null })
  },

  beginSceneStoryEdit: (mode) => {
    const projectId = useProjectStore.getState().projectId
    const chat = get()
    if (!projectId || (mode === 'ai' && chat.loading) || chat.pendingProposal || chat.executingProposalIds.length || chat.sceneStoryEdit || sceneGateInFlight.has(projectId)) return false
    if (chat.suggestion) chat.dismissSuggestion({ implicit: true })
    set({ sceneStoryEdit: mode === 'manual' ? { projectId, mode, busy: false } : null, error: null })
    if (mode === 'ai') {
      const locale = contentLocale()
      get().offerSuggestion({
        id: `scene-story-edit:${projectId}`,
        stage: 'producer',
        dismissible: false,
        content: translate(locale, 'How would you like to revise the scene story?'),
        action: {
          kind: 'choices',
          options: [
            ['Light polish', 'Keep the scene story content and only polish the sentences.'],
            ['Fresh wording', 'Keep the story flow and rewrite the wording.'],
            ['Rethink the idea', 'Rework the scene story, including its events and ending.'],
          ].map(([label, utterance]) => ({ label: translate(locale, label), utterance: translate(locale, utterance) })),
        },
      }, { preempt: true })
      useChatUiStore.getState().setCollapsed(false)
      useChatUiStore.getState().requestChatFocus()
    }
    return true
  },

  endSceneStoryEdit: () => {
    if (get().sceneStoryEdit?.busy) return
    const projectId = useProjectStore.getState().projectId
    if (get().suggestion?.id === `scene-story-edit:${projectId}`) get().dismissSuggestion({ implicit: true })
    set({ sceneStoryEdit: null })
  },

  setSceneStoryEditBusy: (busy) => {
    const edit = get().sceneStoryEdit
    if (!edit) return
    if (edit.projectId !== useProjectStore.getState().projectId) { set({ sceneStoryEdit: null }); return }
    set({ sceneStoryEdit: { ...edit, busy } })
  },

  loadMessages: async (projectId) => {
    // #welcome-race: 아래 hydrate 의 set 은 suggestion 을 (복원 선택지 또는 null 로) 덮어쓴다.
    //   완료 마커를 로드 전 비우고 모든 종료 경로에서 세워, 제안 발사측이 로드 뒤에만 쏘게 한다.
    // 이 프로젝트 채팅 기억을 다시 읽었다(바로 아래 set) — 늦은 비우기 막이를 푼다.
    conversationProjectId = projectId
    if (wipedConversationProjectId === projectId) wipedConversationProjectId = null
    set({ messagesLoadedProjectId: null, lastTrace: null, suggestion: null, pendingProposal: null, deferredProposals: [], deferredSuggestions: [], recordedSuggestionIds: [], dismissedSuggestionIds: [], cancelledProposalIds: [], sceneStoryEdit: null, sceneStoryProposalPending: null, sceneStoryVariantPreview: null, ...loadConversationState(projectId) })
    if (get().pendingProposal?.stage === 'producer' && isProducerChoice(get().suggestion)) get().dismissSuggestion()
    const hadProducerApproval = get().pendingProposal?.stage === 'producer'
    const loadSession = chatSession
    const loadId = ++chatHistoryLoad
    const stillCurrent = () => loadSession === chatSession && loadId === chatHistoryLoad && useProjectStore.getState().projectId === projectId
    const messagesAtStart = get().messages
    const suggestionAtStart = get().suggestion
    const traceAtStart = get().lastTrace
    let traceMessages = messagesAtStart
    const hydrate = (
      rows: Array<{
        stage: string
        role: 'user' | 'model'
        content: string
        created_at?: string
      }>,
    ) => {
      // 조회 중 새 대화나 선택지가 생겼으면 과거 스냅샷으로 덮지 않는다.
      // 서버 행에는 안정적인 메시지 ID가 없어 본문을 비교해 합치면 같은 발화를 잘못 지울 수 있다.
      if (get().messages !== messagesAtStart || get().suggestion !== suggestionAtStart) return
      let restoredChoice: ReturnType<typeof parseChoiceSuggestionMarker> = null
      const visible: GlobalChatMessage[] = []
      for (const row of rows) {
        if (typeof row.content !== 'string') continue
        const choiceMarker = parseChoiceSuggestionMarker(row.content)
        if (choiceMarker) {
          restoredChoice = choiceMarker
          continue
        }
        // malformed/old 내부 마커는 렌더링하지 않는다.
        if (isPersistedChatMarker(row.content)) continue
        visible.push({
          id: makeId(),
          stage: row.stage as StageId,
          role: row.role,
          content: row.content,
        })
      }
      const suggestion =
        restoredChoice?.active &&
        restoredChoice.stage &&
        restoredChoice.content !== undefined &&
        restoredChoice.labels
          ? {
              id: restoredChoice.id || `restored-choice:${makeId()}`,
              stage: restoredChoice.stage,
              content: restoredChoice.content,
              dismissible: true,
              action: null,
              restoredChoices: { options: restoredChoice.labels },
            }
          : null
      traceMessages = visible
      set({
        messages: visible,
        suggestion: suggestion ?? get().suggestion,
      })
      if (isProducerChoice(get().suggestion) &&
        (hadProducerApproval || get().pendingProposal?.stage === 'producer' ||
          get().dismissedSuggestionIds.includes(get().suggestion!.id))) get().dismissSuggestion()
    }

    // 데모(공유) 세션: /api/* 는 fetch-guard 로 중립화(빈 응답)되므로 스냅샷에서 직접 채팅 이력을 읽는다.
    if (isDemoSession()) {
      const rows = (getDemoSnapshot()?.tables?.messages ?? []) as Array<{
        stage: string
        role: 'user' | 'model'
        content: string
        created_at?: string
      }>
      const ordered = [...rows].sort((a, b) =>
        (a.created_at ?? '').localeCompare(b.created_at ?? ''),
      )
      hydrate(ordered)
      set({ messagesLoadedProjectId: projectId, lastTrace: null })
      return
    }
    try {
      const res = await fetch(`/api/project/${projectId}/messages`)
      if (!stillCurrent()) return
      if (!res.ok) {
        set({ messagesLoadedProjectId: projectId })
        return
      }
      const messagesResponse = res.json() as Promise<{ messages?: unknown }>
      // 응답 통계가 느려도 이전 대화와 입력 준비는 먼저 끝낸다.
      void Promise.resolve(loadLatestChatTrace(projectId)).then((persistedTrace) => {
        if (!stillCurrent() || get().lastTrace !== traceAtStart || get().messages !== traceMessages) return
        set({ lastTrace: persistedTrace ?? null })
      }).catch((err) => console.error('[global-chat-store] trace load failed:', err))
      const { messages } = await messagesResponse
      if (!stillCurrent()) return
      hydrate((messages ?? []) as Array<{
        stage: string
        role: 'user' | 'model'
        content: string
      }>)
      set({ messagesLoadedProjectId: projectId })
    } catch (err) {
      if (!stillCurrent()) return
      console.error('[global-chat-store] loadMessages failed:', err)
      // 실패도 "로드 종료"다 — 마커를 세워야 웰컴 등 제안 발사측이 영영 굶지 않는다(빈 이력으로 진행).
      set({ messagesLoadedProjectId: projectId })
    }
  },

  requestDirectorHandoff: async (mode, resumeId) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) {
      get().notifyIssue('writer', translate(contentLocale(), 'Open a project before handing over.'))
      set({ loading: false })
      return
    }
    const previous = get().directorHandoff
    const keepWaiting = mode === 'whenReady' || (mode === 'check' && previous?.phase === 'waiting' && previous.projectId === projectId)
    if (resumeId && (previous?.id !== resumeId || previous.phase !== 'waiting')) return
    const id = resumeId ?? makeId()
    const session = chatSession
    const active = () => session === chatSession && projectId === useProjectStore.getState().projectId && get().directorHandoff?.id === id
    set({ directorHandoff: { id, projectId, phase: 'checking', notice: previous?.notice } })
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15_000)
    try {
      const response = await fetch(`/api/project/${projectId}/handoff`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ targetStage: 'director', action: mode === 'check' ? 'check' : 'move', locale: contentLocale() }),
      })
      const result = await response.json()
      if (!active()) return
      if (response.status === 401) throw new Error(translate(contentLocale(), 'Please sign in again, then ask me to hand over.'))
      if (response.status === 403) throw new Error(translate(contentLocale(), 'You do not have permission to change this project. Open a project you own.'))
      if ((!response.ok && response.status !== 409) || typeof result.ready !== 'boolean') {
        throw new Error(typeof result.error?.message === 'string' ? result.error.message : translate(contentLocale(), 'Could not check the handoff requirements. Please try again.'))
      }
      if (!result.ready) {
        const blockers = Array.isArray(result.blockers) ? result.blockers : []
        const details = blockers.map((blocker: { label?: string; action?: string }) => [blocker.label, blocker.action].filter(Boolean).join(' — ')).join('\n')
        const notice = translate(contentLocale(), "Can't move to {stage} yet. Please fill these in first:", { stage: 'Director' })
          + '\n' + (details || translate(contentLocale(), 'Could not check the handoff requirements. Please try again.'))
          + (keepWaiting ? '\n\n' + translate(contentLocale(), 'I will check again and open Director when it is ready. Say cancel to stop waiting.') : '')
        if (notice !== previous?.notice) get().notifyIssue('writer', notice)
        set({ loading: false, directorHandoff: keepWaiting ? { id, projectId, phase: 'waiting', notice } : null })
        return
      }
      if (mode === 'check') {
        get().notifyIssue('writer', translate(contentLocale(), 'Director is ready. I checked {scenes} saved scenes and {shots} saved shots. Ask me to hand over when you are ready.', { scenes: result.counts.scenes, shots: result.counts.shots }))
        set({ loading: false, directorHandoff: keepWaiting ? { id, projectId, phase: 'waiting' } : null })
        return
      }
      if (result.path !== '/studio/director') throw new Error(translate(contentLocale(), 'Could not save the stage change. Please try again.'))
      // 서버가 저장한 개방만 반영한다. 현재 화면과 성공 안내는 실제 경로 도착 뒤에 바뀐다.
      useProjectStore.getState().unlockThrough('director')
      get().notifyIssue('writer', translate(contentLocale(), 'The saved scenes and shots are ready. Opening Director.'))
      set({ loading: false, directorHandoff: { id, projectId, phase: 'navigating' }, pendingNavigatePath: withDemoShare(`/studio/director?projectId=${encodeURIComponent(projectId)}`) })
    } catch (error) {
      if (!active()) return
      const detail = error instanceof Error && error.name !== 'AbortError' ? error.message : translate(contentLocale(), 'Could not check the handoff requirements. Please try again.')
      get().notifyIssue('writer', detail)
      set({ loading: false, directorHandoff: null, pendingNavigatePath: null })
    } finally {
      clearTimeout(timeout)
    }
  },

  resumeDirectorHandoff: async () => {
    const pending = get().directorHandoff
    if (get().loading || pending?.phase !== 'waiting' || pending.projectId !== useProjectStore.getState().projectId) return
    await get().requestDirectorHandoff('whenReady', pending.id)
  },

  confirmDirectorHandoff: (projectId, pathname) => {
    const pending = get().directorHandoff
    if (pending?.phase !== 'navigating' || pending.projectId !== projectId || projectId !== useProjectStore.getState().projectId || pathname !== '/studio/director') return
    set({ directorHandoff: null, pendingNavigatePath: null })
    get().notifyIssue('writer', translate(contentLocale(), 'Director is now open.'))
    get().notifyIssue('writer', handoffMarker('writer', 'director'))
  },

  failDirectorHandoff: () => {
    if (get().directorHandoff?.phase !== 'navigating') return
    set({ directorHandoff: null, pendingNavigatePath: null, loading: false })
    get().notifyIssue('writer', translate(contentLocale(), 'Could not open Director. Your work is saved. Select Director on the left or ask me to try again.'))
  },

  requestNextStep: async () => {
    const project = useProjectStore.getState()
    const { projectId, currentStage } = project
    if (!projectId || get().loading || get().handoffConfirm) return
    const action = nextStepAction(currentStage, { producerLocked: project.producerLocked, reachedStage: project.reachedStage })
    if (!action) return
    if (action.kind === 'open') {
      // 잠긴 Producer: 다시 넘기지 않고 Writer 화면으로 간다. Writer 가 결과 없이 끝나 되돌아온 경우만 같은 내용으로 다시 넘긴다.
      //   Artist 가 열린 콘티도 다시 넘기지 않고 Artist 로 간다(검토 rev-flow 3번).
      if (project.canNavigateTo(action.stage)) {
        const path = await handoffToStage(action.stage)
        if (path && useProjectStore.getState().projectId === projectId) set({ pendingNavigatePath: path })
        return
      }
      await get().sendMessage(translate(useLocaleStore.getState().locale, 'Please hand over to Writer'), undefined, { consentedHandoff: true })
      return
    }
    // 리뉴얼 1차 Writer — 다음 단계는 산문 확정(브레이크다운)이다. 확정 창을 연다(확정하면 산문이 잠긴다).
    //   산문이 아직 없는 예전 프로젝트도 예전 Producer 확정 창으로 가지 않는다 — 확정 창이 산문이 없다고 알린다.
    if (action.from === 'producer') {
      useWriterRoomStore.getState().openConfirm()
      return
    }
    // 버튼 = 그 문장을 타이핑한 것(#handoff-to-chat). 버튼의 언어는 화면(UI) 언어다 — 예전 채팅 위 칩과 같다.
    const utterance = translate(useLocaleStore.getState().locale, action.utterance)
    if (action.from === 'artist' && writerSideBlockers().length === 0) {
      // 준비가 덜 된 샷이 있으면 넘기지 않고 목록 창을 연다(2026-10-01 오너 "director 넘어갈 때 미완성 팝업").
      const readiness = await directorReadinessOf(projectId)
      if (useProjectStore.getState().projectId !== projectId) return
      if (readiness.incomplete) {
        set({ handoffConfirm: { kind: 'directorReadiness', projectId, report: readiness.report, gateGaps: readiness.gateGaps, via: 'button' } })
        return
      }
      await get().sendMessage(utterance, undefined, { consentedHandoff: true, acceptIncomplete: true })
      return
    }
    // Director→Editor: 영상 없는 샷이 있을 때만 넘기기 창(D8, 오너 2026-11-14 답 8번 · 페이지 추천) — 다 있으면 지금처럼 바로(10/1).
    //   완성 영상이 하나도 없으면 창을 열지 않는다 — 넘김 게이트(handoffBlockers)가 "완성된 영상이 하나 있으면…"으로 먼저 막는다(set 검토 a 낮음 7).
    if (action.from === 'director' && directorHasFinishedVideo(useDirectorCanvasStore.getState().nodes) && directorMissingVideos().length > 0) {
      set({ handoffConfirm: { kind: 'editorMissingVideos', projectId, via: 'button' } })
      return
    }
    // Writer→Artist · Director→Editor(영상이 다 있음)는 창 없이 바로(2026-10-01 오너 "그 2구간은 일단 없이").
    await get().sendMessage(utterance, undefined, { consentedHandoff: true, ...(action.from === 'director' ? { acceptMissingVideos: true } : {}) })
  },

  openProducerLock: (proposalId) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return
    if (useProjectStore.getState().producerLocked) {
      // 이미 잠긴 프로젝트의 다시 넘기기 — 바뀌는 것이 없으니 확인 창 없이 그 카드를 승인한다.
      if (proposalId) void get().approvePendingProposal(proposalId)
      return
    }
    set({ handoffConfirm: { kind: 'producerLock', projectId, ...(proposalId ? { proposalId } : {}) } })
  },

  confirmProducerLock: async () => {
    const confirm = get().handoffConfirm
    if (confirm?.kind !== 'producerLock' || confirm.projectId !== useProjectStore.getState().projectId) return
    set({ handoffConfirm: null })
    const card = get().pendingProposal
    // 채팅 카드에서 연 창이면 그 카드를 승인한다(카드 승인 경로가 넘김·⇄ 연출·이동을 그대로 한다).
    if (confirm.proposalId && card?.id === confirm.proposalId) {
      await get().approvePendingProposal(confirm.proposalId)
      return
    }
    // 버튼에서 열었는데 예전 카드가 남아 있으면 내린다 — 같은 넘김이 두 번 남지 않게.
    if (card?.kind === 'producerWriterInitialHandoff') get().dismissPendingProposal(card.id)
    await get().sendMessage(translate(useLocaleStore.getState().locale, 'Please hand over to Writer'), undefined, { consentedHandoff: true })
  },

  proceedToDirectorAnyway: async () => {
    const confirm = get().handoffConfirm
    if (confirm?.kind !== 'directorReadiness' || confirm.projectId !== useProjectStore.getState().projectId) return
    set({ handoffConfirm: null })
    await get().sendMessage(translate(useLocaleStore.getState().locale, 'Please hand over to Director'), undefined, {
      consentedHandoff: true,
      acceptIncomplete: true,
      // 채팅에서 연 창이면 사용자의 넘김 말이 이미 스레드에 있다 — 다시 남기지 않는다.
      silentUser: confirm.via === 'chat',
      stageOverride: 'artist',
    })
  },

  proceedToEditorWithVideos: async () => {
    const confirm = get().handoffConfirm
    if (confirm?.kind !== 'editorMissingVideos' || confirm.projectId !== useProjectStore.getState().projectId) return
    set({ handoffConfirm: null })
    await get().sendMessage(translate(useLocaleStore.getState().locale, 'Please hand over to Editor'), undefined, {
      consentedHandoff: true,
      acceptMissingVideos: true,
      // 채팅에서 연 창이면 사용자의 넘김 말이 이미 스레드에 있다 — 다시 남기지 않는다.
      silentUser: confirm.via === 'chat',
      stageOverride: 'director',
    })
  },

  remakeMissingVideo: async (shotNodeId) => {
    if (get().handoffConfirm?.kind !== 'editorMissingVideos') return { started: false, reason: 'no_window' }
    // 기다리는 글 카드가 건 샷(그 샷 · 그 씬)은 옛 글로 만들지 않는다 — 카드에 묶지 않고 창 줄 밑 · 채팅에 까닭을 알리고 멈춘다(검토 b 재검토 보통 1).
    const projectId = useProjectStore.getState().projectId
    if (projectId && waitingTextCard(projectId)?.bound.has(shotNodeId)) {
      const locale = contentLocale()
      const label = shotLabelOf(useDirectorCanvasStore.getState().nodes.find((node) => node.id === shotNodeId), directorBoardNames(locale))
      producerSpeaker(projectId, 'director')(translate(locale, '{shots} has a text change waiting for [Apply]. Apply or discard it, then make it again.', { shots: shotListLabel(locale, [label]) }))
      return { started: false, reason: 'pending_text_edit' }
    }
    const director = () => useDirectorCanvasStore.getState()
    // 일괄이 도는 중이면 창이 단추를 끄고 까닭을 보인다(검토 b 낮음 1) — 여기서도 Take 를 만들지 않고 까닭을 돌려준다(2차 낮음 3).
    if (director().realBatchBusy) return { started: false, reason: 'image_batch' }
    if (director().videoBatchBusy) return { started: false, reason: 'video_batch' }
    // 잔액을 못 읽은 채 Take 를 쓰는 다시 만들기를 시작하지 않는다 — 채팅 영상 부탁과 같은 판단(검토 b 2차 낮음 1).
    //   누를 때마다 잔액을 다시 읽어, 읽히면 그대로 시작한다. 이미지도 만들기 전에 본다(영상까지 못 가면 이미지 값만 남는다).
    const { fetchTakeBalance } = await import('@/lib/billing/use-take-balance')
    if ((await fetchTakeBalance()).failed) return { started: false, reason: 'takes_unknown' }
    const imageStatus = () => {
      const node = director().nodes.find((n) => n.id === shotNodeId)
      return node && isShotData(node.data) ? node.data.storyboardImage?.status ?? null : null
    }
    // 이미지가 없으면 영상이 이미지 없이(T2V) 만들어진다 — 그리드의 [영상 만들기]처럼 이미지부터 만든다(Director 배선 5).
    if (imageStatus() !== 'completed') {
      // 화면이 낡았을 수 있다 — 저장된 그림을 먼저 다시 읽고, 그래도 없을 때만 새로 그린다(승인한 그림 보호, 그리드와 같다 · 낮음 2).
      await director().hydrateFreshFromDb().catch(() => {})
      // 그 샷 이미지를 이미 만드는 중이면 다시 그리지 않고 까닭을 돌려준다 — 끝나면 영상을 만들 수 있다.
      if (imageStatus() === 'generating') return { started: false, reason: 'image_running' }
      if (imageStatus() !== 'completed') {
        await director().generateStoryboardImage(shotNodeId)
        if (imageStatus() === 'generating') return { started: false, reason: 'image_running' }
        if (imageStatus() !== 'completed') return { started: false, reason: 'image_failed' }
      }
    }
    // 단추 값을 센 그 Take(latestShotTake)의 배선 · 모델 · 해상도를 물려받는 새 Take(검토 b 보통 2) — 샷 상세 · Lumi 와 같은
    //   다시 만들기 하나로 부른다(두 갈래를 합친 뒤, 리드 검토 a: 따로 적어 두면 한쪽만 바뀌는 날 단추 값과 요청이 갈라진다).
    const refusedBefore = videoLimitRefusal()
    // 접수(서버가 2xx 로 받아 jobId 를 줌 — onAccepted)되면 시작한 것이다. 영상이 끝나기를(5초마다 확인, 최대 10분) 기다리지 않는다 —
    //   기다리면 창의 스피너가 영상이 끝날 때까지 돌았다(리드 11/14, entry 탐침). 접수 뒤의 실패는 상점이 그 줄에 '실패'로 보이므로 삼킨다.
    const outcome = await new Promise<{ accepted: true } | { accepted: false; takeId: string | null }>((resolve, reject) => {
      let accepted = false
      director()
        .remakeShotVideo(shotNodeId, { onAccepted: () => { accepted = true; resolve({ accepted: true }) } })
        .then((takeId) => resolve({ accepted: false, takeId }), (error) => { if (!accepted) reject(error) })
    })
    if (outcome.accepted) return { started: true }
    // 접수 없이 끝났다 — 돌려받은 Take id 만으로는 시작을 알 수 없다(서버 오류 · 연결 끊김도 실패로 표시한 새 Take 의 id 를 돌려준다).
    //   다만 서버 답이 모호해(503 결과 모름 · 409 영수증 필요 · 400 + jobId · queued) 그 새 Take 가 보드에서 만드는 중(멈춤 아님)으로 남았으면
    //   그 줄도 상점대로 '만드는 중'이니 시작하지 못했다고 말하지 않는다 — Lumi 의 "아직 몰라요"와 같은 판단(리드 11/14, board).
    const take = outcome.takeId ? director().nodes.find((n) => n.id === outcome.takeId) : undefined
    if (take && isVideoData(take.data) && !take.data.cancelledAt && take.data.lastAttemptStatus === 'generating') return { started: true }
    // 시작하지 못했다 — 이번 요청이 내 영상 동시 한도에 걸렸으면 그 까닭(멈춘 Take 도 뒤에서 끝날 때까지 자리를 쓴다, 리드 재검토 a),
    //   그 샷 영상이 이미 도는 중이면 그 까닭(멈춘 Take 는 만드는 중이 아니다 — 오너 7번), 아니면(Take 부족은 그 자리에서 따로 알린다) 일반 까닭.
    const refused = videoLimitRefusal()
    if (refused && refused !== refusedBefore && refused.shotNodeId === shotNodeId) return { started: false, reason: 'video_limit' }
    //   이번에 돌려받은 Take 는 빼고 본다 — 실패로 끝났는데 다시 읽기마저 실패하면 status 가 generating 으로 남아 "이미 만드는 중"이 나왔다(검토 b 참고 1).
    const videoRunning = director().nodes.some((n) => n.id !== outcome.takeId && isVideoData(n.data) && n.data.parentShotNodeId === shotNodeId && n.data.status === 'generating' && !n.data.cancelledAt)
    return { started: false, reason: videoRunning ? 'video_running' : 'not_started' }
  },

  closeHandoffConfirm: () => set({ handoffConfirm: null }),

  // 샷 팝업(openPopup)으로 열면 노드 보기에서는 아무것도 열리지 않고(노드 보기의 팝업은 씬만) 스토리보드 보기에서는 이미지 탭이었다(리드 11/14).
  changeHandoverTake: (shotNodeId) => {
    set({ handoffConfirm: null })
    useDirectorCanvasStore.getState().openShotDetail(shotNodeId, 'video')
  },

  confirmSceneGate: async () => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return false
    if (get().sceneStoryEdit || get().sceneStoryProposalPending?.projectId === projectId) return null
    // 넘기기 전 트리트먼트 초안(2026-10-02 시안 v04)의 확정 = Writer 로 넘기기 — 같은 확인 창을 거친다(빈 칸이 있으면 채팅이 알려 준다).
    const project = useProjectStore.getState()
    if (!project.producerLocked && project.treatmentDraft) {
      if (get().suggestion?.action?.kind === 'confirmScenes') get().dismissSuggestion({ implicit: true })
      await get().requestNextStep()
      return null
    }
    // 두 번 누름(Enter + 버튼 등) — 두 번째 확정은 409 로 돌아와 성공 직후 오류처럼 보인다.
    if (sceneGateInFlight.has(projectId)) return null
    sceneGateInFlight.add(projectId)
    // 확정 안내를 먼저 내린다 — 보내는 동안 Enter 가 다시 확정을 누르지 않게(실패하면 Producer 가 3초 안에 다시 띄운다).
    if (get().suggestion?.action?.kind === 'confirmScenes') get().dismissSuggestion({ implicit: true })
    try {
      const response = await fetch('/api/writer/scene-gate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, action: 'confirm' }),
      })
      if (!response.ok) {
        // 화면이 아직 초안인 줄 몰랐다 — 서버가 넘기기를 거치라고 하면 그 확인 창을 연다.
        const refused = await response.json().catch(() => null) as { code?: string } | null
        if (refused?.code === 'treatment_draft_handoff_required' && useProjectStore.getState().projectId === projectId) {
          useProjectStore.getState().setTreatmentDraft(true)
          sceneGateInFlight.delete(projectId)
          await get().requestNextStep()
          return null
        }
        return false
      }
    } catch {
      return false
    } finally {
      sceneGateInFlight.delete(projectId)
    }
    // 상태를 바로 다시 읽는다 — 3초 폴링 사이 옛 "확정 대기"가 화면에 남지 않게.
    restartWriterStatus(projectId)
    if (useProjectStore.getState().projectId !== projectId) return false
    // 확정은 Producer 메인에서 한다 — 확정하면 나머지 생성이 도는 Writer 화면으로 간다(그 화면은 조작 없이 진행만 보여 준다).
    if (useProjectStore.getState().currentStage === 'producer') {
      useProjectStore.getState().unlockThrough('writer')
      set({ pendingNavigatePath: withDemoShare('/studio/writer') })
    }
    return true
  },

  reviseSceneGate: async (feedback) => {
    const projectId = useProjectStore.getState().projectId
    const text = feedback.trim()
    if (get().reviseRefused) set({ reviseRefused: null })
    if (!projectId || !text || get().sceneStoryEdit) return false
    if (sceneGateInFlight.has(projectId) || sceneStoryRequests.has(projectId) || get().sceneStoryProposalPending?.projectId === projectId) {
      set({ error: translate(contentLocale(), 'Apply or discard the current scene story proposal before requesting another.'), reviseRefused: 'pending' })
      return false
    }
    const session = chatSession
    const requestId = Symbol()
    const isCurrent = () => session === chatSession && projectId === useProjectStore.getState().projectId
    sceneStoryRequests.set(projectId, requestId)
    set({ sceneStoryProposalPending: { projectId, id: null }, error: null })
    let success = false
    try {
      const response = await fetch('/api/writer/scene-gate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, action: 'revise', feedback: text }),
      })
      const accepted = await response.json() as { proposalId?: string; code?: string }
      if (!isCurrent()) return false
      if (!response.ok) {
        if (accepted.code === 'scene_story_proposal_pending') set({ error: translate(contentLocale(), 'Apply or discard the current scene story proposal before requesting another.'), reviseRefused: 'pending' })
        // 원작 그대로 쓰는 대본은 서버가 고치지 않는다 — 다시 시도하라고 하면 같은 말만 돌아온다. 까닭과 넘어가는 길을 말한다(2026-10-27 운영).
        if (accepted.code === 'preserved_script') set({ error: translate(contentLocale(), 'This project keeps the original script as is, so the prose cannot be changed. When you have read it, press [Run breakdown] to move on.') })
        return false
      }
      set({ sceneStoryProposalPending: { projectId, id: accepted.proposalId ?? null } })
      success = true
      get().refreshSceneStory()
      return true
    } catch {
      return false
    } finally {
      if (sceneStoryRequests.get(projectId) === requestId) sceneStoryRequests.delete(projectId)
      if (!success && isCurrent()) {
        set({ sceneStoryProposalPending: null, error: get().error ?? translate(contentLocale(), 'Could not send the change request. Please try again.') })
        get().refreshSceneStory()
      }
    }
  },

  resolveSceneStoryProposal: async (action, proposalId, variantId) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId || !proposalId || get().sceneStoryEdit || sceneGateInFlight.has(projectId) || sceneStoryRequests.has(projectId)) return false
    const session = chatSession
    const isCurrent = () => session === chatSession && projectId === useProjectStore.getState().projectId
    sceneGateInFlight.add(projectId)
    // 정하는 동안은 채팅 · 산문 두 쪽 단추가 함께 꺼진다(오너 2026-11-16 — 한쪽을 누른 사이 다른 쪽이 눌려도 조용히 무시되던 것을 눈에 보이게 맞춘다).
    set({ error: null, sceneStoryResolving: { projectId, id: proposalId } })
    try {
      const response = await fetch('/api/writer/scene-gate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, action, proposalId, ...(action === 'apply' && variantId ? { variantId } : {}) }),
      })
      const result = await response.json() as { code?: string }
      if (!isCurrent()) return false
      if (!response.ok) {
        set({ error: translate(contentLocale(), result.code === 'scene_story_changed'
          ? 'The scene story changed. Ask for a new proposal based on the latest version.'
          : 'Could not update the scene story proposal. Please try again.') })
        get().refreshSceneStory()
        return false
      }
      // 정한 수정안은 이 순간 카드에서 내린다(디자이너 QA 1차 관찰 26) — 미리 보기를 다시 읽을 때까지 남아 있으면
      //   아래 다음 단계 질문이 카드 밑에 떴다가 위로 튀고, 남은 [적용]을 또 누르면 오류가 났다.
      set({ sceneStoryProposalPending: null, sceneStoryVariantPreview: null, sceneStoryResolved: { projectId, id: proposalId } })
      get().refreshSceneStory()
      restartWriterStatus(projectId)
      // 리뉴얼 1차 Writer — 고친 걸 적용하면 다음 단계(브레이크다운)를 먼저 묻는다(프로토타입 WP).
      if (action === 'apply' && writerProseLive()) get().offerWriterNext('ask')
      return true
    } catch {
      if (isCurrent()) set({ error: translate(contentLocale(), 'Could not update the scene story proposal. Please try again.') })
      return false
    } finally {
      sceneGateInFlight.delete(projectId)
      const resolving = get().sceneStoryResolving
      if (resolving?.projectId === projectId && resolving.id === proposalId) set({ sceneStoryResolving: null })
    }
  },

  declineProseProposal: async (proposalId) => {
    const projectId = useProjectStore.getState().projectId
    const discarded = await get().resolveSceneStoryProposal('discard', proposalId)
    // 버리지 못했으면 "적용하지 않았어요"는 거짓이다 — 수정안이 아직 열려 있고 단추가 다시 눌린다. 그새 다른 프로젝트로 옮겼으면 그 채팅에 끼어들지 않는다.
    if (!discarded || !projectId || useProjectStore.getState().projectId !== projectId || !writerProseLive()) return discarded
    // 같은 말이 연달아 와도 합치지 않는다(notifyIssue 는 합친다) — 수정안을 두 번 버렸으면 두 번 정한 것이다.
    const content = translate(contentLocale(), 'I did not apply it. The prose stays as it was.')
    set((state) => ({ messages: [...state.messages, { id: makeId(), stage: 'producer', role: 'model', content }] }))
    saveChatMessage(projectId, 'producer', 'model', content)
    return true
  },

  settleUnchangedSceneStoryProposal: async (proposalId) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId || !proposalId) return false
    const key = `${projectId}:${proposalId}`
    if (settledUnchangedProposals.has(key)) return false
    settledUnchangedProposals.add(key)
    // 보통의 버리기와 같은 길 — 버린 수정안은 수정 지시(_sceneRevisionNotes)에 남지 않고, 다음 단계도 묻지 않는다.
    const discarded = await get().resolveSceneStoryProposal('discard', proposalId)
    if (!discarded) {
      // 버리지 못했으면 다음에 화면이 다시 볼 때 또 시도한다.
      settledUnchangedProposals.delete(key)
      return false
    }
    if (useProjectStore.getState().projectId !== projectId) return true
    const content = translate(contentLocale(), 'I could not find anything to change, so I left the prose as it is. Tell me a little more specifically how to change it.')
    set((state) => ({ messages: [...state.messages, { id: makeId(), stage: 'producer', role: 'model', content }] }))
    saveChatMessage(projectId, 'producer', 'model', content)
    return true
  },

  rewriteSceneStory: async (level, conditions) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId || get().sceneStoryEdit) return false
    if (sceneGateInFlight.has(projectId) || sceneStoryRequests.has(projectId) || get().sceneStoryProposalPending?.projectId === projectId) {
      set({ error: translate(contentLocale(), 'Apply or discard the current scene story proposal before requesting another.') })
      return false
    }
    const session = chatSession
    const requestId = Symbol()
    const isCurrent = () => session === chatSession && projectId === useProjectStore.getState().projectId
    sceneStoryRequests.set(projectId, requestId)
    set({ sceneStoryProposalPending: { projectId, id: null }, sceneStoryVariantPreview: null, error: null })
    let success = false
    try {
      const response = await fetch('/api/writer/scene-gate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(conditions ? { projectId, action: 'rewrite', conditions } : { projectId, action: 'rewrite', level }),
      })
      const accepted = await response.json() as { proposalId?: string; code?: string }
      if (!isCurrent()) return false
      if (!response.ok) {
        if (accepted.code === 'scene_story_proposal_pending') set({ error: translate(contentLocale(), 'Apply or discard the current scene story proposal before requesting another.') })
        // 원작 그대로 쓰는 대본은 서버가 고치지 않는다 — 다시 시도하라고 하면 같은 말만 돌아온다. 까닭과 넘어가는 길을 말한다(2026-10-27 운영).
        if (accepted.code === 'preserved_script') set({ error: translate(contentLocale(), 'This project keeps the original script as is, so the prose cannot be changed. When you have read it, press [Run breakdown] to move on.') })
        return false
      }
      set({ sceneStoryProposalPending: { projectId, id: accepted.proposalId ?? null } })
      success = true
      get().refreshSceneStory()
      return true
    } catch {
      return false
    } finally {
      if (sceneStoryRequests.get(projectId) === requestId) sceneStoryRequests.delete(projectId)
      if (!success && isCurrent()) {
        set({ sceneStoryProposalPending: null, error: get().error ?? translate(contentLocale(), 'Could not start the rewrite. Please try again.') })
        get().refreshSceneStory()
      }
    }
  },

  regenerateSceneStoryRewrite: async (proposalId, level) => {
    const discarded = await get().resolveSceneStoryProposal('discard', proposalId)
    if (!discarded) return false
    return get().rewriteSceneStory(level)
  },

  offerWriterNext: (step) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return
    const locale = contentLocale()
    // 같은 카드라도 물을 때마다 새로 남긴다(프로토타입 "고친 걸 적용하면 다시 물어볼게요") — 떠 있는 카드는 먼저 내린다.
    const current = get().suggestion
    if (current?.id.startsWith(`writer-next:${projectId}:`)) get().dismissSuggestion({ implicit: true })
    // 확정 창에서 [아니오]를 고른 사람에게는 같은 질문을 또 하지 않는다(디자이너 QA 1차 #08) — 적용했다는 말과
    //   넘어가는 길([브레이크다운하기] · "다음 단계로")만 단추 없이 남긴다. 적용 · 직접 저장이 모두 이 길로 온다.
    if (step === 'ask' && get().proseConfirmDeclined === projectId) {
      const content = translate(locale, 'Applied. When you are ready to move on, press Breakdown or say "Next step".')
      set((state) => ({ messages: [...state.messages, { id: makeId(), stage: 'producer', role: 'model', content }] }))
      saveChatMessage(projectId, 'producer', 'model', content)
      return
    }
    get().offerSuggestion({
      id: `writer-next:${projectId}:${step}:${makeId()}`,
      stage: 'producer',
      dismissible: false,
      content: translate(locale, step === 'ask'
        ? 'Applied. Shall we move on to the next step? Moving on locks the prose, and Artist picks the characters and backgrounds from it.'
        : 'What would you like to do next? When you apply a change, I will ask again. You can also press Breakdown at any time.'),
      action: { kind: 'writerNext', step },
    }, { preempt: true })
  },

  declineProseConfirm: () => {
    const projectId = useProjectStore.getState().projectId
    useWriterRoomStore.getState().closeConfirm()
    if (projectId) set({ proseConfirmDeclined: projectId })
  },

  confirmProse: async () => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return { ok: false }
    if (sceneGateInFlight.has(projectId)) return { ok: false, code: 'busy' }
    // 만화로 산문을 다시 쓰는 동안(만화 읽기 · 새 초안 요청)은 확정하지 않는다 — 옛 산문을 확정하면 뒤이은 다시 쓰기와 엇갈렸다(2026-11-10 검토 a 낮음 1).
    if (producerBusyKind(projectId, { pending: null, busy: get().boardBusy }) === 'comic') return { ok: false, code: 'comic_rewrite_running' }
    sceneGateInFlight.add(projectId)
    try {
      // 산문이 만든 인물 · 배경 목록을 먼저 저장한다 — Artist 의 브레이크다운 목록이 이 목록이다.
      await useProducerStore.getState().saveDraftNow()
      const response = await fetch('/api/writer/prose-confirm', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId }),
      })
      const result = await response.json().catch(() => ({})) as { code?: string }
      if (!response.ok) return { ok: false, code: result.code }
      if (useProjectStore.getState().projectId !== projectId) return { ok: false }
      const current = get().suggestion
      if (current?.id.startsWith(`writer-next:${projectId}`)) get().dismissSuggestion({ implicit: true })
      // 그림체 질문에 답하지 않고 확정했다 — 확정한 뒤에는 묻지 않으니 거둔다. 그림체는 지금처럼 Artist 에서 고른다.
      if (get().startComicStyleGate?.projectId === projectId) set({ startComicStyleGate: null })
      if (current?.id === `start-comic-style:${projectId}`) get().dismissSuggestion({ implicit: true })
      // 산문을 잠그고 콘티를 연다(O1 2026-11-26) — 씬 · 샷 나누기는 확정 창 · 채팅 카드가 이어 건다(features/prose/confirm-prose-flow).
      useProjectStore.setState({ producerLocked: true })
      useProjectStore.getState().unlockThrough('conti')
      return { ok: true }
    } catch {
      return { ok: false }
    } finally {
      sceneGateInFlight.delete(projectId)
    }
  },

  // 시안 v04 "아이디어로 트리트먼트를 만들었어요" — 확정 안내(단추)는 넘기기 전 초안에 띄우지 않으므로(sceneGateOfferMode)
  //   다 썼다는 사실과 다음 할 일만 평범한 말 한 줄로 남긴다. Producer 채팅은 그대로 쓰인다.
  announceTreatmentReady: (projectId, runKey) => {
    if (useProjectStore.getState().projectId !== projectId) return false
    const key = `${projectId}:${runKey}`
    if (announcedTreatments.has(key)) return false
    announcedTreatments.add(key)
    const content = translate(contentLocale(), 'The treatment is ready. Edit it on the screen, or use Rewrite to get three versions. When it looks right, press Hand over to Writer at the top right.')
    set((state) => ({ messages: [...state.messages, { id: makeId(), stage: 'producer', role: 'model', content }] }))
    saveChatMessage(projectId, 'producer', 'model', content)
    return true
  },

  announceProseReady: (projectId, sceneCount, preserved) => {
    if (useProjectStore.getState().projectId !== projectId || get().messagesLoadedProjectId !== projectId) return false
    if (get().messages.some((message) => message.stage === 'producer')) return false
    const key = `${projectId}:prose`
    if (announcedTreatments.has(key)) return false
    announcedTreatments.add(key)
    const content = translate(contentLocale(), preserved
      ? 'I carried the script over as written. Check it, then run the breakdown.'
      : 'I wrote the prose in {count} scenes. If you do not like it, say "Rewrite it" or change the conditions and rewrite it.', { count: sceneCount })
    set((state) => ({ messages: [...state.messages, { id: makeId(), stage: 'producer', role: 'model', content }] }))
    saveChatMessage(projectId, 'producer', 'model', content)
    return true
  },

  offerStartComicStyle: (projectId) => {
    const asking = startComicStyleAsking.get(projectId)
    if (asking) return asking
    // 물을 수 있는 때 — 보던 프로젝트 · 채팅을 읽은 뒤 · 확정 전 Writer 화면 · 다른 그림 질문 · 채팅 답 · 그림체 정하기가 없고 · 아직 답하지 않았다.
    const askable = () => {
      const chat = get()
      return useProjectStore.getState().projectId === projectId && chat.messagesLoadedProjectId === projectId && writerProseLive() &&
        !chat.startComicStyleGate && !imageQuestionOpen(chat) && !chat.loading && chat.styleSettingFor !== projectId &&
        !useProducerStore.getState().customStyleAnchor && !comicStyleAnswered(chat.messages)
    }
    if (!askable()) return Promise.resolve(false)
    const run = (async () => {
      try {
        const response = await fetch(`/api/produce/entry?projectId=${encodeURIComponent(projectId)}`)
        const body = (await response.json().catch(() => ({}))) as { comicStart?: { name?: string; thumbUrl?: string; sliceUrls?: string[] } | null }
        const page = body.comicStart
        if (!response.ok || !page?.thumbUrl || !askable()) return false
        set({ startComicStyleGate: { projectId, page: { id: `start-comic:${projectId}`, name: page.name ?? '', thumbUrl: page.thumbUrl, sliceUrls: page.sliceUrls ?? [] } } })
        offerStartComicStyleQuestion(get)
        return true
      } catch {
        return false
      } finally {
        startComicStyleAsking.delete(projectId)
      }
    })()
    startComicStyleAsking.set(projectId, run)
    return run
  },

  resolveSceneStoryUndo: async (action, undoId) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId || !undoId || get().sceneStoryEdit || sceneGateInFlight.has(projectId) || sceneStoryRequests.has(projectId)) return false
    const session = chatSession
    const isCurrent = () => session === chatSession && projectId === useProjectStore.getState().projectId
    sceneGateInFlight.add(projectId)
    set({ error: null })
    try {
      const response = await fetch('/api/writer/scene-gate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, action, undoId }),
      })
      if (!isCurrent()) return false
      if (!response.ok) {
        set({ error: translate(contentLocale(), action === 'undo'
          ? 'Could not go back. The treatment changed after the version was applied.'
          : 'Could not update the treatment. Please try again.') })
        get().refreshSceneStory()
        return false
      }
      get().refreshSceneStory()
      restartWriterStatus(projectId)
      return true
    } catch {
      if (isCurrent()) set({ error: translate(contentLocale(), 'Could not update the treatment. Please try again.') })
      return false
    } finally {
      sceneGateInFlight.delete(projectId)
    }
  },

  sendMessage: async (content, attachments, opts) => {
    const trimmed = content.trim()
    if (!trimmed || get().loading) return
    const attachmentImageUrls = attachments?.imageUrls
    const thumbUrls = attachments?.thumbUrls ?? []

    const stage = opts?.stageOverride ?? useProjectStore.getState().currentStage
    const projectId = useProjectStore.getState().projectId
    // Storyboard 가 열린 프로젝트의 Writer 콘티 채팅은 아무것도 바꾸지 않는다(오너 2026-12-02 "storyboard 넘어오면 writer에서 수정 못 하게 막아줘") —
    //   모델로 보내지 않고 어디서 고치는지 알린다. 입력도 잠겨 있다(global-chat · lib/writer/conti-lock) — 여기는 입력 밖에서 들어온 말까지 막는다.
    //   머리 [Artist로 가기] 같은 넘김은 그대로다.
    if (contiChatLocked(stage, useProjectStore.getState().reachedStage) && !opts?.consentedHandoff) {
      if (!opts?.silentUser) {
        get().appendLocalExchange('conti', trimmed, translate(contentLocale(), "The rough storyboard was confirmed when the project moved on to Storyboard, so I didn't change anything. Edit dialogue and add shots in Storyboard or Director."))
      }
      return
    }
    // 고정된 그림체(2026-10-09 오너) — 이 턴에 스타일을 바꾸자는 결과가 와도 바꾸지 않고 그렇다고 답한다.
    const styleLockedTurn = stage === 'producer' && useProducerStore.getState().customStyleAnchor?.locked === true
    const history = get().messages
    const session = chatSession
    const isCurrentSession = () => session === chatSession && projectId === useProjectStore.getState().projectId

    const sceneEdit = get().sceneStoryEdit
    if (sceneEdit) {
      if (sceneEdit.projectId !== projectId) set({ sceneStoryEdit: null })
      return
    }

    // 새로 고침 뒤 칩만 돌아온 시작 화면 만화의 그림체 질문 — 질문이 다시 서기 전(서버를 읽는 사이)에 답했으면 먼저 세우고 아래 질문 받기가 받는다.
    //   그 쪽은 시작 때 저장돼 있어 다시 올려 달라고 하지 않는다(2026-11-11 오너 그림체 결정).
    const restoredStartStyle = get().suggestion
    if (stage === 'producer' && !opts?.silentUser && projectId && restoredStartStyle?.restoredChoices &&
      restoredStartStyle.id === `start-comic-style:${projectId}` && !get().startComicStyleGate) {
      await get().offerStartComicStyle(projectId)
    }

    // 새로 고침 뒤 돌아온 그림 질문(칩만 남고 올린 그림 · 질문 상태는 빠졌다)에 답하면 다시 올려 달라고만 한다 —
    //   산문 고침 · 채팅으로 보내지 않는다(2026-11-10 검토 a 보통 3 · 오너). 답이 아닌 말은 평소대로 간다.
    const restoredQuestion = get().suggestion
    if (stage === 'producer' && !opts?.silentUser && restoredQuestion?.restoredChoices &&
      answersRestoredImageQuestion({ id: restoredQuestion.id, labels: restoredQuestion.restoredChoices.options }, trimmed)) {
      get().dismissSuggestion({ implicit: true })
      get().appendLocalExchange('producer', trimmed, translate(contentLocale(), 'The pictures were cleared when the page reloaded. Please upload them again.'))
      return
    }

    // 그림이 실린 말 · 떠 있는 그림 질문의 답은 아래 Writer 산문 고침(다시 쓰기 · 브레이크다운 말 포함)보다 먼저 그림 쪽이 받는다(점검 C05~C09).
    const imageFirst = stage === 'producer' && imageTurnFirst(get(), { text: trimmed, hasImages: (attachmentImageUrls?.length ?? 0) > 0, hidden: opts?.silentUser === true, projectId })
    // 그림체로 쓸지 묻는 질문은 닫을 수 있다 — Writer 화면에서 그 답이 아닌 말이 오면 질문을 끝내고 그 말은 산문 고침으로 간다(아래 예전 Producer 와 같다).
    if (stage === 'producer' && !imageFirst && !opts?.silentUser && get().styleAttachmentGate && writerProseLive()) set({ styleAttachmentGate: null })

    // 대사 언어를 고르는 말(Lumi 질문의 답 · "대사는 한국어로")은 산문 수정 요청이 아니다 — Writer 산문 화면이어도 대사 언어로 저장한다(2026-12-19 QA).
    //   만화로 다시 쓴 원작 그대로 프로젝트에서 이 답이 산문 고침으로 가 "산문을 고칠 수 없어요"만 돌아오고, 대사 언어가 빈 채로 남아
    //   콘티의 씬 · 샷 나누기가 "대사 언어 필요"로 막혔다. 잠긴 Producer(넘긴 뒤)는 바꾸지 않는다 — 아래 평소 길로 간다.
    if (stage === 'producer' && !imageFirst && !opts?.silentUser && !opts?.askOnly && !useProjectStore.getState().producerLocked && writerProseLive()) {
      const pickedLanguage = selectedProducerDialogueLanguage(trimmed, history.slice(-1).map((m) => ({ role: m.role, content: m.content })))
      if (pickedLanguage) {
        if (get().suggestion?.stage === 'producer') get().dismissSuggestion({ implicit: true })
        const outcome = useProducerStore.getState().applyExtractedSettings({ dialogueLanguage: pickedLanguage })
        const saved = outcome === 'applied' || outcome === 'noop' ? await useProducerStore.getState().saveDraftNow() : false
        if (!isCurrentSession()) return
        const names: Record<string, string> = { ko: 'Korean', en: 'English', ja: 'Japanese', zh: 'Chinese' }
        const label = translate(contentLocale(), names[pickedLanguage] ?? pickedLanguage)
        get().appendLocalExchange('producer', trimmed, saved
          ? translate(contentLocale(), 'Dialogue language saved as {language}.', { language: label })
          : translate(contentLocale(), 'Could not save the dialogue language as {language}. Please ask me to save it again.', { language: label }))
        return
      }
    }

    const sceneSuggestion = get().suggestion
    const sceneChoices = sceneSuggestion?.id === `scene-story-edit:${projectId}`
    // 넘기기 전 트리트먼트 초안(2026-10-02 시안 v04)은 Producer 채팅이 살아 있다 — 다시 쓰기를 연 때(선택지)만 트리트먼트로 보낸다.
    const draftLive = !useProjectStore.getState().producerLocked && useProjectStore.getState().treatmentDraft
    // 리뉴얼 1차 Writer(id producer)는 산문만 다룬다 — 말은 산문 수정 요청이고, "다시 써줘"는 조건을, 넘김 말은 확정 창을 연다.
    //   넘김 말은 확정 전이면 늘 확정 창으로 간다(산문 초안이 아직 없는 예전 프로젝트도 예전 Producer 넘김으로 가지 않는다).
    //   초안이 없는 예전 프로젝트의 나머지 말은 예전 Producer 채팅 그대로다(이야기 · 설정 채우기).
    const writerProse = stage === 'producer' && draftLive
    // "다음 단계로 넘어갈까요?" 카드가 떠 있을 때 말로 한 짧은 "응 · 아니"는 그 질문에 대한 답이다(오너 2026-11-14 답 F ①) —
    //   수정 요청으로 보내면 카드가 지워지고 "바꿀 곳을 못 찾았어요"가 나왔다. "응"은 단추와 같은 확정 창, "아니"는 [아니요, 더 고칠래요]와 같은 더 고치는 길 카드다.
    //   카드가 없을 때의 "응"이나 다른 말이 섞인 말은 지금처럼 수정 요청이다.
    if (writerProse && !imageFirst && !opts?.silentUser && !opts?.askOnly &&
      sceneSuggestion?.stage === 'producer' && sceneSuggestion.action?.kind === 'writerNext' && sceneSuggestion.action.step === 'ask') {
      const answer = answerToNextStep(trimmed)
      if (answer === 'yes') {
        useWriterRoomStore.getState().openConfirm()
        get().appendLocalExchange('producer', trimmed, translate(contentLocale(), 'Check the prose, then confirm it to move on. Once you confirm, the prose is locked and Artist picks the characters and backgrounds.'))
        return
      }
      if (answer === 'no') {
        get().appendLocalUser('producer', trimmed)
        get().offerWriterNext('more')
        return
      }
    }
    if (stage === 'producer' && !imageFirst && !opts?.askOnly && !useProjectStore.getState().producerLocked) {
      const intent = writerChatIntent(trimmed, { proseDraft: writerProse })
      if (intent === 'breakdown' || (intent === 'rewrite' && writerProse)) {
        if (sceneSuggestion?.stage === 'producer') get().dismissSuggestion({ implicit: true })
        if (intent === 'rewrite') useWriterRoomStore.getState().openRewrite()
        else useWriterRoomStore.getState().openConfirm()
        get().appendLocalExchange('producer', trimmed, translate(contentLocale(), intent === 'rewrite'
          ? 'Pick the runtime, genre and mood, and idea material, then rewrite. Nothing changes until you apply a version.'
          : 'Check the prose, then confirm it to move on. Once you confirm, the prose is locked and Artist picks the characters and backgrounds.'))
        return
      }
    }
    const sceneGate = writerProse || (!draftLive && (sceneSuggestion?.action?.kind === 'confirmScenes' || get().sceneStoryProposalPending?.projectId === projectId))
    // 다시 쓰기 정도(시안 v04) — 선택지나 그 이름을 말하면 세 가지 안을 만든다. 다른 말은 아래처럼 수정안 하나로 간다.
    const rewriteLevel = stage === 'producer' && !imageFirst && !opts?.askOnly && (sceneChoices || sceneGate)
      ? rewriteLevelOf(trimmed, contentLocale()) ?? rewriteLevelOf(trimmed, useLocaleStore.getState().locale)
      : null
    if (rewriteLevel) {
      get().dismissSuggestion({ implicit: true })
      set({ error: null })
      const ok = await get().rewriteSceneStory(rewriteLevel)
      if (!isCurrentSession()) return
      const levelLabel = translate(contentLocale(), REWRITE_LEVELS.find((option) => option.level === rewriteLevel)!.label)
      const reply = ok
        ? fixKoreanParticles(translate(contentLocale(), 'Writing three versions with {level}. Compare the changes in the treatment, then pick one here and apply it.', { level: levelLabel }), [levelLabel])
        : get().error ?? translate(contentLocale(), 'Could not start the rewrite. Please try again.')
      get().appendLocalExchange('producer', trimmed, reply)
      if (!ok) set({ error: reply })
      return
    }
    if (stage === 'producer' && !imageFirst && !opts?.askOnly && (sceneChoices || sceneGate) && writerInputRoute(trimmed, { sceneGate: true, running: false, explicitRevision: !sceneChoices && !writerProse }) === 'revise') {
      if (isCancellationUtterance(trimmed) && sceneChoices) { get().dismissSuggestion({ implicit: true }); return }
      get().dismissSuggestion({ implicit: true })
      set({ error: null })
      const ok = await get().reviseSceneGate(trimmed)
      if (!isCurrentSession()) return
      // 받았으면 답 문장 없이 보낸 말만 남긴다 — 수정안이 올 때까지 Lumi 점 세 개, 오면 Writer 화면이 "산문을 고쳐 봤어요"를 남긴다.
      //   예전 답 "기다리는 동안 계속 채팅하거나 직접 고칠 수 있어요"는 화면 · 채팅이 잠기는 것과 반대였다(오너 2026-11-09 추천대로).
      if (ok) {
        get().appendLocalUser('producer', trimmed)
        if (projectId) useWriterRoomStore.getState().setReviseAnnounce({ projectId, label: null })
        return
      }
      const reply = get().error ?? translate(contentLocale(), 'Could not send the change request. Please try again.')
      // 고치기 안이 [적용]을 기다려 새 말이 튕겼다(리드 2026-11-14 C) — 쓴 글은 입력칸으로 되돌리고 채팅에는 안내만 남긴다(같은 말이 대화에 두 번 보이지 않게).
      if (get().reviseRefused === 'pending') {
        useChatUiStore.getState().requestInputRestore(trimmed, projectId)
        get().notifyIssue('producer', reply)
        set({ error: reply })
        return
      }
      get().appendLocalExchange('producer', trimmed, reply)
      set({ error: reply })
      return
    }

    if (get().directorHandoff && isCancellationUtterance(trimmed)) {
      set({ directorHandoff: null, pendingNavigatePath: null })
      get().appendLocalExchange(stage, trimmed, translate(contentLocale(), 'Cancelled the pending stage move. Your saved work is unchanged.'))
      return
    }

    const directorRequest = resolveDirectorHandoffIntent(trimmed, stage, history)
    if (directorRequest) {
      set(state => ({ messages: [...state.messages, { id: makeId(), stage, role: 'user', content: trimmed }], loading: true, error: null }))
      if (projectId) saveChatMessage(projectId, stage, 'user', trimmed)
      await get().requestDirectorHandoff(directorRequest.mode)
      return
    }

    // 유저가 말을 걸면 화면에 떠 있는 제안은 종류 불문 내린다(#suggestion-linger 2026-08-06) —
    //   무시하고 딴 얘기를 시작한 넛지가 "나중에"를 누를 때까지 떠 있으면 대화가 아니라 팝업이다.
    //   선택지 칩도 동일(자유 입력 = '기타' 답변). 다른 stage 의 제안은 화면에 없으므로 남기고,
    //   승인 게이트(pendingProposal)는 비용 방어라 별개 — 명시 응답으로만 처리한다.
    //   implicit(#handoff-suggestion-drop 2026-08-07): 자동 내림은 id 를 기록하지 않는다 —
    //   기록하면 핸드오프 준비 완료 버튼이 "나중에"를 누른 적 없이도 세션 내내 사라진다.
    const activeSuggestion = get().suggestion
    const producerChoices = stage === 'producer' && activeSuggestion?.stage === 'producer' && activeSuggestion.action?.kind === 'choices'
      ? activeSuggestion.action : null
    const shortLanguageAnswer = /^(?:한국어|한글|영어|영문|일본어|중국어|Korean|English|Japanese|Chinese|Mandarin|ko|en|ja|zh)(?:\s*\((?:ko|en|ja|zh)\))?(?:로|으로)?[.!]?$/i // i18n-ok: 언어 선택지에 대한 짧은 답을 판별하는 정규식.
    const languageChoices = producerChoices?.options.some((option) => selectedProducerDialogueLanguage(option.utterance, history) || shortLanguageAnswer.test(option.label))
    const answersProducerChoice = !!producerChoices && (producerChoices.options.some((option) => option.utterance === trimmed || option.label === trimmed) ||
      (languageChoices && !requestsSupportedChatEdit(stage, trimmed) && (selectedProducerDialogueLanguage(trimmed, history) !== null || shortLanguageAnswer.test(trimmed))))
    const answeringProducerQuestion = stage === 'producer' && !opts?.cardFill &&
      (opts?.answeringProducerQuestion === true || (producerChoices?.answeringProducerQuestion === true && answersProducerChoice))
    const planningChoiceTurn = answeringProducerQuestion ||
      (!requestsSupportedChatEdit(stage, trimmed) && !(answersProducerChoice && !producerChoices?.answeringProducerQuestion))
    // 내려가는 [러프 다시 그리기] 카드의 샷은 이번 턴의 다음 카드에 함께 싣는다(2026-11-02 리뷰 3차 L7 — 잇달아 고치면 앞 카드의 샷을
    //   다시 묻지 않았다). 같은 프로젝트 것만, 이미 눌러 보드가 그리기를 기다리는 샷은 빼고(같은 그림을 두 번 그리지 않게).
    const carriedRedraw: string[] = []
    if (activeSuggestion?.action?.kind === 'roughRedraw' && activeSuggestion.action.projectId === projectId) {
      const waiting = useBoardUiStore.getState().roughRedrawRequest
      const clicked = waiting?.projectId === projectId && waiting.shotIds.join(' ') === activeSuggestion.action.shotIds.join(' ')
      if (!clicked) carriedRedraw.push(...activeSuggestion.action.shotIds)
    }
    if (
      activeSuggestion &&
      !(activeSuggestion.action?.kind === 'confirmScenes' && writerInputRoute(trimmed, { sceneGate: true, running: false, explicitRevision: true }) === 'chat') &&
      (activeSuggestion.stage === stage || activeSuggestion.dismissible === false)
    ) {
      get().dismissSuggestion({ implicit: true })
    }

    // Lumi 가 되물은 영상 목록(재검토 b 보통 A) — 같은 단계에서 "응 · 좋아 · yes"나 만들라는 말(오너 결정 8)이면 그 목록 그대로 만들고, 아니라고 하면 만들지 않았다고 답한다.
    //   다른 말이면 목록은 버리고 그 말을 평소대로 받는다(다른 단계에서 한 말도 목록을 버린다).
    const videoAsk = get().directorVideoAsk
    if (videoAsk && !opts?.silentUser) {
      set({ directorVideoAsk: null })
      if (stage === 'director' && projectId && videoAsk.projectId === projectId) {
        // 번호를 물었는데 "2?"처럼 물음표로 · "3이나 4"처럼 고르는 말로 답했다 — 바로 만들지 않고 그 샷 목록으로 되묻는다(물음표 규칙 — 재검토 b 낮음 2, 검토 a 통합 낮음).
        const askedBack = 'numbers' in videoAsk ? askedBackShotNumbers(trimmed) : null
        if (askedBack) {
          const { eligibleVideoBatchShotIds } = await import('@/lib/director/video-batch-client')
          const nodes = useDirectorCanvasStore.getState().nodes
          // 다시 만들기 부탁이면 대답으로 댄 영상 있는 샷도 넣는다 — "1"로 답할 때와 같은 규칙(리드 11/14 · 검토 b 낮음 2).
          const open = new Set([...eligibleVideoBatchShotIds(nodes), ...(videoAsk.remake ? directorRemakableShots(nodes, projectId) : [])])
          const answered = directorShotRefs(nodes, directorBoardNames(contentLocale())).filter((shot) => shot.shotNo !== null && askedBack.has(shot.shotNo)).map((shot) => shot.nodeId)
          // 다시 만들기가 아닌데 영상이 있는 샷을 댔다 — 목록에 넣지 않고 "이미 영상이 있어요"를 먼저 말한다("1"로 답할 때와 같은 규칙, 리드 11/14).
          const already = videoAsk.remake ? [] : directorShotsWithVideo(answered)
          const alreadyLine = already.length > 0
            ? alreadyHasVideoLine(contentLocale(), already, shotListLabel(contentLocale(), already.map((id) => shotLabelOf(nodes.find((node) => node.id === id), directorBoardNames(contentLocale())))))
            : null
          // 이미지가 없는 샷은 그 줄을 먼저 말하고 목록에서 뺀다(되묻기 목록은 이미지가 있는 샷만, 리드 11/14 B1 ③).
          const lines = alreadyLine ? [alreadyLine] : []
          const shotIds = withImagesOnly(answered.filter((id) => open.has(id)), contentLocale(), (line) => lines.push(line))
          const sayLines = (contents: readonly string[]) => {
            for (const content of contents) {
              set((state) => ({ messages: [...state.messages, { id: makeId(), stage: 'director' as const, role: 'model' as const, content }] }))
              saveChatMessage(projectId, 'director', 'model', content)
            }
          }
          if (shotIds.length === 0) {
            if (lines.length === 0) get().appendLocalExchange('director', trimmed, translate(contentLocale(), 'There are no such shots right now.'))
            else {
              get().appendLocalUser('director', trimmed)
              sayLines(lines)
            }
            return
          }
          get().appendLocalUser('director', trimmed)
          const askedFixes = 'numbers' in videoAsk && videoAsk.remake ? fixesFor(shotIds, videoAsk.change, videoAsk.intent) : undefined
          set({ directorVideoAsk: { projectId, shotIds, ...(videoAsk.remake ? { remake: true, named: shotIds } : {}), ...(askedFixes ? { fixes: askedFixes } : {}) } })
          const line = await confirmVideosLine(shotIds, contentLocale(), videoAsk.remake, askedFixes)
          if (!isCurrentSession()) return
          sayLines([...lines, line])
          return
        }
        // 번호를 물었다 — "3번" · "3번이랑 4번" · 맨 숫자도 샷 번호다(재검토 b 낮음 3). 그 번호의 샷만 바로 만든다(분명한 꼴 (1)).
        const numbers = 'numbers' in videoAsk ? answeredShotNumbers(trimmed) : null
        if (numbers) {
          await runDirectorTurn(projectId, trimmed, isCurrentSession, async (say) => {
            const nodes = useDirectorCanvasStore.getState().nodes
            const shots = directorShotRefs(nodes, directorBoardNames(contentLocale()))
            const answered = shots.filter((shot) => shot.shotNo !== null && numbers.has(shot.shotNo)).map((shot) => shot.nodeId)
            // 다시 만들기가 아닌데 영상이 있는 샷을 번호로 댔다 — 만들지 않고 "이미 영상이 있어요"(Take 0, 리드 11/14).
            const already = videoAsk.remake ? [] : directorShotsWithVideo(answered)
            if (already.length > 0) say(alreadyHasVideoLine(contentLocale(), already, shotListLabel(contentLocale(), already.map((id) => shotLabelOf(nodes.find((node) => node.id === id), directorBoardNames(contentLocale()))))))
            const shotIds = answered.filter((id) => !already.includes(id))
            if (shotIds.length === 0) {
              if (already.length === 0) say(translate(contentLocale(), 'There are no such shots right now.'))
            } else await startVideosFor({ shotIds, say, isCurrent: isCurrentSession, remake: videoAsk.remake, named: shotIds, fixes: 'numbers' in videoAsk && videoAsk.remake ? fixesFor(shotIds, videoAsk.change, videoAsk.intent) : undefined })
          })
          return
        }
        // 만들라는 말("그대로 해주고 영상 생성해줘")도 "응"으로 받는다 — 물음표 · "말고" · 부정어 · 되물은 샷이 아닌 번호 · 바꿀 점이 섞이면 아니다(오너 결정 8, 2026-12-01).
        //   물음표가 붙은 만들라는 말("만들어줘?")은 "네?"처럼 다시 묻는다.
        const askedNos = 'shotIds' in videoAsk
          ? new Set(directorShotRefs(useDirectorCanvasStore.getState().nodes, directorBoardNames(contentLocale()))
            .filter((ref) => videoAsk.shotIds.includes(ref.nodeId) && ref.shotNo !== null).map((ref) => ref.shotNo as number))
          : null
        const makeIt = !!askedNos && saysMakeIt(trimmed, askedNos)
        const asksBackMakeIt = !!askedNos && /[?？]/.test(trimmed) && saysMakeIt(trimmed.replace(/[?？]+/g, ''), askedNos)
        if ('shotIds' in videoAsk && (asksBackYes(trimmed) || asksBackMakeIt)) {
          set({ directorVideoAsk: videoAsk })
          get().appendLocalExchange('director', trimmed, translate(contentLocale(), 'Shall I start? Please answer yes or no.'))
          return
        }
        if ('shotIds' in videoAsk && (saysYes(trimmed) || makeIt)) {
          await runDirectorTurn(projectId, trimmed, isCurrentSession, (say) => startVideosFor({ shotIds: videoAsk.shotIds, say, isCurrent: isCurrentSession, remake: videoAsk.remake, named: videoAsk.named, fixes: videoAsk.fixes }))
          return
        }
        if ('shotIds' in videoAsk && isCancellationUtterance(trimmed)) {
          get().appendLocalExchange('director', trimmed, translate(contentLocale(), 'I did not make any videos.'))
          return
        }
      }
    }

    // Director 빠른 칩(11/13 시안 D5, 오너 2026-11-14) — 칩 말은 AI 를 거치지 않고 지금 보드 상태로 바로 한다. 보낸 말 · Lumi 답은 채팅에 남는다.
    const quickChip = stage === 'director' && !opts?.silentUser ? directorQuickChipOf(trimmed) : null
    if (quickChip && projectId) {
      await runDirectorTurn(projectId, trimmed, isCurrentSession, (say) => runDirectorQuickChip({ chip: quickChip, projectId, say, isCurrent: isCurrentSession }))
      return
    }

    // 채팅 모델이 첨부 그림을 그림체로 쓰자고 해 묻는 중(2026-10-10 오너 결정) — 그림체 · 참고 자료(예 · 아니오)로 답하면 그대로 하고,
    //   다른 말이면 그림체를 정하지 않고 그 말을 이어서 처리한다(그림은 이미 참고 자료로 갔다). 정하는 일은 새 프로젝트 · 채팅과 같은 곳.
    const styleAsk = get().styleAttachmentGate
    if (styleAsk && stage === 'producer' && !opts?.silentUser) {
      set({ styleAttachmentGate: null })
      const use = styleAsk.projectId !== projectId ? null : styleAttachmentAnswer(trimmed)
      if (use) {
        set((state) => ({ messages: [...state.messages, { id: makeId(), stage, role: 'user' as const, content: trimmed }] }))
        if (projectId) saveChatMessage(projectId, stage, 'user', trimmed)
        if (use === 'reference') {
          producerSpeaker(styleAsk.projectId)(translate(contentLocale(), 'Kept it as reference only.'))
          return
        }
        const used = await runMaterialPlan(get, { ...NO_MATERIALS, styleImage: styleAsk.image, consent: CHAT_STYLE_CONFIRM_CONSENT })
        await used.styleDone
        return
      }
    }

    // 만화로 산문 다시 쓰기(2026-11-10 오너): 확정 전 Writer 화면에서 만화를 고른 뒤 묻는 중 — 칩 말 · 짧은 답만 받고, 아니면 다시 묻는다.
    const rewriteGate = get().comicRewriteGate
    if (rewriteGate && stage === 'producer' && !opts?.silentUser) {
      const choice = matchWriterComicRewrite(trimmed)
      if (!choice) {
        get().appendLocalExchange('producer', trimmed, translate(contentLocale(), 'Please choose first: rewrite the prose from the comic, or use the comic only as reference.'))
        offerComicRewrite(get)
        return
      }
      set((state) => ({ comicRewriteGate: null, messages: [...state.messages, { id: makeId(), stage, role: 'user' as const, content: trimmed }] }))
      if (projectId) saveChatMessage(projectId, stage, 'user', trimmed)
      if (choice === 'rewrite' && writerProseLive()) {
        rewriteFromComic(get, rewriteGate)
        return
      }
      // 그사이 산문을 확정했으면 다시 쓸 수 없다 — 확정 뒤처럼 참고로만 쓴다.
      if (choice === 'rewrite' && projectId) producerSpeaker(projectId)(translate(contentLocale(), 'The prose is already confirmed, so I will use the comic only as reference.'))
      void sendComicAsReference(get, rewriteGate)
      return
    }

    // 시작 화면에서 만화 쪽을 그대로로 시작한 프로젝트의 그림체 질문(2026-11-11 오너) — 칩 말 · 짧은 답만 받고, 아니면 다시 묻는다.
    //   고정이면 시작 때 올린 쪽으로 채팅 길과 같이 그림체를 정하고 분석한다. 대본은 시작할 때 옮겼으니 다시 옮기지 않는다.
    //   답은 늘 지금 보이던 질문이 받는다 — 시작 질문이 떠 있지 않았으면 거두고 그 말은 아래로 보낸다(검토 a 보통 1).
    const startStyle = get().startComicStyleGate
    if (startStyle && (startStyle.projectId !== projectId || activeSuggestion?.id !== `start-comic-style:${projectId}`)) set({ startComicStyleGate: null })
    else if (startStyle && projectId && stage === 'producer' && !opts?.silentUser) {
      const mode = matchWriterComicStyle(trimmed)
      if (!mode) {
        get().appendLocalExchange('producer', trimmed, translate(contentLocale(), 'Please choose first how the art style should work: fix the comic art style, adapt to another style like live action, or stop.'))
        offerStartComicStyleQuestion(get)
        return
      }
      set((state) => ({ startComicStyleGate: null, messages: [...state.messages, { id: makeId(), stage, role: 'user' as const, content: trimmed }] }))
      saveChatMessage(projectId, stage, 'user', trimmed)
      if (mode === 'lock') void runMaterialPlan(get, { ...NO_MATERIALS, styleImage: startStyle.page, styleKind: 'comic', consent: COMIC_ANALYSIS_CONSENT })
      else producerSpeaker(projectId)(startComicReply(contentLocale(), mode))
      return
    }

    // 만화 그림체(2026-10-09 오너): 만화를 고른 뒤 그림체를 고정할지 각색할지 묻는 중 — 답이면 옮기기를 시작하고, 아니면 다시 묻는다.
    //   Writer 화면에서는 칩 말 · 짧은 답만 받고 그만두기가 있다(2026-11-10 오너 — "Fix the typo in scene 2"가 고정으로 읽혔다).
    const styleGate = get().comicStyleGate
    if (styleGate && stage === 'producer' && !opts?.silentUser) {
      const writer = writerProseLive()
      const mode = writer ? matchWriterComicStyle(trimmed) : matchComicStyleAnswer(trimmed)
      if (!mode) {
        get().appendLocalExchange(
          'producer',
          trimmed,
          translate(contentLocale(), writer
            ? 'Please choose first how the art style should work: fix the comic art style, adapt to another style like live action, or stop.'
            : 'Please choose first how the art style should work: fix the comic art style, or adapt to another style like live action.'),
        )
        offerComicStyle(get)
        return
      }
      set((state) => ({ comicStyleGate: null, messages: [...state.messages, { id: makeId(), stage, role: 'user' as const, content: trimmed }] }))
      if (projectId) saveChatMessage(projectId, stage, 'user', trimmed)
      if (mode === 'stop') {
        // 그만두기 — 만화 원고는 쓰지 않고 산문도 그대로. 같이 고른 다른 그림(카드 · 참고 자료)은 고른 대로 쓴다.
        if (projectId) producerSpeaker(projectId)(translate(contentLocale(), 'Stopped. I did not use the comic pages, and the prose is unchanged.'))
        const rest = styleGate.plan?.items.filter((it) => it.role !== 'comic') ?? []
        if (styleGate.plan && rest.length) void runChatImagePlan(get, { ...styleGate.plan, items: rest }, null)
        return
      }
      if (styleGate.plan) void runChatImagePlan(get, styleGate.plan, mode)
      else void runMaterialPlan(get, comicOnlyPlan(styleGate.images, mode, styleGate.rewriteDraft === true))
      return
    }

    // 만화 다시 옮기기(2026-10-09 검토): 옮기기에 실패하고 "다시 옮기기"를 골랐다 — 같은 쪽으로 다시 옮긴다.
    const comicRetry = get().comicRetry
    if (comicRetry && stage === 'producer' && !opts?.silentUser && isComicRetryAnswer(trimmed, contentLocale())) {
      set((state) => ({ comicRetry: null, messages: [...state.messages, { id: makeId(), stage, role: 'user' as const, content: trimmed }] }))
      if (projectId) saveChatMessage(projectId, stage, 'user', trimmed)
      void retryComicScript(get, comicRetry)
      return
    }

    // 만화 원고 받기(2026-10-09): 여러 장을 한 번에 묻는 질문에 답하는 중 — 만화 그대로 · 그림마다 정하기 · 모두 참고.
    const batchGate = get().imageBatchGate
    if (batchGate && stage === 'producer' && !opts?.silentUser) {
      // Writer 화면에서는 칩 말 · 짧은 답만 받는다(2026-11-10 오너 — "대사는 그대로 두고 줄여줘"가 만화로 읽혔다).
      const choice = writerProseLive() ? matchWriterBatch(trimmed) : matchBatchImageAnswer(trimmed)
      if (!choice) {
        get().appendLocalExchange(
          'producer',
          trimmed,
          translate(contentLocale(), 'Please choose first how to use the pictures: turn the comic into video as drawn, decide for each picture, or use them all as reference.'),
        )
        askImageBatch(get)
        return
      }
      set((state) => ({ messages: [...state.messages, { id: makeId(), stage, role: 'user' as const, content: trimmed }] }))
      if (projectId) saveChatMessage(projectId, stage, 'user', trimmed)
      set({ imageBatchGate: null })
      if (choice === 'comic') {
        chooseComic(get, batchGate.images, { typed: batchGate.typed, msg: batchGate.msg })
        return
      }
      if (choice === 'reference') {
        await runMaterialPlan(get, { ...NO_MATERIALS, references: batchGate.images, typed: batchGate.typed, referenceMsg: batchGate.msg })
        return
      }
      set({ imageRoleGate: { items: batchGate.images.map((image) => ({ image, role: null })), typed: batchGate.typed, msg: batchGate.msg } })
      askImageRole(get)
      return
    }

    // #image-to-artist: 그림 쓰임새 질문에 답하는 중 — 답이면 기록하고 다음 그림을 묻거나 다 답했으면 실행, 답이 아니면 다시 묻는다.
    const imageGate = get().imageRoleGate
    if (imageGate && stage === 'producer' && !opts?.silentUser) {
      // "어느 인물의 그림인가요?"에 답하는 중(2026-11-11 오너 결정 2) — 인물 이름 · 칩 말 · "새 인물" 같은 짧은 답만 받고, 아니면 다시 묻는다.
      const pickIdx = pendingCharacterPick(imageGate)
      if (pickIdx >= 0) {
        const picked = matchCharacterPick(trimmed, characterChoices())
        if (!picked) {
          get().appendLocalExchange('producer', trimmed, translate(contentLocale(), 'Please choose which character this picture is of, or make a new character.'))
          askImageRole(get)
          return
        }
        set((state) => ({ messages: [...state.messages, { id: makeId(), stage, role: 'user' as const, content: trimmed }] }))
        if (projectId) saveChatMessage(projectId, stage, 'user', trimmed)
        const picks = { ...imageGate, items: imageGate.items.map((it, i) => (i === pickIdx ? { ...it, character: picked } : it)) }
        if (!imageRolesDone(picks)) {
          set({ imageRoleGate: picks })
          askImageRole(get)
          return
        }
        set({ imageRoleGate: null })
        await finishImageRoles(get, picks)
        return
      }
      // Writer 화면에서는 칩 말 · 짧은 답만 받는다(2026-11-10 오너 — "Make the background darker"가 배경 카드로 읽혔다).
      const writer = writerProseLive()
      const answer = writer ? matchWriterImageUse(trimmed) : matchImageUseAnswer(trimmed)
      // "스토리" · "만화를 영상화하고 싶어"처럼 이야기 원작으로 답하면 만화 원고로 받는다(2026-10-09 — 같은 질문만 되풀이하던 것). Writer 화면은 칩 말만.
      if (!answer && !writer && matchComicAnswer(trimmed)) {
        set((state) => ({ messages: [...state.messages, { id: makeId(), stage, role: 'user' as const, content: trimmed }] }))
        if (projectId) saveChatMessage(projectId, stage, 'user', trimmed)
        set({ imageRoleGate: null })
        chooseComic(get, imageGate.items.map((it) => it.image), { typed: imageGate.typed, msg: imageGate.msg })
        return
      }
      if (!answer) {
        get().appendLocalExchange(
          'producer',
          trimmed,
          translate(contentLocale(), 'Please choose first how to use the picture: comic page, character, background, art style or reference.'),
        )
        askImageRole(get)
        return
      }
      const userMsg: GlobalChatMessage = { id: makeId(), stage, role: 'user', content: trimmed }
      set((state) => ({ messages: [...state.messages, userMsg] }))
      if (projectId) saveChatMessage(projectId, stage, 'user', trimmed)
      const idx = imageGate.items.findIndex((it) => it.role === null)
      // 그림체는 한 장만 — 다른 그림을 그림체로 고르면 앞의 그림체 그림은 참고 자료로 바뀐다(새 프로젝트 화면과 같은 규칙).
      const items = imageGate.items.map((it, i) => (i === idx ? (answer === 'character' ? asCharacterItem(it) : { ...it, role: answer }) : answer === 'style' && it.role === 'style' ? { ...it, role: 'reference' as const } : it))
      if (!imageRolesDone({ ...imageGate, items })) {
        set({ imageRoleGate: { ...imageGate, items } })
        askImageRole(get)
        return
      }
      set({ imageRoleGate: null })
      await finishImageRoles(get, { ...imageGate, items })
      return
    }

    const pendingProposal = get().pendingProposal
    if (pendingProposal && (pendingProposal.stage === stage || pendingProposal.payload.toolEdit) && isCancellationUtterance(trimmed)) {
      const deferred = isDeferralUtterance(trimmed)
      if (deferred) get().deferPendingProposal(pendingProposal.id)
      else get().dismissPendingProposal(pendingProposal.id)
      const reply = deferred ? translate(contentLocale(), 'Saved for later. Reopen it when you are ready.') : translate(contentLocale(), 'Cancelled the pending change. Nothing was executed.')
      set((state) => ({
        messages: [
          ...state.messages,
          { id: makeId(), stage, role: 'user', content: trimmed },
          { id: makeId(), stage, role: 'model', content: reply },
        ],
        error: null,
      }))
      if (projectId) {
        saveChatMessage(projectId, stage, 'user', trimmed)
        saveChatMessage(projectId, stage, 'model', reply)
      }
      return
    }
    // Editor 는 조언만 하는 채팅이라 "yes · 응 · 좋아"로 어떤 카드도 승인하지 않는다(오너 10번 · 검토 b 보통 3) — 그 말은 조언 질문으로 간다.
    //   Take 를 쓰는 카드는 그 카드를 낸 단계 화면에서만 말로 승인한다 — 다른 탭에서는 단추로만(리드 판단, 재검토 b 낮음 5).
    //   Take 를 안 쓰는 카드는 다른 단계 탭에서 말로 승인하는 것을 지금처럼 받는다(출시 시험 request-preservation "다른 탭에서 승인해도 …").
    //   Take 를 쓰는 카드에 "좋아?"처럼 물음표로 답하면 승인하지 않고 다시 묻는다(재재검토 b 보통 D).
    if (stage !== 'editor' && pendingProposal && proposalUsesTakes(pendingProposal) && pendingProposal.stage === stage && asksBackYes(trimmed)) {
      get().appendLocalExchange(stage, trimmed, translate(contentLocale(), 'Shall I start? Please answer yes or no.'))
      return
    }
    //   Take 카드는 Lumi 가 "'응' 또는 '아니'로 답해 주세요"라고 묻는다 — 낸 단계에서는 "응 · 네"도 승인으로 받는다(saysYes — 물음표는 거절, 검토 a 통합 보통 B).
    const takeCard = !!pendingProposal && proposalUsesTakes(pendingProposal)
    //   글만 고친 카드(Take 없음)도 낸 단계에서는 같은 낱말("응 · 네")을 받는다(리드 결정 · 검토 b Y2). 다른 단계는 지금처럼 승인 말만.
    const approvesHere = stage !== 'editor' && !!pendingProposal &&
      (takeCard
        ? pendingProposal.stage === stage && saysYes(trimmed)
        : isApprovalUtterance(trimmed) || (pendingProposal.stage === stage && saysYes(trimmed)))
    if (pendingProposal && approvesHere && pendingProposal.kind === 'producerWriterInitialHandoff' && !useProjectStore.getState().producerLocked) {
      // Writer 첫 넘김 = Producer 잠금(2026-10-01) — 말로 승인해도 버튼과 같은 확정 창을 거친다.
      get().appendLocalExchange(stage, trimmed, translate(contentLocale(), 'Check the values in the window, then confirm to hand over.'))
      get().openProducerLock(pendingProposal.id)
      return
    }
    if (pendingProposal && approvesHere) {
      const userMsg: GlobalChatMessage = {
        id: makeId(),
        stage,
        role: 'user',
        content: trimmed,
      }
      set((state) => ({
        messages: [...state.messages, userMsg],
        loading: true,
        error: null,
      }))
      if (projectId) saveChatMessage(projectId, stage, 'user', trimmed)

      const approved = await get().approvePendingProposal(pendingProposal.id)
      if (!isCurrentSession()) return
      const locale = contentLocale()
      const content = approved
        ? translate(locale, 'Approved: {action}', { action: pendingProposal.action })
        : translate(locale, "Couldn't approve the proposal. Please try again in a moment.")
      set((state) => ({
        loading: false,
        messages: [
          ...state.messages,
          { id: makeId(), stage, role: 'model', content },
        ],
      }))
      if (projectId) saveChatMessage(projectId, stage, 'model', content)
      return
    }

    // 작품 스타일 기록(2026-10-28 오너, 프로토타입 AY): Artist 에서 이전 스타일 · 버전으로 돌아가자는 말은 모델에 보내지 않는다 —
    //   모델은 새로 그리자고 제안해 비용이 든다. 다시 그리지 않고 불러오는 카드("이전 스타일로 돌아갈까요?")로 답하고,
    //   Storyboard 를 연 뒤에는 바꿀 수 없다는 까닭만 말한다(머리 줄 단추와 같은 까닭).
    if (stage === 'artist' && projectId && !opts?.silentUser && styleReturnRequest(trimmed, artistStyleNames())) {
      await offerStyleReturn(get, projectId, trimmed)
      return
    }

    // 핸드오프 요청(#handoff-to-chat) — LLM 을 거치지 않는다. 되돌리기 어려운 상태 전이라
    //   모델의 해석이 아니라 코드 게이트가 판정해야 한다. 제안 버튼과 직접 타이핑이 모두 여기로 온다.
    const dialogueTarget = stage === 'writer' ? dialogueHandoffTarget(trimmed, history) : null
    const dialogueSnapshot = dialogueTarget ? structuredClone(useWriterStore.getState().shots) : []
    const requestedHandoff = dialogueTarget ? null : matchHandoffIntent(trimmed, stage)
    // Keep the deterministic handoff UX; compound edits must finish before any move.
    const compoundWorkflow = requestedHandoff && ['writer', 'artist'].includes(requestedHandoff.to) && requestsSupportedChatEdit(stage, trimmed)
    const handoffSpec = requestedHandoff && !compoundWorkflow && !(stage === 'producer' && useProjectStore.getState().reachedStage !== 'producer' && !opts?.consentedHandoff) ? requestedHandoff : null
    if (handoffSpec) {
      // silentUser: 채팅에서 연 확인 창의 "그래도 진행" — 사용자의 넘김 말은 이미 스레드에 있다.
      if (opts?.silentUser) set({ loading: true, error: null })
      else {
        const userMsg: GlobalChatMessage = { id: makeId(), stage, role: 'user', content: trimmed }
        set((state) => ({ messages: [...state.messages, userMsg], loading: true, error: null }))
        if (projectId) saveChatMessage(projectId, stage, 'user', trimmed)
      }

      // Director 준비 창(2026-10-01 오너 "director 넘어갈 때 미완성 팝업", "그래도 진행을 줘야해") — Artist 에서 넘길 때
      //   준비가 덜 된 샷이 있으면 넘기지 않고 창을 연다. Writer 가 안 끝난 경우는 아래 게이트가 종전대로 막는다.
      let acceptIncomplete = opts?.acceptIncomplete === true
      if (handoffSpec.from === 'artist' && handoffSpec.to === 'director' && !acceptIncomplete && projectId && writerSideBlockers().length === 0) {
        const readiness = await directorReadinessOf(projectId)
        if (!isCurrentSession()) return
        if (readiness.incomplete) {
          const notice = translate(contentLocale(), "Some shots aren't ready yet. Check the list in the window, then proceed anyway or fill them in first.")
          set((state) => ({
            loading: false,
            handoffConfirm: { kind: 'directorReadiness', projectId, report: readiness.report, gateGaps: readiness.gateGaps, via: 'chat' },
            messages: [...state.messages, { id: makeId(), stage, role: 'model' as const, content: notice }],
          }))
          saveChatMessage(projectId, stage, 'model', notice)
          return
        }
        acceptIncomplete = true
      }

      // Editor 넘기기 창(D8) — 채팅으로 넘겨 달라고 해도 영상 없는 샷이 있으면 같은 창을 연다(다음 단계 버튼과 같은 판단).
      //   완성 영상이 하나도 없으면 창 대신 아래 넘김 게이트가 먼저 막는다(set 검토 a 낮음 7 — 빼고 넘길 영상이 없다).
      if (handoffSpec.from === 'director' && handoffSpec.to === 'editor' && !opts?.acceptMissingVideos && projectId &&
        directorHasFinishedVideo(useDirectorCanvasStore.getState().nodes) && directorMissingVideos().length > 0) {
        const notice = translate(contentLocale(), 'Some shots have no video yet. Check the list in the window, then hand over the shots with video or make the rest again first.')
        set((state) => ({
          loading: false,
          handoffConfirm: { kind: 'editorMissingVideos', projectId, via: 'chat' },
          messages: [...state.messages, { id: makeId(), stage, role: 'model' as const, content: notice }],
        }))
        saveChatMessage(projectId, stage, 'model', notice)
        return
      }

      const { hard, soft } = handoffBlockers(handoffSpec, { acceptIncomplete })
      const locale = contentLocale()
      // hard 가 비어야만 진행한다 — soft 가 있어도 차단하지 않는다(오너 확정 2026-08-28). soft 경고 문구는
      //   아래 각 분기점에서 reply 뒤에 붙인다.
      const softWarning = (base: string): string =>
        soft.length > 0
          ? base
              + '\n\n'
              + translate(locale, 'But quality may suffer because these are empty:')
              + '\n'
              + soft.map((s) => `· ${s}`).join('\n')
          : base
      let reply: string
      let path: string | null = null
      if (hard.length > 0) {
        if (handoffSpec.from === 'producer' && handoffSpec.to === 'writer' && projectId &&
          !useProducerStore.getState().styleAnchorKey && !get().pendingProposal && get().executingProposalIds.length === 0) {
          useChatUiStore.getState().requestStylePicker(projectId)
        }
        reply =
          translate(locale, "Can't move to {stage} yet. Please fill these in first:", {
            stage: STAGE_LABEL[handoffSpec.to],
          })
          + '\n'
          + hard.map((b) => `· ${b}`).join('\n')
      } else if (handoffSpec.from === 'producer' && handoffSpec.to === 'writer' && !opts?.consentedHandoff && !useProjectStore.getState().producerLocked) {
        // 잠긴 Producer 의 다시 넘기기(Writer 가 결과 없이 끝나 되돌아온 경우)는 바뀌는 것이 없어 카드 없이 아래에서 바로 넘긴다.
        const accepted = get().offerPendingProposal(
          createPendingProposal({
            stage: 'producer',
            kind: 'producerWriterInitialHandoff',
            target: STAGE_LABEL.writer,
            action: translate(locale, 'Invite Writer'),
            impact: [
              translate(locale, 'Nothing runs until you approve.'),
              // 2026-10-01 오너 "producer 완성 시 잠그기" — 카드로 승인해도 잠금을 미리 알린다.
              translate(locale, 'Once handed over, Producer is locked. Changes after that need a new project.'),
              ...(soft.length > 0
                ? [
                    translate(locale, 'Quality may suffer because these are empty: {items}', {
                      items: soft.join(', '),
                    }),
                  ]
                : []),
            ],
            payload: {},
          }),
        )
        // D11: 제안 순간의 발화는 사람 말이어야 한다 — "승인 전에는 아무 실행도 시작하지
        //   않습니다."만 덩그러니 남던 것(2026-08-31 오너 실측)을 교체. 실행 경계 고지는
        //   카드 impact가 이미 말한다.
        reply = accepted
          ? softWarning(
              translate(
                locale,
                "Everything's ready. Approve the card below and I'll bring in the Writer right away.",
              ),
            )
          : translate(
              locale,
              'A proposal is already pending, so the new Producer change proposal was held back.',
            )
      } else {
        // 명시 버튼(consentedHandoff)의 producer→writer 또는 비-producer 전이 — 카드 없이 직접 실행.
        //   D12(2026-08-31 오너): "Writer 호출하기를 늈는데 승인 카드가 또 뜨는 게 이상함".
        if (handoffSpec.from === 'producer') {
          // 느린 saveAndHandoff(수 초) 동안 무반응 공백을 즉시 반응 발화로 메운다(D11).
          const reaction = translate(
            locale,
            'On it, handing your materials to the Writer! Scene and shot design starts now.',
          )
          set((state) => ({
            messages: [
              ...state.messages,
              { id: makeId(), stage, role: 'model' as const, content: reaction },
            ],
          }))
          if (projectId) saveChatMessage(projectId, stage, 'model', reaction)
        }
        const result = await runHandoff(handoffSpec)
        if (!isCurrentSession()) return
        path = result.path
        if (result.ok && result.gated) {
          reply = translate(
            locale,
            "Writer started drafting the scene story. It appears on this Producer screen as it's written. Ask for changes in chat, or confirm it to continue.",
          )
        } else if (result.ok) {
          reply = softWarning(
            handoffSpec.from === 'producer' && !result.existing
              ? translate(
                  locale,
                  'Handed over to {stage}. Starting scene and shot generation. You can follow the progress in the {stage} tab.',
                  { stage: STAGE_LABEL[handoffSpec.to] },
                )
              : translate(locale, 'Moving on to {stage}.', {
                  stage: STAGE_LABEL[handoffSpec.to],
                }),
          )
        } else {
          // 실패 사유 표면화 (#handoff-visibility 2026-08-06) — saveAndHandoff 는 사유를
          //   producer-store.error 에만 남긴다. 채팅으로 요청한 사용자는 채팅에서 이유를
          //   봐야 한다 — 일반 문구만 주면 "그냥 안 되는 기능"으로 읽힌다.
          const detail =
            result.error ?? (handoffSpec.from === 'producer' ? useProducerStore.getState().error : null)
          reply = detail
            ? translate(locale, 'Handoff failed: {detail}', { detail })
            : translate(locale, 'Handoff failed. Please try again in a moment.')
        }
      }

      // 성공 시 초대 블록(⇄, #oiioii-handoff) — 두 에이전트가 만나는 연출을 스레드에 남기고,
      //   연출이 보일 시간을 준 뒤 스테이지 슬라이드로 이동한다. 마커는 일반 메시지로 영속화
      //   되어 재로드 후에도 스레드에 전이 기록이 남는다 (ref spec §8).
      const inviteMarker = path ? handoffMarker(handoffSpec.from, handoffSpec.to) : null
      set((state) => ({
        loading: false,
        messages: [
          ...state.messages,
          { id: makeId(), stage, role: 'model' as const, content: reply },
          ...(inviteMarker
            ? [{ id: makeId(), stage, role: 'model' as const, content: inviteMarker }]
            : []),
        ],
      }))
      if (projectId) {
        saveChatMessage(projectId, stage, 'model', reply)
        if (inviteMarker) saveChatMessage(projectId, stage, 'model', inviteMarker)
      }
      if (path) {
        const target = path
        if (['writer', 'artist'].includes(handoffSpec.to) && projectId) set({ workflowNavigation: { projectId, stage: handoffSpec.to } })
        setTimeout(() => {
          if (isCurrentSession()) set({ pendingNavigatePath: target })
        }, HANDOFF_INVITE_NAVIGATE_MS)
      }
      return
    }

    // 전송 윈도잉 (chat-context-management) — 최근 메시지만 LLM에 보낸다. 메시지 개수(WINDOW)와
    //   글자 예산(CHAR_BUDGET) 두 상한을 함께 적용: 긴 단일 메시지가 입력을 부풀리는 것까지 막는다.
    //   전체 히스토리 재전송으로 인한 입력 토큰/비용/벽돌(컨텍스트 한도) 시나리오 방지. prompt
    //   caching이 안정 prefix를 캐싱하므로 윈도우는 안전 캡. 화면 표시는 전체 유지. (compaction은
    //   이보다 훨씬 큰 600K에서만 작동하는 별도 안전망 — claude.ts.) 최소 1개는 항상 포함.
    const recent = history.slice(-CHAT_HISTORY_WINDOW)
    let charBudget = CHAT_HISTORY_CHAR_BUDGET
    const windowed: typeof recent = []
    for (let i = recent.length - 1; i >= 0; i--) {
      const m = recent[i]
      if (charBudget < m.content.length && windowed.length > 0) break
      charBudget -= m.content.length
      windowed.unshift(m)
    }
    const historyPayload = windowed.map((m) => ({
      stage: m.stage,
      role: m.role,
      // 첨부 마커는 렌더링 전용이다 — URL 문자열을 모델에 다시 보내봐야 의미가 없고
      //   턴마다 히스토리 예산만 갉아먹는다.
      content: stripLegacyStageMarkers(
        m.role === 'user' ? parseAttachmentMarker(m.content).text : m.content,
      ),
    }))

    // 데모(공유) 세션: 서버 LLM 호출 없이 canned 응답으로 "척"(typing 후 고정 답변).
    if (isDemoSession()) {
      const uMsg: GlobalChatMessage = {
        id: makeId(),
        stage,
        role: 'user',
        content: trimmed,
      }
      set((s) => ({
        messages: [...s.messages, uMsg],
        loading: true,
        error: null,
      }))
      setTimeout(() => {
        set((s) => ({
          loading: false,
          messages: [
            ...s.messages,
            { id: makeId(), stage, role: 'model', content: cannedFor(stage, contentLocale()) },
          ],
        }))
      }, 700)
      return
    }

    const artistSelection = useArtistStore.getState().chatSelection
    const turnArtistSelection = artistSelection?.projectId === projectId ? { ...artistSelection } : null
    let endpoint: string
    let body: Record<string, unknown>
    // 러프 그림에 보이는 칸의 턴 시작 모습 — 턴 끝과 견줘 실제로 바뀐 것만 [러프 다시 그리기]를 묻는다(2026-11-01 리뷰 M3).
    let roughBefore: RoughVisibleState | null = null

    // 문단을 붙인 채 보낸 물음(오너 2026-11-14 B ①)은 붙은 문단의 이름(S2)과 글을 함께 싣는다 — AI 는 화면의 S번호를 모르므로 "이 문단에서 …?"에 바르게 답하려면 둘 다 필요하다(리드 11/14).
    //   채팅 줄에는 사용자가 쓴 물음만 남는다. 이 프로젝트에 붙은 문단일 때만 싣는다.
    const pickedParagraph = opts?.askOnly ? useWriterRoomStore.getState().paragraph : null
    const askedParagraph = pickedParagraph && pickedParagraph.projectId === projectId ? { label: paragraphLabel(pickedParagraph.index), text: pickedParagraph.text } : null

    switch (stage) {
      case 'producer': {
        endpoint = '/api/produce/chat'
        body = {
          message: trimmed,
          history: historyPayload,
          // 웹페이지(UI) 언어 — 안 잠긴 프로젝트는 이 언어를 물려받는다(#chat-locale-follow v2).
          uiLocale: useLocaleStore.getState().locale,
          attachmentImageUrls: attachmentImageUrls ?? [],
          ...producerChatContext(),
          // 잠긴 Producer(2026-10-01) — 서버가 모델에 "바꾸지 말 것"을 알린다(최종 방어는 producer-store 가드).
          ...(useProjectStore.getState().producerLocked ? { producerLocked: true } : {}),
          // Storyboard 가 열려 콘티도 잠겼다(오너 2026-12-02) — 서버의 잠긴 산문 지시문이 "씬 · 샷 · 대사는 콘티에서"라고 하지 않게.
          ...(useProjectStore.getState().producerLocked && contiLockedAt(useProjectStore.getState().reachedStage) ? { contiLocked: true } : {}),
          // 고정된 그림체(2026-10-09 오너) — 서버가 모델에 다른 스타일을 고르거나 권하지 말라고 알린다(최종 방어는 producer-store 가드).
          ...(styleLockedTurn ? { styleLocked: true } : {}),
          // 넘기기 전 트리트먼트 초안(2026-10-02) — 서버가 모델에 "씬 고치기는 다시 쓰기로 안내할 것"을 알린다.
          ...(!useProjectStore.getState().producerLocked && useProjectStore.getState().treatmentDraft ? { treatmentDraft: true } : {}),
          // #image-to-artist: 카드 채우기 턴 — 서버가 모델에 "그 카드만" 을 알린다(최종 방어는 coerceCardFill).
          ...(opts?.cardFill ? { cardFill: opts.cardFill } : {}),
          ...(answeringProducerQuestion ? { answeringProducerQuestion: true } : {}),
          ...(askedParagraph ? { attachedParagraph: askedParagraph } : {}),
          // 서버가 projects.locale 을 조회해 응답 언어를 강제할 수 있게 전달(#i18n-s5-batch6-chat).
          projectId,
        }
        break
      }
      case 'artist': {
        // Card UI (artist-store) — no canvas graph. Provide a lightweight asset
        // summary in place of the former serializeCanvasContext output.
        const a = useArtistStore.getState()
        // 스냅샷에 이미지 보유 현황 포함 — 채팅이 "어떤 뷰가 비어있는지" 즉답 가능 (chat-aware-regeneration)
        //   외형 타임라인(#g4-chat 2026-08-31): 4뷰 횟수만 알려서는 "늙은/젊은 버전" 요청을 changeAppearance(원천
        //   교체)로 오인해 4뷰 레거시 어휘로만 답하던 오너 실측("천사의 old 버전")을 고친다 — 모습 목록을 노출해야
        //   cc 가 createAppearance(신규 행)와 changeAppearance 를 구분할 근거가 생긴다.
        // 약속 C9(2026-09-04): 뒷모습·측면 4뷰 어휘를 쓰지 않는다 — 모습마다 시트 1장이 있는지만 말한다.
        const charLines = a.characterAssets.flatMap((c) => {
          const header = `- ${c.name} (${c.characterId})`
          if (c.appearances.length <= 1) {
            const only = c.appearances[0]
            const hasImage = only?.sheetUrl ? 'has sheet' : 'no sheet'
            return [header, `  외형 타임라인: 기본 모습만 있음 (${only?.appearanceKey ?? 'default'}, ${hasImage})`]
          }
          const appearanceLines = c.appearances.map((appearance) => {
            const time = appearance.narrativeTime ?? '-'
            const hasImage = appearance.sheetUrl ? 'has sheet' : 'no sheet'
            const dflt = appearance.isDefault ? ', default' : ''
            return `  · ${appearance.appearanceKey} ("${appearance.label}", ${time}${dflt}, ${hasImage})`
          })
          return [header, '  외형 타임라인:', ...appearanceLines]
        })
        const propLines = artistPropContextLines(a.propAssets)
        const worldLines = a.worldAssets.flatMap((w) => {
          const header = `- ${w.name} (${w.locationId}) — ${w.wideShot ? 'has image' : 'no image'}`
          const variants = w.appearances ?? []
          if (!variants.length) return [header, '  배경 타임라인: 기본 모습만 있음 (default)']
          return [
            header,
            '  배경 타임라인:',
            `  · default ("${translate(contentLocale(), 'Default')}", ${w.wideShot ? 'has image' : 'no image'})`,
            ...variants.map((v) => `  · ${v.appearanceKey} ("${v.label}", ${v.narrativeTime ?? '-'}, ${v.wideShot ? 'has image' : 'no image'})`),
          ]
        })
        const canvasContext = [
          '## Artist 에셋',
          ...(turnArtistSelection ? [`Last explicit UI selection (target hint, not permission; dialog may now be closed): ${JSON.stringify(turnArtistSelection)}`] : []),
          `### 캐릭터 (${a.characterAssets.length})`,
          ...(charLines.length ? charLines : ['- (없음)']),
          `### 장소 (${a.worldAssets.length})`,
          ...(worldLines.length ? worldLines : ['- (없음)']),
          // D7(2026-11-22): 소품 — 정확한 id 와 그림 유무(regenerateProp 의 근거).
          `### 소품 (${a.propAssets.length})`,
          ...(propLines.length ? propLines : ['- (없음)']),
        ].join('\n')
        endpoint = '/api/artist/chat'
        body = {
          message: trimmed,
          history: historyPayload,
          // 웹페이지(UI) 언어 — 안 잠긴 프로젝트는 이 언어를 물려받는다(#chat-locale-follow v2).
          uiLocale: useLocaleStore.getState().locale,
          canvasContext,
          // 서버가 generation_jobs 활동 로그(작업공간 인식)를 주입할 수 있게 전달 (chat-aware-regeneration)
          projectId,
        }
        break
      }
      case 'director': {
        // Director Canvas agentic 모드 — 항상 canvasContext 전달.
        // (unify-director-store-db Step 1: 옛 director-store legacy 분기 제거, canvas가 단일 진실)
        const canvasState = useDirectorCanvasStore.getState()
        // 씬 · 샷마다 보드 이름("씬 2 · 샷 8" · "Scene 2 · Shot 8")을 붙인다 — 사용자는 보드 번호로 부르고(@실사 샷 8 · @Previz Shot 8), 모델도 그 이름으로 답한다(오너 2026-11-02 "전체 번호로 통일").
        //   이름은 채팅 언어(오너 2026-11-14 답 7) — 모델은 적힌 이름을 그대로 쓴다.
        const writerBoard = useWriterStore.getState()
        // 샷마다 이미지가 있는지(있음 · 그리는 중 · 없음)를 덧붙인다 — 이미지 없는 샷의 영상을 약속하지 않게(리드 11/14 영어 재점검 B3).
        const shotImages = directorShotImages()
        // 씬마다 인물 목록(결정 12) — 새 샷 인물은 Lumi 가 여기서 고르고, 서버가 이 목록 밖 이름을 거른다(lib/director/chat-add-shot).
        const sceneCast = directorSceneCast(canvasState.nodes, writerBoard.sceneManifest)
        const canvasContext = [serializeDirectorCanvasContext(canvasState, boardNodeNames(writerBoard.sceneManifest, writerBoard.shots, contentLocale()), shotImages, sceneCast), shotImages.size > 0 ? SHOT_IMAGES_NOTE : ''].filter(Boolean).join('\n\n')
        endpoint = '/api/director/chat'
        body = {
          message: trimmed,
          history: historyPayload,
          // 웹페이지(UI) 언어 — 안 잠긴 프로젝트는 이 언어를 물려받는다(#chat-locale-follow v2).
          uiLocale: useLocaleStore.getState().locale,
          canvasContext,
          sceneCast: Object.fromEntries([...sceneCast].map(([sceneNodeId, members]) => [sceneNodeId, members.map((member) => member.id)])),
          // 그 인물들의 보이는 이름 — Lumi 가 id 대신 이름("박수민")을 쓰면 서버가 그 씬 목록에서 맞춘다(혼자 정한 것 12d).
          castNames: Object.fromEntries([...sceneCast.values()].flat().map((member) => [member.id, member.name])),
          // 서버가 projects.locale 을 조회해 응답 언어를 강제할 수 있게 전달(#i18n-s5-batch6-chat).
          projectId,
        }
        break
      }
      // 콘티(O1 2026-11-26)는 Storyboard 와 같은 보드 채팅이다 — 씬 · 샷 고치기(api/writer/chat).
      case 'conti':
      case 'writer': {
        // Writers' Room agentic 모드 — 스크립트 라인 스냅샷을 컨텍스트와 L번호 해석표에 함께 사용.
        const writerState = useWriterStore.getState()
        roughBefore = roughVisibleState(writerState.sceneManifest, writerState.shots)
        const scriptLines = buildScriptLines(writerState.sceneManifest, writerState.shots)
        const lineRefs = resolveLineRefs(trimmed, scriptLines)
        endpoint = '/api/writer/chat'
        body = {
          message: trimmed,
          history: historyPayload,
          // 웹페이지(UI) 언어 — 안 잠긴 프로젝트는 이 언어를 물려받는다(#chat-locale-follow v2).
          uiLocale: useLocaleStore.getState().locale,
          // 인물 id 화이트리스트(#F-003 R1) — 서버가 DB 로스터로 모델 출력을 거른다.
          projectId,
          writerContext: serializeWriterScriptContext(
            writerState.sceneManifest,
            writerState.shots,
            contentLocale(),
            scriptLines,
          ),
          ...(lineRefs.length > 0 ? { lineRefs } : {}),
          // Storyboard 실사 그림 도구(오너 2026-11-26 m1126 O7) — Storyboard 단계 채팅만(콘티는 Artist 앞이라 실사를 못 그린다).
          //   이 표시가 있으면 서버는 실사 고치기 · 대사 고치기만 하는 Storyboard 안내와 도구(읽기 + 대사 자원만 고치기)를 쓴다(오너 2026-11-27 N3 · Q1 — 이야기 · 샷은 콘티로 안내).
          //   대사는 Director 채팅과 같은 대사 도구로 고친다(리드 "도구 하나로") — 화면은 대사 자원 고치기만 실행한다(toolCallAllowedOnStage).
          //   "전체 대사를 한국어로 맞추고 Director 로" 길(dialogueTarget)은 리드 답 전까지 지금대로 글을 고치는 요청으로 보낸다(n-flow 결정 대기 1).
          ...(stage === 'writer' && !dialogueTarget ? { storyboardImages: true } : {}),
        }
        break
      }
      case 'editor': {
        // Editor 의 Lumi 는 조언만 한다(오너 2026-11-14 10번 "작업물에는 터치 못 하게") — 지금 타임라인 요약을 읽기만 해서 보내고,
        //   답은 글만 받는다. 아래 답 처리에도 Editor 가 작업물을 바꾸는 갈래는 없다. 약속: tests/chat/editor-advice-chat.test.ts
        endpoint = '/api/editor/chat'
        body = {
          message: trimmed,
          history: historyPayload,
          uiLocale: useLocaleStore.getState().locale,
          timelineContext: editorChatContext(useEditorStore.getState()),
          projectId,
        }
        break
      }
      default:
        set({
          error: 'Chat is not available on this stage yet.',
        })
        return
    }

    const traceId = createChatTraceId()
    body.traceId = traceId
    if (['producer', 'conti', 'writer', 'artist'].includes(stage)) {
      body.modelSettings = { ...useChatUiStore.getState().modelSettings }
      body.taskContext = { pending: get().pendingProposal ? [get().pendingProposal] : [], deferred: get().deferredProposals }
    }
    const requestTrace = buildChatTrace({
      traceId,
      stage,
      route: endpoint.replace(/^\/api\//, ''),
      system: '',
      history: historyPayload,
      contextMessage: JSON.stringify(body),
    })

    // 스레드에 남는 본문에는 첨부 마커를 붙이고, LLM 에는 아래에서 trimmed(순수 텍스트)만 보낸다.
    const displayContent = withAttachmentMarker(trimmed, thumbUrls)
    const userMsg: GlobalChatMessage = {
      id: makeId(),
      stage,
      role: 'user',
      content: displayContent,
    }

    // silentUser(#script-preserve): 대본 보존 결정 뒤 이어지는 숨은 요청 — 사용자 말풍선은 붙여 넣은 턴에 이미 있다.
    const silentUser = opts?.silentUser === true
    set((state) => ({
      messages: silentUser ? state.messages : [...state.messages, userMsg],
      loading: true,
      recoveryProgress: null,
      error: null,
      lastTrace: requestTrace,
    }))

    if (projectId && !silentUser) saveChatMessage(projectId, stage, 'user', displayContent)

    // 응답 중단 (#oiioii-chat) — Stop 버튼이 이 컨트롤러를 abort 한다. LLM 호출 경로에만
    //   건다(핸드오프·승인 등 로컬 빠른 경로는 순식간이라 중단 대상이 아니다).
    const controller = new AbortController()
    activeGeneration = controller
    let responseStatus: number | null = null
    const completedTools: ToolOutcome[] = []
    const modelUsages: ChatLlmUsage[] = []
    let pendingReplyId: string | null = null
    try {
      // Director 채팅은 대사 읽기 · 고치기 앱 도구만 받는다(오너 2026-11-27 3차 — 서버가 대사 자원 하나로 좁힌다).
      const toolsEnabled = !!projectId && ['producer', 'conti', 'writer', 'artist', 'director'].includes(stage) && !dialogueTarget
      const requestSession = createChatRequestSession({
        signal: controller.signal,
        onStatus: status => { responseStatus = status },
        onUsage: usage => { modelUsages.push(usage) },
        onRecovery: event => { if (isCurrentSession()) set({ recoveryProgress: event.mode }) },
      })
      const request = async (toolMessages: ToolMessage[]) => {
        try {
          return await requestSession(endpoint, { ...body, ...(stage === 'producer' ? producerChatContext() : {}), ...(toolsEnabled ? { chatTools: true, chatWorkflow: true, chatDomain: isBoardStage(stage) || stage === 'artist', toolMessages } : {}) })
        } catch (error) {
          if (error instanceof ChatResponseError) {
            const partial = error.partialReply ? `${translate(contentLocale(), 'Unfinished reply:')}\n${error.partialReply}` : ''
            throw new ChatResponseError(translate(contentLocale(), error.message), partial)
          }
          throw error
        } finally { if (isCurrentSession()) set({ recoveryProgress: null }) }
      }
      let data: Awaited<ReturnType<Response['json']>>
      let toolLoopStopped: string | undefined
      let toolOutcomes: ToolOutcome[] = []
      let appResources: Record<string, ToolResource> = {}
      let executeApp: ReturnType<typeof createChatToolExecutor> | undefined
      let executeWorkflow: ReturnType<typeof createStudioWorkflow> | undefined
      if (toolsEnabled && projectId) {
        const resources = createStudioToolResources({ stage, projectId, traceId, isCurrent: isCurrentSession, signal: controller.signal,
          markProducerApproval: () => {
            const proposal = get().pendingProposal
            if (proposal?.traceId === traceId && proposal.kind === 'producerSourcePatch') {
              set({ pendingProposal: { ...proposal, payload: { ...proposal.payload, verifyToolSave: true } } })
              persistConversationState(get())
            }
          },
          offerProposal: proposal => {
            if (!get().offerPendingProposal(proposal)) {
              set(state => ({ deferredProposals: [...state.deferredProposals, proposal] }))
              persistConversationState(get())
            }
          },
        })
        const execute = createChatToolExecutor({ resources, isCurrent: isCurrentSession, signal: controller.signal })
        appResources = resources
        executeApp = execute
        const workflow = createStudioWorkflow({ projectId, stage, message: trimmed, signal: controller.signal, isCurrent: isCurrentSession, requiresEdit: requestsSupportedChatEdit(stage, trimmed), outcomes: () => completedTools,
          navigate: async target => {
            if (!isCurrentSession()) throw new DOMException('Chat stopped', 'AbortError')
            set({ workflowNavigation: { projectId, stage: target }, pendingNavigatePath: withDemoShare(`/studio/${target}?projectId=${encodeURIComponent(projectId)}`) })
            return { status: 'navigation_requested', targetStage: target }
          },
          handoff: async () => {
            const proposal = createPendingProposal({ traceId, stage: 'producer', kind: 'producerWriterInitialHandoff', target: STAGE_LABEL.writer, action: translate(contentLocale(), 'Invite Writer'), impact: [translate(contentLocale(), 'Nothing runs until you approve.'), translate(contentLocale(), 'Once handed over, Producer is locked. Changes after that need a new project.')], payload: {} })
            proposal.projectId = projectId
            if (!get().offerPendingProposal(proposal)) return { status: 'blocked', message: 'Another approval is pending. Finish or defer it before starting Writer.' }
            return { status: 'approval_required', proposalId: proposal.id, message: 'Initial Writer generation is waiting for user approval.' }
          },
        })
        executeWorkflow = workflow
        const loop = await runChatToolLoop({ request, execute: call => call.name === 'inspect_project' ? executeProjectInspection(projectId, stage, call.input, controller.signal, turnArtistSelection) : call.name === 'project_workflow' ? workflow(call) : execute(call), refuse: call => toolCallAllowedOnStage(stage, call.name, call.input) ? null : { status: 'unsupported', message: STORYBOARD_EDIT_REFUSAL }, isCurrent: isCurrentSession, signal: controller.signal, onResult: outcome => completedTools.push(outcome), requireEdit: requestsSupportedChatEdit(stage, trimmed), keepAnswerOnNoEdit: stage === 'director' || stage === 'writer', requireInspection: requestsImageInspection(stage, trimmed), locale: contentLocale() })
        data = loop.data
        toolLoopStopped = loop.stopped
        toolOutcomes = loop.results
        omitRepeatedToolEdits(data, toolOutcomes)
      } else data = await request([])
      const recordJsonResult = (resource: string, id: string, patch: Record<string, unknown>, result: ToolResult) => {
        const outcome: ToolOutcome = { call: { type: 'tool_use', id: `json:${traceId}:${completedTools.length}`, name: 'edit_project', input: { resource, id, patch } }, result: { ...result, source: 'json' } }
        toolOutcomes.push(outcome); completedTools.push(outcome)
        return result
      }
      const executeJsonEdit = async (resource: string, id: string, patch: Record<string, unknown>): Promise<ToolResult> => {
        if (!executeApp) return recordJsonResult(resource, id, patch, { status: 'unsupported', message: 'The verified editor is unavailable.' })
        const read = await executeApp({ type: 'tool_use', id: `json-read:${makeId()}`, name: 'read_project', input: { resource, id } })
        if (read.status !== 'ok') return recordJsonResult(resource, id, patch, read)
        const row = (read.records as Array<{ revision: string }> | undefined)?.[0]
        const result = await executeApp({ type: 'tool_use', id: `json-edit:${makeId()}`, name: 'edit_project', input: { resource, id, revision: row?.revision, patch } })
        return recordJsonResult(resource, id, patch, result)
      }
      const prepareJsonApproval = async (proposal: PendingProposal, resource: string, id: string, patch: Record<string, unknown>) => {
        try {
          const adapter = appResources[resource]
          if (!adapter) throw new Error('The verified editor is unavailable.')
          const rows = await adapter.read()
          if (!isCurrentSession()) throw new DOMException('Chat stopped', 'AbortError')
          const row = rows.find(row => row.id === id)
          const before = row?.values
          if (!before) throw new Error('The requested target was not found.')
          const validated = adapter.validate(patch)
          proposal.payload = { ...proposal.payload, toolEdit: {
            resource, id, patch: validated, before,
            ...(row?.sourceSnapshot ? { sourceSnapshot: row.sourceSnapshot } : {}),
          } }
          proposal.projectId = projectId ?? undefined
          recordJsonResult(resource, id, patch, { status: 'approval_required', proposalId: proposal.id })
          return proposal
        } catch (error) {
          if (!isCurrentSession() || controller.signal.aborted) throw error
          recordJsonResult(resource, id, patch, { status: 'read_failed', message: String(error) })
          return null
        }
      }
      if (!isCurrentSession()) return
      // 발화 언어 추종 동기화(#chat-locale-follow 2026-08-31) — 서버가 이번 턴에 콘텐츠 언어를
      //   바꿨으면(한글 발화 → ko 채택) 같은 턴의 코드 발화(contentLocale())부터 따라가야
      //   한 대화창에 두 언어가 섞이지 않는다. reply 처리보다 먼저 반영한다.
      const adoptedLocale = parseAppLocale((data as { contentLocale?: unknown }).contentLocale)
      const switchedLocale = parseAppLocale((data as { localeSwitched?: unknown }).localeSwitched)
      if (adoptedLocale) useProjectStore.getState().adoptProjectLocale(adoptedLocale, switchedLocale ? true : undefined)
      // 채팅이 언어를 바꿨으면(#chat-locale-follow v2) 답변 뒤에 "채팅 언어를 …로 바꿨어요" 한 줄을 남긴다.
      const localeNotice = switchedLocale
        ? translate(switchedLocale, 'Chat language switched to {lang}', {
            lang: translate(switchedLocale, switchedLocale === 'ko' ? 'Korean' : 'English'),
          })
        : null
      const replyValue = data.reply ?? data.message ?? ''
      let reply = stripLegacyStageMarkers(
        typeof replyValue === 'string' ? replyValue : String(replyValue),
      )
      // 서버가 답 끝에 붙인 안내 줄(빠진 인물 · 확정 · 이야기 없음 · 자리 못 찾음 …) — 답이 실행 결과로 바뀌어도 그 아래에 남긴다(검토 rev-w-chat 낮음 7).
      //   바뀌지 않은 답에는 이미 있으니 다시 붙이지 않는다.
      const serverNotices = Array.isArray(data.notices) ? (data.notices as unknown[]).filter((line): line is string => typeof line === 'string' && line.trim() !== '') : []
      const withServerNotices = (text: string) => {
        const missing = serverNotices.filter((line) => !text.includes(line))
        return missing.length > 0 ? [text, ...missing].join('\n\n') : text
      }
      // 잠긴 Producer(2026-10-01 오너 "잠금을 풀 수 없게") — 모델이 바꾸자고 한 것은 적용하지 않는다(producer-store 가드).
      //   바꾸는 제안이었으면 아래에서 모델 답 대신 "바꾸지 않았다"를 남기고, 질문 답은 그대로 둔다.
      const producerLockedTurn = stage === 'producer' && useProjectStore.getState().producerLocked
      const lockedChangeAttempt = producerLockedTurn && extractedChangesProducer(useProducerStore.getState(), data.extractedSettings)
      const trace: ChatTrace = {
        ...(data.trace && typeof data.trace === 'object' ? data.trace as ChatTrace : requestTrace),
        ...modelUsages.at(-1),
        requestUsage: summarizeChatUsage(modelUsages),
      }
      const patchTrace = (patch: Partial<ChatTrace>) => {
        if (!trace) return
        set((state) =>
          state.lastTrace?.traceId === trace.traceId
            ? { lastTrace: { ...state.lastTrace, ...patch } }
            : state,
        )
        if (projectId) saveChatTracePatch(projectId, trace.traceId, patch)
      }
      const observeGeneration: GenerationJobObserver = (receipt) => {
        const generationJobs = get().lastTrace?.generationJobs ?? []
        const nextJobs = receipt.jobId
          ? (() => {
              const existing = generationJobs.find((job) => job.jobId === receipt.jobId)
              const next: ChatGenerationJobTrace = {
                jobId: receipt.jobId,
                kind: existing?.kind ?? 'generation',
                status:
                  receipt.status === 'completed' || receipt.status === 'failed'
                    ? receipt.status
                    : 'queued',
                resultReady: receipt.status === 'completed' && !!receipt.resultUrl,
                error: receipt.error ?? null,
              }
              return existing
                ? generationJobs.map((job) => (job.jobId === receipt.jobId ? next : job))
                : [...generationJobs, next]
            })()
          : generationJobs
        patchTrace({
          generationStatus: generationStatusOf(receipt.status),
          generationJobs: nextJobs,
          ...(receipt.jobId ? { jobId: receipt.jobId } : {}),
          ...(receipt.httpStatus != null ? { generationHttpStatus: receipt.httpStatus } : {}),
          ...(receipt.error ? { error: receipt.error } : { error: null }),
        })
      }

      // #image-to-artist: 카드 채우기 턴은 모델 제안을 그 카드 하나로 좁힌다(줄거리·설정·다른 카드·화풍 제안은 버린다).
      //   아래 대사 언어 경로와 일반 적용 경로가 같은 값을 써야 우회가 없다.
      let extractedForApply: ExtractedSettings | undefined =
        stage === 'producer' && data.extractedSettings && !producerLockedTurn
          ? opts?.cardFill
            ? (coerceCardFill(data.extractedSettings as ExtractedSettings, opts.cardFill, cardFillName(opts.cardFill)) as ExtractedSettings)
            : (data.extractedSettings as ExtractedSettings)
          : undefined
      // 서버가 컨텍스트 보호용으로 되돌려 준 기존 언어는 이번 턴의 변경이 아니다.
      // 사용자가 직접 다시 지정한 경우에는 이전 저장 실패를 복구할 수 있도록 저장한다.
      if (extractedForApply?.dialogueLanguage === useProducerStore.getState().projectSettings.dialogueLanguage &&
        !selectedProducerDialogueLanguage(trimmed, historyPayload)) {
        const copy = { ...extractedForApply }
        delete copy.dialogueLanguage
        extractedForApply = Object.keys(copy).length ? copy : undefined
      }
      // 언어 변경의 답변은 모델의 예정 발화가 아니라 실제 적용·저장 결과로 만든다.
      let producerExtractOutcome: ReturnType<ReturnType<typeof useProducerStore.getState>['applyExtractedSettings']> | undefined
      let producerLanguageSaved: boolean | undefined
      if (stage === 'producer' && extractedForApply && typeof extractedForApply.dialogueLanguage === 'string') {
        const language = extractedForApply.dialogueLanguage as string
        producerExtractOutcome = useProducerStore.getState().applyExtractedSettings(extractedForApply, trace?.traceId ?? null)
        if (producerExtractOutcome === 'applied') {
          producerLanguageSaved = await useProducerStore.getState().saveDraftNow()
          if (!isCurrentSession()) return
        }
        const names: Record<string, string> = { ko: 'Korean', en: 'English', ja: 'Japanese', zh: 'Chinese' }
        const label = translate(contentLocale(), names[language] ?? language)
        reply = producerExtractOutcome === 'pending'
          ? translate(contentLocale(), 'Approve the change below to save the dialogue language as {language}.', { language: label })
          : producerExtractOutcome === 'rejected'
            ? translate(contentLocale(), 'Another change is awaiting approval. The dialogue language has not been changed.')
            : producerLanguageSaved
              ? [reply, translate(contentLocale(), 'Dialogue language saved as {language}.', { language: label })].filter(Boolean).join('\n\n')
              : translate(contentLocale(), 'Could not save the dialogue language as {language}. Please ask me to save it again.', { language: label })
      }

      // Legacy Producer edits share the same final result ledger as native tool edits.
      const recordLegacy = (patch: Record<string, unknown>, status: string, message?: string) => {
        const outcome: ToolOutcome = {
          call: { type: 'tool_use', id: `json:${traceId}:${toolOutcomes.length}`, name: 'edit_project', input: { resource: 'settings', id: 'settings', patch } },
          result: { status, source: 'json', ...(message ? { message } : {}) },
        }
        toolOutcomes.push(outcome)
        completedTools.push(outcome)
      }
      let styleAnchorFailure: string | null = null
      if (stage === 'producer' && extractedForApply) {
        const settingsPatch = Object.fromEntries(Object.entries(extractedForApply).filter(([key]) => ['playtime', 'genre', 'subGenre', 'format', 'tone', 'dialogueLanguage'].includes(key)))
        if (Object.keys(settingsPatch).length) {
          producerExtractOutcome ??= useProducerStore.getState().applyExtractedSettings(extractedForApply, traceId)
          if (producerExtractOutcome === 'pending' && get().pendingProposal?.traceId === traceId) {
            const pending = get().pendingProposal!
            set({ pendingProposal: { ...pending, payload: { ...pending.payload, verifyToolSave: true } } })
            persistConversationState(get())
          }
          if (producerExtractOutcome === 'applied' && producerLanguageSaved === undefined) {
            producerLanguageSaved = await useProducerStore.getState().saveDraftNow()
            if (!isCurrentSession()) return
          }
          recordLegacy(settingsPatch, producerExtractOutcome === 'pending' ? 'approval_required' : producerExtractOutcome === 'rejected' ? 'blocked' : producerLanguageSaved ? 'ok' : 'failed',
            producerLanguageSaved === false ? (extractedForApply.dialogueLanguage ? reply : translate(contentLocale(), 'Could not verify the saved changes.')) : undefined)
        }
        const key = extractedForApply.styleAnchorKey
        if (typeof key === 'string' && key && !styleLockedTurn) {
          const outcome = await useProducerStore.getState().applyStyleAnchorKeyFromChat(key)
          if (!isCurrentSession()) return
          const styleError =
            outcome === 'applied'
              ? undefined
              : useProducerStore.getState().error ??
                translate(contentLocale(), 'Could not verify the saved changes.')
          recordLegacy(
            { styleAnchorKey: key },
            outcome === 'applied'
              ? 'ok'
              : outcome === 'unknown_key'
                ? 'invalid_input'
                : 'unverified',
            styleError,
          )
          if (outcome !== 'applied') {
            patchTrace({ skippedCount: 1 })
            styleAnchorFailure = translate(
              contentLocale(),
              "Couldn't find that art style in the catalog. Tell me the feel again or choose one using the palette icon below the chat input.",
            )
          } else {
            patchTrace({ appliedCount: 1 })
          }
        }
      }
      // 잠긴 Producer 에 바꿔 달라고 했을 때의 답(2026-10-01 오너 "잠금을 풀 수 없게 해줘"). 바꾸면서 넘겨 달라는 말(뒤늦게 확정되는
      //   답)도 같은 문장이어야 하므로 확정 전 사본(replyBeforeReceipt)보다 먼저 정한다.
      const lockedReply = producerLockedTurn && (lockedChangeAttempt || toolOutcomes.some((o) => o.call.name === 'edit_project' && o.result.reason === 'producer_locked'))
        ? producerLockedReply()
        : null
      if (lockedReply) reply = lockedReply
      // 고정된 그림체에 스타일을 바꾸자는 결과가 왔다 — 바꾸지 않았으니 모델 답("바꿨어요") 대신 바꿀 수 없다고 답한다.
      const styleLockedReply = styleLockedTurn && (
        (typeof extractedForApply?.styleAnchorKey === 'string' && !!extractedForApply.styleAnchorKey) ||
        !!(data.extractedSettings as { styleAnchorFromAttachment?: unknown } | undefined)?.styleAnchorFromAttachment
      )
        ? translate(contentLocale(), "The art style comes from the picture you chose, so it can't be changed.")
        : null
      if (styleLockedReply) reply = styleLockedReply
      const replyBeforeReceipt = reply
      const waitForLegacy = !dialogueTarget && toolsEnabled && ((requestedHandoff && requestsSupportedChatEdit(stage, trimmed)) || (isBoardStage(stage) && data.updates?.length) || (stage === 'artist' && (data.proposals?.length || data.locationProposals?.length)))
      // 답을 실행 결과로 바꿀 때 실제로 지우고 더한 것을 함께 알리는 한 줄("적용: 샷 2개 지움 · 샷 1개 더함", 리뷰 4차 후속 L2).
      let appliedStructureLine = ''
      // Storyboard 채팅이 더한 샷의 번호 줄(Director 채팅과 같은 줄 — 오너 2026-12-02 "storyboard에서도 샷 추가"). 끝 답 아래에 붙인다.
      let addedShotLines: string[] = []
      reply = withServerNotices(guardChatToolReply(reply, toolOutcomes, contentLocale() === 'ko'))
      // Director · Storyboard 채팅으로 대사를 고쳐 저장했으면 새로 만드는 영상부터 들어간다고 알린다(오너 3차 · Q1, 리드 "도구 하나로" — 한 줄 하나) — 모델 말에 맡기지 않는다.
      //   실행 결과(영수증) 아래에 붙인다 — 저장된 대사와 승인 기다리는 줄 빼기가 섞인 차례에 답이 영수증으로 바뀌어도 빠지지 않게(검토 rev-video-3 낮음 2).
      //   그림 요청이 있어 끝 답을 다시 만드는 길(아래 waitForLegacy)에도 같은 한 줄을 붙인다(검토 rev-flow-2-4 중간 1). 이미 그 뜻이 있으면 붙이지 않는다.
      const withDialogueNote = (text: string) => (stage === 'director' || stage === 'writer') ? [text, dialogueEditNote(toolOutcomes, contentLocale() === 'ko', text)].filter(Boolean).join('\n\n') : text
      reply = withDialogueNote(reply)
      if (lockedReply) reply = lockedReply
      if (styleLockedReply) reply = styleLockedReply
      // Unfinished prose is display-only and must survive the guard that removes unverified completion claims.
      if (typeof data.partialReply === 'string' && data.partialReply && !reply.includes(data.partialReply)) reply = [reply, data.partialReply].filter(Boolean).join('\n\n')
      const replyId = makeId()
      if (waitForLegacy) pendingReplyId = replyId

      if (dialogueTarget) reply = translate(contentLocale(), 'Checking all dialogue and saving each completed scene before continuing.')
      set((state) => ({
        loading: stage === 'producer' || !!dialogueTarget || !!waitForLegacy,
        lastTrace: trace,
        messages: [
          ...state.messages,
          {
            id: replyId,
            stage,
            role: 'model',
            content: waitForLegacy ? translate(contentLocale(), 'Checking the requested changes and their saved results.') : reply,
          },
          ...(localeNotice ? [{ id: makeId(), stage, role: 'model' as const, content: localeNotice }] : []),
        ],
      }))

      if (projectId && !waitForLegacy) saveChatMessage(projectId, stage, 'model', reply)
      if (projectId && localeNotice) saveChatMessage(projectId, stage, 'model', localeNotice)

      if (lockedChangeAttempt) patchTrace({ skippedCount: 1 })
      if (stage === 'producer' && extractedForApply && !producerLockedTurn) {
        // 영수증은 실제 결과를 기록한다 — 승인 카드로 간 것을 applied로 적으면 거짓 영수증이 된다.
        //   제안에 traceId를 실어 승인/거절이 같은 trace로 이어지게 한다.
        const extractOutcome = producerExtractOutcome ?? useProducerStore
          .getState()
          .applyExtractedSettings(extractedForApply, trace?.traceId ?? null)
        patchTrace(
          extractOutcome === 'pending'
            ? { pendingProposal: true }
            : extractOutcome === 'rejected'
              ? { skippedCount: 1 }
              : producerLanguageSaved === false
                ? { skippedCount: 1, error: useProducerStore.getState().error ?? 'Save failed' }
                : { appliedCount: extractOutcome === 'applied' ? 1 : 0 },
        )

        // #p1-attach: 채팅이 "이 그림체로" 의도를 읽었으면 그 그림을 그림체로 쓸지 묻는다(2026-10-10 오너 결정 — 바로 정하지 않는다).
        const anchorError = opts?.cardFill || styleLockedReply
          ? null
          : offerStyleFromAttachment(get, data.extractedSettings.styleAnchorFromAttachment, attachments, projectId)
        if (!isCurrentSession()) return
        if (anchorError) {
          patchTrace({ skippedCount: 1 })
          // 모델은 이미 "이 화풍으로 잡았어요"라고 답했다. 저장이 실패했는데 조용하면 거짓말이 된다.
          const failure = translate(
            contentLocale(),
            "Couldn't save the art style: {reason}",
            { reason: anchorError },
          )
          set((state) => ({
            messages: [...state.messages, { id: makeId(), stage, role: 'model', content: failure }],
          }))
          if (projectId) saveChatMessage(projectId, stage, 'model', failure)
        }
      }
      // #p4-choices: 에이전트가 낸 선택지를 버튼 제안으로 — 클릭 = 채팅 입력.
      if (stage === 'producer' && !lockedChangeAttempt && Array.isArray(data.choices) && data.choices.length >= 2) {
        get().offerSuggestion({
          id: `choices:${makeId()}`,
          stage: 'producer',
          dismissible: true,
          // 질문은 직전 reply 가 이미 물었다 — 칩 위 질문 라벨은 비운다(#p4-choices v2).
          content: '',
          action: {
            kind: 'choices',
            options: (data.choices as string[]).slice(0, 4).map((c) => ({ label: c, utterance: c })),
            ...(planningChoiceTurn ? { answeringProducerQuestion: true as const } : {}),
          },
        })
      }
      if (stage === 'artist' && Array.isArray(data.updates)) {
        const updates = data.updates as ArtistUpdate[]
        const artistProposals: PendingProposal[] = []
        const costUpdates = updates.filter((u) =>
          u.type === 'regenerateCharacter' || u.type === 'regenerateWorldAsset' || u.type === 'regenerateProp'
        )
        // 새 인물 카드는 채팅으로 만들지 않는다(2026-10-27 디자이너 QA 1차 #04 · 오너 "채팅 추가 막고 안내") — 예전 서버가 보낸 만들기 명령도 버린다.
        const ignoredNewCards = (data.updates as Array<{ type?: unknown } | null>).filter((u) => u?.type === 'createCharacter').length

        for (const costUpdate of costUpdates) {
          // 승인 카드의 target 은 사람이 읽는 제목 — id(char_2 등)가 아니라 이름으로(#d2 2026-08-11).
          //   이름을 모르면 id 그대로(지어내지 않는다).
          const artistState = useArtistStore.getState()
          const characterName =
            costUpdate.type === 'regenerateCharacter'
              ? artistState.characterAssets.find(
                  (c) => c.characterId === costUpdate.characterId,
                )?.name || costUpdate.characterId
              : null
          const locationName =
            costUpdate.type === 'regenerateWorldAsset'
              ? artistState.worldAssets.find((w) => w.locationId === costUpdate.locationId)
                  ?.name || costUpdate.locationId
              : null
          const propName =
            costUpdate.type === 'regenerateProp'
              ? artistState.propAssets.find((p) => p.propId === costUpdate.propId)?.name || costUpdate.propId
              : null
          // createPendingProposal 의 렌더 지점은 아직 t() 를 안 태운다 — producer-store 와 같은
          //   방식으로 여기서 미리 완역해 넘긴다(#i18n-s5-batch4, ko 출력은 기존과 동일).
          const locale = contentLocale()
          const proposal = costUpdate.type === 'regenerateProp'
            // D7(2026-11-22): 소품 그림 다시 그리기 — 인물 · 배경과 같은 승인 카드. 승인하면 그 소품만 다시 그린다.
            ? createPendingProposal({
                traceId,
                stage: 'artist',
                kind: 'artistRegenerateProp',
                target: propName ?? costUpdate.propId,
                action: translate(locale, 'Regenerate the prop image'),
                impact: [
                  translate(locale, 'Costs money to generate the image.'),
                  translate(locale, 'The currently selected image stays until the new one is done.'),
                  translate(locale, 'Regeneration does not start until you approve.'),
                ],
                payload: {
                  propId: costUpdate.propId,
                  ...(costUpdate.instruction ? { instruction: costUpdate.instruction } : {}),
                  ...(costUpdate.model ? { model: costUpdate.model } : {}),
                  ...(costUpdate.safeMode ? { safeMode: true } : {}),
                },
              })
            : costUpdate.type === 'regenerateCharacter'
            ? createPendingProposal({
                traceId,
                stage: 'artist',
                kind: costUpdate.views?.length === 1
                  ? 'artistRegenerateCharacterView'
                  : costUpdate.views && costUpdate.views.length > 1
                    ? 'artistRegenerateCharacterViews'
                    : 'artistRegenerateCharacterAllViews',
                target: characterName ?? costUpdate.characterId,
                action: costUpdate.views?.length
                  ? translate(locale, 'Regenerate character views: {views}', {
                      views: costUpdate.views.join(', '),
                    })
                  : translate(locale, 'Regenerate all character views'),
                impact: [
                  translate(locale, 'Costs money to generate the image.'),
                  translate(
                    locale,
                    'The currently selected image stays until the new one is done.',
                  ),
                  translate(locale, 'Regeneration does not start until you approve.'),
                ],
                payload: {
                  characterId: costUpdate.characterId,
                  appearanceKey: costUpdate.appearanceKey,
                  instruction: costUpdate.instruction,
                  model: costUpdate.model,
                  ...(costUpdate.safeMode ? { safeMode: true } : {}),
                  view: costUpdate.views?.[0],
                  views: costUpdate.views,
                },
              })
            : createPendingProposal({
                traceId,
                stage: 'artist',
                kind: 'artistRegenerateWorldAsset',
                target: locationName ?? costUpdate.locationId,
                action: translate(locale, 'Regenerate the world/background image'),
                impact: [
                  translate(locale, 'Costs money to generate the image.'),
                  translate(
                    locale,
                    'World images are not a default hard blocker for the MVP Director gate.',
                  ),
                  translate(locale, 'Regeneration does not start until you approve.'),
                ],
                payload: { locationId: costUpdate.locationId, appearanceKey: costUpdate.appearanceKey, ...(costUpdate.model ? { model: costUpdate.model } : {}), ...(costUpdate.safeMode ? { safeMode: true } : {}) },
              })

          artistProposals.push(proposal)
        }

        // 원천(외형) 변경 제안(C3 F6) — 자동 실행 금지, pending-proposal 승인 게이트 전용.
        const appearanceProposals = Array.isArray(data.proposals) ? data.proposals : []
        for (const ap of appearanceProposals as { characterId: string; appearance: string }[]) {
          const apName =
            useArtistStore.getState().characterAssets.find((c) => c.characterId === ap.characterId)
              ?.name || ap.characterId
          const apLocale = contentLocale()
          const prepared = await prepareJsonApproval(
            createPendingProposal({
              traceId,
              stage: 'artist',
              kind: 'artistSourceAppearancePatch',
              target: apName,
              action: translate(apLocale, 'Change the base character appearance (source): {appearance}', {
                appearance: `${ap.appearance.slice(0, 60)}${ap.appearance.length > 60 ? '…' : ''}`,
              }),
              impact: [
                translate(apLocale, "The character's canonical appearance (source) changes."),
                translate(
                  apLocale,
                  'After approval the existing images of that character are marked stale. They are not regenerated automatically.',
                ),
                translate(apLocale, 'The appearance does not change until you approve.'),
              ],
              payload: { characterId: ap.characterId, appearance: ap.appearance },
            }),
            'characters', ap.characterId, { appearance: ap.appearance },
          )
          if (prepared) artistProposals.push(prepared)
        }
        // 새 모습 만들기 제안(약속 C3·C4, 2026-09-04) — 승인하면 행 추가 + 이미지 자동 생성(과금). 요청 대상은 하나의 승인 카드에 묶는다.
        const appearanceCreations = Array.isArray(data.appearanceCreations) ? data.appearanceCreations : []
        for (const ac of appearanceCreations as { characterId: string; label: string; appearance: string; narrativeTime?: string }[]) {
          const acName =
            useArtistStore.getState().characterAssets.find((c) => c.characterId === ac.characterId)?.name ||
            ac.characterId
          const acLocale = contentLocale()
          artistProposals.push(
            createPendingProposal({
              traceId,
              stage: 'artist',
              kind: 'artistCreateAppearance',
              target: acName,
              action: translate(acLocale, 'Add the appearance "{label}" and generate its image', { label: ac.label }),
              impact: [
                translate(acLocale, 'A new appearance tab is added to the character. The default appearance stays as it is.'),
                translate(acLocale, 'Its image is generated right away using the default appearance as the face reference (generation cost).'),
              ],
              payload: {
                characterId: ac.characterId,
                label: ac.label,
                appearance: ac.appearance,
                ...(ac.narrativeTime ? { narrativeTime: ac.narrativeTime } : {}),
              },
            }),
          )
        }
        // 배경 모습 만들기 제안(약속 C10) — 캐릭터 모습 만들기와 같은 승인 카드.
        const locationAppearanceCreations = Array.isArray(data.locationAppearanceCreations) ? data.locationAppearanceCreations : []
        for (const lc of locationAppearanceCreations as { locationId: string; label: string; visualDescription: string; narrativeTime?: string }[]) {
          const lcName = useArtistStore.getState().worldAssets.find((w) => w.locationId === lc.locationId)?.name || lc.locationId
          const lcLocale = contentLocale()
          artistProposals.push(
            createPendingProposal({
              traceId,
              stage: 'artist',
              kind: 'artistCreateLocationAppearance',
              target: lcName,
              action: translate(lcLocale, 'Add the appearance "{label}" and generate its image', { label: lc.label }),
              impact: [
                translate(lcLocale, 'A new appearance tab is added to the background. The default background stays as it is.'),
                translate(lcLocale, 'Its image is generated right away using the default background as the reference (generation cost).'),
              ],
              payload: { locationId: lc.locationId, label: lc.label, visualDescription: lc.visualDescription, ...(lc.narrativeTime ? { narrativeTime: lc.narrativeTime } : {}) },
            }),
          )
        }
        // 모습 삭제 제안(기본 동작 매트릭스 A, 2026-09-11) — 되돌릴 수 없어 승인 카드를 거친다. 기본 모습·없는 모습은 카드를 만들지 않는다.
        const appearanceDeletions = Array.isArray(data.appearanceDeletions) ? data.appearanceDeletions : []
        for (const ad of appearanceDeletions as { characterId: string; appearanceKey: string }[]) {
          const character = useArtistStore.getState().characterAssets.find((c) => c.characterId === ad.characterId)
          const appearance = character?.appearances.find((a) => a.appearanceKey === ad.appearanceKey)
          if (!character || !appearance || appearance.isDefault) { patchTrace({ skippedCount: 1 }); continue }
          const adLocale = contentLocale()
          artistProposals.push(
            createPendingProposal({
              traceId,
              stage: 'artist',
              kind: 'artistDeleteAppearance',
              target: character.name,
              action: translate(adLocale, 'Delete the appearance "{label}"', { label: appearance.label }),
              impact: [
                translate(adLocale, 'The appearance tab and its saved description and images are removed. This cannot be undone.'),
                translate(adLocale, 'The default appearance and other appearances stay as they are. Nothing is generated.'),
              ],
              payload: { characterId: ad.characterId, appearanceKey: ad.appearanceKey, label: appearance.label },
            }),
          )
        }
        const locationAppearanceDeletions = Array.isArray(data.locationAppearanceDeletions) ? data.locationAppearanceDeletions : []
        for (const ld of locationAppearanceDeletions as { locationId: string; appearanceKey: string }[]) {
          const world = useArtistStore.getState().worldAssets.find((w) => w.locationId === ld.locationId)
          const appearance = world?.appearances?.find((a) => a.appearanceKey === ld.appearanceKey)
          if (!world || !appearance) { patchTrace({ skippedCount: 1 }); continue }
          const ldLocale = contentLocale()
          artistProposals.push(
            createPendingProposal({
              traceId,
              stage: 'artist',
              kind: 'artistDeleteLocationAppearance',
              target: world.name,
              action: translate(ldLocale, 'Delete the appearance "{label}"', { label: appearance.label }),
              impact: [
                translate(ldLocale, 'The appearance tab and its saved description and images are removed. This cannot be undone.'),
                translate(ldLocale, 'The default background and other appearances stay as they are. Nothing is generated.'),
              ],
              payload: { locationId: ld.locationId, appearanceKey: ld.appearanceKey, label: appearance.label },
            }),
          )
        }
        // 배경 설명(원천) 변경 제안(약속 B6, 2026-09-04) — 외형 제안과 같은 승인 게이트. 같은 턴의 대상을 모두 보존한다.
        const locationProposals = Array.isArray(data.locationProposals) ? data.locationProposals : []
        for (const lp of locationProposals as { locationId: string; visualDescription: string }[]) {
          const lpName =
            useArtistStore.getState().worldAssets.find((w) => w.locationId === lp.locationId)?.name ||
            lp.locationId
          const lpLocale = contentLocale()
          const prepared = await prepareJsonApproval(
            createPendingProposal({
              traceId,
              stage: 'artist',
              kind: 'artistSourceLocationPatch',
              target: lpName,
              action: translate(lpLocale, 'Change the background description (source): {description}', {
                description: `${lp.visualDescription.slice(0, 60)}${lp.visualDescription.length > 60 ? '…' : ''}`,
              }),
              impact: [
                translate(lpLocale, "The background's description (source) changes, and Writer scenes read the new one."),
                translate(
                  lpLocale,
                  'After approval the existing image of that background is marked "description changed". It is not regenerated automatically.',
                ),
                translate(lpLocale, 'The description does not change until you approve.'),
              ],
              payload: { locationId: lp.locationId, visualDescription: lp.visualDescription },
            }),
            'backgrounds', lp.locationId, { visualDescription: lp.visualDescription },
          )
          if (prepared) artistProposals.push(prepared)
        }
        if (artistProposals.length > 0) {
          const proposal = combinePendingProposals(artistProposals)
          proposal.projectId = projectId ?? undefined
          if (!get().offerPendingProposal(proposal)) {
            set(state => ({ deferredProposals: [...state.deferredProposals, proposal] }))
            persistConversationState(get())
            get().notifyIssue('artist', translate(contentLocale(), '{target}: saved for later while another approval is open.', { target: proposal.target }))
          }
        }
        patchTrace({
          appliedCount: 0,
          skippedCount: ignoredNewCards,
          pendingProposal: get().pendingProposal?.traceId === traceId,
          generationStatus:
            get().pendingProposal?.traceId === traceId ? 'awaiting_approval' : null,
        })
      }
      if (stage === 'director') {
        // 오너 2026-11-14 9번 "루미에게 부탁하면 바로 실행해줘" — 확인 카드 없이 바로 한다. 그림은 Take 를 쓰지 않아 곧장 만들고,
        //   영상은 사용자가 말한 샷만(막이) · Take 가 모자라면 하나도 시작하지 않는다. 글(샷 이름 · 프롬프트, 씬 설명 등)은
        //   "끝난 결과가 글이면 전후 비교 후 변화 채택" — 전 · 후를 보이고 [적용]을 눌러야 바뀐다. 설정 · 연결 · 새 노드는 지금처럼 바로.
        //   약속: tests/director/lumi-chat-runs.test.ts
        if (Array.isArray(data.updates)) {
          const lumiSays = (content: string) => {
            if (!isCurrentSession()) return
            set((state) => ({ messages: [...state.messages, { id: makeId(), stage, role: 'model' as const, content }] }))
            if (projectId) saveChatMessage(projectId, stage, 'model', content)
          }
          // 샷 만들기(오너 2026-12-01 "기존 shot 앞에 만들어 달라고 하면 … 잘못된 위치") — Storyboard 씬에 넣는 샷은 먼저 말한 자리에 Storyboard 샷으로 저장한다.
          //   뒤 번호가 밀리고 다시 열어도 남는다. 아래 막이 · 보드 이름 · 적용은 넣은 뒤의 보드를 본다(lib/director/chat-add-shot).
          const placed = projectId
            ? await placeDirectorChatShots(data.updates as DirectorCanvasUpdate[], {
              projectId,
              locale: contentLocale(),
              // 넣은 뒤 늦게 알게 되는 것(새 샷 러프를 서버가 건너뜀) — 그 프로젝트가 열려 있을 때만 Director 채팅에 남긴다(chat-add-shot 이 본다).
              notify: (line) => get().notifyIssue('director', line),
            })
            : { updates: data.updates as DirectorCanvasUpdate[], lines: [] }
          if (!isCurrentSession()) return
          for (const line of placed.lines) lumiSays(line)
          const updates = placed.updates
          const before = useDirectorCanvasStore.getState()
          const names = directorBoardNames(contentLocale())
          const blank = (node: DirectorNode) => isShotData(node.data) && node.data.storyboardImage?.status !== 'completed' && node.data.storyboardImage?.status !== 'generating'
          // 그림을 "남은 것 전부"로 부탁하면 만들기 전에 몇 장인지 센다(만들기 시작하면 상태가 바뀐다).
          const missingImages = before.nodes.filter(blank).length
          // 예전 모양(Take 노드 하나의 영상)이 와도 그 샷의 영상 부탁으로 읽어 같은 막이를 거친다.
          const videoRequests: Array<string[] | null> = updates.flatMap((update) => {
            if (update.type === 'generateVideos') return [Array.isArray(update.shotIds) ? update.shotIds : null]
            if (update.type === 'generateVideo') {
              const take = before.nodes.find((node) => node.id === update.id)
              return take && isVideoData(take.data) && take.data.parentShotNodeId ? [[take.data.parentShotNodeId]] : [[update.id]]
            }
            return []
          })
          const split = splitDirectorTextEdits(
            updates.filter((update) => update.type !== 'generateVideos' && update.type !== 'generateVideo'),
            before.nodes,
          )
          const edits = split.edits
          // 글 고침이 걸린 샷의 그림 · 영상은 바로 만들지 않고 글 카드 [적용]에 묶는다 — 옛 글로 만들어 Take 를 쓰지 않게(검토 b 보통 1).
          //   글이 걸리지 않은 샷은 지금처럼 바로. "빈 샷 전부" 그림은 글이 걸린 빈 샷이 하나라도 있으면 통째로 묶는다.
          const bound = textBoundShotIds(edits, before.nodes)
          const held: HeldDirectorWork = { images: [], allBlankImages: false, videos: [] }
          // 앞 턴의 글 카드가 아직 기다리면 그 카드가 건 샷의 그림도 그 카드에 묶는다(재검토 b 보통 B — 영상은 startVideosFor 가 묶는다).
          const waitingCard = waitingTextCard(projectId)
          const toWaitingCard: HeldDirectorWork = { images: [], allBlankImages: false, videos: [] }
          // 그림 고치기의 바꿀 점(오너 O8 (a))은 묶여도 [적용] 뒤 그대로 싣는다.
          const holdImage = (work: HeldDirectorWork, id: string, change: string | undefined) => {
            work.images.push(id)
            if (change) work.imageChanges = { ...work.imageChanges, [id]: change }
          }
          // 그리는 중 · 실사 일괄 중인 샷의 그림 부탁은 보내지 않고 그렇다고 말한다(검토 rev-director 3번) — 스토어가 조용히 버려 "만들기 시작"이 거짓이 됐다.
          const busyImages: string[] = []
          const immediate = split.immediate.filter((update) => {
            if (update.type !== 'generateImage') return true
            if (update.id) {
              if (bound.has(update.id)) holdImage(held, update.id, update.change)
              else if (waitingCard?.bound.has(update.id)) holdImage(toWaitingCard, update.id, update.change)
              else if (before.realBatchBusy || shotImageDrawing(before.nodes, update.id)) busyImages.push(update.id)
              else return true
              return false
            }
            if (before.nodes.some((node) => bound.has(node.id) && blank(node))) held.allBlankImages = true
            else if (waitingCard && before.nodes.some((node) => waitingCard.bound.has(node.id) && blank(node))) toWaitingCard.allBlankImages = true
            else return true
            return false
          })
          const result = useDirectorCanvasStore.getState().applyUpdates(immediate, { traceId, onJob: observeGeneration })
          const resolvedIds = result.resolvedIds ?? {}
          const resolve = (id: string) => (Object.hasOwn(resolvedIds, id) ? resolvedIds[id] : id)
          const locale = contentLocale()
          const imageUpdates = immediate.filter((update): update is Extract<DirectorCanvasUpdate, { type: 'generateImage' }> => update.type === 'generateImage')
          if (imageUpdates.length > 0) {
            const after = useDirectorCanvasStore.getState().nodes
            const named = imageUpdates.flatMap((update) => (update.id ? [resolve(update.id)] : []))
            const labels = named.map((id) => shotLabelOf(after.find((node) => node.id === id), names))
            lumiSays(
              imageUpdates.some((update) => !update.id)
                ? missingImages === 0
                  ? translate(locale, 'There are no such shots right now.')
                  : translate(locale, 'Started making live-action images for {count} shots · No Takes used. Progress shows on the line above the cards.', { count: missingImages })
                : translate(locale, 'Started making live-action images for {shots} · No Takes used. Progress shows on the line above the cards.', { shots: shotListLabel(locale, labels) }),
            )
          }
          if (busyImages.length > 0) {
            lumiSays(before.realBatchBusy
              ? translate(locale, 'Batch live-action generation is running. Try again after it finishes.')
              : shotsLine(locale, busyImages.length, 'The image for {shots} is being made right now. Ask again when it is done.', 'The images for {shots} are being made right now. Ask again when they are done.', {
                shots: shotListLabel(locale, busyImages.map((id) => shotLabelOf(before.nodes.find((node) => node.id === id), names))),
              }))
          }
          if (waitingCard && (toWaitingCard.images.length > 0 || toWaitingCard.allBlankImages)) await holdOnTextCard(waitingCard, toWaitingCard, lumiSays)
          // 영상 막이 — 아주 분명한 꼴만 바로 하고, 그 밖은 화면이 센 목록으로 되묻고, 만들지 말라면 만들지 않는다(재검토 b 보통 A).
          let videoIds: string[] = []
          let confirmIds: string[] = []
          // "다시 만들어줘"(다시 · again · remake …) — 영상은 [다시 만들기]처럼 그 샷의 가장 최근 Take 설정을 이어받는다(리드 낮음 6).
          const remake = asksRemake(trimmed)
          // 영상 다시 만들기의 바꿀 점(오너 O8 (e)(f)) — 다시 만들기일 때만 새 Take 에 싣는다(처음 만드는 영상에는 "앞 Take 에서 바꿀 점"이 없다).
          const firstVideoUpdate = updates.find((update) => update.type === 'generateVideos')
          const videoChange = remake && firstVideoUpdate?.type === 'generateVideos' ? firstVideoUpdate.change : undefined
          // 샷 상세 영상 고치기가 맡긴 설정(고른 모델 · 해상도 · 보던 Take) — 이 답에서 한 번 쓰고 비운다(검토 rev-director 2번). 다시 만들기일 때만 쓴다.
          const intentNow = get().directorVideoFixIntent
          if (intentNow) set({ directorVideoFixIntent: null })
          const videoIntent = remake && intentNow && intentNow.projectId === projectId ? intentNow : null
          // 이 부탁에서 사람이 번호로 댄 샷(뺀 번호는 빼고) — 영상 있는 샷의 새 Take 는 이 샷만(리드 11/14).
          let namedVideoIds: string[] = []
          if (videoRequests.length > 0) {
            const requested = videoRequests[0]
            const requestedIds = requested ? requested.map(resolve) : null
            const grounding = await groundChatVideos({ userText: trimmed, requested: requestedIds })
            // 번호를 묻기 전에 — 모델 부탁에 제출할 수 없는 샷(같은 답에서 더한 새 샷 등)이 끼면 범위 말이 있어도 묻지 않고 그 까닭을 말한다(검토 b efac9881).
            const addedShotIds = useDirectorCanvasStore.getState().nodes.filter((node) => isShotData(node.data) && !before.nodes.some((old) => old.id === node.id)).map((node) => node.id)
            const hold = grounding.kind === 'ask' ? await askHoldReason(requestedIds, addedShotIds) : null
            // 번호를 댄 샷 중 만드는 중이라 빠진 샷은 꼴(바로 · 되묻기 · 번호 묻기)과 상관없이 먼저 그렇다고 말한다(검토 b 낮음 · M8 — 말 없이 빠졌다).
            //   댄 샷이 모두 만드는 중이라 겨눌 샷이 없으면(바로 꼴의 빈 목록 · 번호 묻기) "지금 그런 샷이 없어요" · 번호 질문 대신 그 말만 한다(리드 결정).
            //   "샷 2 빼고"의 2 는 댄 샷이 아니다(검토 b 낮음 1). 다시 만들기가 아닌데 번호로 댄 샷에 영상이 있으면 "이미 영상이 있어요"(Take 0, 리드 11/14).
            const named = grounding.kind === 'none' ? new Set<number>() : namedShotNumbers(trimmed)
            const namedIds = named.size > 0
              ? directorShotRefs(useDirectorCanvasStore.getState().nodes, names).filter((ref) => ref.shotNo !== null && named.has(ref.shotNo)).map((ref) => ref.nodeId)
              : []
            namedVideoIds = namedIds
            const labelsOf = (ids: readonly string[]) => shotListLabel(locale, ids.map((id) => shotLabelOf(useDirectorCanvasStore.getState().nodes.find((node) => node.id === id), names)))
            const makingNamed = directorShotsBeingMade(namedIds)
            const alreadyNamed = remake ? [] : directorShotsWithVideo(namedIds)
            if (makingNamed.length > 0) lumiSays(shotsLine(locale, makingNamed.length, 'The video for {shots} is being made right now.', 'The videos for {shots} are being made right now.', { shots: labelsOf(makingNamed) }))
            if (alreadyNamed.length > 0) lumiSays(alreadyHasVideoLine(locale, alreadyNamed, labelsOf(alreadyNamed)))
            const unavailable = makingNamed.length + alreadyNamed.length
            const onlyMaking = unavailable > 0 && unavailable === namedIds.length &&
              ((grounding.kind === 'run' && grounding.shotIds.length === 0) || grounding.kind === 'ask')
            const said = hold ?? (onlyMaking ? null : groundingReply(grounding, (key) => translate(locale, key)))
            if (said) lumiSays(said)
            if (grounding.kind === 'run') videoIds = grounding.shotIds
            if (grounding.kind === 'confirm') confirmIds = grounding.shotIds
            // 번호를 물었다 — 다음 말의 "3번" · 맨 숫자를 샷 번호로 읽는다.
            if (grounding.kind === 'ask' && !hold && !onlyMaking && projectId && isCurrentSession()) set({ directorVideoAsk: { projectId, numbers: true, ...(remake ? { remake } : {}), ...(videoChange ? { change: videoChange } : {}), ...(videoIntent ? { intent: videoIntent } : {}) } })
          }
          // 되묻기 목록 중 이 답의 글 카드가 건 샷은 그 카드 [적용]이 곧 허락이다 — 카드에 묶고, 나머지만 "응"으로 묻는다.
          //   묶는 영상은 지금 이미지가 있는 샷만 — 없거나 그리는 중이면 그 자리에서 말하고 묶지 않는다([적용]은 카드 줄이 말한 그 목록만, 리드 11/14).
          const boundVideos = withImagesOnly([...videoIds, ...confirmIds].filter((id) => bound.has(id)), locale, lumiSays)
          if (remake) {
            held.remakes = boundVideos
            const boundFixes = fixesFor(boundVideos, videoChange, videoIntent)
            if (boundFixes) held.videoFixes = boundFixes
          } else held.videos = boundVideos
          held.named = boundVideos.filter((id) => namedVideoIds.includes(id))
          confirmIds = confirmIds.filter((id) => !bound.has(id))
          let textCardOffered = false
          if (edits.length > 0) {
            const heldLines = await heldWorkLines(held, locale, names)
            textCardOffered = get().offerPendingProposal(
              createPendingProposal({
                traceId,
                stage: 'director',
                kind: 'directorTextEdit',
                target: translate(locale, 'Text changes'),
                action: translate(locale, 'Apply the text Lumi suggested'),
                impact: [...directorTextEditLines(locale, edits, before.nodes, names), ...heldLines],
                payload: { projectId, edits, then: held },
              }),
            )
            if (!textCardOffered) {
              set({ error: translate(locale, heldLines.length > 0
                ? 'A proposal is already pending, so the new text change and the images or videos waiting for it were held back.'
                : 'A proposal is already pending, so the new text change was held back.') })
              // 글이 걸린 샷의 그림 · 영상은 되묻기에도 넣지 않았다 — 무엇을 뺐는지 말한다(재재검토 b 낮음 2).
              const shots = (ids: readonly string[]) => shotListLabel(locale, ids.map((id) => shotLabelOf(before.nodes.find((node) => node.id === id), names)))
              const leftVideos = [...held.videos, ...(held.remakes ?? [])]
              if (leftVideos.length > 0) lumiSays(shotsLine(locale, leftVideos.length, "I left out the video for {shots} because its text change isn't applied yet.", "I left out the videos for {shots} because their text changes aren't applied yet.", { shots: shots(leftVideos) }))
              if (held.images.length > 0) lumiSays(shotsLine(locale, held.images.length, "I left out the image for {shots} because its text change isn't applied yet.", "I left out the images for {shots} because their text changes aren't applied yet.", { shots: shots(held.images) }))
              if (held.allBlankImages) lumiSays(translate(locale, "I left out the live-action images because a text change isn't applied yet."))
            }
          }
          const nowVideos = videoIds.filter((id) => !bound.has(id))
          if (nowVideos.length > 0) {
            await startVideosFor({ shotIds: nowVideos, say: lumiSays, onJob: observeGeneration, isCurrent: isCurrentSession, remake, named: namedVideoIds, fixes: fixesFor(nowVideos, videoChange, videoIntent) })
          }
          // 앞 턴의 글 카드가 아직 기다리면 그 카드가 건 샷도 그 카드에 묶는다.
          if (waitingCard && confirmIds.some((id) => waitingCard.bound.has(id))) {
            const waitingIds = confirmIds.filter((id) => waitingCard.bound.has(id))
            const waitingNamed = waitingIds.filter((id) => namedVideoIds.includes(id))
            await holdOnTextCard(waitingCard, remake
              ? { images: [], allBlankImages: false, videos: [], remakes: waitingIds, named: waitingNamed, ...(fixesFor(waitingIds, videoChange, videoIntent) ? { videoFixes: fixesFor(waitingIds, videoChange, videoIntent) } : {}) }
              : { images: [], allBlankImages: false, videos: waitingIds, named: waitingNamed }, lumiSays)
            confirmIds = confirmIds.filter((id) => !waitingCard.bound.has(id))
          }
          // 되묻기 — "응"이면 이 목록 그대로 만든다(sendMessage 맨 앞의 directorVideoAsk 받기).
          if (confirmIds.length > 0 && projectId && isCurrentSession()) {
            // 제출할 수 없는 샷이 끼어 있으면 묻지 않고 그 까닭을 말한다(시작할 때 막힐 목록을 "응"으로 받지 않는다).
            const hold = await videoHoldReason(confirmIds)
            if (hold) lumiSays(hold)
            else {
              // 목록 · Take 수는 이미지가 있는 샷만 — 없는 샷은 그 줄을 먼저 말하고 뺀다. 남은 샷이 없으면 묻지 않는다(리드 11/14 B1 ③).
              const askIds = withImagesOnly(confirmIds, locale, lumiSays)
              const confirmNamed = askIds.filter((id) => namedVideoIds.includes(id))
              if (askIds.length > 0) {
                const askFixes = fixesFor(askIds, videoChange, videoIntent)
                set({ directorVideoAsk: { projectId, shotIds: askIds, ...(remake ? { remake } : {}), ...(remake && confirmNamed.length > 0 ? { named: confirmNamed } : {}), ...(askFixes ? { fixes: askFixes } : {}) } })
                lumiSays(await confirmVideosLine(askIds, locale, remake, askFixes))
              }
            }
          }
          patchTrace({
            appliedCount: result.applied,
            skippedCount: result.skipped.length,
            pendingProposal: textCardOffered,
            ...(textCardOffered ? { generationStatus: 'awaiting_approval' } : {}),
          })
          if (result.skipped.length > 0) {
            console.warn(
              '[global-chat-store] director updates skipped:',
              result.skipped,
            )
            // #p4-understand B: director 쪽도 침묵 스킵 제거.
            toast.warning(
              translate(contentLocale(), "Couldn't apply {count} changes", {
                count: result.skipped.length,
              }),
            )
          }
        }
      }
      if (stage === 'writer' && dialogueTarget && projectId) {
        if (dialogueSnapshot.length === 0) throw new Error(translate(contentLocale(), 'No shots yet'))
        const statusResponse = await fetch(`/api/writer/status/${projectId}`, { signal: controller.signal })
        if (!statusResponse.ok) throw new Error(translate(contentLocale(), 'Could not confirm whether draft generation has finished.'))
        const status = await statusResponse.json()
        if (status.started && !status.pipeline_completed && !status.pipeline_failed) throw new Error(translate(contentLocale(), 'Draft generation is in progress. You can edit once scene confirmation and generation finish'))
        const active = () => isCurrentSession() && !controller.signal.aborted
        const progressId = `dialogue-progress:${traceId}`
        const progressLocale = contentLocale()
        let progressContent = ''
        const showProgress = (content: string) => {
          if (!isCurrentSession()) return
          set(state => ({ messages: state.messages.some(message => message.id === progressId)
            ? state.messages.map(message => message.id === progressId ? { ...message, content } : message)
            : [...state.messages, { id: progressId, stage: 'writer', role: 'model', content }],
          }))
        }
        const completed = await completeKoreanDialogue({
          shots: dialogueSnapshot,
          initialUpdates: Array.isArray(data.updates) ? data.updates : [],
          isActive: active,
          save: (shot, lines) => useWriterStore.getState().saveDialogueTranslation(projectId, shot, lines),
          onProgress: (done, total) => {
            progressContent = translate(progressLocale, 'Dialogue saved: {done}/{total} shots.', { done, total })
            showProgress(active() && done < total
              ? translate(progressLocale, 'Dialogue saved: {done}/{total} shots. Continuing with the remaining scenes.', { done, total })
              : progressContent)
          },
          requestScene: async (shots) => {
            const writer = useWriterStore.getState()
            const manifest = writer.sceneManifest ? { ...writer.sceneManifest, scenes: writer.sceneManifest.scenes.filter(scene => scene.sceneId === shots[0].sceneId) } : null
            // 번호는 보드 전체에서 센다(리뷰 L5) — 씬 하나만 담은 목록으로 세면 "Scene 1 · Shot 1"이 되어 <shot-numbers> 와 어긋난다.
            const context = serializeWriterScriptContext(manifest, shots, contentLocale(), buildScriptLines(manifest, shots), { manifest: writer.sceneManifest, shots: writer.shots })
            const response = await fetch('/api/writer/chat', {
              signal: controller.signal, method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                projectId, uiLocale: useLocaleStore.getState().locale, traceId: createChatTraceId(), history: historyPayload,
                writerContext: context,
                message: `${trimmed}\n\nContinue the authorized Korean dialogue translation now for these unfinished shots only: ${shots.map(shot => shot.shotId).join(', ')}. Return executable updateShot operations with complete dialogueLines arrays, preserving every speaker, line count, emotion and delivery. Do not promise future work or hand off yet. Earlier scenes are already saved; do not edit them again.`,
              }),
            })
            if (!response.ok) {
              const body = await response.json().catch(() => ({}))
              throw new Error(body.error ?? `HTTP ${response.status}`)
            }
            const next = await response.json()
            return Array.isArray(next.updates) ? next.updates : []
          },
        }).finally(() => {
          // 한 요청의 진행은 같은 행에서 갱신하고, 완료·실패·중단 시 마지막 저장 수만 기록한다.
          if (!progressContent) return
          showProgress(progressContent)
          saveChatMessage(projectId, 'writer', 'model', progressContent)
        })
        if (!active()) return
        patchTrace({ appliedCount: completed.completed, skippedCount: completed.remaining.length })
        if (completed.remaining.length > 0) {
          const sceneNames = [...new Set(dialogueSnapshot.filter(shot => completed.remaining.includes(shot.shotId)).map(shot => {
            const scene = useWriterStore.getState().sceneManifest?.scenes.find(scene => scene.sceneId === shot.sceneId)
            return scene ? translate(contentLocale(), 'Scene {number}', { number: (useWriterStore.getState().sceneManifest?.scenes.findIndex(item => item.sceneId === scene.sceneId) ?? 0) + 1 }) : shot.sceneId
          }))]
          get().notifyIssue('writer', translate(contentLocale(), 'Could not finish all dialogue. Remaining: {scenes}. {reason} No handoff was made.', {
            scenes: sceneNames.join(', '), reason: completed.errors.join('; ') || translate(contentLocale(), 'No complete dialogue changes were returned for the remaining scenes.'),
          }))
          set({ loading: false })
          return
        }
        if (dialogueTarget === 'director') {
          get().notifyIssue('writer', translate(contentLocale(), 'All dialogue changes are saved.'))
          await get().requestDirectorHandoff('move')
          return
        }
        get().notifyIssue('writer', translate(contentLocale(), 'All dialogue changes are saved. Handing over to {stage}.', { stage: STAGE_LABEL[dialogueTarget] }))
        const path = await handoffToStage(dialogueTarget)
        if (!isCurrentSession()) return
        get().notifyIssue('writer', handoffMarker('writer', dialogueTarget))
        set({ loading: false, ...(path ? { pendingNavigatePath: path } : {}) })
        return
      }
      if (isBoardStage(stage) && Array.isArray(data.updates)) {
        // #p4-understand B2: clarify(되묻기)는 CRUD 가 아님 — 후보 버튼 제안으로 분리.
        const rawUpdates = data.updates as WriterChatUpdate[]
        const clarify = rawUpdates.find(
          (u): u is Extract<WriterChatUpdate, { type: 'clarify' }> => u.type === 'clarify',
        )
        if (clarify) {
          get().offerSuggestion({
            id: `clarify:${makeId()}`,
            stage,
            dismissible: true,
            content: clarify.question,
            action: {
              kind: 'choices',
              options: clarify.candidates.map((c) => ({ label: c, utterance: c })),
            },
          })
        }
        // Storyboard 실사 그림 요청(오너 2026-11-26 m1126 O7 "채팅으로") — 씬 · 샷 고치기와 따로 화면이 맡긴다: 샷 하나 = 그 샷 다시 그리기(Director 상세와 같은 요청),
        //   샷 없음 = [시작]과 같은 일괄. 못 맡기면 까닭을 Storyboard 채팅 한 줄로(lib/storyboard/chat-images — 누를 때 불러온다). 서버는 Storyboard 요청에만 이 요청을 받는다.
        const imageUpdates = stage === 'writer' ? (rawUpdates as unknown[]).filter(isStoryboardImageUpdate) : []
        if (imageUpdates.length > 0 && projectId) {
          const imageLocale = contentLocale()
          void import('@/lib/storyboard/chat-images').then(({ runStoryboardImageUpdates }) =>
            runStoryboardImageUpdates(projectId, imageUpdates, { locale: imageLocale, traceId, notify: (line) => get().notifyIssue('writer', line) }),
          )
        }
        // 검증된 씬/샷 CRUD 액션 — writer-store 가 기존 CRUD 로 DB 반영.
        const applyList = rawUpdates.filter((u) => u.type !== 'clarify' && !isStoryboardImageUpdate(u))
        // 저장을 해 본 차례 — 그 저장 결과가 이미 실행 결과에 있으니 건너뜀으로 한 줄 더 적지 않는다(보드 이름 "Shot 4" ≠ 푼 id, 리뷰 4차 후속).
        const savedPositions = new Set<number>()
        // 더하기 전 샷 — 더한 샷의 번호를 보드에서 센다(Storyboard 채팅만, 콘티 채팅 답은 지금 그대로).
        const shotsBeforeApply = stage === 'writer' ? new Set(useWriterStore.getState().shots.map((shot) => shot.shotId)) : null
        const result = await useWriterStore
          .getState()
          .applyChatUpdates(applyList, executeApp ? { executeEdit: (resource, id, patch, index) => {
            if (index !== undefined) savedPositions.add(index)
            return executeJsonEdit(resource, id, patch)
          } } : undefined)
        // 못 한 고침은 실행 결과에 남긴다 — 결과에 못 한 것이 있으면 "했어요" 답 대신 결과를 보인다(guardChatToolReply).
        //   씬 · 샷 칸 고치기만 남겨, 못 한 지우기 · 더하기는 채팅에 "지웠어요"로 남았다(2026-11-02 리뷰 4차 후속) — 다 같은 길로 남긴다.
        //   짝은 받은 목록의 차례(index)로 짓는다 — id 로 짝지으면 임시 id 없는 더하기 하나가 못 되어도 모든 더하기에 실패가 붙었다(L1).
        //   더하기 줄은 답 안의 차례로 이름 붙인다("새 샷 2") — 같은 이름이면 결과에서 한 줄로 합쳐져 까닭이 사라졌다.
        const addOrdinal = (index: number, type: 'addShot' | 'addScene') => {
          const same = applyList.filter((u) => u.type === type)
          const name = translate(contentLocale(), type === 'addShot' ? 'New shot' : 'New scene')
          return same.length > 1 ? `${name} ${same.indexOf(applyList[index]) + 1}` : name
        }
        for (const skipped of result.skipped) {
          const entries = skipped.index !== undefined
            ? [{ update: applyList[skipped.index], index: skipped.index }]
            : applyList.map((update, index) => ({ update, index })).filter(({ update }) => skipped.type === 'all' || update.type === skipped.type)
          for (const { update, index } of entries) {
            if (!update) continue
            if (update.type === 'updateScene' || update.type === 'updateShot') {
              const resource = update.type === 'updateScene' ? 'scenes' : 'shots'
              if (savedPositions.has(index)) continue
              if (!toolOutcomes.some(o => o.result.source === 'json' && (o.call.input as Record<string, unknown>).id === update.id)) recordJsonResult(resource, update.id, update.patch, { status: 'blocked', message: skipped.reason })
              continue
            }
            const resource = update.type === 'addScene' || update.type === 'deleteScene' ? 'scenes' : 'shots'
            const target = update.type === 'addShot' || update.type === 'addScene' ? addOrdinal(index, update.type) : update.id
            recordJsonResult(resource, target, {}, { status: skipped.type === 'all' ? 'blocked' : 'invalid_input', message: skipped.reason })
          }
        }
        if (shotsBeforeApply && result.appliedChanges.some((change) => change.type === 'addShot')) addedShotLines = addedShotNumberLines(shotsBeforeApply, contentLocale())
        // 실제로 지우고 더한 것은 한 줄로 센다 — 답이 결과로 바뀌면 못 한 것만 적혀 된 것을 말하지 않았다(L2).
        const appliedCount = (type: string) => result.appliedChanges.filter((change) => change.type === type).length
        const countText = (count: number, one: string, many: string) => (count === 1 ? translate(contentLocale(), one) : translate(contentLocale(), many, { count }))
        const appliedItems = [
          ['deleteShot', 'Deleted 1 shot', 'Deleted {count} shots'],
          ['addShot', 'Added 1 shot', 'Added {count} shots'],
          ['deleteScene', 'Deleted 1 scene', 'Deleted {count} scenes'],
          ['addScene', 'Added 1 scene', 'Added {count} scenes'],
        ].flatMap(([type, one, many]) => (appliedCount(type) > 0 ? [countText(appliedCount(type), one, many)] : []))
        appliedStructureLine = appliedItems.length ? translate(contentLocale(), 'Applied: {items}', { items: appliedItems.join(' · ') }) : ''
        patchTrace({
          appliedCount: result.applied,
          skippedCount: result.skipped.length,
          pendingProposal: result.pendingDialogueShrinks.length > 0,
        })
        // #p4-understand B: 침묵 no-op 제거 — 적용/건너뜀을 즉시 표면화.
        const locale = contentLocale()
        if (result.skipped.length > 0) {
          // 까닭은 모두 보인다 — 첫 까닭만 보이면 "어느 샷인지 알려 주세요" 물음이 다른 까닭 뒤에 묻혔다(리뷰 4차 후속).
          toast.warning(
            translate(locale, "Couldn't apply {count} changes: {reason}", {
              count: result.skipped.length,
              reason: [...new Set(result.skipped.map((item) => item.reason))].join(' · '),
            }),
          )
        } else if (result.applied > 0) {
          toast.success(translate(locale, '{count} changes applied', { count: result.applied }))
        }
        for (const shrink of result.pendingDialogueShrinks) {
          const proposal = createPendingProposal({
            traceId,
            // 보드 채팅(콘티 · Storyboard)에서만 오는 갈래다 — 그 단계 채팅에 승인 카드를 띄운다(O1 2026-11-26).
            stage: stage === 'conti' ? 'conti' : 'writer',
            kind: 'writerShrinkDialogue',
            target: shrink.shotId,
            action: translate(locale, 'Cut dialogue from {from} lines down to {to}', {
              from: shrink.currentDialogueLines.length,
              to: shrink.dialogueLines.length,
            }),
            impact: [
              deletedDialoguePreview(shrink.currentDialogueLines, shrink.dialogueLines),
              translate(locale, 'Nothing is applied until you approve.'),
            ],
            payload: {
              shotId: shrink.shotId,
              dialogueLines: shrink.dialogueLines,
            },
          })
          const accepted = get().offerPendingProposal(proposal)
          if (!accepted) {
            set({
              error: translate(
                locale,
                'A proposal is already pending, so the new Writer dialogue reduction proposal was held back.',
              ),
            })
            break
          }
        }
        patchTrace({
          pendingProposal:
            (result.pendingDialogueShrinks.length > 0 || toolOutcomes.some(o => o.result.status === 'approval_required')) && !!get().pendingProposal,
        })
      }
      if (requestedHandoff && ['writer', 'artist'].includes(requestedHandoff.to) && requestsSupportedChatEdit(stage, trimmed) && executeWorkflow && !toolOutcomes.some(o => o.call.name === 'project_workflow' && o.result.status === 'navigation_requested')) {
        const call: ToolCall = { type: 'tool_use', id: `continuation:${traceId}`, name: 'project_workflow', input: { action: 'handoff', targetStage: requestedHandoff.to } }
        const result = await executeWorkflow(call)
        toolOutcomes.push({ call, result }); completedTools.push({ call, result })
        const edits = latestEdits(toolOutcomes)
        if (result.status === 'blocked' && edits.some(o => o.result.status === 'approval_required') && edits.every(o => ['ok', 'approval_required'].includes(o.result.status))) {
          const attach = (proposal: PendingProposal) => proposal.traceId === traceId ? { ...proposal, payload: { ...proposal.payload, workflowContinuation: { projectId, targetStage: requestedHandoff.to, message: trimmed, traceId } } } : proposal
          set(state => ({ pendingProposal: state.pendingProposal ? attach(state.pendingProposal) : null, deferredProposals: state.deferredProposals.map(attach) }))
          persistConversationState(get())
        }
      }
      if (waitForLegacy) {
        if (!isCurrentSession()) return
        const guarded = guardChatToolReply(replyBeforeReceipt, toolOutcomes, contentLocale() === 'ko')
        // 답이 실행 결과로 바뀌었으면(못 한 것이 있음) 실제로 지우고 더한 것도 한 줄로 덧붙인다(리뷰 4차 후속 L2).
        const replaced = !!appliedStructureLine && guarded === chatToolReceipt(toolOutcomes, contentLocale() === 'ko')
        // 서버 안내 줄은 실행 결과 아래에 남긴다(검토 rev-w-chat 낮음 7).
        const finalReply = lockedReply ?? [withDialogueNote(withServerNotices(replaced ? `${guarded}\n${appliedStructureLine}` : guarded)), ...addedShotLines].join('\n\n')
        set(state => ({ loading: false, messages: state.messages.map(message => message.id === replyId ? { ...message, content: finalReply } : message) }))
        if (projectId) saveChatMessage(projectId, stage, 'model', finalReply)
        pendingReplyId = null
      }
      // 채팅 고치기는 글만 저장한다(그림 생성 없음). 러프가 있는 샷의 그림에 보이는 칸(스토리 · 샷 타입 · 등장인물, 씬의 장소 · 시간대 · 분위기)이
      //   이 턴에 실제로 바뀌었으면 그림은 예전 그대로라고 알리고 [러프 다시 그리기]를 준다 — 누르면 보드가 그 샷들만 다시 그린다(2026-10-31 QA:
      //   "더 어둡게 바꿔 저장했어요"라는 답 뒤에도 보드 그림이 그대로라 고치기가 죽은 것처럼 보였다. 오너 2026-11-02 "단추로 묻기").
      //   그 프로젝트의 Storyboard 보드가 열려 있을 때만 묻는다 — 다른 화면에서 눌린 요청이 다음 보드로 새지 않게(리뷰 B1).
      if (isBoardStage(stage) && projectId && roughBefore && isCurrentSession() && useBoardUiStore.getState().boardProjectId === projectId) {
        const writerAfter = useWriterStore.getState()
        const roughAfter = roughVisibleState(writerAfter.sceneManifest, writerAfter.shots)
        const fresh = roughRedrawCandidates(completedTools, roughBefore, roughAfter)
        // 앞 카드에서 넘어온 샷 — 이번 턴에 새로 물을 것이 있을 때만 함께 싣는다(딴 얘기면 제안을 내린다 — #suggestion-linger).
        const redraw = fresh.length > 0
          ? [...new Set([...carriedRedraw.filter((shotId) => roughAfter.shots.get(shotId)?.drawn), ...fresh])]
          : []
        if (redraw.length > 0) {
          const locale = contentLocale()
          // 씬 문구는 장소 · 시간대 · 분위기가 실제로 바뀐 씬이 있을 때만(리뷰 L6) — 요약만 저장된 씬은 셈하지 않는다.
          const fromScene = roughRedrawChangedScenes(completedTools, roughBefore, roughAfter).length > 0
          get().offerSuggestion({
            id: `rough-redraw:${traceId}`,
            stage,
            content: fromScene
              ? translate(locale, 'The scene changed, so its rough sketches still show the old version. Redraw them with the changes? Shots to redraw: {count}. Each shot is one new picture.', { count: redraw.length })
              : translate(locale, 'The rough sketches of the shots you changed still show the old version. Redraw them with the changes? Shots to redraw: {count}. Each shot is one new picture.', { count: redraw.length }),
            action: { kind: 'roughRedraw', projectId, shotIds: redraw, label: translate(locale, 'Redraw the rough') },
          })
        }
      }
      if (styleAnchorFailure) {
        const failure = styleAnchorFailure
        set((state) => ({
          messages: [...state.messages, { id: makeId(), stage, role: 'model', content: failure }],
        }))
        if (projectId) saveChatMessage(projectId, stage, 'model', failure)
      }
      const replyAsksForInput = /[?？]|(?:알려|말해|들려|골라|선택해)\s*(?:주세요|줘)|\b(?:tell me|let me know|please (?:choose|pick|share))\b/i.test(replyBeforeReceipt) // i18n-ok: 이미 나온 입력 요청을 판별하며 화면에 표시하지 않는 정규식.
      if (answeringProducerQuestion && !replyAsksForInput && !producerLockedTurn && isCurrentSession() && !toolLoopStopped &&
        !get().pendingProposal && !get().suggestion && !get().error && !styleAnchorFailure && !data.partialReply &&
        producerExtractOutcome !== 'pending' && producerExtractOutcome !== 'rejected' &&
        toolOutcomes.every(({ result }) => result.status === 'ok')) {
        // 언어·캐스트 질문에 답한 뒤 모델이 저장 확인만 남겨도 실제 빈칸으로 이어갈 수 있다.
        // 스타일은 기존 팔레트 안내가 맡으며, 버튼을 누르기 전에는 추가 호출이나 변경이 없다.
        const missing = currentProducerGate().hardMissing.find((item) => item.field !== 'styleAnchor')
        if (missing) {
          const item = missing.detail ? `${missing.label} (${missing.detail})` : missing.label
          get().offerSuggestion({
            id: `producer-planning:${traceId}:${missing.field}`,
            stage: 'producer',
            content: translate(contentLocale(), 'Still needed before Writer: {item}', { item }),
            action: {
              kind: 'message',
              label: translate(contentLocale(), 'Fill this in together'),
              utterance: translate(contentLocale(), 'Help me fill in this required item: {item}', { item }),
              answeringProducerQuestion: true,
            },
          })
        }
      }
    } catch (err) {
      if (!isCurrentSession()) return
      // 사용자가 Stop 을 눌렀다 — 에러가 아니라 의도. 조용히 대기 상태만 푼다.
      if (err instanceof DOMException && err.name === 'AbortError') {
        const receipt = chatToolReceipt(completedTools, contentLocale() === 'ko')
        if (receipt) {
          const content = [contentLocale() === 'ko' ? '중단했습니다. 중단 전에 확인된 결과입니다.' : 'Stopped. These results were confirmed before stopping.', receipt].join('\n\n')
          set(state => ({ messages: [...state.messages, { id: makeId(), stage, role: 'model', content }] }))
          if (projectId) saveChatMessage(projectId, stage, 'model', content)
        }
        set((state) =>
          state.lastTrace?.traceId === traceId
            ? {
                loading: false,
                lastTrace: {
                  ...state.lastTrace,
                  ...modelUsages.at(-1),
                  requestUsage: summarizeChatUsage(modelUsages),
                  stopReason: 'aborted',
                  error: null,
                },
              }
            : { loading: false },
        )
        if (pendingReplyId) {
          const content = [translate(contentLocale(), 'Processing stopped before completion. Check the remaining targets and reasons below.'), receipt].filter(Boolean).join('\n\n')
          set(state => ({ messages: state.messages.map(message => message.id === pendingReplyId ? { ...message, content } : message) }))
        }
        if (projectId && get().lastTrace) saveChatTrace(projectId, get().lastTrace!)
        return
      }
      const error = err instanceof Error ? err.message : 'Chat failed'
      const receipt = chatToolReceipt(completedTools, contentLocale() === 'ko')
      const partialReply = err instanceof ChatResponseError ? err.partialReply : ''
      if (pendingReplyId || receipt || partialReply) {
        const content = [error, partialReply, receipt].filter(Boolean).join('\n\n')
        set(state => ({ messages: pendingReplyId
          ? state.messages.map(message => message.id === pendingReplyId ? { ...message, content } : message)
          : [...state.messages, { id: makeId(), stage, role: 'model', content }] }))
        if (projectId) saveChatMessage(projectId, stage, 'model', content)
      }
      set({
        loading: false,
        error,
        lastTrace: {
          ...requestTrace,
          ...modelUsages.at(-1),
          requestUsage: summarizeChatUsage(modelUsages),
          requestStatus: responseStatus,
          error,
          stopReason: modelUsages.at(-1)?.stopReason ?? null,
        },
      })
      if (projectId) {
        saveChatTrace(projectId, {
          ...requestTrace,
          ...modelUsages.at(-1),
          requestUsage: summarizeChatUsage(modelUsages),
          requestStatus: responseStatus,
          error,
          stopReason: modelUsages.at(-1)?.stopReason ?? null,
        })
      }
    } finally {
      if (isCurrentSession()) set({ recoveryProgress: null })
      if (stage === 'producer' && isCurrentSession()) set({ loading: false })
      if (activeGeneration === controller) activeGeneration = null
    }
  },

  // Stop 버튼 (#oiioii-chat) — 진행 중인 LLM 응답을 중단. 응답 없는 경로(핸드오프 등)면 no-op.
  stopGeneration: () => {
    activeGeneration?.abort()
    activeGeneration = null
  },

  appendLocalUser: (stage, userText) => {
    const projectId = useProjectStore.getState().projectId
    set((state) => ({ messages: [...state.messages, { id: makeId(), stage, role: 'user', content: userText }] }))
    if (projectId) saveChatMessage(projectId, stage, 'user', userText)
  },

  appendLocalExchange: (stage, userText, modelText) => {
    const projectId = useProjectStore.getState().projectId
    set((state) => ({
      messages: [
        ...state.messages,
        { id: makeId(), stage, role: 'user', content: userText },
        { id: makeId(), stage, role: 'model', content: modelText },
      ],
    }))
    if (projectId) {
      saveChatMessage(projectId, stage, 'user', userText)
      saveChatMessage(projectId, stage, 'model', modelText)
    }
  },

  startDirectorVideos: async (shotIds, userText, opts) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId || shotIds.length === 0 || get().loading) return
    const session = chatSession
    const isCurrent = () => session === chatSession && projectId === useProjectStore.getState().projectId
    await runDirectorTurn(projectId, userText, isCurrent, (say) => startVideosFor({ shotIds, say, isCurrent, remake: opts?.remake === true }))
  },

  // 프로액티브 제안 띄우기 — 한 번에 하나만(이미 떠 있으면 무시), 이미 dismiss/승인한 id 도 무시.
  offerSuggestion: (suggestion, opts) => {
    const edit = get().sceneStoryEdit
    if (edit && suggestion.id !== `scene-story-edit:${edit.projectId}`) return
    if (get().pendingProposal?.stage === 'producer' && isProducerChoice(suggestion)) return
    // 시작 화면 만화의 그림체 질문은 다른 그림 질문(쓰임새 · 어느 인물 · 여러 장 · 만화 그림체 · 다시 쓰기 · 다시 옮기기 · 그림체로 쓸지)에
    //   자리를 내준다(검토 a 보통 1) — 닫을 수 없는 질문이라 그대로 두면 새 질문이 뜨지 못하고, 보이지 않는 시작 질문이 답을 받았다.
    //   답하지 않은 것으로 두고, 그 질문들이 끝나면 Writer 화면이 다시 묻는다(offerStartComicStyle).
    if (isImageQuestionId(suggestion.id)) yieldStartComicStyle()
    // 보드 밖에서 숨은 [러프 다시 그리기] 카드는 새 제안에 자리를 비켜 "나중에"로 간다(2026-11-02 리뷰 M1) — 카드는 그 프로젝트
    //   Storyboard 보드에서만 보이는데 제안 자리는 하나라, 숨은 채로 Director 의 Editor 넘김 질문 같은 제안을 막았다.
    //   보드를 떠날 때가 아니라 새 제안이 올 때 비킨다 — 새로 고침 뒤에도 카드는 저장된 채 돌아오고, 다른 제안이 없으면 보드에서 그대로 보인다.
    const parked = get().suggestion
    if (parked && parked.id !== suggestion.id && !roughRedrawOfferHere(parked.action, useBoardUiStore.getState().boardProjectId)) {
      set(state => ({ suggestion: null, deferredSuggestions: [...state.deferredSuggestions.filter(item => item.id !== parked.id), parked] }))
      persistConversationState(get())
    }
    const { suggestion: current, dismissedSuggestionIds } = get()
    if (suggestion.content && suggestion.action?.kind !== 'choices' && !get().recordedSuggestionIds.includes(suggestion.id)) {
      // 같은 단계에 같은 문장이 이미 채팅 기록에 있으면 다시 남기지 않는다(2026-11-14 오너). "이미 남겼다"는 기억(recordedSuggestionIds)은
      //   이 브라우저 저장소에만 있어, 다른 브라우저 · 저장소를 지운 계정 · 기록을 읽기 전 화면에서는 같은 안내가 기록에 또 쌓였다.
      //   버튼 없는 안내(첫 사용법 · 채워 두면 좋은 것 · 보드 첫 안내)만 막는다 — 단추가 달린 질문("다음 단계로 넘어갈까요?")은 다시 적용할 때마다
      //   채팅에 새로 남는 것이 의도다(tests/chat/writer-prose-chat). 안내 카드(제안 자리)는 아래에서 그대로 뜬다 — 줄만 다시 남기지 않는다.
      //   정확히 같은 글자만 막는다(수가 바뀐 안내는 새 안내).
      const alreadySaid = suggestion.action == null && get().messages.some((m) => m.role === 'model' && m.stage === suggestion.stage && m.content === suggestion.content)
      if (alreadySaid) {
        set(state => ({ recordedSuggestionIds: [...state.recordedSuggestionIds, suggestion.id] }))
      } else {
        const message = { id: makeId(), stage: suggestion.stage, role: 'model' as const, content: suggestion.content }
        set(state => ({ messages: [...state.messages, message], recordedSuggestionIds: [...state.recordedSuggestionIds, suggestion.id] }))
        const projectId = useProjectStore.getState().projectId
        if (projectId) saveChatMessage(projectId, suggestion.stage, 'model', suggestion.content)
      }
      persistConversationState(get())
    }
    // blocking 게이트(dismissible:false)는 "닫을 수 없는" 제안이라 닫힘 기록에 갇히지 않는다 —
    //   파이프라인이 멈춰 사용자 확정을 반드시 받아야 하므로, 어떤 경로로 사라졌든(implicit
    //   dismiss·확정 실패) 서버 상태가 요구하는 한 항상 다시 세운다
    //   (#fix-scene-gate-suggestion-resurface 2026-08-25).
    if (suggestion.dismissible !== false && dismissedSuggestionIds.includes(suggestion.id)) return
    if (current) {
      if (current.id === suggestion.id) return // 이미 그 제안이 떠 있다
      // 선점 (#handoff-starved 2026-08-11) — 슬롯이 비기를 기다리기만 하면 영영 못 뜨는 제안이 있다.
      //   producer 채팅은 시스템 프롬프트상 되물을 거리가 있으면 거의 매 응답마다 [CHOICES] 를 내고,
      //   선택지도 같은 제안 슬롯을 쓴다. 그래서 게이트가 충족되는 순간에도 슬롯이 이미 차 있어
      //   "Writer 호출하기" 가 나타나지 못했다. 명시적으로 선점을 요청한 제안만 기존 것을 밀어낸다
      //   (암묵 교체는 금지 — 사용자가 답하려던 질문이 소리 없이 사라지면 안 된다).
      if (!opts?.preempt) return
      // 내릴 수 없는 제안은 못 민다. 다만 버튼 없는 안내(웰컴 등 — 문장은 이미 채팅에 남았다)는 사용자가 답해야 하는
      //   질문(닫을 수 없는 선택지)이 밀어낸다 — 빈 새 프로젝트에서 그림을 올렸는데 쓰임새 질문이 안 뜨던 것(2026-10-10 로컬 시험).
      const questionOverNotice = current.action == null && suggestion.dismissible === false && suggestion.action?.kind === 'choices'
      if (current.dismissible === false && !questionOverNotice) return
      if (
        (current.action?.kind === 'choices' || current.restoredChoices) &&
        suggestion.action?.kind !== 'choices'
      ) {
        saveChoiceClearMarker(current.stage)
      }
    }
    set({ suggestion })
    persistConversationState(get())
    if (suggestion.action?.kind === 'choices') saveChoiceStateMarker(suggestion)
  },

  // dismiss(또는 승인) — 제안을 내리고 id 를 기록해 같은 세션 재진입 시 재발사 막는다.
  //   implicit dismiss(유저가 다른 말을 해서 자동으로 내려간 것)는 기록하지 않는다 —
  //   명시적 거절("나중에"/선택 사용)만 재발사를 막을 자격이 있다(#handoff-suggestion-drop).
  dismissSuggestion: (opts) => {
    const current = get().suggestion
    if (current?.action?.kind === 'choices' || current?.restoredChoices) {
      saveChoiceClearMarker(current.stage)
    }
    // [러프 다시 그리기]를 누른 뒤 [나중에] · Esc 로 내리면 기다리던 그 요청도 지운다(리뷰 3차 M3) — 다시 열어 누르면 다시 맡긴다.
    //   채팅을 이어 말해 저절로 내려간 경우(implicit)는 이미 누른 다시 그리기를 그대로 둔다.
    if (current?.action?.kind === 'roughRedraw' && !opts?.implicit) {
      useBoardUiStore.getState().cancelRoughRedraw(current.action.projectId, current.action.shotIds)
    }
    set((state) => ({
      suggestion: null,
      dismissedSuggestionIds:
        state.suggestion && !opts?.implicit
          ? [...state.dismissedSuggestionIds, state.suggestion.id]
          : state.dismissedSuggestionIds,
    }))
    persistConversationState(get())
  },

  deferSuggestion: () => {
    const suggestion = get().suggestion
    if (!suggestion || suggestion.dismissible === false) return
    set(state => ({ deferredSuggestions: [...state.deferredSuggestions.filter(item => item.id !== suggestion.id), suggestion] }))
    get().dismissSuggestion()
  },

  restoreSuggestion: (id) => {
    if (get().suggestion?.dismissible === false) return false
    const suggestion = get().deferredSuggestions.find(item => item.id === id)
    if (!suggestion) return false
    // [러프 다시 그리기]는 그 프로젝트 보드에서만 다시 연다 — 보드 밖에서 열면 숨은 채 자리를 막는다(리뷰 M1).
    if (!roughRedrawOfferHere(suggestion.action, useBoardUiStore.getState().boardProjectId)) return false
    if (get().pendingProposal?.stage === 'producer' && isProducerChoice(suggestion)) return false
    const current = get().suggestion
    set(state => ({ suggestion, deferredSuggestions: [
      ...state.deferredSuggestions.filter(item => item.id !== id && item.id !== current?.id),
      ...(current?.action ? [current] : []),
    ] }))
    persistConversationState(get())
    return true
  },

  settleRoughRedraw: (projectId, shotIds) => {
    const same = (item: ChatSuggestion | null | undefined) =>
      item?.action?.kind === 'roughRedraw' && item.action.projectId === projectId &&
      item.action.shotIds.length === shotIds.length && item.action.shotIds.every((id, index) => id === shotIds[index])
    if (same(get().suggestion)) get().dismissSuggestion()
    if (get().deferredSuggestions.some(same)) {
      set(state => ({ deferredSuggestions: state.deferredSuggestions.filter(item => !same(item)) }))
      persistConversationState(get())
    }
  },

  cancelDeferredProposal: (id) => {
    const proposal = get().deferredProposals.find(item => item.id === id)
    if (!proposal) return
    set(state => ({
      deferredProposals: state.deferredProposals.filter(item => item.id !== id),
      cancelledProposalIds: [...state.cancelledProposalIds, id],
    }))
    persistConversationState(get())
    get().notifyIssue(proposal.stage, translate(contentLocale(), 'Cancelled the remaining requests. Work already started will keep its result.'))
  },

  deferPendingProposal: (id) => {
    const proposal = get().pendingProposal
    if (!proposal || (id && proposal.id !== id)) return
    set(state => ({ pendingProposal: null, deferredProposals: [...state.deferredProposals.filter(item => item.id !== proposal.id), proposal] }))
    persistConversationState(get())
  },

  restorePendingProposal: (id) => {
    if (get().executingProposalIds.includes(id)) return false
    if (get().pendingProposal) return false
    const proposal = get().deferredProposals.find(item => item.id === id)
    if (!proposal || (proposal.projectId && proposal.projectId !== useProjectStore.getState().projectId)) return false
    if (proposal.stage === 'producer' && isProducerChoice(get().suggestion)) get().dismissSuggestion()
    set(state => ({ pendingProposal: proposal, deferredProposals: state.deferredProposals.filter(item => item.id !== id) }))
    persistConversationState(get())
    return true
  },

  offerPendingProposal: (proposal) => {
    const current = get().pendingProposal
    if (current && current.id !== proposal.id) return false
    if (proposal.stage === 'producer' && isProducerChoice(get().suggestion)) get().dismissSuggestion()
    set({ pendingProposal: { ...proposal, projectId: proposal.projectId ?? useProjectStore.getState().projectId ?? undefined } })
    persistConversationState(get())
    return true
  },

  offerScriptPreserve: (text, opts) => {
    // 잠긴 Producer 는 이야기를 바꾸지 않는다 — 보존 여부도 묻지 않고 종전 경로(채팅 답)로 보낸다.
    if (useProjectStore.getState().producerLocked) return false
    const det = detectScript(text)
    if (det.kind === 'none') return false
    const doc = parseScript(text)
    if (!doc) return false
    const voice = contentLocale()
    const kindLabel =
      det.kind === 'screenplay' ? translate(voice, 'screenplay') : det.kind === 'stage_play' ? translate(voice, 'stage play') : translate(voice, 'radio drama') // copy-ok: fragment
    const lines = doc.stats.dialogue_lines
    const proposal = createPendingProposal({
      stage: 'producer',
      kind: 'producerPreserveScript',
      traceId: opts?.traceId,
      // 한국어 조사는 종류 이름의 받침에 맞춘다("희곡으로" / "시나리오로").
      target: fixKoreanParticles(translate(voice, 'This text looks like a {kind}.', { kind: kindLabel }), [kindLabel]),
      action: translate(voice, 'Keep the script as written: scenes, characters and dialogue stay unchanged.'),
      impact: [
        translate(voice, 'Scenes: {n}', { n: String(doc.scenes.length) }),
        translate(voice, 'Locations: {n}', { n: String(new Set(doc.scenes.map((sc) => sc.location.trim().toLowerCase()).filter(Boolean)).size) }),
        translate(voice, 'Characters: {n}', { n: String(doc.characters.length) }),
        translate(voice, 'Dialogue lines: {n}', { n: String(lines) }),
        // 대사 밖 요소(지문·카메라/전환·소리 지시)도 그대로 실린다 — 있는 것만 세어 보인다(0 은 "없다"가 아니라
        //   "표기된 지시가 없다"라 오해를 부른다: 소리는 대개 지문 문장 안에 있다).
        ...(() => {
          const parts: string[] = []
          if (doc.stats.action_blocks > 0) parts.push(translate(voice, 'stage directions {n}', { n: String(doc.stats.action_blocks) })) // copy-ok: fragment
          const cam = doc.stats.camera + doc.stats.transitions
          if (cam > 0) parts.push(translate(voice, 'camera and transition cues {n}', { n: String(cam) })) // copy-ok: fragment
          if (doc.stats.sound > 0) parts.push(translate(voice, 'sound cues {n}', { n: String(doc.stats.sound) })) // copy-ok: fragment
          return parts.length > 0 ? [translate(voice, 'Also kept as written: {items}', { items: parts.join(', ') })] : []
        })(),
        translate(voice, 'Decline to use it as reference only. The Writer will adapt it as before.'),
      ],
      payload: { kind: det.kind, confidence: det.confidence, scenes: doc.scenes.length, characters: doc.characters.length, dialogue_lines: lines },
    })
    // 다른 승인 카드가 떠 있으면 관문을 세우지 않는다(승인 카드는 명시 응답으로만 내려간다) — 호출부가 종전 경로로 보낸다.
    const accepted = get().offerPendingProposal(proposal)
    if (!accepted) return false
    // 압축(각색) 전에 원문을 그대로 스토리로 둔다 — 보존을 고르면 이 글이 Writer 에 그대로 간다.
    useProducerStore.getState().setStoryText(text)
    useProducerStore.getState().setPreserveScript(null)
    const projectId = useProjectStore.getState().projectId
    // 붙여 넣은 턴은 답을 듣기 전에는 모델로 보내지 않는다 — 말풍선만 남기고 턴을 붙들어 둔다.
    const held = opts?.held ?? null
    if (held) {
      const userContent = withAttachmentMarker(held.msg, held.thumbUrls ?? [])
      set((state) => ({ messages: [...state.messages, { id: makeId(), stage: 'producer' as const, role: 'user' as const, content: userContent }] }))
      if (projectId) saveChatMessage(projectId, 'producer', 'user', userContent)
    }
    const content = fixKoreanParticles(
      translate(voice, 'This looks like a {kind}. Should I keep it exactly as written, or use it as reference for a new story?', { kind: kindLabel }),
      [kindLabel],
    )
    set((state) => ({ scriptPreserveHeld: held, messages: [...state.messages, { id: makeId(), stage: 'producer' as const, role: 'model' as const, content }] }))
    if (projectId) saveChatMessage(projectId, 'producer', 'model', content)
    return true
  },

  declineScriptPreserve: () => {
    const proposal = get().pendingProposal
    if (!proposal || proposal.kind !== 'producerPreserveScript') return
    useProducerStore.getState().setPreserveScript(false)
    get().dismissPendingProposal(proposal.id)
    resumeScriptPreserveHeld(get, set, 'reference')
  },

  offerImageRoles: (images, opts) => {
    // 그림을 올리면 시작 화면 만화의 그림체 질문은 늘 자리를 내준다(검토 a 낮음 R10 · R11) — 말에 쓰임새를 담아 묻지 않고 바로 쓰는 길(참고 자료 · 그림체)은
    //   그림 질문이 서지 않아, 참고 자료로 보낸 말을 시작 질문이 받거나 그림체를 정한 뒤에도 시작 질문이 남았다. 끝나면 Writer 화면이 다시 묻는다.
    yieldStartComicStyle()
    // 잠긴 Producer 에는 인물·배경 카드를 만들 수 없다 — 묻지 않고 종전 경로(참고 자료)로 보낸다.
    if (useProjectStore.getState().producerLocked) return false
    const ready = images.filter((img) => img && img.thumbUrl)
    if (ready.length === 0) return false
    const typed = opts.typed.trim()
    const msg = opts.msg.trim() || typed
    // 만화 원고라고 분명히 말했으면 묻지 않고 만화 원고로 받는다(2026-10-09 오너 "이 만화를 그대로 영상화하고 싶어").
    if (matchComicIntentInText(typed)) {
      recordImageTurn(set, msg, ready)
      chooseComic(get, ready, { typed, msg })
      return true
    }
    // 말이 분명하면 묻지 않는다 — 모든 그림에 같은 역할. 그림체는 한 장만이라 여러 장이면 묻는다.
    const used = matchImageUseInText(typed)
    const direct = used === 'style' && ready.length > 1 ? null : used
    if (direct === 'style') {
      recordImageTurn(set, msg, ready)
      void finishImageRoles(get, { items: [{ image: ready[0], role: 'style' }], typed, msg, consent: CHAT_STYLE_REQUEST_CONSENT })
      return true
    }
    // 인물이라고 적어 올렸어도 산문 인물이 있으면 어느 인물인지 묻는다(2026-11-11 오너 결정 2) — 묻는 길과 같은 질문을 거친다.
    if (direct === 'character' && characterChoices().length > 0) {
      const projectId = useProjectStore.getState().projectId
      const content = withAttachmentMarker(msg, ready.map((r) => r.thumbUrl))
      set((state) => ({
        imageRoleGate: { items: ready.map((image) => asCharacterItem({ image })), typed, msg },
        messages: [...state.messages, { id: makeId(), stage: 'producer' as const, role: 'user' as const, content }],
      }))
      if (projectId) saveChatMessage(projectId, 'producer', 'user', content)
      askImageRole(get)
      return true
    }
    if (direct && direct !== 'comic') {
      // 사용자 말풍선은 그림과 함께 남긴다(참고 자료는 sendMessage 가 자기 말풍선을 만든다).
      if (direct !== 'reference') {
        const projectId = useProjectStore.getState().projectId
        const content = withAttachmentMarker(msg, ready.map((r) => r.thumbUrl))
        set((state) => ({ messages: [...state.messages, { id: makeId(), stage: 'producer' as const, role: 'user' as const, content }] }))
        if (projectId) saveChatMessage(projectId, 'producer', 'user', content)
      }
      void runMaterialPlan(get, materialPlanFromRoles({ items: ready.map((image) => ({ image, role: direct })), typed, msg }, null))
      return true
    }
    // 여러 장이면 장마다 묻기 전에 한 번에 묻는다 — 만화 원고로 그대로 영상화 · 그림마다 정하기 · 모두 참고 자료(2026-10-09 오너).
    if (ready.length >= 2) {
      recordImageTurn(set, msg, ready)
      set({ imageBatchGate: { images: ready, typed, msg } })
      askImageBatch(get)
      return true
    }
    // 묻는다 — 사용자 말풍선(그림 포함)을 먼저 남기고 첫 그림의 질문을 세운다.
    const projectId = useProjectStore.getState().projectId
    const content = withAttachmentMarker(msg, ready.map((r) => r.thumbUrl))
    set((state) => ({
      imageRoleGate: { items: ready.map((image) => ({ image, role: null })), typed, msg },
      messages: [...state.messages, { id: makeId(), stage: 'producer' as const, role: 'user' as const, content }],
    }))
    if (projectId) saveChatMessage(projectId, 'producer', 'user', content)
    askImageRole(get)
    return true
  },

  applyUploadedStyle: async (image, opts) => {
    if (!useProjectStore.getState().projectId) return
    // 부른 화면의 단계 이름으로 남긴다 — Artist 스타일 창에서 올렸는데 Writer 가 말한 것처럼 보였다(2026-10-27 디자이너 QA 1차 관찰 49).
    const stage = opts?.stage ?? 'producer'
    // 어떤 그림을 그림체로 골랐는지 채팅 기록에 남긴다(내 말풍선 + 그림).
    recordImageTurn(set, translate(contentLocale(), 'Use it as the art style'), [image], stage)
    await finishImageRoles(get, { items: [{ image, role: 'style' }], typed: '', msg: '', consent: STYLE_PICKER_CONSENT, stage })
  },

  runCreationPlan: async (plan) => {
    const projectId = useProjectStore.getState().projectId
    if (!projectId) return
    const voice = contentLocale()
    const sameProject = () => useProjectStore.getState().projectId === projectId
    set({ creationPlanFor: projectId, boardBusy: { projectId, kind: plan.original === 'comic' ? 'comic' : 'materials' } })
    const endPlan = () => {
      if (get().creationPlanFor === projectId) set({ creationPlanFor: null })
      if (get().boardBusy?.projectId === projectId) set({ boardBusy: null })
    }
    // 내 메모(원작이 있을 때 아이디어 칸 글 · 메모): 원작에 합치지 않고 사용자의 말로 남긴다 — 이어지는 채팅 요청이 이력으로 읽는다.
    if (plan.note) {
      const note = plan.note
      set((state) => ({ messages: [...state.messages, { id: makeId(), stage: 'producer' as const, role: 'user' as const, content: note }] }))
      saveChatMessage(projectId, 'producer', 'user', note)
    }
    // 고른 쓰임새는 채팅에서 고른 것과 같은 곳(runMaterialPlan)이 쓴다(묻지 않는다). 그림체 분석은 기다리지 않는다.
    const referenceNames = plan.references.map((image) => image.name).join(', ')
    let storyReady = useProducerStore.getState().storyText.trim().length > 0
    let styleDone: Promise<void> = Promise.resolve()
    try {
      const comic = plan.original === 'comic'
      const used = await runMaterialPlan(get, {
        comicPages: comic ? plan.comicPages : [],
        comicStyle: plan.comicStyle,
        styleImage: plan.styleImage,
        cards: plan.cards,
        references: plan.references,
        typed: '',
        referenceMsg: translate(voice, 'Uploaded {names} as reference pictures.', { names: referenceNames }),
        consent: CREATION_ANALYSIS_CONSENT,
        then: { startTreatment: plan.startTreatment, locale: plan.locale },
      })
      styleDone = used.styleDone
      if (comic) {
        storyReady = used.scriptSet
      } else {
        // 원작 대본: 채팅이 대본을 읽고 설정 · 인물 · 배경 카드를 채운다(장르가 비어 있다) — 대본은 건드리지 않는다.
        if (plan.original === 'script' && sameProject()) {
          await sendWhenIdle(
            get,
            translate(voice, 'Keep my script exactly as written. Do not rewrite or summarize it. Read it and fill in only the cast, background and project setting cards.'),
            undefined,
            { silentUser: true },
          )
        }
      }
      // 카드 · 원작을 채운 뒤에 트리트먼트를 쓴다 — 그림 속 인물 · 원작의 장르가 빠지지 않게. 그림체 분석은 기다리지 않는다.
      if (plan.startTreatment && storyReady && sameProject()) await startCreationTreatment(plan.locale)
    } finally {
      endPlan()
    }
    await styleDone
  },

  dismissPendingProposal: (id) => {
    const proposal = get().pendingProposal
    if (!proposal || (id && proposal.id !== id)) return
    set({ pendingProposal: null })
    persistConversationState(get())
    const projectId = useProjectStore.getState().projectId
    if (proposal.traceId && projectId) {
      saveChatTracePatch(projectId, proposal.traceId, {
        pendingProposal: false,
        generationStatus: 'skipped',
      })
      set((state) => {
        const current = state.lastTrace
        if (!current || current.traceId !== proposal.traceId) return state
        return {
          lastTrace: {
            ...current,
            pendingProposal: false,
            generationStatus: 'skipped',
          },
        }
      })
    }
  },

  approvePendingProposal: async (id) => {
    const proposal = get().pendingProposal
    if (!proposal) return false
    if (id && proposal.id !== id) return false
    if (get().executingProposalIds.includes(proposal.id)) return false
    const projectId = useProjectStore.getState().projectId
    const session = chatSession
    const isCurrentSession = () => session === chatSession && projectId === useProjectStore.getState().projectId
    if (proposal.projectId && proposal.projectId !== projectId) return false
    const items = proposal.items ?? [proposal]
    const remaining = [...items]
    const saveRemaining = () => {
      if (get().cancelledProposalIds.includes(proposal.id) || (projectId && loadConversationState(projectId).cancelledProposalIds?.includes(proposal.id))) return
      const queued = remaining.length ? { ...combinePendingProposals(remaining), id: proposal.id, projectId: projectId ?? undefined } : null
      if (queued && proposal.payload.workflowContinuation) queued.payload = { ...queued.payload, workflowContinuation: proposal.payload.workflowContinuation }
      if (!isCurrentSession()) {
        if (!projectId) return
        const saved = loadConversationState(projectId)
        const deferredProposals = [...(saved.deferredProposals ?? []).filter(item => item.id !== proposal.id), ...(queued ? [queued] : [])]
        writeConversationState({ pendingProposal: null, suggestion: null, dismissedSuggestionIds: [], recordedSuggestionIds: [], deferredSuggestions: [], cancelledProposalIds: [], ...saved, deferredProposals }, projectId)
        return
      }
      set(state => ({ deferredProposals: [
        ...state.deferredProposals.filter(item => item.id !== proposal.id),
        ...(queued ? [queued] : []),
      ] }))
      persistConversationState(get())
    }
    const traceId = proposal.traceId ?? null
    const patchTrace = (patch: Partial<ChatTrace>) => {
      if (!traceId || !isCurrentSession()) return
      set((state) =>
        state.lastTrace?.traceId === traceId
          ? { lastTrace: { ...state.lastTrace, ...patch } }
          : state,
      )
      if (projectId) saveChatTracePatch(projectId, traceId, patch)
    }
    const recordGeneration = (activeItem: PendingProposal, receipt: GenerationJobReceipt) => {
      if (receipt.jobId || receipt.status === 'completed' || receipt.status === 'skipped' || (receipt.httpStatus != null && receipt.httpStatus >= 400 && receipt.httpStatus < 500)) activeItem.submissionUncertain = false
      if (receipt.jobId && !activeItem.jobIds?.includes(receipt.jobId)) activeItem.jobIds = [...(activeItem.jobIds ?? []), receipt.jobId]
      saveRemaining()
      if (!isCurrentSession()) return
      const status = receipt.status === 'completed' ? 'Completed' : receipt.status === 'queued' || receipt.status === 'deduped' ? 'In progress' : receipt.jobId ? 'Generation failed' : 'Could not start'
      get().notifyIssue(proposal.stage, translate(contentLocale(), '{target}: {status}{reason}', {
        target: activeItem.target, status: translate(contentLocale(), status), reason: receipt.error ? ` — ${receipt.error}` : '',
      }))
      const generationJobs = get().lastTrace?.generationJobs ?? []
      const nextJobs = receipt.jobId
        ? (() => {
            const existing = generationJobs.find((job) => job.jobId === receipt.jobId)
            const next: ChatGenerationJobTrace = {
              jobId: receipt.jobId,
              kind: existing?.kind ?? activeItem.kind,
              status:
                receipt.status === 'completed' || receipt.status === 'failed'
                  ? receipt.status
                  : 'queued',
              resultReady: receipt.status === 'completed' && !!receipt.resultUrl,
              error: receipt.error ?? null,
            }
            return existing
              ? generationJobs.map((job) => (job.jobId === receipt.jobId ? next : job))
              : [...generationJobs, next]
          })()
        : generationJobs
      patchTrace({
        pendingProposal: false,
        generationStatus: generationStatusOf(receipt.status),
        generationJobs: nextJobs,
        ...(receipt.jobId ? { jobId: receipt.jobId } : {}),
        ...(receipt.httpStatus != null ? { generationHttpStatus: receipt.httpStatus } : {}),
        ...(receipt.error ? { error: receipt.error } : { error: null }),
      })
    }

    // 카드는 승인 즉시 내린다(#d2 2026-08-11) — 옛 코드는 실행이 다 끝나야 지웠는데, 뷰 3개
    //   재생성이면 그게 수 분이라 "승인을 눌렀는데 안 사라진다"로 읽혔다. 진행은 상단 알림바가,
    //   실패는 error 배너가 보고한다.
    set(state => ({ pendingProposal: null, executingProposalIds: [...state.executingProposalIds, proposal.id] }))
    saveRemaining()
    patchTrace({ pendingProposal: false })
    // D11(2026-08-31 오너 실측): 승인 버튼을 눌러도 채팅이 조용하다가 수 초 뒤 화면만 넘어갔다.
    //   승인 반응 발화를 즐시 스레드에 남기는 헬퍼 — 채팅 발화는 콘텐츠 언어(#i18n-content-voice).
    const speak = (content: string) => {
      if (!isCurrentSession()) return
      set((state) => ({
        messages: [
          ...state.messages,
          { id: makeId(), stage: proposal.stage, role: 'model' as const, content },
        ],
      }))
      if (projectId) saveChatMessage(projectId, proposal.stage, 'model', content)
    }
    const execute = async (proposal: PendingProposal, observeGeneration: GenerationJobObserver): Promise<boolean> => {
    try {
      if (
        ['artistSourceAppearancePatch', 'artistSourceLocationPatch'].includes(proposal.kind) &&
        !(proposal.payload.toolEdit as { sourceSnapshot?: ArtistSourceSnapshot } | undefined)?.sourceSnapshot
      ) {
        throw new Error(translate(contentLocale(), 'The source check needed for approval is missing. Read it again and ask for the change again.'))
      }
      if (proposal.payload.toolEdit && projectId) {
        const approved = proposal.payload.toolEdit as { resource: string; id: string; patch: Record<string, unknown>; before: Record<string, unknown>; sourceSnapshot?: ArtistSourceSnapshot }
        const resources = createStudioToolResources({ stage: proposal.stage, projectId, traceId: proposal.traceId ?? createChatTraceId(), isCurrent: isCurrentSession, signal: new AbortController().signal, approved })
        const resource = resources[approved.resource]
        if (!resource) throw new Error('This approved edit is no longer supported')
        const current = (await resource.read()).find(row => row.id === approved.id)
        if (!isCurrentSession()) return false
        if (!current ||
          !sameToolValue(current.values, approved.before) ||
          !sameToolValue(current.sourceSnapshot, approved.sourceSnapshot)) {
          throw new Error(translate(contentLocale(), 'The target changed after the approval request. Read it again and ask for the change again.'))
        }
        const patch = resource.validate(approved.patch)
        const result = approved.sourceSnapshot
          ? await resource.write(approved.id, patch, current.values, approved.sourceSnapshot)
          : await resource.write(approved.id, patch, current.values)
        if (!isCurrentSession()) return false
        if (result.status !== 'ok') throw new Error(result.message ?? result.status)
        const saved = (await (resource.readSaved ?? resource.read)()).find(row => row.id === approved.id)
        if (!isCurrentSession()) return false
        if (!saved || !Object.entries(patch).every(([key, value]) => sameToolValue(saved.values[key], value))) throw new Error(translate(contentLocale(), "Couldn't confirm that the requested values were saved."))
        // Director · Storyboard 채팅의 대사 고침(줄 빼기 승인)도 새로 만드는 영상부터 들어간다고 알린다(오너 2026-11-27 3차 · Q1).
        const dialogueNote = (proposal.stage === 'director' || proposal.stage === 'writer') && approved.resource === 'dialogue' ? translate(contentLocale(), DIALOGUE_EDIT_NOTE) : ''
        speak([`${proposal.target}: ${contentLocale() === 'ko' ? '저장을 확인했습니다.' : 'Saved and verified.'}`, dialogueNote].filter(Boolean).join('\n\n'))
        patchTrace({ appliedCount: 1, pendingProposal: false })
        return true
      }
      // 이미 접수된 작업은 새로 발주하지 않는다. 남은 작업 확인은 기존 ID로만 이어간다.
      if (proposal.jobIds?.length) {
        for (const jobId of proposal.jobIds) {
          const resultUrl = await pollGenerationJob(jobId, { onStatus: observeGeneration })
          // 다른 화면이 같은 폴링을 이미 수행 중이면 observer 없이 기존 Promise를 받을 수 있다.
          observeGeneration({ jobId, status: 'completed', resultUrl })
        }
        return true
      }
      if (proposal.submissionUncertain) throw new Error(translate(contentLocale(), 'Request status unknown. Check the existing job before retrying.'))
      if (/^artist(?:Create|Regenerate)/.test(proposal.kind)) {
        proposal.submissionUncertain = true
        saveRemaining()
      }
      // 잠기기 전에 떠 있던 Producer 변경 카드를 잠긴 뒤 승인한 경우(2026-10-01) — 저장 실패가 아니라 잠금을 알린다.
      if ((proposal.kind === 'producerPreserveScript' || proposal.kind === 'producerSourcePatch') && useProjectStore.getState().producerLocked) {
        speak(producerLockedReply())
        patchTrace({ skippedCount: 1, pendingProposal: false })
        return false
      }
      if (proposal.kind === 'producerPreserveScript') {
        // #script-preserve: 보존 결정 — Writer 시작 요청에 preserveScript 로 실린다(producer-store.saveAndHandoff).
        useProducerStore.getState().setPreserveScript(true)
        speak(translate(contentLocale(), 'Got it. I will keep the script exactly as written. Scenes, characters and dialogue will not be rewritten.'))
        patchTrace({ appliedCount: 1 })
        resumeScriptPreserveHeld(get, set, 'preserve')
      } else if (proposal.kind === 'producerSourcePatch') {
        useProducerStore
          .getState()
          .applyProducerSourcePatch(proposal.payload.patch as ExtractedSettings)
        const language = (proposal.payload.patch as ExtractedSettings).dialogueLanguage
        if (typeof language !== 'string' && proposal.payload.verifyToolSave === true) {
          const saved = await useProducerStore.getState().saveDraftNow()
          if (!isCurrentSession()) return false
          if (!saved) throw new Error(useProducerStore.getState().error ?? 'Save failed')
        }
        if (typeof language === 'string') {
          const saved = await useProducerStore.getState().saveDraftNow()
          if (!isCurrentSession()) return false
          const names: Record<string, string> = { ko: 'Korean', en: 'English', ja: 'Japanese', zh: 'Chinese' }
          const label = translate(contentLocale(), names[language] ?? language)
          speak(translate(contentLocale(), saved
            ? 'Dialogue language saved as {language}.'
            : 'Could not save the dialogue language as {language}. Please ask me to save it again.', { language: label }))
          if (!saved) {
            patchTrace({ skippedCount: 1, error: useProducerStore.getState().error ?? 'Save failed' })
            return false
          }
        }
        // 승인 후 실제 반영·저장 결과를 집계한다.
        patchTrace({ appliedCount: 1 })
      } else if (proposal.kind === 'producerWriterInitialHandoff') {
        // 승인 즉시 반응 — saveAndHandoff(수 초)가 끝나기 전 무반응 공백을 없앨다.
        const voice = contentLocale()
        speak(
          translate(
            voice,
            "On it, handing your materials to the Writer! Scene and shot design starts now.",
          ),
        )
        const handoff = await runHandoff({ from: 'producer', to: 'writer', utterance: '', label: '' })
        if (!isCurrentSession()) return false
        const ok = handoff.ok
        if (!ok) {
          // "넘어갈게요" 해놓고 침묵하면 거짓말이 된다 — 실패도 스레드에 남긴다.
          const detail = handoff.error ?? useProducerStore.getState().error
          speak(
            detail
              ? translate(voice, 'Handoff failed: {detail}', { detail })
              : translate(voice, 'Handoff failed. Please try again in a moment.'),
          )
          return false
        }
        const path = handoff.path
        if (handoff.gated) {
          // 씬 스토리 확정 단계는 Producer 메인에서 한다(2026-10-01 오너) — Writer 로 이동하지 않는다.
          speak(translate(voice, "Writer started drafting the scene story. It appears on this Producer screen as it's written. Ask for changes in chat, or confirm it to continue."))
          return true
        }
        // ⇄ 초대 연출(#oiioii-handoff)을 승인 경로에도 — 멈칫 대신 전이 애니메이션이 보인다(D11).
        speak(handoffMarker('producer', 'writer'))
        if (path) {
          const target = path
          if (projectId) set({ workflowNavigation: { projectId, stage: 'writer' } })
          setTimeout(() => { if (isCurrentSession()) set({ pendingNavigatePath: target }) }, HANDOFF_INVITE_NAVIGATE_MS)
        }
      } else if (proposal.kind === 'producerWriterRerunRequest') {
        const voice = contentLocale()
        speak(
          translate(
            voice,
            'On it, re-running the Writer with your current source. This can take a while.',
          ),
        )
        const ok = await useProducerStore.getState().saveAndHandoff({ rerun: true })
        if (!isCurrentSession()) return false
        if (!ok) {
          const detail = useProducerStore.getState().error
          speak(
            detail
              ? translate(voice, 'Handoff failed: {detail}', { detail })
              : translate(voice, 'Handoff failed. Please try again in a moment.'),
          )
          return false
        }
        // 씬 스토리 확정 단계로 다시 시작했으면 Producer 메인에 머문다(2026-10-01) — 확정 뒤에 Writer 로 간다.
        if (useProducerStore.getState().lastHandoffGated) {
          speak(translate(voice, "Writer started drafting the scene story. It appears on this Producer screen as it's written. Ask for changes in chat, or confirm it to continue."))
          return true
        }
        // 승인된 rerun도 최초 핸드오프와 같은 Writer 생성 화면으로 이동한다.
        const path = await handoffToStage('writer')
        speak(handoffMarker('producer', 'writer'))
        if (path) {
          const target = path
          setTimeout(() => { if (isCurrentSession()) set({ pendingNavigatePath: target }) }, HANDOFF_INVITE_NAVIGATE_MS)
        }
      } else if (proposal.kind === 'artistRegenerateCharacterView') {
        const characterId = proposal.payload.characterId
        const view = proposal.payload.view
        if (typeof characterId !== 'string') throw new Error('characterId missing')
        if (!['main', 'back', 'sideLeft', 'sideRight'].includes(String(view))) {
          throw new Error('view missing')
        }
        const character = useArtistStore
          .getState()
          .characterAssets.find((asset) => asset.characterId === characterId)
        if (!character) throw new Error(`Character ${characterId} was not found`)
        const receipt = await useArtistStore
          .getState()
          .generateCharacterView(
            characterId,
            typeof proposal.payload.appearanceKey === 'string' ? proposal.payload.appearanceKey : requireDefaultAppearanceKey(character),
            view as 'main' | 'back' | 'sideLeft' | 'sideRight',
            'chat',
            typeof proposal.payload.instruction === 'string' ? proposal.payload.instruction : undefined,
            undefined,
            isImageModelKey(proposal.payload.model) ? proposal.payload.model : undefined,
            { traceId: traceId ?? undefined, onJob: observeGeneration },
          )
        if (receipt?.status === 'failed' || receipt?.status === 'timed_out') return false
      } else if (proposal.kind === 'artistRegenerateCharacterViews') {
        const characterId = proposal.payload.characterId
        const views = proposal.payload.views
        if (typeof characterId !== 'string') throw new Error('characterId missing')
        if (!Array.isArray(views)) throw new Error('views missing')
        for (const view of views) {
          if (!['main', 'back', 'sideLeft', 'sideRight'].includes(String(view))) {
            throw new Error('view missing')
          }
        }
        const character = useArtistStore
          .getState()
          .characterAssets.find((asset) => asset.characterId === characterId)
        if (!character) throw new Error(`Character ${characterId} was not found`)
        const appearanceKey = typeof proposal.payload.appearanceKey === 'string' ? proposal.payload.appearanceKey : requireDefaultAppearanceKey(character)
        for (const view of views) {
          const receipt = await useArtistStore
            .getState()
            .generateCharacterView(
              characterId,
              appearanceKey,
              view as 'main' | 'back' | 'sideLeft' | 'sideRight',
              'chat',
              typeof proposal.payload.instruction === 'string' ? proposal.payload.instruction : undefined,
              undefined,
              isImageModelKey(proposal.payload.model) ? proposal.payload.model : undefined,
              { traceId: traceId ?? undefined, onJob: observeGeneration },
            )
          if (receipt?.status === 'failed' || receipt?.status === 'timed_out') return false
        }
      } else if (proposal.kind === 'artistRegenerateCharacterAllViews') {
        const characterId = proposal.payload.characterId
        if (typeof characterId !== 'string') throw new Error('characterId missing')
        const character = useArtistStore
          .getState()
          .characterAssets.find((asset) => asset.characterId === characterId)
        if (!character) throw new Error(`Character ${characterId} was not found`)
        if (proposal.payload.safeMode === true) {
          // 안전 모드는 UI retryCharacterViewSafe와 같이 시트 한 장(main)만 safeMode=true로 다시 그린다.
          const receipt = await useArtistStore.getState().generateCharacterView(
            characterId,
            typeof proposal.payload.appearanceKey === 'string' ? proposal.payload.appearanceKey : requireDefaultAppearanceKey(character),
            'main',
            'chat',
            typeof proposal.payload.instruction === 'string' ? proposal.payload.instruction : undefined,
            true,
            isImageModelKey(proposal.payload.model) ? proposal.payload.model : undefined,
            { traceId: traceId ?? undefined, onJob: observeGeneration },
          )
          if (receipt?.status === 'failed' || receipt?.status === 'timed_out') return false
          return true
        }
        const receipt = await useArtistStore
          .getState()
          .generateCharacterAllViews(characterId, typeof proposal.payload.appearanceKey === 'string' ? proposal.payload.appearanceKey : requireDefaultAppearanceKey(character), 'chat', typeof proposal.payload.instruction === 'string' ? proposal.payload.instruction : undefined, isImageModelKey(proposal.payload.model) ? proposal.payload.model : undefined, {
            traceId: traceId ?? undefined,
            onJob: observeGeneration,
          })
        if (receipt?.status === 'failed' || receipt?.status === 'timed_out') return false
      } else if (proposal.kind === 'artistRegenerateProp') {
        // D7(2026-11-22): 승인한 소품 그림 다시 그리기 — 카드 · 창의 [다시 그리기]와 같은 창구(그림은 무료, 그림 동시 자리만 쓴다).
        const propId = proposal.payload.propId
        if (typeof propId !== 'string') throw new Error('propId missing')
        if (!useArtistStore.getState().propAssets.some((prop) => prop.propId === propId)) throw new Error(`Prop ${propId} was not found`)
        const outcome = await useArtistStore.getState().generateProp(propId, 'chat', {
          instruction: typeof proposal.payload.instruction === 'string' ? proposal.payload.instruction : undefined,
          model: isImageModelKey(proposal.payload.model) ? proposal.payload.model : undefined,
          safeMode: proposal.payload.safeMode === true,
          traceId: traceId ?? undefined,
          onJob: observeGeneration,
        })
        if (outcome === 'failed' || outcome === 'quota') return false
      } else if (proposal.kind === 'artistRegenerateWorldAsset') {
        const locationId = proposal.payload.locationId
        if (typeof locationId !== 'string') throw new Error('locationId missing')
        const appearanceKey = proposal.payload.appearanceKey
        const worldModel = isImageModelKey(proposal.payload.model) ? proposal.payload.model : undefined
        const worldSafe = proposal.payload.safeMode === true
        if (typeof appearanceKey === 'string' && appearanceKey !== 'default') {
          const world = useArtistStore.getState().worldAssets.find(asset => asset.locationId === locationId)
          if (!world?.appearances?.some(appearance => appearance.appearanceKey === appearanceKey)) {
            throw new Error(`Appearance ${appearanceKey} was not found for location ${locationId}`)
          }
          await useArtistStore.getState().generateWorldShot(locationId, 'wideShot', undefined, 'chat', worldModel, { appearanceKey, ...(worldSafe ? { safeMode: true } : {}), traceId: traceId ?? undefined, onJob: observeGeneration })
        } else if (worldModel || worldSafe) {
          // 모델 지정·안전 모드는 배경 팝업과 같은 generateWorldShot 경로로 기본 모습을 다시 그린다.
          await useArtistStore.getState().generateWorldShot(locationId, 'wideShot', undefined, 'chat', worldModel, { appearanceKey: 'default', ...(worldSafe ? { safeMode: true } : {}), traceId: traceId ?? undefined, onJob: observeGeneration })
        } else {
          await useArtistStore.getState().generateWorldAsset(locationId, 'chat', {
            traceId: traceId ?? undefined,
            onJob: observeGeneration,
          })
        }
      } else if (proposal.kind === 'artistDeleteAppearance' || proposal.kind === 'artistDeleteLocationAppearance') {
        const appearanceKey = proposal.payload.appearanceKey
        if (typeof appearanceKey !== 'string') throw new Error('appearanceKey missing')
        if (proposal.kind === 'artistDeleteAppearance') {
          const characterId = proposal.payload.characterId
          if (typeof characterId !== 'string') throw new Error('characterId missing')
          const character = useArtistStore.getState().characterAssets.find((c) => c.characterId === characterId)
          const appearance = character?.appearances.find((a) => a.appearanceKey === appearanceKey)
          if (!character || !appearance) throw new Error(translate(contentLocale(), 'The appearance to delete was not found.'))
          if (appearance.isDefault) throw new Error(translate(contentLocale(), 'The default appearance cannot be deleted.'))
          await useArtistStore.getState().deleteAppearance(characterId, appearanceKey)
        } else {
          const locationId = proposal.payload.locationId
          if (typeof locationId !== 'string') throw new Error('locationId missing')
          const world = useArtistStore.getState().worldAssets.find((w) => w.locationId === locationId)
          if (!world?.appearances?.some((a) => a.appearanceKey === appearanceKey)) throw new Error(translate(contentLocale(), 'The appearance to delete was not found.'))
          await useArtistStore.getState().deleteLocationAppearance(locationId, appearanceKey)
        }
        if (!isCurrentSession()) return false
        speak(`${proposal.target}: ${translate(contentLocale(), 'Deleted the appearance "{label}".', { label: String(proposal.payload.label ?? appearanceKey) })}`)
        patchTrace({ appliedCount: 1, pendingProposal: false })
        return true
      } else if (proposal.kind === 'artistCreateAppearance') {
        const { characterId, label, appearance, narrativeTime } = proposal.payload as {
          characterId?: unknown
          label?: unknown
          appearance?: unknown
          narrativeTime?: unknown
        }
        if (typeof characterId !== 'string' || typeof label !== 'string' || typeof appearance !== 'string') {
          throw new Error('appearance creation payload missing')
        }
        const time = narrativeTime === 'past' || narrativeTime === 'present' || narrativeTime === 'future' ? narrativeTime : undefined
        // 승인 뒤: 행 추가 → 이미지 자동 생성(기본 모습 얼굴 참조, 잡 귀속 chat).
        const key = await useArtistStore.getState().createAppearance(characterId, label, appearance, time, {
          generate: true, actor: 'chat', traceId: traceId ?? undefined, onJob: observeGeneration,
          onCreated: (appearanceKey) => {
            proposal.kind = 'artistRegenerateCharacterView'
            proposal.payload = { characterId, appearanceKey, view: 'main' }
            saveRemaining()
          },
        })
        if (!key) { proposal.submissionUncertain = false; throw new Error(translate(contentLocale(), 'Could not start')) }
      } else if (proposal.kind === 'artistCreateLocationAppearance') {
        const { locationId, label, visualDescription, narrativeTime } = proposal.payload as {
          locationId?: unknown
          label?: unknown
          visualDescription?: unknown
          narrativeTime?: unknown
        }
        if (typeof locationId !== 'string' || typeof label !== 'string' || typeof visualDescription !== 'string') {
          throw new Error('location appearance creation payload missing')
        }
        const time = narrativeTime === 'past' || narrativeTime === 'present' || narrativeTime === 'future' ? narrativeTime : undefined
        const key = await useArtistStore.getState().createLocationAppearance(locationId, label, visualDescription, time, {
          generate: true, actor: 'chat', traceId: traceId ?? undefined, onJob: observeGeneration,
          onCreated: (appearanceKey) => {
            proposal.kind = 'artistRegenerateWorldAsset'
            proposal.payload = { locationId, appearanceKey }
            saveRemaining()
          },
        })
        if (!key) { proposal.submissionUncertain = false; throw new Error(translate(contentLocale(), 'Could not start')) }
      } else if (proposal.kind === 'directorTextEdit') {
        // 오너 2026-11-14 9번 — Lumi 가 고친 글은 전 · 후를 본 뒤 [적용]해야 바뀐다. 그새 사람이 그 글을 고쳤으면 옛 글 기준의 수정안으로 덮지 않는다.
        const edits = Array.isArray(proposal.payload.edits) ? (proposal.payload.edits as DirectorTextEdit[]) : []
        if (edits.length === 0) throw new Error('text edits missing')
        const canvas = useDirectorCanvasStore.getState()
        const stale = edits.some((edit) => {
          const node = canvas.nodes.find((item) => item.id === edit.nodeId)
          return !node || currentDirectorText(node, edit.field) !== edit.before
        })
        if (stale) {
          speak(translate(contentLocale(), 'The text changed since Lumi suggested this. Please ask again.'))
          return false
        }
        const patches = new Map<string, { kind: DirectorTextEdit['kind']; patch: Record<string, string> }>()
        for (const edit of edits) {
          const entry = patches.get(edit.nodeId) ?? { kind: edit.kind, patch: {} }
          entry.patch[edit.field] = edit.after
          patches.set(edit.nodeId, entry)
        }
        const textUpdates = [...patches].map(([id, { kind, patch }]) =>
          (kind === 'shot' ? { type: 'updateShot', id, patch } : { type: 'updateScene', id, patch }) as DirectorCanvasUpdate,
        )
        const applied = canvas.applyUpdates(textUpdates)
        if (applied.applied === 0) throw new Error('no text edits could apply')
        speak(translate(contentLocale(), 'Applied the text.'))
        // 같은 답에서 이 글을 기다리던 그림 · 영상 — 바뀐 글로 지금 만든다(검토 b 보통 1).
        const held = proposal.payload.then as HeldDirectorWork | undefined
        if (held && projectId) await runHeldDirectorWork(held, { projectId, traceId: proposal.traceId, say: speak, onJob: observeGeneration, isCurrent: isCurrentSession })
      } else if (proposal.kind === 'directorGenerateStoryboardImage') {
        if (proposal.payload.projectId && proposal.payload.projectId !== useProjectStore.getState().projectId) {
          throw new Error(translate(contentLocale(), 'This approval belongs to a different project. Please request it again.'))
        }
        const payloadUpdates = proposal.payload.updates
        if (!Array.isArray(payloadUpdates) || payloadUpdates.length === 0) {
          throw new Error('storyboard image updates missing')
        }
        const updates: DirectorCanvasUpdate[] = payloadUpdates.map((update) => {
          if (
            !update ||
            typeof update !== 'object' ||
            Array.isArray(update) ||
            (update as Record<string, unknown>).type !== 'generateImage' ||
            !Object.keys(update).every((key) => key === 'type' || key === 'id') ||
            ('id' in update &&
              (typeof (update as Record<string, unknown>).id !== 'string' ||
                !(update as Record<string, string>).id.trim()))
          ) {
            throw new Error('invalid storyboard image update')
          }
          const id = (update as Record<string, unknown>).id
          return typeof id === 'string' ? { type: 'generateImage', id } : { type: 'generateImage' }
        })
        const result = useDirectorCanvasStore.getState().applyUpdates(updates, {
          traceId: traceId ?? undefined,
          onJob: observeGeneration,
        })
        if (result.applied === 0) {
          throw new Error('no storyboard image updates could run')
        }
      } else if (proposal.kind === 'directorGenerateVideoBatch') {
        // 약속 E3: 승인 = 버튼과 똑같이 runVideoBatch — 카드에 적힌 "만들 수 있는 수"(limit)만 요청한다.
        const pid = useDirectorCanvasStore.getState().projectId
        if (!pid) throw new Error('director project missing')
        const limit = typeof proposal.payload.limit === 'number' ? proposal.payload.limit : undefined
        if (limit === 0) {
          throw new Error(translate(contentLocale(), 'No videos can be made until you add Takes.'))
        }
        const [{ runVideoBatch, eligibleVideoBatchShotIds }, { buildVideoBatchInputs }] = await Promise.all([
          import('@/lib/director/video-batch-client'),
          import('@/lib/director/video-batch-inputs'),
        ])
        if (typeof proposal.payload.inputSignature === 'string') {
          const nodes = useDirectorCanvasStore.getState().nodes
          const eligible = eligibleVideoBatchShotIds(nodes)
          const currentSignature = JSON.stringify({ projectId: pid, eligible, inputs: buildVideoBatchInputs(pid, nodes, eligible) })
          if (proposal.payload.inputSignature !== currentSignature) {
            throw new Error(translate(contentLocale(), 'Video targets or settings have changed since this approval was shown. Please request a new approval.'))
          }
        }
        const outcome = await runVideoBatch(pid, { onJob: observeGeneration, limit })
        if (outcome.total === 0) {
          throw new Error(translate(contentLocale(), 'Every shot already has a video or one in progress.'))
        }
      } else if (proposal.kind === 'writerShrinkDialogue') {
        const shotId = proposal.payload.shotId
        const dialogueLines = proposal.payload.dialogueLines
        if (typeof shotId !== 'string' || !Array.isArray(dialogueLines)) {
          throw new Error('dialogue shrink payload missing')
        }
        useWriterStore
          .getState()
          .updateShot(shotId, { dialogueLines: dialogueLines as DialogueLine[] })
      }
      return true
    } catch (err) {
      patchTrace({
        pendingProposal: false,
        generationStatus: 'failed',
        error: err instanceof Error ? err.message : 'Failed to run the proposal',
      })
      speak(translate(contentLocale(), '{target}: {status}{reason}', {
        target: proposal.target, status: translate(contentLocale(), proposal.jobIds?.length ? 'Generation failed' : 'Could not start'),
        reason: ` — ${err instanceof Error ? err.message : translate(contentLocale(), 'Unknown error')}`,
      }))
      if (!isCurrentSession()) return false
      set({
        error:
          err instanceof Error
            ? err.message
            : translate(contentLocale(), 'Failed to run the proposal'),
      })
      return false
    }
    }
    let allSucceeded = true
    const executions: Promise<boolean>[] = []
    for (const item of items) {
      if (!isCurrentSession()) { allSucceeded = false; break }
      if (get().cancelledProposalIds.includes(proposal.id)) { allSucceeded = false; break }
      let accepted!: () => void
      const submitted = new Promise<void>(resolve => { accepted = resolve })
      const run = (async () => {
        // 각 작업의 완료 관찰은 해당 인물에 고정한다. 첫 이미지가 큐에 들어가면
        // 완성까지 기다리지 않고 다음 인물도 접수하되, 접수 전 취소·프로젝트 전환은 지킨다.
        let itemReceipt: GenerationJobReceipt | null = null
        const ok = await execute(item, receipt => {
          itemReceipt = receipt
          recordGeneration(item, receipt)
          if (item.stage === 'artist' && receipt.jobId) accepted()
        })
        const receipt = itemReceipt as GenerationJobReceipt | null
        const succeeded = ok && (!receipt || !['failed', 'timed_out', 'skipped'].includes(receipt.status))
        if (succeeded) {
          item.submissionUncertain = false
          const index = remaining.indexOf(item)
          if (index >= 0) remaining.splice(index, 1)
          // 삭제는 실행부가 "삭제했어요"를 직접 말한다. 생성이 아닌데 '진행 중'으로 안내하지 않는다.
          if (!receipt && item.stage === 'artist' && !/^artistDelete/.test(item.kind)) speak(translate(contentLocale(), '{target}: {status}{reason}', {
            target: item.target, status: translate(contentLocale(), /^artistSource/.test(item.kind) ? 'Completed' : 'In progress'), reason: '',
          }))
        }
        saveRemaining()
        return succeeded
      })()
      executions.push(run)
      await Promise.race([run, submitted])
    }
    const results = await Promise.all(executions)
    set(state => ({ executingProposalIds: state.executingProposalIds.filter(id => id !== proposal.id) }))
    const succeeded = isCurrentSession() && allSucceeded && results.every(Boolean)
    const continuation = proposal.payload.workflowContinuation as { projectId?: string; targetStage?: string; message?: string; traceId?: string } | undefined
    if (succeeded && continuation?.projectId === projectId && typeof continuation.message === 'string' && ['writer', 'artist'].includes(continuation.targetStage ?? '') &&
      ![get().pendingProposal, ...get().deferredProposals].some(p => p?.traceId === continuation.traceId)) {
      const workflow = createStudioWorkflow({ projectId: projectId!, stage: proposal.stage, message: continuation.message, signal: new AbortController().signal, isCurrent: isCurrentSession, requiresEdit: false, outcomes: () => [],
        navigate: async target => { set({ workflowNavigation: { projectId: projectId!, stage: target }, pendingNavigatePath: withDemoShare(`/studio/${target}?projectId=${encodeURIComponent(projectId!)}`) });return { status: 'navigation_requested' } },
        handoff: async () => {
          const next = createPendingProposal({ stage: 'producer', kind: 'producerWriterInitialHandoff', target: 'Writer', action: translate(contentLocale(), 'Invite Writer'), impact: [translate(contentLocale(), 'Nothing runs until you approve.'), translate(contentLocale(), 'Once handed over, Producer is locked. Changes after that need a new project.')], payload: {} })
          next.projectId = projectId!
          return get().offerPendingProposal(next) ? { status: 'approval_required' } : { status: 'blocked' }
        },
      })
      const call: ToolCall = { type: 'tool_use', id: `approved-move:${proposal.id}`, name: 'project_workflow', input: { action: 'handoff', targetStage: continuation.targetStage } }
      const result = await workflow(call)
      if (isCurrentSession()) speak(chatToolReceipt([{ call, result }], contentLocale() === 'ko'))
    }
    return succeeded
  },

  // 백그라운드 생성 완료 통지 (Phase 2). 유저가 *다른* stage에 있을 때만 알린다(보고 있으면 불필요).
  //   배지는 매번 bump(가벼운 카운트), 채팅 메시지는 stage당 10초 스로틀(배치 스팸 방지).
  notifyCompletion: (stage, label) => {
    const currentStage = useProjectStore.getState().currentStage
    if (currentStage === stage) return // 이미 해당 stage를 보고 있음 → 알림 불필요

    // 배지는 더 이상 여기서 올리지 않는다(약속 D3) — 사이드바가 서버 완료 기록에서 파생한다(lib/stage-seen).
    // 완료 줄은 한 건에 한 줄(약속 D11·D13): 저장본은 건별로 남기고 화면이 연속된 줄을 스택으로 합친다 —
    //   새로고침해도 같은 규칙으로 합쳐지고, 사이에 다른 대화가 끼면 새 줄이 시작된다(D12).
    const key = completionKey(stage, label)
    const existing = pendingCompletions[key]
    if (existing) clearTimeout(existing.timer)
    delete pendingCompletions[key]
    pendingCompletions[key] = { count: 1, timer: setTimeout(() => flushCompletion(stage, label), 0) }
  },

  // 생성 트리거 실패 통지(#double-fire 2026-07-31) — 방금 누른 버튼의 즉답이므로 완료 통지와
  //   달리 코얼레싱하지 않고 바로 띄우고, 보고 있는 stage 여도 띄운다(사용자가 결과를 기다리는 중).
  //   다만 같은 문구가 연속으로 쌓이는 것은 막는다 — 일괄 생성이 같은 사유로 무더기 실패할 때
  //   채팅이 같은 줄로 도배되는 것을 피한다.
  notifyActionError: (stage, label, message) => {
    const trimmed = message.trim()
    // ⚠ prefix 는 상태 행 판별(chat-blocks.classifyChatMessage)이 읽는 고정 마커다 — 번역 밖에 둔다.
    const locale = contentLocale()
    get().notifyIssue(
      stage,
      `⚠ ${translate(locale, "Couldn't start {label} generation: {message}", {
        label,
        message: trimmed || translate(locale, 'Unknown error'),
      })}`,
    )
  },

  notifyIssue: (stage, content) => {
    // 같은 문구 연속 중복 방지 — 병렬 생성이 같은 사유로 무더기 실패하면 스레드가 도배된다.
    const last = get().messages[get().messages.length - 1]
    if (last && last.role === 'model' && last.content === content) return
    set((state) => ({
      messages: [...state.messages, { id: makeId(), stage, role: 'model', content }],
    }))
    const projectId = useProjectStore.getState().projectId
    if (projectId) saveChatMessage(projectId, stage, 'model', content)
  },

  // stage 진입 시 배지 클리어 (studio layout에서 호출).
  clearStageBadge: (stage) =>
    set((state) => {
      if (!state.stageBadges[stage]) return state
      const next = { ...state.stageBadges }
      delete next[stage]
      return { stageBadges: next }
    }),

  clearError: () => set({ error: null }),

  reset: () => {
    // 읽어 둔 지금 프로젝트의 채팅 기억을 비우는 것(늦은 비우기)이면 다시 읽기 전까지 그 프로젝트 기억 저장을 막는다.
    const current = useProjectStore.getState().projectId
    if (conversationProjectId && conversationProjectId === current) wipedConversationProjectId = current
    conversationProjectId = null
    chatSession += 1
    sceneStoryRequests.clear()
    announcedTreatments.clear()
    settledUnchangedProposals.clear()
    // 프로젝트 전환 시 진행 중인 완료-코얼레싱 타이머/누적도 비운다.
    for (const k of Object.keys(pendingCompletions)) {
      clearTimeout(pendingCompletions[k].timer)
      delete pendingCompletions[k]
    }
    // 진행 중인 응답도 끊는다 — 이전 프로젝트의 답이 새 프로젝트 스레드에 꽂히면 안 된다.
    activeGeneration?.abort()
    activeGeneration = null
    set({
      messages: [],
      loading: false,
      sceneStoryEdit: null,
      sceneStoryRefresh: 0,
      sceneStoryProposalPending: null,
      reviseRefused: null,
      sceneStoryResolved: null,
      sceneStoryResolving: null,
      proseConfirmDeclined: null,
      sceneStoryVariantPreview: null,
      recoveryProgress: null,
      error: null,
      lastTrace: null,
      suggestion: null,
      pendingProposal: null,
      scriptPreserveHeld: null,
      imageRoleGate: null,
      imageBatchGate: null,
      creationPlanFor: null,
      comicRetry: null,
      comicStyleGate: null,
      comicRewriteGate: null,
      startComicStyleGate: null,
      styleAttachmentGate: null,
      directorVideoAsk: null,
      directorVideoFixIntent: null,
      styleSettingFor: null,
      boardBusy: null,
      deferredProposals: [],
      deferredSuggestions: [],
      recordedSuggestionIds: [],
      executingProposalIds: [],
      cancelledProposalIds: [],
      dismissedSuggestionIds: [],
      stageBadges: {},
      directorHandoff: null,
      handoffConfirm: null,
      pendingNavigatePath: null,
      workflowNavigation: null,
      messagesLoadedProjectId: null,
    })
  },
}))

// 산문 확정 창이 열리면 채팅에 떠 있던 "다음 단계로 넘어갈까요?" 단추는 내린다(디자이너 QA 1차 #08) — 같은 질문을 두 곳에 띄우지 않는다.
//   창을 여는 곳이 여럿이라(채팅 넘김 말 · 다음 단계 버튼 · [브레이크다운하기]) 여는 쪽마다 고치지 않고 창이 열리는 순간을 본다.
useWriterRoomStore.subscribe((room, before) => {
  if (!room.confirmOpen || before.confirmOpen) return
  const chat = useGlobalChatStore.getState()
  if (chat.suggestion?.action?.kind === 'writerNext') chat.dismissSuggestion({ implicit: true })
})
