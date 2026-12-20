// Stepwise 파이프라인 엔진 (서버리스 웹훅 체이닝).
//
// pipeline/index.ts 의 _runPipelineInner 데이터 흐름을 그대로 미러링하되,
//   - 입력을 state(jsonb) 객체에서 읽고
//   - 한 step 당 한 stage(시간 예산 내면 빠른 stage 몇 개)만 실행
//   - 매 stage 후 state 를 writer_runs 에 체크포인트
// 한다. 각 step 은 별도 서버리스 인스턴스라 메모리/파일이 공유되지 않으므로 state 가 유일한 캐리어.
//
// runPipeline(로컬, 파일 캐시 resume)과 별개 경로 — 그쪽 로직은 건드리지 않는다.
import { PipelineLogger } from '@/lib/writer/logger';
import { pauseAfterStep } from './pause';
import { runDramaturgySafe } from '@/lib/writer/pipeline/stages/s0_dramaturgy';
import { runNarrativeStructure } from '@/lib/writer/pipeline/stages/s1_structure';
import { runScenes, mergeOpenCast, mergeOpenWorld, normalizeSceneLocations } from '@/lib/writer/pipeline/stages/s3_scenes';
import { runStructureScenesMerged } from '@/lib/writer/pipeline/stages/s1s3_merged';
import { runStoryCheck } from '@/lib/writer/pipeline/stages/c_validation_1';
import { runVisualIdentity } from '@/lib/writer/pipeline/stages/v0_visual';
import { runActVisualArc } from '@/lib/writer/pipeline/stages/v1_act_arc';
import { runV2Design } from '@/lib/writer/pipeline/stages/v2_design';
import { runSceneCinematography } from '@/lib/writer/pipeline/stages/v3_scene_plan';
import { runDecoupage, runtimeFitCap } from '@/lib/writer/pipeline/stages/decoupage';
import { runSceneStage } from '@/lib/writer/pipeline/stages/v3s_stage';
import { isFlagOn } from '@/lib/flags';
import { runShotDesign } from '@/lib/writer/pipeline/stages/v4_shots';
import { runShotCheck, type ShotCheckChunkProgress } from '@/lib/writer/pipeline/stages/c_application_2';
import { runRenderPrompts } from '@/lib/writer/pipeline/stages/v5_prompts';
import { renderPromptLlmCalls } from '@/lib/writer/pipeline/util/render_prompt_extract';
import { chunksShotCheck, shotCheckEstMs } from '@/lib/writer/pipeline/shotcheck-policy';
import { runDialogue, toDialogueTrack, type DialogueProgress } from '@/lib/writer/pipeline/stages/dialogue';
// #script-preserve 2026-09-17: 대본 보존 — 씬·대사를 LLM 으로 다시 쓰지 않고 대본에서 옮긴다(tests/writer/script-preserve-steps.test.ts).
import { preservedScript, scenesFromScript, annotateScriptScenes, dialogueTrackFromScript, mergeScriptSpeakers } from '@/lib/writer/script/preserve';
import { translatePreservedDialogue } from '@/lib/writer/script/translate-dialogue';
import { translateDialogueLines } from '@/lib/writer/pipeline/stages/translate-dialogue-llm';
import { makeScriptSceneAnnotator } from '@/lib/writer/script/annotate';
import { inferSceneCinematographyFromShots } from '@/lib/writer/pipeline/util/infer_v3';
import { persistDesignTokens } from '@/lib/writer/pipeline/util/persist_design_tokens';
import { persistAssetsToDb, persistShotsToDb, persistSceneStagesToDb, persistSceneLedgersToDb } from '@/lib/writer/pipeline/util/persist_manifest';
import { triggerAssetDrafts } from '@/lib/artist/draft-trigger';
import { pickKeyProps, type KeyPropsOutcome } from '@/lib/writer/pipeline/stages/key_props';
import { isCompactDepth } from '@/lib/writer/types/pipeline';
import { analyzeSceneActionBudget } from '@/lib/writer/pipeline/validators/action_budget';
import { resolveModels, resolveSkip, emptyC1Report } from '@/lib/writer/pipeline';
import { isRetiredV2Run } from '@/lib/writer/engine';
import {
  getActiveRun,
  saveRunState,
  markCompleted,
  markFailed,
  markAwaiting,
  advanceProjectStageAfterWriter,
  type WriterRunStateBase,
  type WriterErrorDetail,
} from '@/lib/writer/run-store';
import { runMayBeAlive } from '@/lib/writer/run-alive';
import { getPendingRawCalls, getUsageTotals } from '@/lib/writer/llm/raw_collector';
import { recordWriterObservabilityEvent } from '@/lib/writer/debug-events';
import {
  classifyStageError,
  shouldAutoRetry,
  AUTO_RETRY_PER_STAGE,
  NET_RETRY_CAP,
  netBackoffMs,
} from '@/lib/writer/pipeline/stage-errors';
import type {
  PipelineInput,
  SceneCinematography,
  SceneLedger,
  SceneStage,
  ValidationIssue,
  Genre,
  Dramaturgy,
  NarrativeStructure,
  Characters,
  BackgroundContract,
  Scenes,
  StoryCheckReport,
  ActVisualArc,
  VisualIdentity,
  CharacterVisual,
  WorldVisual,
  ShotDesign,
  DecoupagePlan,
  SceneDecoupage,
  ShotSequence,
  ShotCheckReport,
  RenderPromptsOutput,
  DialogueTrack,
} from '@/lib/writer/types/pipeline';

// =====================================================================
// state 모델: _runPipelineInner 의 모든 중간 산출물을 누적한다.
// =====================================================================
export interface WriterRunState extends WriterRunStateBase {
  input: PipelineInput;

  // (V2 의미 단위 결과 v2Package 칸은 2026-12-01 V2 엔진과 함께 지웠다 — 예전 V2 실행 기록에만 남아 있고 읽지 않는다.)

  // #s3-gate: 씬 게이트 확정 플래그 + 수정 요청 누적(개정 시 scenes/storyCheck 를 지워 s3 재실행).
  _gateConfirmed?: boolean;
  /** 그림체 분석이 도는 동안이라 v2Design 의 Artist 초안을 미뤘다(2026-10-10) — Writer 가 끝날 때 한 번 더 챙긴다. */
  _artistDeferred?: boolean;
  /** [만들기] 때 중요한 소품 고르기 결과(D7 오너 E5 2026-11-22) — v2Design 앞에서 더한 소품 · 버린 까닭 · 실패. */
  keyProps?: KeyPropsOutcome;
  /** 리뉴얼 1차: Artist 에서 [완료하기]를 눌렀다 — 인물 · 배경 디자인 뒤 멈춤(awaiting_artist)을 지나 씬 · 샷을 나눈다. */
  _artistCompleted?: boolean;
  /** 리뉴얼 1차: Writer 에서 [브레이크다운하기]로 산문을 확정했다 — 산문은 잠기고 다시 쓰기 · 직접 저장을 받지 않는다(prose-confirm). */
  _proseLocked?: boolean;
  /** 리뉴얼 1차: 지금 산문의 아이디어 소재(마지막으로 적용한 다시 쓰기 조건). 없으면 그대로(keep). */
  _proseSeed?: import('@/lib/writer/prose-conditions').ProseSeed;
  _sceneRevisionNotes?: string[];
  /** 산문 재점검으로 합친 인물(사라진 번호 → 남는 번호, 2026-11-10 B1). 대본 그대로 쓰기의 대사는 [만들기] 뒤 대본에서 다시 옮기므로
   *  합친 쪽 이름으로 적힌 대사를 남는 인물의 대사로 바꾼다(breakdown-recheck mergeCharacterInto 가 적는다). */
  _mergedCharacters?: Record<string, string>;
  /** 개정 요청 당시의 씬 초안. 재시도에도 같은 본문을 다듬기 위한 실행 입력이며 다음 개정에서 교체한다. */
  _sceneRevisionSource?: Scenes;
  _sceneStoryProposal?: import('@/lib/producer/scene-story-proposal').SceneStoryProposal;
  /** 원문 저장 때만 바뀌는 버전. AI 수정안의 상태 변화와 직접 편집을 분리한다. */
  _sceneStoryVersion?: string;
  /** 다시 쓰기 안을 적용하기 직전의 트리트먼트(2026-10-02 시안 v04 "되돌리기 · 이전 산문으로").
   *  storyVersion 이 지금 원문 버전과 같을 때만 되돌린다 — 적용 뒤 직접 고쳤으면 되돌리지 않는다. */
  _sceneStoryUndo?: {
    id: string;
    label: string;
    storyVersion: string;
    scenes: Scenes;
    dramaturgy?: Dramaturgy | null;
    narrativeStructure?: NarrativeStructure;
    characters?: Characters;
    world?: BackgroundContract;
    revisionNotes?: string[];
    /** 조건으로 다시 쓴 안을 적용했을 때만 — 되돌리면 산문을 쓴 조건(입력 길이 · 장르 · 소재)도 돌아간다. */
    input?: PipelineInput;
    genre?: Genre;
    proseSeed?: import('@/lib/writer/prose-conditions').ProseSeed;
  };

  // Story 축
  genre?: Genre;
  /** s0.5 드라마투르그 — s1(CDQ 후보)·s3(무대 후보) 의 참고 재료. 스토리 원천은 불변. */
  dramaturgy?: Dramaturgy | null; // null = 실패 흡수(배지) — 재료 없이 진행 (s0_dramaturgy 흡수 래퍼)
  narrativeStructure?: NarrativeStructure;
  characters?: Characters;
  world?: BackgroundContract;        // s2 월드/세팅 seed (producer background) — V축 재설계
  scenes?: Scenes;
  storyCheck?: StoryCheckReport;

  // Visual 축
  visualIdentity?: VisualIdentity;   // v0 (format+style)
  actVisualArc?: ActVisualArc;       // v1 (막별 비주얼 아크)
  characterVisual?: CharacterVisual; // v2 (인물 비주얼)
  worldVisual?: WorldVisual;         // v2 (월드 비주얼)
  sceneCinematography?: SceneCinematography[];
  sceneBudgetIssues?: ValidationIssue[];
  /** 씬 무대(#stage 2026-09-03) — decoupage 뒤, shotDesign 앞. [] = 건너뜀(플래그 off). */
  sceneStage?: SceneStage[];
  /** sceneStage 씬 단위 부분 진행 — decoupagePartial 과 같은 계약. */
  sceneStagePartial?: SceneStage[];
  /** v4 가 무대에서 계산·검사한 이슈(축 보정·프레임 밖·상태 장부) — shotCheck 보고서·check_notes 로 합류(#ledger). */
  shotDesignIssues?: ValidationIssue[];
  /** 씬별 상태 장부(v4 결과) — scenes.stage.ledger 로 기록. */
  sceneLedger?: SceneLedger[];

  // Shot 축
  decoupage?: DecoupagePlan;
  /** decoupage 씬 단위 부분 진행(#scene-checkpoint 2026-08-09) — 씬 수 × 씬당 수십 초가 step
   *  예산(240s)을 넘던 17씬 사고의 처방. 완료 씬을 체크포인트하고 다음 step 이 이어간다.
   *  (doneSceneIds 는 scenes[].scene_id 로 파생 가능 — 별도 저장하지 않는다.) */
  decoupagePartial?: SceneDecoupage[];
  shotDesign?: ShotDesign[];
  /** shotDesign 씬 단위 부분 진행(#long-writer-run 2026-07-15) — 긴 러닝타임 프로젝트에서
   *  한 step(240s 예산) 안에 전 씬을 못 끝낼 때 완료 씬을 체크포인트하고 다음 step이 이어간다. */
  shotDesignPartial?: { doneSceneIds: string[]; shots: ShotDesign[] };
  /** 긴 작품(80샷 초과) 묶음 샷 점검의 진행 — 끝낸 묶음 결과. 다음 호출이 남은 묶음만 이어 간다(오너 2026-11-11). */
  shotCheckPartial?: ShotCheckChunkProgress;
  shotSequence?: ShotSequence;
  shotCheck?: ShotCheckReport;
  renderPrompts?: RenderPromptsOutput;

  // 샷 단위 대사 트랙(#dialogue-v4 2026-07-23) — persistShots가 shots.dialogue_lines로 매핑.
  dialogue?: DialogueTrack;
  /** dialogue 씬 단위 부분 진행 — shotDesignPartial과 동일 계약(체크포인트 후 다음 step 이어감). */
  dialoguePartial?: DialogueProgress;

  // Compact Mode (genre.depth_level 기반). sceneCinematography step 에서 확정.
  compact?: boolean;

  // shots DB 기록 완료 마커(#persist-step 2026-07-15) — persistShots step의 has 판정.
  //   persist 내부의 i18n(EN/native 파생) LLM 호출이 40s+라 renderPrompts 꼬리에서
  //   함수 수명에 잘리거나 실패해도 조용히 지나가던 것을 독립 step + 재시도로 승격.
  _shotsPersisted?: boolean;
  _persistTries?: number;

  // 재시도/타임아웃 가드 (중도 kill 시 attempt 증가분이 남는다)
  _attempt?: { stage: string; count: number };
  // #stage-retry: 자동 재시도·수동 resume 기록 — 조용한 치유 금지(F-005 교훈), 관측 가능해야 한다.
  _repairs?: Array<{ stage: string; at: string; message: string }>;
  // #error-class(오너 정책): network 무차감 재시도의 안전핀 카운터 (스테이지 완료 시 리셋).
  _netRetry?: { stage: string; count: number };
  // 단계별 소요시간 (timing pipeline). key=stage → 마지막 성공 실행의 wall-clock(ms).
  _timings?: Record<string, { ms: number; attempts: number; endedAt: string }>;
}

interface StepContext {
  logger: PipelineLogger;
  projectId: string;
  /** 이 step 인보케이션의 시간 예산(epoch ms) — 부분 진행 가능한 스테이지가 씬 사이에서 양보할 때 사용. */
  deadlineMs?: number;
}

interface WriterStep {
  key: string;
  has: (s: WriterRunState) => boolean;
  run: (s: WriterRunState, ctx: StepContext) => Promise<Partial<WriterRunState>>;
  /** 이 step 이 차지하는 진행 유닛 수(기본 1). 합성 step 이 옛 다단계를 대체할 때 진행률
   *  (total_units/completed_units) 을 하위호환으로 유지하기 위한 것 — 새 진실 아님. */
  units?: number;
}

// 레인 순차 실행 게이트(#2lane A/B) — WRITER_LANES=0 이면 Lane V→Lane D 순차. 그 외 코드 경로는 동일.
const LANES_PARALLEL = process.env.WRITER_LANES !== '0';
/** 샷 점검이 소프트 예산(240초)을 넘겨도 되는 여유 — 300초 하드 한도 전에 결과를 저장할 30초를 남긴다(검토 b 2026-11-11). */
const SHOTCHECK_OVERRUN_MS = 30_000;
/** 프롬프트 다듬기(V5)가 AI 로 프롬프트 하나를 새로 쓰는 데 드는 예상 시간 — 재기 실측(점검이 나눈 샷 2~3개)에서 넉넉히. */
const RENDER_PROMPT_CALL_MS = 10_000;

// =====================================================================
// decoupage 후 2-레인(#2lane 2026-08-10).
//   Lane V: shotDesign → shotCheck → renderPrompts / Lane D: voiceProfiles → dialogue.
//   dialogue 의 입력은 scenes(s3)+decoupage 뿐(dialogue.ts 헤더)이라 레인 V 산출물을 읽지
//   않는다 — 옛 4직렬 step 을 한 인보케이션 안에서 겹치는 합성 step 하나로 바꿨다.
//   각 레인은 자기 산출물이 이미 state 에 있으면 건너뛰므로, 예산 초과로 한쪽만 부분
//   체크포인트(shotDesignPartial / dialoguePartial)를 남겨도 다음 인보케이션이 양 레인을
//   정확히 이어받는다(진행 중 run 하위호환: state 필드명·markStage 이벤트명 모두 불변).
// =====================================================================
async function runLaneVisual(
  s: WriterRunState,
  { logger, projectId, deadlineMs }: StepContext,
): Promise<Partial<WriterRunState>> {
  const models = resolveModels(s.input);
  const compact = s.compact === true;
  const patch: Partial<WriterRunState> = {};

  let shotDesign = s.shotDesign;
  if (shotDesign === undefined) {
    const result = await runShotDesign(
      s.genre!,
      s.characters!,
      s.scenes!,
      s.visualIdentity!,   // v0 (전역 스타일)
      s.worldVisual!,      // v2 (팔레트/로케이션)
      s.characterVisual!,  // v2 (인물 의상) — character_blocking 생성용
      compact ? null : s.sceneCinematography!,
      s.decoupage!,
      '', // bridge seed 제거(E6 삭제 채택) — shotDesign 시그니처 하위호환용 빈 값
      logger,
      models.V,
      // 씬 단위 이어달리기(#long-writer-run): 이전 부분 진행 재개 + step 예산에서 양보.
      //   동시성은 decoupage 와 같은 env 노브. 미설정이면 v4_shots 자체 기본값(SHOTDESIGN_CONCURRENCY).
      {
        resume: s.shotDesignPartial ?? null,
        softDeadlineMs: deadlineMs,
        concurrency: Number(process.env.WRITER_SCENE_CONCURRENCY) || undefined,
        // #stage: 무대가 있으면 v4 가 camera_setup 을 고르고 화면 배치를 계산한다. [] / 구 state = 옛 동작.
        sceneStages: s.sceneStage?.length ? s.sceneStage : null,
      },
    );
    await logger.flushRawLlm('shotDesign');

    // 부분 진행 — 완료 씬 체크포인트만 남기고 레인 미완(has=false 유지).
    if (!result.done) {
      return { shotDesignPartial: { doneSceneIds: result.doneSceneIds, shots: result.shots } };
    }
    shotDesign = result.shots;
    patch.shotDesign = shotDesign;
    patch.shotDesignPartial = undefined; // 체크포인트 정리 (JSONB 직렬화에서 키 제거)
    // #stage/#ledger: 무대 적용·장부 이슈는 shotCheck 보고서·check_notes 로, 장부는 scenes.stage.ledger 로.
    if (result.issues?.length) patch.shotDesignIssues = result.issues;
    if (result.ledgers?.length) {
      patch.sceneLedger = result.ledgers;
      await persistSceneLedgersToDb(projectId, result.ledgers).catch((e) => {
        console.error('[writer] persistSceneLedgersToDb 실패 (best-effort 계속):', e instanceof Error ? e.message : e);
      });
    }
    // Compact mode 사후처리: shotDesign 으로부터 sceneCinematography 역추론 (다운스트림 호환).
    if (compact) patch.sceneCinematography = inferSceneCinematographyFromShots(shotDesign, s.scenes!);
  }

  let shotSequence = s.shotSequence;
  if (shotSequence === undefined || s.shotCheck === undefined) {
    // 착수 게이트(#shotcheck-gate 2026-08-11). shotCheck 는 시간 예산을 모르는 단일 콜이다
    //   (실측 87~154s, 관측 최대 278s — 씬 단위 분할은 이미 기각돼 쪼갤 수도 없다).
    //   남은 예산으로 못 끝낼 것 같으면 **착수하지 않고** 방금 만든 shotDesign 을 저장한 뒤 양보한다.
    //   고치는 사고: shotDesign 이 예산 끝에 완주 → 게이트 없이 shotCheck 착수 → 함수 수명(300s)에
    //   잘림 → patch 가 로컬 변수인 채 통째로 소실 → 다음 인보케이션이 마지막 체크포인트부터 같은
    //   유료 호출을 반복. shotDesign 은 c8 실측 134s(15씬)이고 긴 프로젝트에선 더 크다.
    //   상수는 보수적으로 — 헛되이 양보하는 비용은 step 왕복 1회(수 초)뿐이고, 잘못 착수하는 비용은
    //   수백 초의 유료 호출이다. 양보하면 다음 인보케이션이 예산 전체를 쥐고 shotCheck 를 시작한다.
    // #coverage-first 리뷰 M5: 고정 160s 는 샷 수와 무관했다 — 커버리지로 샷이 늘면 판단이 틀린다.
    //   실측(87~154s / 15~25샷, 최대 278s) 기준 샷당 6s, 바닥 160s.
    //   상한 200s(리뷰 R1): EST 가 step 예산(240s)에 닿으면 어떤 인보케이션도 착수 조건을 못 채워
    //   좀비 run(영구 paused)이 된다 — 신선한 인보케이션은 항상 시도하고 300s 하드킬·attempt 예산에 맡긴다.
    const EST_SHOTCHECK_MS = shotCheckEstMs(s.shotDesign?.length ?? 0);
    // 80샷 넘는 긴 작품은 묶음마다 착수 대기를 한다(오너 2026-11-11, shotcheck-policy.ts) — 점검 전체 대기는 건너뛴다.
    const chunked = chunksShotCheck(shotDesign.length);
    if (!chunked && deadlineMs != null && Date.now() + EST_SHOTCHECK_MS > deadlineMs) {
      console.log(
        `[writer] shotCheck 착수 보류 — 남은 예산 ${Math.round((deadlineMs - Date.now()) / 1000)}s < 예상 ${EST_SHOTCHECK_MS / 1000}s. shotDesign 체크포인트 후 다음 step 으로.`,
      );
      return patch;
    }
    const result = await runShotCheck(
      projectId,
      s.genre!,
      s.characters!,
      s.scenes!,
      s.worldVisual!,      // v2 (palette/locations) — asset 정규화용
      shotDesign,
      s.decoupage ?? null, // #p2-wiring: 표시문 소스(beat_summary) — 구 state resume 이면 null 폴백
      s.sceneBudgetIssues ?? [],
      logger,
      models.C,
      s.input.outputLocale,
      // #stage/#ledger: 방금 만든 v4 이슈(같은 인보케이션) 또는 체크포인트에서 온 이슈.
      patch.shotDesignIssues ?? s.shotDesignIssues ?? [],
      // 점검 시간 예산(검토 b 2026-11-11): 남은 예산 + 30초까지만 기다린다 — 300초 하드 한도 전에 끊어야
      //   결과(못 끝나면 "점검 생략" 경고)를 저장한다. 잘려 다음 호출이 같은 점검을 다시 사던 것을 막는다.
      //   묶음 점검(80샷 초과)은 묶음 착수 대기 기준(이 호출의 예산)과 앞 호출이 저장한 묶음 진행을 함께 넘긴다.
      {
        deadlineMs: deadlineMs != null ? deadlineMs + SHOTCHECK_OVERRUN_MS : undefined,
        ...(chunked ? { softDeadlineMs: deadlineMs, resume: s.shotCheckPartial ?? null } : {}),
      },
    );
    await logger.flushRawLlm('shotCheck');
    // 묶음 점검이 덜 끝났다 — 끝낸 묶음을 저장하고 다음 호출로 넘긴다(점검을 다시 사지 않는다).
    if (result.partial) {
      patch.shotCheckPartial = result.partial;
      return patch;
    }
    shotSequence = result.shotSequence;
    patch.shotSequence = result.shotSequence;
    patch.shotCheck = result.report;
    patch.shotCheckPartial = undefined; // 체크포인트 정리 (JSONB 직렬화에서 키 제거)
    // 점검이 끝났는데 남은 시간이 프롬프트 다듬기(AI 로 새로 쓸 프롬프트마다 약 10초)에 모자라면, 점검 결과를 저장하고
    //   다음 호출로 넘긴다 — 다음 호출은 점검을 건너뛰고 다듬기만 한다(점검을 다시 사지 않는다, 검토 b 2026-11-11).
    const estRenderMs = renderPromptLlmCalls(result.shotSequence.shots as never) * RENDER_PROMPT_CALL_MS;
    if (deadlineMs != null && s.renderPrompts === undefined && Date.now() + estRenderMs > deadlineMs) {
      console.log(
        `[writer] renderPrompts 착수 보류 — 남은 예산 ${Math.round((deadlineMs - Date.now()) / 1000)}s < 예상 ${estRenderMs / 1000}s. shotCheck 체크포인트 후 다음 step 으로.`,
      );
      return patch;
    }
  }

  if (s.renderPrompts === undefined) {
    patch.renderPrompts = await runRenderPrompts(
      shotSequence,
      s.visualIdentity!, // v0 (format) — 옛 renderFormat
      s.worldVisual!,    // v2 (palette/color_meaning) — 옛 productionDesign
      logger,
      models.V,
    );
    await logger.flushRawLlm('renderPrompts');
  }
  return patch;
}

async function runLaneDialogue(
  s: WriterRunState,
  { logger, deadlineMs }: StepContext,
): Promise<Partial<WriterRunState>> {
  if (s.dialogue !== undefined) return {};
  // #script-preserve: 대본을 보존하면 대사는 저작하지 않고 대본의 대사를 샷에 싣는다(LLM 없음).
  const preserved = preservedScript(s.input);
  if (preserved) {
    const track = dialogueTrackFromScript(mergeScriptSpeakers(preserved.doc, s._mergedCharacters), s.scenes!, s.decoupage!);
    // 원고 언어와 대사 언어가 다르면 뜻은 그대로 고른 언어로 옮긴다(2026-12-20 오너 "고른 언어로 번역"). 실패하면 원문 그대로.
    const dialogue = await translatePreservedDialogue(track, s.input.dialogueLanguage, (lines, language) => translateDialogueLines(lines, language, resolveModels(s.input).S));
    return { dialogue, dialoguePartial: undefined };
  }
  const models = resolveModels(s.input);
  // ⚠️ 씬 순차 + 글로벌 메모리 체인은 V4 품질 메커니즘(블라인드 A/B 검증) — 레인으로 분리만
  //   하고 내부는 병렬화하지 않는다. 씬 실패는 빈 대사로 흡수(runDialogue 내부 계약).
  const result = await runDialogue(
    s.input.story,
    s.genre!,
    s.characters!,
    s.scenes!,
    s.decoupage!,
    logger,
    models.S,
    { resume: s.dialoguePartial ?? null, softDeadlineMs: deadlineMs, outputLocale: s.input.outputLocale, dialogueLanguage: s.input.dialogueLanguage, inheritedVoices: s.input.inheritedVoices, series: s.input.series },
  );
  await logger.flushRawLlm('dialogue');

  if (!result.done) {
    return {
      dialoguePartial: {
        doneSceneIds: result.doneSceneIds,
        scenes: result.scenes,
        memory: result.memory,
        profiles: result.profiles,
      },
    };
  }
  return { dialogue: toDialogueTrack(result), dialoguePartial: undefined };
}

// =====================================================================
// 단계 정의 (순서 = _runPipelineInner 와 동일).
//   has  = 해당 산출물이 state 에 이미 있는가
//   run  = state 입력으로 한 stage 실행 → patch 반환
// =====================================================================
// producer-story-gate §4: s0(genre)·s2(characters) 스테이지 삭제. producer 게이트가 확정해
//   createRun 이 state.genre/state.characters 로 seed 하므로 writer 는 s1(structure)부터 수행한다.
//   (genre seed 가 없으면 narrativeStructure 의 s.genre! 에서 명시적으로 실패 — 핸드오프는 항상 seed.)
export const WRITER_STEPS: WriterStep[] = [
  {
    // s0.5 드라마투르그 — s1 앞에서 "재료"(무대 후보 + 극적 진단)를 만든다.
    //   has 에 narrativeStructure 를 함께 보는 이유(구 run 하위호환): 이 스텝이 도입되기 전에
    //   시작돼 이미 s1 을 지난 run 은 지금 와서 재료를 만들어도 쓸 곳이 없다 — 웹서치 LLM 콜을
    //   태우지 않고 조용히 건너뛴다. 새 run 은 narrativeStructure 가 비어 있으므로 정상 실행된다.
    key: 'dramaturgy',
    has: (s) => s.dramaturgy !== undefined || s.narrativeStructure !== undefined,
    run: async (s, { logger }) => {
      const models = resolveModels(s.input);
      const dramaturgy = await runDramaturgySafe(s.input, s.genre!, s.characters!, logger, models.S);
      await logger.flushRawLlm('dramaturgy');
      return { dramaturgy };
    },
  },
  {
    key: 'narrativeStructure',
    has: (s) => s.narrativeStructure !== undefined,
    run: async (s, { logger }) => {
      const models = resolveModels(s.input);
      // E13b 체크포인트 재설계: S1+S3 병합 게이트(기본 off — 프로덕션 기본은 현행 2콜).
      //   게이트 on 이면 병합 1콜로 구조+씬을 함께 산출해 narrativeStructure/scenes 두 슬롯에
      //   모두 기록한다 — 다음 루프에서 scenes step 은 has()=true 로 투명하게 skip 되고, 하류
      //   스테이지와 재실행 단위(체크포인트)는 2콜 때와 동일하게 보인다. 오픈 캐스트/월드 머지도
      //   scenes step 과 동일하게 여기서 수행(append-only, 원천 불변).
      if (process.env.WRITER_MERGE_S1S3 === '1' && !s.input.preserveScript) { // 보존 모드는 씬을 병합 생성하지 않는다
        const { narrativeStructure, scenes } = await runStructureScenesMerged(
          s.input,
          s.genre!,
          s.characters!,
          s.world,
          logger,
          models.S,
        );
        await logger.flushRawLlm('structureScenesMerged');
        const characters = mergeOpenCast(s.characters!, scenes);
        // 채택된 무대 후보의 표시명·설명 보존 — 후보 미전달 시 humanizeSlug 폴백(종전 동작).
      const world = mergeOpenWorld(s.world, scenes, s.dramaturgy?.world_inventory);
        const patch: Partial<WriterRunState> = { narrativeStructure, scenes };
        if (characters !== s.characters) patch.characters = characters;
        if (world !== s.world) patch.world = world;
        return patch;
      }
      const narrativeStructure = await runNarrativeStructure(s.input, s.genre!, logger, models.S, s.dramaturgy ?? null);
      await logger.flushRawLlm('narrativeStructure');
      return { narrativeStructure };
    },
  },
  {
    key: 'scenes',
    has: (s) => s.scenes !== undefined,
    run: async (s, { logger }) => {
      const models = resolveModels(s.input);
      // #script-preserve: 대본 보존 — 씬 순서·장소·시간·인물·비트·대사는 대본 그대로, 대본에 없는 칸(목적·감정·비대칭·요약)만 주석기가 채운다.
      //   대본으로 판별되지 않으면(보존 표시가 있어도) 종전 경로로 간다.
      const preserved = preservedScript(s.input);
      if (preserved) {
        const base = scenesFromScript(preserved.doc, { structure: s.narrativeStructure ?? null });
        const scenes = await annotateScriptScenes(base, makeScriptSceneAnnotator(models.S, logger));
        await logger.flushRawLlm('scenes');
        return { scenes };
      }
      const scenes = await runScenes(s.input, s.genre!, s.narrativeStructure!, s.characters!, s.world, logger, models.S, s._sceneRevisionNotes, s.dramaturgy ?? null, s._sceneRevisionSource);
      await logger.flushRawLlm('scenes');
      // 오픈 캐스트(§4 + V축 재설계): 전개상 필요한 인물/월드를 producer 베이스라인에 append.
      //   producer 전달값(원천)은 불변 — mergeOpen* 가 append-only(아키텍처 §5#2).
      const characters = mergeOpenCast(s.characters!, scenes);
      // 채택된 무대 후보의 표시명·설명 보존 — 후보 미전달 시 humanizeSlug 폴백(종전 동작).
      const world = mergeOpenWorld(s.world, scenes, s.dramaturgy?.world_inventory);
      const patch: Partial<WriterRunState> = { scenes };
      if (characters !== s.characters) patch.characters = characters;
      if (world !== s.world) patch.world = world;
      return patch;
    },
  },
  {
    key: 'storyCheck',
    has: (s) => s.storyCheck !== undefined,
    run: async (s, { logger }) => {
      const models = resolveModels(s.input);
      if (resolveSkip(s.input).validation1) {
        await logger.markStage('storyCheck', 'completed', { skipped: true });
        return { storyCheck: emptyC1Report() };
      }
      const storyCheck = await runStoryCheck(s.genre!, s.narrativeStructure!, s.characters!, s.scenes!, logger, models.C, s.input.outputLocale);
      await logger.flushRawLlm('storyCheck');
      return { storyCheck };
    },
  },
  {
    key: 'visualFormat',
    has: (s) => s.visualIdentity !== undefined,
    run: async (s, { logger }) => {
      const models = resolveModels(s.input);
      // 시리즈 다음 화(2026-10-27): 같은 그림체면 앞 화 색 설계가 실려 와 그림 양식을 새로 정하지 않는다(seed.ts seriesDesignInput).
      const visualIdentity = await runVisualIdentity(s.genre!, logger, models.V, s.input.styleAnchor, s.input.inheritedDesignTokens);
      await logger.flushRawLlm('visualIdentity');
      return { visualIdentity };
    },
  },
  {
    // v1 ↔ s1: 막별 비주얼 아크. 같은-계층 [s1 narrativeStructure] + 직전 v0(renderFormat/artDirection).
    //   (V축 재설계 — additive 도입. 현재 하류 미소비, 후속 푸시에서 v2/v3가 consume.)
    key: 'actVisualArc',
    has: (s) => s.actVisualArc !== undefined,
    run: async (s, { logger }) => {
      const models = resolveModels(s.input);
      const actVisualArc = await runActVisualArc(
        s.narrativeStructure!,
        s.visualIdentity!, // v0 번들 (format+style) — coarse-to-fine 직전 단계
        logger,
        models.V,
      );
      await logger.flushRawLlm('actVisualArc');
      return { actVisualArc };
    },
  },
  {
    // v2 ↔ s2: 비주얼 디자인 (인물/월드). native 생성 — [v0 스타일]+[v1 아크]+[s2 chars/world]+[seed.v2].
    //   옛 productionDesign+derive shim 대체 (V축 재설계). char/world visual 을 직접 산출.
    key: 'v2Design',
    has: (s) => s.characterVisual !== undefined && s.worldVisual !== undefined,
    run: async (s, { logger, projectId }) => {
      const models = resolveModels(s.input);
      // 대본 그대로(2026-11-10 B1): 대본의 장면 머리 장소가 배경이다. 씬 단계가 장소 목록을 쌓지 않아(대본에서 씬을 옮길 뿐) [만들기]가
      //   배경 0개로 디자인했다. 산문 초안 · 재점검 목록과 같은 규칙(씬에 적힌 장소)으로 목록에 없는 장면 장소를 더한다.
      //   Producer 에서 고친 카드(이름 · 설명)는 그대로 두고, 이야기 엔진이 지은 장소 후보는 넣지 않는다(대본에 없는 이름).
      const keep = !!preservedScript(s.input) && !!s.scenes;
      const world = keep ? mergeOpenWorld(s.world, s.scenes!) : s.world;
      // 대소문자만 다른 장면 장소("BUS STOP" · "Bus Stop")는 같은 배경 번호로 맞춘다(검토 c 낮음 5). 그림 참조 · Director 는 장소를 글자 그대로 비교한다.
      const placedScenes = keep && world ? normalizeSceneLocations(s.scenes!, world) : s.scenes;
      // 중요한 소품 고르기(D7 오너 E5 2026-11-22) — 디자인 바로 앞. 고른 소품은 사물 캐스트로 더하고 나오는 장면 등장 목록에 잇는다 →
      //   그 뒤는 Producer 사물 카드와 같은 길(디자인 · props 행 · 서버 첫 그림 · 샷 소품 칸 id). 실패해도 소품 없이 이어 간다.
      const picked = await pickKeyProps({
        characters: s.characters!,
        scenes: placedScenes,
        world,
        story: s.input.story,
        locale: s.input.outputLocale,
        logger,
        axis: models.V,
        projectId,
      });
      const characters = picked.characters ?? s.characters!;
      const scenes = picked.scenes ?? placedScenes;
      const { characterVisual, worldVisual } = await runV2Design(
        s.visualIdentity!,                    // v0 전역 스타일 루트
        s.actVisualArc!,                      // v1 막별 아크 (v-체인 상속)
        characters,                           // s2 인물 (+ [만들기] 때 고른 소품)
        world,                                // s2 월드 (producer + 오픈캐스트, 대본 그대로면 + 장면 장소)
        '',                                    // bridge seed 제거(E6 삭제 채택) — v2Design 시그니처 하위호환용 빈 값
        logger,
        models.V,
        s.input.outputLocale,
        // 로케이션 디자인이 씬의 시간대 · 날씨를 따르고, 시리즈는 앞 화와 같은 세계 · 같은 색으로(2026-10-27).
        {
          scenes: scenes?.scenes,
          series: s.input.series,
          looks: s.input.inheritedLooks,
          designTokens: s.input.inheritedDesignTokens,
        },
      );
      await logger.flushRawLlm('v2Design');

      // v2 직후 → 전역 디자인 토큰 + Tier 1 에셋(characters/locations/scenes)을 DB 기록.
      //   design_tokens 는 이미지 초안의 hard gate 이므로 실패를 흡수하지 않는다(실패 → writer rerun).
      //   assets persist 는 기존처럼 best-effort, 이후 writer 가 v2Design 확인점에서 producer-origin drafts 를 submit 한다.
      await persistDesignTokens(projectId, s.visualIdentity!, worldVisual);
      // best-effort 유지하되 침묵 금지(#persist-guard) — 실패를 로그로 드러낸다(shots 0행 사고 교훈).
      await persistAssetsToDb(projectId, characters, scenes!, worldVisual, characterVisual, world).catch((e) => {
        console.error('[writer] persistAssetsToDb 실패 (best-effort 계속):', e instanceof Error ? e.message : e);
      });
      // #C(2026-09-02 observability-audit): 생성 제출 자신는 best-effort 유지(v2Design 핵심경로를 막지 않는다)
      //   하지만 실패 사실은 적어도 route_failed 관측 이벤트로 되살린다(이전에는 그대로 무흔적으로 삼켜졌다).
      const drafts = await triggerAssetDrafts(projectId).catch((e) => {
        void recordWriterObservabilityEvent(projectId, 'route_failed', {
          source: 'writer_v2_design',
          kind: 'asset_trigger',
          error: e instanceof Error ? e.message : String(e),
        });
      });
      // 그림체 분석이 도는 중이라 미뤘다 — 기다리지 않고 다음 단계로 간다(분석 창구가 끝날 때 그린다, Writer 가 끝날 때 한 번 더 챙긴다).
      return {
        characterVisual,
        worldVisual,
        ...(world !== s.world ? { world } : {}),
        ...(characters !== s.characters ? { characters } : {}),
        ...(scenes !== s.scenes ? { scenes } : {}),
        ...(picked.outcome ? { keyProps: picked.outcome } : {}),
        ...(drafts?.deferred_style_analysis ? { _artistDeferred: true } : {}),
      };
    },
  },
  {
    key: 'sceneCinematography',
    // compact 가 정해졌으면(=이 step 실행됨) has=true. compact 모드는 sceneCinematography=[] 라
    //   배열 존재만으로는 구분 불가 → compact 플래그로 "실행됨"을 판정.
    has: (s) => s.compact !== undefined,
    run: async (s, { logger }) => {
      const models = resolveModels(s.input);
      const genre = s.genre!;
      const scenes = s.scenes!;
      const compact = isCompactDepth(genre.depth_level);

      if (compact) {
        await logger.markStage('sceneCinematography', 'completed', {
          skipped: true,
          reason: `Compact Mode (${genre.depth_level})`,
        });
        const sceneBudgetIssues = scenes.scenes.flatMap((sc) => analyzeSceneActionBudget(sc).issues);
        // compact: sceneCinematography 는 shotDesign 이후 역추론으로 채운다 (지금은 빈 배열).
        return { compact, sceneCinematography: [], sceneBudgetIssues };
      }

      const planResult = await runSceneCinematography(
        genre,
        s.characters!,
        scenes,
        s.visualIdentity!, // v0 (전역 스타일) — 직전 v 체인의 루트 상수
        s.worldVisual!,    // v2 (월드 디자인: 팔레트/로케이션)
        logger,
        models.V,
        // E8 정식 배선(2026-08-10 act-arc-ablation 채택): v1 막별 아크를 v3 로 전달 —
        //   막 경계의 시각 대비를 살린다. 구 state resume 이면 null 폴백(배선 전과 동일).
        s.actVisualArc ?? null,
        s.input.outputLocale,
      );
      await logger.flushRawLlm('sceneCinematography');
      return {
        compact,
        sceneCinematography: planResult.scene_plans,
        sceneBudgetIssues: planResult.budget_issues,
      };
    },
  },
  {
    key: 'decoupage',
    has: (s) => s.decoupage !== undefined,
    run: async (s, { logger, deadlineMs }) => {
      const models = resolveModels(s.input);
      const compact = s.compact === true;
      const result = await runDecoupage(
        s.genre!,
        s.characters!,
        s.scenes!,
        s.worldVisual!, // v2 (로케이션 디자인). artDirection 은 decoupage 미사용 → 드롭
        compact ? null : s.sceneCinematography!,
        logger,
        models.V,
        // 씬 단위 이어달리기(#scene-checkpoint): 부분 진행 재개 + step 예산에서 양보 (shotDesign 계약).
        //   동시성(#scene-parallel)은 env 로만 상향 — 전역 429 방어(설계문서 ② E) 전 기본 1.
        {
          resume: s.decoupagePartial ?? null,
          softDeadlineMs: deadlineMs,
          // #concurrency-gap: 미지정이면 decoupage 자체 기본값(4). env 는 여전히 오버라이드.
          concurrency: Number(process.env.WRITER_SCENE_CONCURRENCY) || undefined,
          outputLocale: s.input.outputLocale,
          // 고른 길이 맞춤(오너 2026-11-10) — 길이를 골랐으면 그 안으로 샷을 나눈다. 대본 그대로는 null.
          runtimeCapSeconds: runtimeFitCap(s.input),
        },
      );
      await logger.flushRawLlm('decoupage');

      // 부분 진행 — 완료 씬 체크포인트만 남기고 스테이지 미완(has=false 유지).
      //   runWriterSteps 가 이를 감지해 attempt 를 리셋하고 다음 step 에서 이어간다.
      if (!result.done) {
        return { decoupagePartial: result.scenes };
      }
      return { decoupage: result.plan, decoupagePartial: undefined };
    },
  },
  {
    // 씬 무대(#stage 2026-09-03, 무대 진단서 1번) — decoupage 뒤, shotDesign 앞. 씬마다 세계 좌표 배치도를
    //   세우고 scenes.stage 에 기록한다. v4 는 이 무대 위에서 camera_setup 만 고르고 화면 배치는 계산된다.
    //   WRITER_STAGE_OFF=1 이면 건너뛴다(sceneStage=[] — v4 는 무대 없는 옛 동작).
    key: 'sceneStage',
    has: (s) => s.sceneStage !== undefined,
    run: async (s, { logger, projectId, deadlineMs }) => {
      if (isFlagOn('WRITER_STAGE_OFF')) {
        await logger.markStage('sceneStage', 'completed', { skipped: true, reason: 'WRITER_STAGE_OFF' });
        return { sceneStage: [], sceneStagePartial: undefined };
      }
      const models = resolveModels(s.input);
      const compact = s.compact === true;
      const result = await runSceneStage(
        s.characters!,
        s.scenes!,
        s.worldVisual!,
        compact ? null : (s.sceneCinematography ?? null),
        s.decoupage ?? null,
        logger,
        models.V,
        {
          resume: s.sceneStagePartial ?? null,
          softDeadlineMs: deadlineMs,
          concurrency: Number(process.env.WRITER_SCENE_CONCURRENCY) || undefined,
          outputLocale: s.input.outputLocale,
        },
      );
      await logger.flushRawLlm('sceneStage');
      if (!result.done) return { sceneStagePartial: result.stages };
      // 씬 행은 v2Design 시점에 이미 있다(persistAssetsToDb) — 무대만 갱신. 실패는 침묵하지 않되 run 을 막지 않는다
      //   (state.sceneStage 가 남아 있어 다음 persistShots 등에서 다시 시도할 수 있다).
      await persistSceneStagesToDb(projectId, result.stages).catch((e) => {
        console.error('[writer] persistSceneStagesToDb 실패 (best-effort 계속):', e instanceof Error ? e.message : e);
      });
      return { sceneStage: result.stages, sceneStagePartial: undefined };
    },
  },
  {
    // 2-레인 합성 step(#2lane 2026-08-10) — 옛 shotDesign/shotCheck/renderPrompts/dialogue
    //   4직렬 step 을 대체한다. 두 레인이 한 인보케이션 안에서 동시 진행하고, 예산 초과 시
    //   양 레인의 부분 체크포인트를 함께 저장해 다음 인보케이션이 둘 다 재개한다.
    //   대사 트랙은 여전히 persistShots 앞에서 확정되므로 persist 의 dialogue_lines 매핑 불변.
    key: 'shotsAndDialogue',
    units: 4, // 대체한 옛 step 수 — 진행률(total_units) 하위호환
    has: (s) => s.renderPrompts !== undefined && s.dialogue !== undefined,
    run: async (s, ctx) => {
      // WRITER_LANES=0 은 A/B 대조군 — 같은 레인 함수를 순서만 바꿔 부른다(코드 경로 동일).
      if (!LANES_PARALLEL) {
        const visual = await runLaneVisual(s, ctx);
        const dialogue = await runLaneDialogue(s, ctx);
        return { ...visual, ...dialogue };
      }
      // allSettled(#lane-independent 2026-08-11): 한 레인이 실패해도 반대 레인의 완료분을 버리지 않는다.
      //   Promise.all 은 한쪽이 reject 하는 순간 이미 끝나 있던 반대 레인 산출물까지 통째로 잃고 run 을
      //   failed 로 보냈다 — 대사 레인의 일시적 실패가 shotDesign 수백 초를 날리던 경로.
      const settled = await Promise.allSettled([runLaneVisual(s, ctx), runLaneDialogue(s, ctx)]);
      const patch: Partial<WriterRunState> = {};
      for (const r of settled) if (r.status === 'fulfilled') Object.assign(patch, r.value);
      const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (rejected.length > 0) {
        // 진전이 있으면 그것만 체크포인트하고 양보 — 실패 레인은 다음 인보케이션이 이어받는다.
        //   진전이 0 이면 흡수할 이유가 없다(양보해도 같은 자리) → 종전대로 표면화해 attempt 예산에 태운다.
        if (Object.keys(patch).length === 0) throw rejected[0].reason;
        console.error(
          '[writer] shotsAndDialogue 레인 실패 — 반대 레인 진전만 체크포인트하고 양보:',
          rejected[0].reason instanceof Error ? rejected[0].reason.message : rejected[0].reason,
        );
      }
      return patch;
    },
  },
  {
    // ★ Tier 2 persist: shots → DB — 독립 step(#persist-step 2026-07-15).
    //   내부 i18n(EN/native 파생) 배치가 76샷 기준 40~60s 걸려, renderPrompts 꼬리에
    //   붙어 있으면 함수 수명(300s) 끝자락에서 잘리거나 실패해도 지나쳐 shots 0행으로
    //   끝났다(47a62d1d 실측 2회). 자체 step 예산 + 실패 시 최대 3회 재시도.
    key: 'persistShots',
    has: (s) => s._shotsPersisted === true,
    run: async (s, { projectId }) => {
      try {
        // 고른 길이 맞춤 안전망(오너 2026-11-10 ③) — 모든 길이 구간. 대본 그대로는 null(그대로).
        await persistShotsToDb(projectId, s.shotSequence!, s.dialogue ?? null, { runtimeCapSeconds: runtimeFitCap(s.input) });
        return { _shotsPersisted: true };
      } catch (e) {
        const tries = (s._persistTries ?? 0) + 1;
        console.error(
          `[writer] persistShotsToDb 실패 (try ${tries}/3):`,
          e instanceof Error ? e.message : e,
        );
        if (tries >= 3) {
          // 포기 — 파이프라인은 완료시키되(러프 보드 외 진행 가능) 미기록을 로그로 남긴다.
          //   (기존 silent-skip과 동일한 최악치. shots는 state.shotSequence에 남아 수동 복구 가능)
          return { _shotsPersisted: true, _persistTries: tries };
        }
        // has=false 유지 → 부분 진행 경로로 paused → 다음 step이 재시도.
        return { _persistTries: tries };
      }
    },
  },
];

export const WRITER_TOTAL_UNITS = WRITER_STEPS.reduce((n, st) => n + (st.units ?? 1), 0);

/** 예전 V2 실행을 깨웠을 때 남기는 실패 글(실행 기록 error). */
export const RETIRED_V2_RUN_ERROR = 'Writer V2 was retired, so this old V2 run will not run again.';

/**
 * 다음 step 을 self-trigger 한다 (start / step paused / watchdog 공용).
 *   WRITER_STEP_SECRET 가 설정돼 있으면 x-writer-secret 헤더로 전달한다.
 *   fire-and-forget — 호출자가 after()/non-blocking 으로 감싼다. 에러는 흡수.
 */
export async function triggerWriterStep(origin: string, projectId: string): Promise<void> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const secret = process.env.WRITER_STEP_SECRET;
  if (secret) headers['x-writer-secret'] = secret;
  try {
    await fetch(new URL('/api/writer/step', origin), {
      method: 'POST',
      headers,
      body: JSON.stringify({ projectId }),
    });
  } catch {
    // 다음 step 트리거 실패는 watchdog/keepalive 가 복구한다.
  }
}

const MAX_STAGE_ATTEMPTS = 3;

// 실패 시 진단 스냅샷 — 직전 LLM 호출(prompt/response/error)을 truncate 해 DB(error_detail)에 남긴다.
//   서버리스에선 FS raw 로그가 no-op 이라 이게 유일한 durable 진단 (error-logging-mvp).
const ERROR_DETAIL_MAX_CALLS = 3;
const ERROR_DETAIL_CHARS = 4000;
function captureErrorDetail(stage: string, message: string): WriterErrorDetail {
  const calls = getPendingRawCalls()
    .slice(-ERROR_DETAIL_MAX_CALLS)
    .map((c) => ({
      provider: c.provider,
      model: c.model,
      error: c.error,
      finish_reason: c.finish_reason,
      duration_ms: c.duration_ms,
      input_chars: c.input_chars,
      output_chars: c.output_chars,
      prompt: c.prompt.slice(0, ERROR_DETAIL_CHARS),
      response: c.response.slice(0, ERROR_DETAIL_CHARS),
    }));
  return { stage, message, at: new Date().toISOString(), calls };
}

/**
 * 한 step 호출 동안 시간 예산(deadlineMs) 내에서 단계들을 실행한다.
 *   - done   : 모든 단계 완료 (markCompleted)
 *   - failed : 단계 실행 에러 or 재시도 예산 초과 (markFailed)
 *   - paused : 남은 단계 있음 — 호출자가 다음 step 을 self-trigger 해야 함
 *   - yielded: 다른 호출이 실행을 잇고 있다(저장에서 졌거나, 시도가 다 찬 단계의 앞 호출이 아직 돌 수 있음) —
 *              다음 step 을 띄우지 않는다(2026-11-11 T5). 앞 호출이 죽었으면 330초 뒤 깨우기가 잇는다(run-alive.ts).
 */
export async function runWriterSteps(
  projectId: string,
  opts: { deadlineMs: number },
): Promise<{ done?: true; failed?: true; paused?: true; gated?: true; yielded?: true }> {
  const run = await getActiveRun(projectId);
  if (!run || run.status !== 'running') return { done: true };

  const state = run.state as WriterRunState;
  // 예전 V2 실행(2026-12-01 V2 엔진 지움, 오너 결정 1)은 다시 돌리지 않는다 — V1 단계를 V2 기록 위에 돌리면 씬 확정 없이
  //   새 씬 · 샷을 만들어 이미 있는 씬 · 샷을 덮는다. 깨우기(화면 멈춤 깨우기 · 하루 한 번 점검 · 다음 단계 호출)로 여기 오면 실패로 끝낸다.
  //   약속: tests/writer/v2-retired.test.ts
  if (isRetiredV2Run(state.input)) {
    await markFailed(run.id, RETIRED_V2_RUN_ERROR);
    return { failed: true };
  }
  const steps = WRITER_STEPS;
  // best-effort logger (FS 쓰기는 no-op-safe). raw_collector 그룹화에만 쓰인다.
  const logger = new PipelineLogger(projectId);
  await logger.init();

  let completedUnits = run.completed_units;
  // CAS 토큰(#p2-wiring): 이 인보케이션이 이어받은 state_version. 저장마다 +1로 갱신되고,
  // 매치 실패(=다른 인보케이션이 먼저 씀/run 종결)면 즉시 양보한다 — stale 사본이 최종본을 덮는 것 방지.
  let version = run.state_version ?? 0;
  // 다른 호출이 실행을 잇고 있으면 다음 step 을 띄우지 않고 물러난다(2026-11-11 T5) — paused 로 돌려주면 step 라우트가
  //   다음 호출을 또 띄워, 저장에서 진 호출마다 호출이 꼬리를 물고 시도 소진 대기는 앞 호출이 저장할 때까지 쉬지 않고 되풀이됐다.
  const yieldToOther = (stage: string, why: string) => {
    console.log(`[writer steps] ${projectId} · ${stage} ${why} — 다른 호출이 실행을 잇는다, 다음 step 안 띄움`);
    return { yielded: true as const };
  };

  for (;;) {
    const step = steps.find((st) => !st.has(state));

    // 남은 단계 없음 → 완료.
    if (!step) {
      await markCompleted(run.id);
      await advanceProjectStageAfterWriter(projectId);
      await drawDeferredArtistDrafts(projectId, state);
      return { done: true };
    }

    // 재시도/타임아웃 가드: 같은 단계가 MAX_STAGE_ATTEMPTS 회 이상 진입했으면 실패 처리.
    if (state._attempt?.stage === step.key && state._attempt.count >= MAX_STAGE_ATTEMPTS) {
      // (#long-writer-run 2026-07-15) 레이스 방어: 마지막 진입 마킹(updated_at) 후 함수 수명
      //   (300s)+마진이 지나기 전이면 그 attempt 인보케이션이 아직 돌고 있을 수 있다 —
      //   keepalive가 띄운 경쟁 인보케이션이 성공 직전의 run을 failed로 마킹하던 것(실측:
      //   shotCheck 278s 성공 저장 직전에 failed). 확정 전엔 물러난다 — 앞 호출이 죽었으면 330초 뒤 깨우기가 여기로 다시 와
      //   실패로 알린다(이어서 버튼).
      if (runMayBeAlive(run.updated_at)) return yieldToOther(step.key, '시도 소진 · 앞 호출 대기');
      const message = `stage ${step.key} exceeded retry/time budget`;
      void recordWriterObservabilityEvent(
        projectId,
        'stage_failed',
        { stage: step.key, attempts: state._attempt?.count ?? 0, error: message },
        { runId: run.id },
      );
      await markFailed(run.id, message, captureErrorDetail(step.key, message));
      return { failed: true };
    }

    // 진입 마킹: attempt 증가 + current_stage 기록 (중도 kill 시 증가분/단계가 남는다).
    const nextCount = state._attempt?.stage === step.key ? state._attempt.count + 1 : 1;
    state._attempt = { stage: step.key, count: nextCount };
    try {
      const saved = await saveRunState(
        run.id,
        state,
        { completed_units: completedUnits, current_stage: step.key },
        version,
      );
      if (saved === null) return yieldToOther(step.key, '시작 표시 CAS 패배'); // 다른 인보케이션이 run 을 소유
      version = saved;
    } catch {
      // 진입 체크포인트 쓰기 실패(아직 stage 미실행)는 영구 실패로 보지 않는다 — 일시적 DB 블립일 수
      //   있으니 paused 로 두고 watchdog/keepalive 가 재시도하게 한다.
      return { paused: true };
    }

    // 단계 실행 (단계별 소요시간 측정 — timing pipeline).
    const stageStartedMs = Date.now();
    void recordWriterObservabilityEvent(
      projectId,
      'stage_started',
      { stage: step.key, attempt: nextCount },
      { runId: run.id },
    );
    // 쿼터 회계(#llm-quota 2026-08-10): 스테이지 전후 델타로 콜/토큰을 잰다. 한 런의
    //   스테이지별 RPM·TPM 프로파일이 여기서 나오고, 그게 동시 실행 가능 수의 분모가 된다.
    const usageBefore = getUsageTotals();
    let patch: Partial<WriterRunState>;
    try {
      patch = await step.run(state, { logger, projectId, deadlineMs: opts.deadlineMs });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      void recordWriterObservabilityEvent(
        projectId,
        'stage_failed',
        {
          stage: step.key,
          attempt: nextCount,
          error: message,
          errorClass: classifyStageError(e),
        },
        { runId: run.id },
      );
      // #error-class(2026-08-13, 오너 정책 확장): network(프로바이더/우리 서버 일시 장애)는
      //   **예산 차감 없이** 백그라운드 재시도 — 진입 마킹으로 오른 attempt 를 원복하고 별도
      //   안전핀 카운터(_netRetry, 캡 소진 시 표면화)만 올린다. 지수 백오프로 429 폭주 완화.
      if (classifyStageError(e) === 'network') {
        const netCount = (state._netRetry?.stage === step.key ? state._netRetry.count : 0) + 1;
        if (netCount <= NET_RETRY_CAP) {
          state._attempt = undefined; // 무차감 — kill 가드 예산은 kill 에만 쓴다
          state._netRetry = { stage: step.key, count: netCount };
          state._repairs = [
            ...(state._repairs ?? []),
            {
              stage: step.key,
              at: new Date().toISOString(),
              message: `[network ${netCount}/${NET_RETRY_CAP}] ${message.slice(0, 180)}`,
            },
          ];
          try {
            const saved = await saveRunState(
              run.id,
              state,
              { completed_units: completedUnits, current_stage: step.key },
              version,
            );
            if (saved === null) return yieldToOther(step.key, 'network 재시도 저장 CAS 패배');
            version = saved;
          } catch {
            // 기록 실패는 재시도를 막지 않는다.
          }
          console.warn(
            `[writer steps] ${projectId} · ${step.key} network 오류 — 무차감 재시도 ${netCount}/${NET_RETRY_CAP}: ${message}`,
          );
          // 백오프 — 남은 시간 예산 안에서만 잔다(체크포인트+트리거 마진 5s 보존).
          const sleepMs = Math.min(
            netBackoffMs(netCount),
            Math.max(0, opts.deadlineMs - Date.now() - 5_000),
          );
          if (sleepMs > 0) await new Promise((r) => setTimeout(r, sleepMs));
          return { paused: true };
        }
        // 캡 소진 — 진짜 장기 장애다. 아래 표면화 경로로 떨어져 resume 버튼이 사람 방아쇠가 된다.
      }
      // #stage-retry(2026-08-13, 오너 정책): 일시 오류는 **자동 1회 재시도** — paused 로 양보하면
      //   step 라우트의 self-trigger 가 같은 스테이지에 재진입한다(진입 마킹이 이미 attempt 를
      //   올려놨으므로 별도 카운터 불요). 소진되거나 결정 오류(계약/제약/권한/결제)면 표면화
      //   → UI 의 '이어서 재시도'(resume)가 사람 방아쇠. 치유는 _repairs 에 기록해 관측 가능하게.
      if (shouldAutoRetry(e, nextCount)) {
        state._repairs = [
          ...(state._repairs ?? []),
          { stage: step.key, at: new Date().toISOString(), message: message.slice(0, 200) },
        ];
        try {
          const saved = await saveRunState(
            run.id,
            state,
            { completed_units: completedUnits, current_stage: step.key },
            version,
          );
          if (saved === null) return yieldToOther(step.key, '자동 재시도 저장 CAS 패배'); // 다른 인보케이션에 양보
          version = saved;
        } catch {
          // 기록 실패는 재시도를 막지 않는다 — 다음 진입 마킹이 어차피 체크포인트를 쓴다.
        }
        console.warn(
          `[writer steps] ${projectId} · ${step.key} 일시 오류 — 자동 재시도 (${nextCount}/${1 + AUTO_RETRY_PER_STAGE}): ${message}`,
        );
        return { paused: true };
      }
      await markFailed(run.id, message, captureErrorDetail(step.key, message));
      return { failed: true };
    }
    const stageMs = Date.now() - stageStartedMs;

    // 산출물 병합 + attempt 리셋 + 단계별 타이밍 기록 + 진행률 증가 → 체크포인트.
    Object.assign(state, patch);

    // 부분 진행(#long-writer-run 2026-07-15): 병합 후에도 has()가 false = 스테이지가 씬
    //   체크포인트만 남기고 양보한 것. 러너는 정상 반환 시 패스당 최소 1단위 진행을 보장하므로
    //   attempt를 리셋하고(중도 kill과 구분) 유닛/타이밍은 최종 완료 패스에서만 기록한다.
    //   같은 인보케이션에서 재진입하지 않고 paused로 양보 — 다음 step이 이어간다.
    if (!step.has(state)) {
      state._attempt = undefined;
      try {
        const saved = await saveRunState(
          run.id,
          state,
          { completed_units: completedUnits, current_stage: step.key },
          version,
        );
        if (saved === null) return yieldToOther(step.key, '부분 진행 저장 CAS 패배');
        version = saved;
      } catch {
        return { paused: true };
      }
      console.log(
        `[writer timing] ${projectId} · ${step.key} partial checkpoint (${((Date.now() - stageStartedMs) / 1000).toFixed(1)}s)`,
      );
      return { paused: true };
    }

    state._attempt = undefined;
    state._netRetry = undefined; // 스테이지 완료 — network 안전핀 카운터 리셋
    state._timings = {
      ...(state._timings ?? {}),
      [step.key]: { ms: stageMs, attempts: nextCount, endedAt: new Date().toISOString() },
    };
    const usageAfter = getUsageTotals();
    const stageCalls = usageAfter.calls - usageBefore.calls;
    const stageInTok = usageAfter.inputTokens - usageBefore.inputTokens;
    const stageOutTok = usageAfter.outputTokens - usageBefore.outputTokens;
    const stage429 = usageAfter.rateLimitHits - usageBefore.rateLimitHits;
    console.log(
      `[writer timing] ${projectId} · ${step.key} ${(stageMs / 1000).toFixed(1)}s (attempt ${nextCount})` +
        ` calls=${stageCalls} in_tok=${stageInTok} out_tok=${stageOutTok}` +
        ` rpm=${stageMs > 0 ? ((stageCalls / stageMs) * 60_000).toFixed(1) : '0'}` +
        ` in_tpm=${stageMs > 0 ? Math.round((stageInTok / stageMs) * 60_000) : 0}` +
        (stage429 > 0 ? ` quota_retries=${stage429}` : ''),
    );
    completedUnits += step.units ?? 1;
    try {
      const saved = await saveRunState(
        run.id,
        state,
        { completed_units: completedUnits, current_stage: step.key },
        version,
      );
      // CAS 패배는 실패가 아니다 — 다른 인보케이션이 run 을 이어받았으니 조용히 양보(다음 step 은 그쪽이 띄운다).
      if (saved === null) return yieldToOther(step.key, '단계 완료 저장 CAS 패배');
      version = saved;
      void recordWriterObservabilityEvent(
        projectId,
        'stage_completed',
        {
          stage: step.key,
          attempt: nextCount,
          durationMs: stageMs,
          calls: stageCalls,
          inputTokens: stageInTok,
          outputTokens: stageOutTok,
          rateLimitHits: stage429,
        },
        { runId: run.id },
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      void recordWriterObservabilityEvent(
        projectId,
        'stage_failed',
        { stage: step.key, attempt: nextCount, error: message, phase: 'checkpoint' },
        { runId: run.id },
      );
      await markFailed(run.id, message, captureErrorDetail(step.key, message));
      return { failed: true };
    }

    // #s3-gate: 씬 스토리 확정 게이트 — storyCheck 완료 직후 일시정지. 재개는
    //   /api/writer/scene-gate(confirm) 가 status 를 running 으로 되돌리고 step 을 재발사.
    // 리뉴얼 1차: Artist 완료 게이트 — v2Design 뒤 멈추고 /api/writer/artist-complete 가 재개한다(pipeline/pause.ts).
    const pause = pauseAfterStep(step.key, state);
    if (pause) {
      await markAwaiting(run.id, pause);
      return { gated: true };
    }

    // 시간 예산 초과면 일시정지 (호출자가 다음 step self-trigger).
    if (Date.now() > opts.deadlineMs) break;
  }

  // 루프 탈출: 남은 단계 있으면 paused, 없으면 완료.
  const remaining = steps.find((st) => !st.has(state));
  if (remaining) return { paused: true };
  await markCompleted(run.id);
  await advanceProjectStageAfterWriter(projectId);
  await drawDeferredArtistDrafts(projectId, state);
  return { done: true };
}

/**
 * Writer 가 끝날 때 — 그림체 분석 때문에 미룬 Artist 초안이 있으면 그린다(빈칸만, 멱등 · 2026-10-10).
 *   분석이 Writer 의 Artist 단계보다 먼저 실패했으면(대기 표시가 남음) 분석 창구가 부를 때 아직 그릴 준비가 안 됐다 — 여기서 챙긴다.
 *   미루지 않았으면 부르지 않는다(실패한 초안을 자동으로 다시 내지 않는다).
 */
export async function drawDeferredArtistDrafts(projectId: string, state: WriterRunState): Promise<void> {
  if (!state._artistDeferred) return;
  await triggerAssetDrafts(projectId, { afterStyleAnalysis: true }).catch((e) => {
    void recordWriterObservabilityEvent(projectId, 'route_failed', {
      source: 'writer_completed',
      kind: 'asset_trigger',
      error: e instanceof Error ? e.message : String(e),
    });
  });
}
