// S, V, C, Shot Sequence 데이터 모델
// linear_pipeline.md 기준

// 모션 어휘는 motion-vocabulary.ts 가 정본이다(#motion-vocab 2026-08-11).
//   여기에 낱말을 다시 적으면 지시서·교정기와 갈라진다 — 그 갈라짐이 실제 사고였다(그 파일 주석 참조).
import type {
  CameraMotionType,
  CameraMagnitude,
  CharacterMagnitude,
  MotionSpeed,
  CameraMotivation,
} from '@/lib/writer/motion-vocabulary';
import type { WriterEngine } from '@/lib/writer/engine';

export type DepthLevel = 'D1' | 'D2' | 'D3' | 'D4' | 'D5' | 'D6' | 'D7';
export type NarrativeTime = 'present' | 'past' | 'future';

// Compact Mode 트리거: 어떤 depth도 V3를 스킵하지 않음 — 짧은 영상(D1~D3)도 풀 파이프라인.
//   (이전엔 D1~D3가 V3를 스킵하고 V4가 디시플린을 자체 판단 → 씬 단위 연출 규율이 약했음.
//    연출 품질을 위해 모든 depth가 V3 씬 비주얼 플랜을 거치도록 변경.)
//   재활성화하려면 해당 레벨을 배열에 다시 추가하면 됨.
export const COMPACT_DEPTH_LEVELS: readonly DepthLevel[] = [];
export function isCompactDepth(d: DepthLevel): boolean {
  return COMPACT_DEPTH_LEVELS.includes(d);
}

// S/V/C 축별 LLM 설정 (없으면 DEFAULT_MODELS 사용)
export type LlmProviderName = 'gemini' | 'claude' | 'local';
export interface PipelineAxisModel {
  provider: LlmProviderName;
  model?: string;
  baseUrl?: string;  // local 전용
}
export interface PipelineModelsInput {
  S?: PipelineAxisModel;
  V?: PipelineAxisModel;
  C?: PipelineAxisModel;
}

// =====================================================================
// V5: T2I / TI2V 최종 프롬프트 (마지막 stage 출력)
// =====================================================================

export interface T2IPrompt {
  prompt: string;                  // 첫 프레임 생성용 (200~400자)
  negative_prompt?: string;
  aspect_ratio: string;            // V0.aspect_ratio
  width?: number;
  height?: number;
  reference_assets: string[];      // 캐릭터/로케이션 ID (IP-Adapter 등)
}

export interface TI2VPrompt {
  motion_prompt: string;           // 첫 프레임 + 모션 (50~100자, 동사 1~2)
  negative_prompt?: string;
  duration_seconds: number;
  fps?: number;
  camera_movement?: string;
}

export interface ShotGenerationPrompts {
  shot_id: string;
  scene_id: string;
  duration_seconds: number;
  t2i: T2IPrompt;
  ti2v: TI2VPrompt;
}

export interface RenderPromptsOutput {
  total_shots: number;
  shots: ShotGenerationPrompts[];
  l0_meta: {
    aspect_ratio: string;
    fps: number;
    resolution: { width: number; height: number };
  };
  extraction_summary: {
    t2i_extracted: number;
    t2i_llm_generated: number;
    ti2v_extracted: number;
    ti2v_llm_generated: number;
    llm_axis: string;  // LLM fallback 시 사용된 모델 라벨
  };
}

// =====================================================================
// Assets: 캐릭터/로케이션 reference 이미지 (V2 직후 생성, V6 input)
//   - V0의 reference_assets ID와 1:1 매칭되는 실제 이미지 URL
//   - V6 T2I는 이걸 reference_image_urls로 fal에 전달 (I2I)
// =====================================================================

export type AssetKind = 'character' | 'location';

export interface AssetItem {
  id: string;                // S2 character.id 또는 V2 location.id
  kind: AssetKind;
  name: string;
  prompt_used: string;
  image_url: string;
  width?: number;
  height?: number;
  model: string;
  status: 'success' | 'failed' | 'pending';
  error?: string;
  request_id?: string;
  submitted_at?: string;
  /** 제출에 사용된 fal 키 id(#fal-key-pool) — resume 조회가 이 id 의 client 를 쓴다. */
  fal_key_id?: string;
}

export interface AssetsManifest {
  total: number;
  success_count: number;
  failed_count: number;
  pending_count?: number;
  model: string;
  aspect_ratio: string;            // V0.aspect_ratio (reference 일관성 위해 동일)
  characters: AssetItem[];
  locations: AssetItem[];
}

// =====================================================================
// V6: 첫 프레임 이미지 (fal.ai T2I 결과)
// =====================================================================

export interface ShotImageResult {
  shot_id: string;
  scene_id: string;
  image_url: string;
  width?: number;
  height?: number;
  prompt_used: string;
  model: string;
  // pending = submit 완료, fal 큐에서 생성 중. request_id로 결과 회수 가능.
  status: 'success' | 'failed' | 'pending';
  error?: string;
  request_id?: string;       // fal queue id (pending 상태 회수에 필요)
  submitted_at?: string;     // ISO. resume timeout 판단용
  /** 제출에 사용된 fal 키 id(#fal-key-pool) — resume 조회가 이 id 의 client 를 쓴다. */
  fal_key_id?: string;
}

export interface ShotImagesOutput {
  total_shots: number;
  success_count: number;
  failed_count: number;
  pending_count?: number;
  model: string;
  shots: ShotImageResult[];
}

// =====================================================================
// V7: 영상 클립 (fal.ai TI2V 결과)
// =====================================================================

export interface ShotVideoResult {
  shot_id: string;
  scene_id: string;
  video_url: string;
  duration_seconds: number;
  prompt_used: string;
  first_frame_url: string;
  model: string;
  status: 'success' | 'failed' | 'skipped' | 'pending';
  error?: string;
  request_id?: string;
  submitted_at?: string;
  /** 제출에 사용된 fal 키 id(#fal-key-pool) — resume 조회가 이 id 의 client 를 쓴다. */
  fal_key_id?: string;
}

export interface ShotVideosOutput {
  total_shots: number;
  success_count: number;
  failed_count: number;
  skipped_count: number;
  pending_count?: number;
  model: string;
  shots: ShotVideoResult[];
}

export interface PipelineInput {
  story: string;          // 자유 텍스트 입력
  /** #i18n-s5 출력 언어 강제: projects.locale(생성 시 잠금)을 writer/start 가 주입한다.
   *  미지정(레거시 unlocked 프로젝트) = 종전 관례(스토리 언어 추종) 그대로 — 절 미주입. */
  outputLocale?: 'en' | 'ko';
  /** 대사(발화) 언어 — 프로듀서 Dialogue Language 설정(#dialogue-language).
   *  출력 언어와 독립(예: en 트리트먼트 + ko 대사). 미지정(레거시)=출력 언어 추종. */
  dialogueLanguage?: 'ko' | 'en' | 'ja' | 'zh';
  /** 실행 시 고정되는 Writer 엔진. 누락된 구형 run은 V1로 해석한다.
   *  새 실행은 늘 'v1' — 'v2' 는 2026-12-01 지운 V2 엔진의 예전 실행 기록에만 있다(lib/writer/engine.ts isRetiredV2Run). */
  writerEngine?: WriterEngine;
  presetId?: string;      // 선택적 장르 프리셋
  runtimeSeconds?: number; // 사용자 명시 러닝타임 (없으면 자동 결정)
  // #s3-gate 2026-08-05: true 면 storyCheck 후 일시정지(awaiting_confirmation) — 씬 스토리를
  //   유저가 검토·수정 요청·확정한 뒤에만 뒷단(v0~)을 돌린다. UI 핸드오프만 켠다(하네스 무영향).
  sceneGate?: boolean;
  // 트리트먼트 초안(2026-10-02 시안 v04): 새 프로젝트를 만들자마자 앞단만 돌려 Producer 에 트리트먼트를 보인다.
  //   true 인 동안은 아직 넘기지 않은 실행이다 — Producer 는 잠기지 않고, Writer 로 넘길 때(continueDraft) 지운다.
  treatmentDraft?: boolean;
  // 리뉴얼 1차(2026-10-19): Artist 의 [만들기]로 이어 간 실행 — 인물 · 배경 디자인(v2Design) 뒤에 멈추고
  //   [완료하기]를 기다린다(awaiting_artist). 없으면 예전처럼 끝까지 이어 간다(pipeline/pause.ts).
  artistGate?: boolean;
  // 리뉴얼 1차: Producer 시작 화면의 "AI 바꿈 정도" — keep(그대로 · preserveScript 와 함께) / polish(다듬기) / grow(새롭게 키우기).
  changeLevel?: 'keep' | 'polish' | 'grow';
  models?: PipelineModelsInput; // S/V/C 축별 모델 선택 (선택)
  // producer-story-gate §3: producer가 확정한 장르(완성형)·캐스트 seed.
  //   있으면 createRun이 state.genre/state.characters를 seed → s0(genre)/s2(characters) step이
  //   has 체크(`!== undefined`)로 자연 생략된다. writer는 s1(structure)부터 수행.
  genre?: Genre;
  cast?: CastContract;
  // V축 재설계(2026-06-13): 월드/세팅 seed (s2 = characters + 월드). createRun이 state.world로 seed.
  background?: BackgroundContract;
  // 스타일 앵커 연결(2026-07-14): producer "스타일&톤"에서 유저가 직접 고른 전역 그림체 견본
  //   (projects.style_anchor_key → style_anchors 행). 있으면 v0가 art_style/매체를 장르에서
  //   발명하지 않고 앵커 매체로 고정 → writer 전 체인(v1~v5 텍스트)이 유저 선택과 정합.
  //   소비 시점 art_style 억제(generate-sheet)는 "앵커를 나중에 바꾸는" 경우의 안전망으로 별도 유지.
  styleAnchor?: { key: string; label?: string; medium?: string };
  /**
   * 완료된 Writer를 사용자의 동의로 다시 실행할 때 운반하는 원본 스냅샷.
   * 파이프라인은 이 값을 새 run의 입력으로 보존하고, 각 stage는 story/producer 결정과
   * 함께 필요한 이전 씬·샷·채팅 맥락을 읽을 수 있다.
   */
  rerunContext?: WriterRerunContext;
  /**
   * Stage skip 플래그. 피드백이 다운스트림에 실질 반영되지 않는 stage를
   * 건너뛰어 LLM 호출/시간을 절약한다. 미지정 시 default = skip(true).
   *   - validation1: c_validation_1 (C 검증 ①) 통째 skip
   */
  skip?: {
    validation1?: boolean;
  };
  /**
   * #script-preserve 2026-09-17: 입력 글이 대본(촬영용·무대·라디오)이고 사용자가 채팅에서 "그대로 보존"을 골랐을 때 true.
   * 씬·인물·대사를 대본에서 그대로 만들고(재생성 없음), 대본에 없는 칸만 채워 "추가됨"으로 표시한다.
   */
  preserveScript?: boolean;
  /**
   * 시리즈 다음 화(2026-10-26): 앞 화에서 이어받은 것. writer/start 가 projects.series 와 앞 화 확정 산문을 매번 다시 읽어 채운다.
   * 산문을 쓰는 단계(이야기 엔진 · 구조 · 씬)는 seriesBlock, 씬 대사는 seriesDialogueBlock(앞 화 줄거리만)으로 지시에 싣는다(series-block.ts). 없으면 보통 프로젝트다.
   */
  series?: {
    prevTitle: string;
    /** 앞 화 확정 산문(trimSeriesProse 로 줄인 것). 앞 화가 지워져 읽지 못했으면 null. */
    prevProse: string | null;
    /** 이어받은 인물 · 배경 이름 — 앞 화와 같은 사람 · 같은 장소다. */
    characters: string[];
    locations: string[];
  };
  /** 시리즈: 앞 화 말투(앞 화가 대사까지 끝났을 때만). 같은 character_id 인물은 이 말투로 시작하고 새 인물만 말투를 새로 정한다. */
  inheritedVoices?: VoiceProfile[];
  /**
   * 시리즈(2026-10-27): 앞 화 인물 외모 · 배경 설명(앞부분만). 새로 나오는 인물 · 배경을 같은 세계 · 시대 · 문화권으로 만드는 기준이다.
   *   그림체와 상관없이 싣는다 — 세계가 같은지의 문제다. 산문 단계는 seriesBlock, 디자인 단계는 v2_design 이 싣는다.
   */
  inheritedLooks?: {
    characters: Array<{ name: string; appearance: string }>;
    locations: Array<{ name: string; description: string }>;
  };
  /** 시리즈(2026-10-27): 이 화 그림체가 앞 화와 같을 때만 있는 앞 화 색 설계. 그림 양식 · 전역 팔레트를 새로 정하지 않고 이것을 쓴다. */
  inheritedDesignTokens?: DesignTokens;
}

export interface WriterRerunContext {
  previousRunId: string;
  scenes: Array<{
    sceneId: string;
    story: string;
    originalTextQuote: string | null;
    location: string | null;
    timeOfDay: string | null;
    narrativeTime: NarrativeTime;
    characterAppearanceOverrides: Record<string, string> | null;
    mood: string | null;
    charactersPresent: string[];
    estimatedDurationSeconds: number | null;
  }>;
  shots: Array<{
    shotId: string;
    sceneId: string;
    story: string;
    shotType: string;
    characters: string[];
    locationIds: string[];
    durationSeconds: number | null;
    dialogueLines: unknown;
    cameraConfig: unknown;
    lightingConfig: unknown;
    prompt: string | null;
  }>;
  chatHistory: Array<{
    stage: string;
    role: string;
    content: string;
    createdAt: string | null;
  }>;
  producerDecisions: {
    story: string;
    settings: unknown;
    genre: Genre | null;
    cast: CastContract | null;
    background: BackgroundContract | null;
    styleAnchor: { key: string; label?: string; medium?: string } | null;
  };
}

// =====================================================================
// S축 (Story Layer)
// =====================================================================

export interface Genre {
  genre: string;
  subGenre?: string;
  tone: string[];
  targetEmotion: string[];
  runtime_seconds: number;
  depth_level: DepthLevel;
  format: string; // "horizontal_16:9" | "vertical_9:16" | "cinema_2.39:1"
}

// S0.5 드라마투르그 (s0_dramaturgy.ts) — s1 앞에서 "재료"를 만든다.
//   world_inventory 는 s3 프롬프트의 무대 *후보*로만 주입되고, 씬이 실제로 채택한 것만
//   mergeOpenWorld 를 타고 월드에 들어온다 (미채택 후보는 v2 디자인 비용을 태우지 않는다).
export interface DramaturgyStageCandidate {
  /** snake_case 슬러그 — s3 가 채택하면 scene.location 에 이 id 그대로 쓴다 */
  id: string;
  /** 표시명 — outputLocale 지정 시 그 언어, 미지정(레거시)이면 스토리와 같은 언어 (#i18n-s5) */
  name: string;
  description: string;
  /** 어느 메커니즘에서 유도됐나 — 유도 사슬의 증거 */
  derived_from: string;
  /** 이 무대에서 가능한 씬 상황 1~3개 */
  scene_potential: string[];
}

export interface Dramaturgy {
  core_engine: string;
  mechanism_notes: string[];
  world_inventory: DramaturgyStageCandidate[];
  dramatic_diagnosis: {
    stakes: string;
    weak_beats: string[];
    cdq_candidates: string[];
    ending_check: string;
  };
}

export interface NarrativeStructure {
  structure_type: string; // "kishōtenketsu" | "3-act" | "hero's_journey" | "non-linear" 등
  acts: Array<{
    act_id: string;
    purpose: string;
    proportion: number; // 전체 중 비율 (합 1.0)
  }>;
  pov: string; // "1st_person" | "3rd_limited" | "3rd_omniscient"
  theme: string;
  central_dramatic_question: string;
  turning_point_position: number; // 0~1
}

export interface StoryCharacter {
  id: string;
  name: string;
  /** person/object 구분 (#g4 2026-08-27). 없으면 person 으로 취급한다.
   *  이 표식이 파이프라인 안에서 유실되면 사물이 character_blocking 에 섞여 들어가
   *  "얼굴 없는 인물"로 그려진다(#object-not-figure, '엿판이 안긴 아기로' 실사고). */
  entity_type?: 'person' | 'object';
  age?: string;
  role: string; // "protagonist" | "antagonist" | "supporting"
  personality: string[];
  arc: {
    start_state: string;
    end_state: string;
    arc_type: string; // "positive_change" | "negative_change" | "fall" | "redemption" 등
  };
  appearance_description: string;
  motivation: {
    want: string;
    need: string;
    wound?: string;
  };
}

export interface StoryRelationship {
  between: [string, string]; // character ids
  type: string;
  state_change?: string;
  visible_in_video: boolean;
}

export interface Characters {
  characters: StoryCharacter[];
  relationships: StoryRelationship[];
  subtext_notes: string[];
}

// producer → writer 핸드오프 계약 (producer-story-gate §3). characters 테이블 컬럼과 1:1.
//   slug(character_id) 생성은 producer가 소유. writer는 이를 seed로 받아 재료로만 읽는다.
export interface CastContractCharacter {
  character_id: string; // producer가 확정한 slug
  name: string;
  entity_type: 'person' | 'object';
  role?: string;
  appearance: string;
  arc?: { start_state: string; end_state: string; arc_type: string };
  motivation?: { want: string; need?: string; wound?: string };
  /** 시리즈(2026-10-26): 앞 화에서 이어받은 인물의 성격. Producer 카드에는 없고 writer/start 가 projects.series 에서 채운다. */
  personality?: string[];
}
export interface CastContract {
  characters: CastContractCharacter[];
  relationships?: StoryRelationship[];
  subtext_notes?: string[];
}

export interface StoryScene {
  scene_id: string;
  act_ref: string;
  location: string;
  time_of_day: string;
  /** Relative to the fixed story present; independent from time_of_day. */
  narrative_time: NarrativeTime;
  character_appearance_overrides?: Record<string, string>;
  weather?: string;
  characters_in_scene: string[];
  purpose: string; // "exposition" | "conflict" | "decision" | "revelation" | "transformation" 등
  emotion_beat: {
    start: string;
    end: string;
  };
  dialogue_summary: string;
  key_dialogue?: Array<{
    character_id: string;
    line: string;
    delivery: string;
  }>;
  info_asymmetry: string; // "audience=character" | "audience>character" | "character>audience"
  estimated_seconds: number;
  scene_actions: string[]; // 씬에서 일어나는 주요 액션들 (분할 전)
  /** #script-preserve 2026-09-17: 대본 보존 모드로 만든 씬의 출처. generated_fields 는 대본에 없어 새로 채운 칸("추가됨"). */
  provenance?: { source: 'script'; generated_fields: string[] };
  /** #script-preserve(2026-09-21): 대본에서 옮긴 씬의 화면 요약 = 대본의 첫 지문. 모델 요약(dialogue_summary) 대신 이것이 앞에 선다. */
  source_summary?: string;
  /** #script-preserve: 대본 원문의 카메라·편집·화면 문자·소리 지시(순서대로). 비트에는 섞지 않는다 — V축이 다시 정하는 영역. */
  source_directions?: string[];
}

// 오픈 캐스트 (producer-story-gate §4): s3_scenes 가 전개상 새 인물이 필요할 때만 분리 반환.
//   파이프라인이 state.characters 에 머지(origin='writer')하고 persistAssetsToDb 가 새 slug 만 insert.
//   최소 필드 — 나머지는 mergeOpenCast 가 StoryCharacter 기본값으로 채운다.
export interface NewCharacter {
  id: string; // 새 slug (snake_case, 기존 캐스트와 중복 금지)
  name: string;
  role?: string; // "protagonist" | "antagonist" | "supporting"
  appearance_description?: string;
  // 오픈캐스트도 서사 속성을 가진다(#opencast-arc 2026-07-21) — s3가 "전개상 왜 필요한지" 아는
  //   시점에 함께 산출. mergeOpenCast가 기본값 대신 사용, persist가 DB(arc/motivation JSONB)에 기록.
  personality?: string[];
  arc?: { start_state?: string; end_state?: string; arc_type?: string };
  motivation?: { want?: string; need?: string };
}

export interface Scenes {
  scenes: StoryScene[];
  total_estimated_seconds: number;
  // 전개상 추가된 새 인물 (기존 캐스트로 충분하면 [] 또는 미반환). §4 오픈 캐스트.
  new_characters?: NewCharacter[];
  // E3b 시간 예산 모드 — 코드가 설정(LLM 출력 아님). honest=씬초↔액션 결합 검증됨,
  // representative=장편 대표 스토리보드(씬 초가 액션보다 클 수 있음 — 의도된 것).
  coverage_mode?: 'honest' | 'representative';
}

// =====================================================================
// C 메타레이어 (검증 결과)
// =====================================================================

export type ValidationSeverity = 'CRITICAL' | 'WARNING' | 'INFO';
export type ConstraintTarget = 'visual' | 'text' | 'report_only';

export interface ValidationIssue {
  category: 'causality' | 'cdq' | 'verisimilitude' | 'cliche' | 'differentiator' | 'action_budget' | 'continuity' | 'theme' | 'cinematography';
  severity: ValidationSeverity;
  location: string; // "S3.scene_2" or "shot_5" etc
  message: string;
  suggestion?: string;
  // constraint_target='visual'일 때만 생성 모델에 그대로 주입할 명령형 EN 한 문장을 둔다.
  // text/report_only 이슈는 판정 보고서에는 남기되 이미지·영상 프롬프트로 보내지 않는다.
  constraint_target?: ConstraintTarget;
  constraint?: string;
}

// shotCheck 채널1: 샷에 부착돼 생성 프롬프트까지 운반되는 제약 (CRITICAL/WARNING만).
export interface ShotCheckNote {
  category: ValidationIssue['category'];
  severity: ValidationSeverity;
  constraint_target: 'visual';
  constraint: string;
}

export interface StoryCheckReport {
  passed: boolean;
  issues: ValidationIssue[];
  causality_chain: Array<{ from: string; to: string; connector: 'therefore' | 'but' | 'and_then' }>;
  cdq_present: boolean;
  cdq_clarity_score: number; // 0~1
  cliche_count: number;
  retry_count: number;
}

export interface ShotCheckReport {
  passed: boolean;
  issues: ValidationIssue[];
  shots_split_count: number;
  total_action_violations_fixed: number;
}

// =====================================================================
// V축 (Visual Layer)
// =====================================================================

export interface RenderFormat {
  medium: string;
  resolution: { width: number; height: number };
  fps: number;
  aspect_ratio: string;
  rendering_method: string;
}

export interface ArtDirection {
  art_style: string;
  shape_language: string;
  line_quality: string;
  character_proportion: string;
  texture_philosophy: string;
}

// =====================================================================
// V축 연결 재설계 (2026-06-13) — coarse-to-fine + 같은-계층(s_n↔v_n) 참조.
//   v0↔s0 VisualIdentity / v1↔s1 ActVisualArc / v2↔s2 CharacterVisual+WorldVisual / v3↔s3 SceneCinematography.
//   각 v_n = [자기 s_n] + [직전 v_{n-1}]만 직접 참조. 계획: dev/VISUAL_AXIS_REDESIGN_PLAN.md
//   (2026-06: 전 스테이지 native 전환 완료 — 구 ProductionDesign 제거. RenderFormat/ArtDirection 은 VisualIdentity.format/style 로 잔존.)
// =====================================================================

// producer seed: 월드/세팅 (s2 = characters + 월드). ≤10min 전제 — 스토리 필요 배경만.
export interface BackgroundContract {
  locations: Array<{ id: string; name: string; description: string }>;
  setting?: string; // 세계관/시대/분위기 한 줄 (선택)
}

// v0 ↔ s0(genre): 비주얼 아이덴티티 = 포맷 + 글로벌 스타일 (구 RenderFormat+ArtDirection 병합).
//   format/style 을 별 sub-블록으로 둬 기술 스펙 vs 미학 혼선을 막는다(audit 지적).
export interface VisualIdentity {
  format: RenderFormat; // 매체/해상도/fps/비율/렌더
  style: ArtDirection;  // art_style/shape/line/proportion/texture (전역 고정)
}

// v1 ↔ s1(narrativeStructure): 막별 비주얼 아크 — 막/전환점 따라 비주얼이 어떻게 진화하는가.
export interface ActVisualArc {
  acts: Array<{
    act_id: string;        // NarrativeStructure.acts[].act_id 참조
    palette_shift: string; // 이 막의 색 방향
    lighting_mood: string; // 조명/톤
    energy: 'low' | 'rising' | 'high' | 'falling';
    visual_note: string;   // 한 줄 의도
  }>;
  global_arc_intent: string;
}

// v2 ↔ s2(characters): 인물 비주얼.
export interface CharacterVisual {
  characters: Array<{
    character_id: string;
    appearance: string; // 시각 외형(구체)
    costume: string[];
    palette: string[];  // 인물 강조색
  }>;
}

// v2 ↔ s2(world/background): 월드 비주얼 (글로벌 팔레트·컨러 의미·로케이션·VFX).
export interface WorldVisual {
  global_palette: { primary: string; secondary: string; accent: string; forbidden: string[] };
  color_meaning: Record<string, string>; // color → meaning
  locations: Array<{ id: string; name?: string; style_description: string; lighting_sources: string[]; props: string[] }>;
  vfx_approach: string;
}

// projects.design_tokens — v0 VisualIdentity + v2 WorldVisual 전역부(persist_design_tokens.ts 가 기록).
//   시리즈 다음 화는 앞 화 것을 projects.series.designTokens 로 받아 같은 그림체면 그대로 쓴다(2026-10-27).
export interface DesignTokens {
  l0: VisualIdentity['format'];        // = 옛 RenderFormat (DB JSONB 키는 l0 유지)
  l1: VisualIdentity['style'];         // = 옛 ArtDirection
  palette: WorldVisual['global_palette'];
  color_meaning: WorldVisual['color_meaning'];
  vfx_approach: string;
}

// =====================================================================
// V3: 씬 단위 비주얼 플랜 (Scene-level visual discipline)
// 글로벌 V0~V2와 샷 V4 사이의 다리. 한 씬을 어떻게 찍을지의 영상 문법.
// =====================================================================

export interface SceneCinematography {
  scene_id: string;

  // 커버리지 패턴
  coverage_pattern:
    | 'master_inserts'        // 마스터 + 인서트
    | 'shot_reverse'          // 정면-역면 cut
    | 'developing'            // 점진적으로 거리 좁히기
    | 'handheld_continuous'   // 핸드헬드 연속
    | 'montage'               // 압축 몽타주
    | 'single_take';          // 단일 컷 (1 take)
  shot_count_target: number;

  // 카메라 vocabulary (씬 내 일관)
  lens_vocabulary: number[];  // mm. 예: [50] 단일 / [35, 85] 2종
  camera_mounting: 'tripod' | 'handheld' | 'gimbal' | 'steadicam' | 'mixed';
  camera_energy: 'static' | 'breathing' | 'kinetic';

  // 조명/팔레트 진화
  lighting_arc: {
    start_K: number;
    end_K: number;
    dominant_ratio: string;   // "4:1" 등
    quality: 'hard' | 'soft' | 'diffused';
  };
  palette_emphasis: string[];  // V2.global_palette 중 강조할 색

  // 공간 / POV
  dominant_pov: string;        // character_id | "omniscient"
  spatial_axis_180?: { from_char: string; to_char: string };  // 180° 축

  // 리듬 / 편집
  rhythm_profile: 'accelerating' | 'sustained' | 'decaying' | 'punctuated';
  cut_pace: 'long_takes' | 'medium' | 'rapid';
  avg_shot_seconds: number;

  // 설계 근거 (1줄)
  visual_intent: string;
}

// =====================================================================
// V3.5: 씬 무대 (Scene stage) — #stage 2026-09-03 (무대 진단서 1번)
//   씬 안의 세계 좌표(미터)에 인물·표지를 놓고 샷마다 카메라를 둔다. 화면 안 위치·깊이·크기·향은
//   여기서 **계산**으로 나온다 — 샷마다 LLM 이 화면 위치를 새로 고르던 것(좌우 뒤집힘의 원천)을
//   없앤다. 좌표계: x = 동(카메라가 남쪽에 있을 때 화면 오른쪽), y = 북(앞), z = 위. 단위 m.
//   facing_deg: 0 = +y(북), 90 = +x(동), 시계 방향.
// =====================================================================

export type StagePosture =
  | 'standing' | 'sitting' | 'kneeling' | 'crouching' | 'lying'
  | 'walking' | 'running' | 'floating' | 'other';

export interface StageLandmark {
  id: string;         // snake_case (로케이션 소품·지형 표지)
  label: string;      // 콘텐츠 언어 한 구절(무대 LLM 이 적는다)
  x: number;
  y: number;
  /** 영어 표기 — 러프 라우트가 첫 파생 뒤 저장한다(#name-en 2026-09-08). label_en_source ≠ label 이면 다시 정한다. */
  label_en?: string;
  label_en_source?: string;
}

export interface StageCharacterState {
  character_id: string;
  x: number;
  y: number;
  facing_deg: number;
  posture: StagePosture;
  height_m?: number;  // 기본 1.75
  note?: string;      // "lying on a floating dirt mound" 등 — 러프 포즈 문장의 재료
  /** 지면 위 높이(m). 무대 LLM 은 적지 않는다 — END 추정(#derived-end 2026-09-08)이 도약·비행에만 채운다. */
  z?: number;
  /** 근거 게이트(2026-09-05): 이 상태(변화)의 원문 인용. 큰 변화(자세·2m 이상 이동)는 인용이 원문에 있어야 살아남는다. */
  evidence?: string;
  /** 근거 없이 적힌 변화를 버리고 남긴 메모 — 사람이 보는 보고용. 프롬프트는 읽지 않는다. */
  gated_note?: string;
}

export interface StageBeat {
  beat: number;                       // scene_actions 인덱스 — 이 비트가 시작되는 순간의 상태
  summary?: string;
  characters: StageCharacterState[];  // 씬의 사람 인물 전원(화면 밖이어도 어딘가에 있다)
  end_characters?: StageCharacterState[]; // 비트 안에서 이동·자세 변화가 있으면 끝 상태
}

/** 인물 상태 장부(#ledger 2026-09-03, 무대 진단서 2번): 비트 안의 상태 변화와 그것을 보여주는 샷. */
export interface StateTransition {
  character_id: string;
  beat: number;                       // 변화가 일어나는 비트(그 비트의 start → end)
  kind: 'posture' | 'move';
  from: string;                       // 자세 낱말 또는 "x,y"
  to: string;
  verb: string;                       // 영어 동작 — 보이는 샷의 character_motion 으로 보충된다
  distance_m?: number;
  /** 이 비트에서 인물이 프레임 안에 있는 샷들 */
  shown_by: string[];
  /** character_motion 을 보충한 샷들 */
  injected_into: string[];
  covered: boolean;
  /** 전이 소유권(2026-09-05): 이 변화를 보여주는 단 하나의 샷. 앞 샷은 START 상태, 뒤 샷은 END 상태로 고정된다. */
  owner?: string | null;
}

export interface SceneLedger {
  scene_id: string;
  transitions: StateTransition[];
}

export interface SceneStage {
  scene_id: string;
  unit: 'm';
  landmarks: StageLandmark[];
  /** 180° 축 — 두 인물(또는 표지) 사이 선. from→to 를 바라볼 때 camera_side 쪽에 카메라가 머문다. */
  axis: { from: string; to: string } | null;
  camera_side: 'left' | 'right';
  beats: StageBeat[];
  notes?: string;
  /** v4 뒤 채워지는 상태 장부(어느 샷이 변화를 보여주나). 무대 생성 시점엔 없다. */
  ledger?: SceneLedger;
  /** 무대 계약 버전. 2 = 근거 게이트 프롬프트(evidence 필수, 2026-09-05). 없으면 옛 무대 — 게이트를 걸지 않는다. */
  version?: number;
}

export type CompassDir = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';

/** v4 가 무대 위에 두는 카메라 — 위치는 여기서 계산한다(LLM 은 방향·높이·렌즈·피사체만 고른다). */
export interface ShotCameraSetup {
  /** 피사체: character_id | landmark id | 'group'(씬 인물 전원) | character_id[] */
  subject: string | string[];
  /** 카메라가 피사체 기준 어느 쪽에 서는가(세계 나침반). S = 피사체의 남쪽에서 북쪽을 본다. */
  from_direction: CompassDir;
  height: 'eye' | 'low' | 'high' | 'overhead';
  lens_mm: number;
  /** OTS — 이 인물의 어깨 너머에서 subject 를 본다 */
  over_shoulder_of?: string | null;
  /** 축을 넘는 샷은 동기가 있을 때만(중립 샷·화면 안 이동 뒤) — 아니면 계산이 축 안쪽으로 되돌린다 */
  axis_cross?: 'none' | 'motivated';
  /** 카메라 무브의 끝(달리·트래킹): 방향/거리 배율. 없으면 camera_motion 에서 추정.
   *  subject(#camera-motivation reveal): 드러날 대상 id — 코드가 START 밖·END 안을 검사하고 END 카메라를 그쪽으로 교정한다. */
  end?: { from_direction?: CompassDir; distance_scale?: number; subject?: string } | null;
  /** #camera-motivation pov: 시점 주인 character_id — 카메라가 그 인물의 눈에 놓이고 그 인물은 프레임에서 봉인된다. */
  pov_of?: string | null;
}

export type ScreenPositionWord =
  | 'off_left' | 'frame_edge_left' | 'left_third' | 'center_third' | 'right_third' | 'frame_edge_right' | 'off_right'
  | 'off_top' | 'off_bottom';
export type DepthBand = 'foreground' | 'midground' | 'background';
export type FacingWord =
  | 'front' | 'three_quarter_front_left' | 'three_quarter_front_right'
  | 'profile_left' | 'profile_right'
  | 'three_quarter_back_left' | 'three_quarter_back_right' | 'back';

export interface ScreenPlacement {
  in_frame: boolean;
  screen_x: number;          // -1(왼쪽 끝)…1(오른쪽 끝)
  screen_y: number;          // 발 위치, -1(아래)…1(위)
  distance_m: number;
  apparent_height: number;   // 프레임 높이 대비 인물 키(1 = 꽉 참, >1 = 잘림)
  position_in_frame: ScreenPositionWord;
  depth_band: DepthBand;
  facing: FacingWord;
  /** 무대 자세 — 누운 인물은 향 문장 대신 '누워 있음'으로 서술한다 */
  posture?: StagePosture;
  /** 지면 위 높이(m) — 도약·비행 END 추정에서만 0 보다 크다. 배치도는 이 인물의 발밑 타원을 그리지 않는다. */
  elevation_m?: number;
}

export interface StageCamera {
  x: number; y: number; z: number;
  look_at: { x: number; y: number; z: number };
  lens_mm: number;
  hfov_deg: number;
}

/** 무대 + camera_setup 에서 계산한 화면 배치(START/END). 러프·실사 프롬프트와 검증의 진실. */
export interface ShotScreenLayout {
  beat: number;
  camera: StageCamera;
  end_camera?: StageCamera;
  /** 축 보정 — 카메라가 축 반대편에 놓여 축 안쪽으로 거울 반사했다 */
  axis_corrected?: boolean;
  characters: Array<{
    character_id: string;
    start: ScreenPlacement;
    end?: ScreenPlacement;
    /** 명단 규칙(2026-09-05): 프레임 안이지만 화면 높이 8% 미만 — blocking 에서 빼고 "먼 인물"로만 서술한다. */
    distant?: boolean;
  }>;
  /** 프레임 밖 봉인(2026-09-05): 씬에 있지만 이 카메라의 프레임 밖인 인물 id — 프롬프트가 "그리지 말 것"으로 못박는다. */
  off_frame?: string[];
  /** #camera-motivation pov: 카메라가 이 인물의 눈이다(그 인물은 off_frame 에도 든다). */
  pov_of?: string;
  /** #camera-motivation reveal: 대상이 START 밖·END 안인지의 검사 결과. resolved = 코드가 END 카메라를 대상 쪽으로 돌렸다. */
  reveal?: { target: string; in_start: boolean; in_end: boolean; resolved: boolean };
  /** END 추정(#derived-end 2026-09-08, 오너 결정): 무대 비트에 END 가 없을 때 동작·카메라 문장에서 유도한 END —
   *  러프(previz) 전용. characters = 추정된 인물 id, camera = END 카메라도 추정. 무대 원장·실사는 읽지 않는다. */
  end_derived?: { characters: string[]; camera: boolean };
  issues: string[];
}

// =====================================================================
// Découpage: 감독의 beat→shot 분해 (Director's authored shot breakdown)
//   linear_pipeline.md Turn 7 설계. S3 내러티브 비트와 샷을 분리한다.
//     - 비트(scene_actions) = "무슨 일이 일어나는가" (내러티브 단위)
//     - 샷 = "어떻게 찍는가" (카메라 단위)
//     - 둘의 매핑(N:M)이 감독의 1차 craft = découpage
//   시간 제약은 driver가 아니라 validator: 감독이 샷 수를 저작, action_budget이 검증.
//   V3/V4 사이에 위치. V4는 이 데쿠파주를 받아 각 샷을 3분할로 살만 붙인다.
// =====================================================================

export type ShotOperation =
  | 'derived'   // 비트 1:1 (기본)
  | 'added'     // 스토리에 없는 샷 추가 (establishing/cutaway/reaction/insert) — 연출의 핵심
  | 'merged'    // 여러 비트를 한 샷으로 (롱테이크/oner)
  | 'split';    // 한 비트를 여러 샷으로 (커버리지/리듬)

export type ShotFunction =
  | 'establishing'  // 공간/스케일 설정 (오리엔테이션)
  | 'master'        // 씬 전체를 담는 기준 샷
  | 'action'        // 주요 행동
  | 'reaction'      // 인물 반응 (대사/사건에 대한)
  | 'insert'        // 소품/디테일 클로즈업 (서사적 의미)
  | 'cutaway'       // 다른 대상으로 시선 분산 (긴장/리듬)
  | 'detail'        // 질감/분위기 디테일
  | 'pov'           // 인물 시점
  | 'reveal'        // 정보 공개 (push-in/pull-back)
  | 'transition';   // 씬/시간 전환

export type RhythmRole =
  | 'establish'   // 느린 오리엔테이션 (긴 호흡)
  | 'develop'     // 전개 (중간 템포)
  | 'punctuate'   // 강조 컷 (짧고 강함)
  | 'sustain'     // 유지 (긴 테이크, 몰입)
  | 'accelerate'  // 가속 (점점 짧아지는 컷)
  | 'breath';     // 쉼 (정적 비트, 눈 휴식)

export interface DecoupageShot {
  shot_id: string;
  scene_id: string;
  operation: ShotOperation;
  shot_function: ShotFunction;
  // scene.scene_actions 인덱스 매핑.
  //   derived=[i] / merged=[i,j,..] / split=[i] (여러 split 샷이 같은 i 공유) / added=[]
  source_beats: number[];
  added_rationale?: string;        // operation==='added'일 때 필수: 왜 이 스토리-부재 샷이 필요한가
  beat_summary: string;            // 이 샷이 담는 내용 (derived/merged/split=비트 텍스트, added=추가 내용) — EN base(S7)
  beat_summary_native?: string;    // 같은 내용의 유저 언어 병기(#shot-story 2026-07-21) — 표시 전용(실행 중 프리뷰). 하류 생성은 beat_summary(EN)만 소비.
  shot_size: 'EWS' | 'WS' | 'FS' | 'MFS' | 'MS' | 'MCU' | 'CU' | 'ECU' | 'OTS' | '2S' | 'POV';
  intended_duration_seconds: number;
  rhythm_role: RhythmRole;
  camera_intent: 'static' | 'motivated_move';
  /** @deprecated 자유 문장 동기 — #camera-motivation(2026-09-07)부터 camera_motivation(닫힌 여섯)이 진실. 옛 run 읽기용. */
  camera_move_motivation?: string;
  /** #camera-motivation: motivated_move 의 동기(여섯 중 하나). 없으면 코드가 static 으로 내린다. */
  camera_motivation?: CameraMotivation | null;
  /** 동기의 대상 id(character_id | landmark id | prop). energy 만 없이 가능. */
  camera_target?: string | null;
  dramatic_purpose: string;
}

export interface SceneDecoupage {
  scene_id: string;
  beat_count: number;              // scene_actions 수
  shot_count: number;              // 데쿠파주가 저작한 샷 수 (beat_count와 독립적으로 결정)
  coverage_ratio: number;          // shot_count / beat_count
  rhythm_profile: string;          // 씬의 정적/동적 에너지 곡선 (1줄)
  uncovered_beats: number[];       // 의도적으로 생략(REMOVE)한 비트 인덱스 (기본 빈 배열)
  shots: DecoupageShot[];
  /** 고른 길이 맞춤(2026-11-10)으로 이 씬을 이미 한 번 다시 나눴다 — 이어달리기 때 또 부르지 않는다. */
  runtime_fit_retried?: boolean;
}

export interface DecoupagePlan {
  scenes: SceneDecoupage[];
  total_shots: number;
  total_added: number;             // 감독이 추가한 스토리-부재 샷 수
  total_merged: number;
  total_split: number;
  director_notes: string;          // 전체 데쿠파주 전략 요약
}

// =====================================================================
// V4: 샷 단위 3분할 (T2I2V 파이프라인 대응)
//   V4a: 연출 의도 (story beat 1:1 매핑)
//   V4b: 정적 시각 (Image 생성 입력 — 풍부)
//   V4c: 동적 시각 (Video 생성 입력 — 압축)
// =====================================================================

export interface ShotIntent {
  shot_id: string;
  scene_id: string;
  story_beat_ref: number;            // S3.scenes[i].scene_actions의 index
  dramatic_purpose: string;          // 예: "Kai의 망설임 노출"
  duration_seconds: number;          // 보통 5~15초 (action_budget 기반)
  duration_justification: string;    // 왜 이 길이인가
  audience_focus: string;            // 관객 시선이 머무는 지점
  // #story-2(2026-09-01 오너 확정): 이 샷의 감정 아치 — 한두 단어(영어). 연쇄 검출기
  //   (detectEmotionChainIssues)가 같은 씬 인접 샷의 to→from 이음을 검사한다.
  emotion_arc?: { from: string; to: string };
  shot_position_in_scene:
    | 'opening' | 'developing' | 'climax' | 'resolution' | 'transition';

  // 데쿠파주 출처 (decoupageDriven 시 v4 가 결정론적 주입 — beat→shot 추적성 #8). compact/legacy 면 미설정.
  operation?: ShotOperation;
  source_beats?: number[];           // 이 샷이 담는 scene_actions 인덱스 (story_beat_ref 단수의 확장)
  shot_function?: ShotFunction;
  rhythm_role?: RhythmRole;
}

export interface ShotStaticSpec {
  shot_id: string;

  // 카메라 (frame start 기준 정적)
  lens_mm: number;                   // V3.lens_vocabulary에서 선택
  shot_type: string;                 // EWS, WS, MS, MCU, CU, ECU, OTS, 2S, INSERT, POV
  camera_angle: string;              // eye_level, low, high, dutch, overhead 등
  focal_distance_m?: number;
  depth_of_field: 'shallow' | 'medium' | 'deep';

  // 구도
  framing: {
    rule: 'thirds' | 'center' | 'symmetry' | 'diagonal' | 'frame_in_frame' | 'asymmetric';
    layers: { foreground?: string; midground?: string; background?: string };
    focal_point: string;             // 관객 시선이 머무는 화면 지점
  };

  // 조명 (이 순간 frozen)
  lighting: {
    key_fill_ratio: string;
    color_temp_kelvin: number;
    quality: 'hard' | 'soft' | 'diffused';
    key_direction: string;           // top_left, front, side_right 등
  };

  // 캐릭터 blocking
  character_blocking: Array<{
    character_id: string;
    position_in_frame: string;       // left_third, center, frame_edge_right
    pose: string;                    // standing_facing_left, seated_back_to_camera
    gaze: string;                    // toward_camera, off_screen_left, down
    asset_version: string;           // v1, v2 (의상/상태 버전)
  }>;

  // 소품
  prop_placement: Array<{
    prop: string;
    position_in_frame: string;
    significance?: string;
  }>;

  // 색/질감 emphasis
  palette_emphasis: string[];        // V3.palette_emphasis 중 이 샷 강조 색
  texture_notes: string;
  color_grading_intent: string;

  // 최종 출력 (compile 결과)
  first_frame_prompt: string;        // Image 생성기 입력 (200~400자 OK)

  // #stage(2026-09-03): 무대 위 카메라(LLM 선택) + 계산된 화면 배치. 무대가 없는 run(구 state·
  //   compact 폴백)은 둘 다 없고 character_blocking[].position_in_frame 이 LLM 값 그대로다.
  camera_setup?: ShotCameraSetup;
  screen_layout?: ShotScreenLayout;
}

export interface ShotDynamicSpec {
  shot_id: string;

  // 카메라 모션 (5~15초 동안)
  //   낱말은 motion-vocabulary.ts 정본. 단 이 타입은 **계약이지 보증이 아니다** — 값의 출처가
  //   LLM 출력이라 어휘를 벗어난 문자열이 그대로 실릴 수 있다(실측: `pan_right`).
  //   그래서 읽는 쪽은 normalizeCameraMotion() 을 한 번 통과시킨다.
  camera_motion: {
    type: CameraMotionType;
    direction?: string;              // left/right/up/down/forward/backward/none
    speed: MotionSpeed;
    magnitude: CameraMagnitude;      // 카메라는 가운데가 'moderate'
    /** #camera-motivation(2026-09-07): 움직이는 카메라의 동기(닫힌 여섯). 정지 카메라는 없어도 된다. */
    motivation?: CameraMotivation | null;
    /** 동기의 대상 id — 러프·영상 프롬프트가 이름으로 "왜"를 적는다. */
    target?: string | null;
  };

  // 캐릭터 모션 (1~2개 동사로 압축)
  character_motion: Array<{
    character_id: string;
    verb: string;                    // 동사 1~2개
    magnitude: CharacterMagnitude;   // 인물은 가운데가 'medium' (카메라와 다르다 — 혼동이 잦다)
    /** 'ledger' = 상태 장부가 보충한 배경 동작(#ledger) — LLM 출력이 아니다 */
    source?: 'writer' | 'ledger';
  }>;

  // 시선 arc (선택)
  gaze_arc?: Array<{
    character_id: string;
    from: string;
    to: string;
  }>;

  // 환경 변화 (선택)
  environmental_change?: Array<{
    type: string;                    // rain_intensifies, light_flicker
    magnitude: 'subtle' | 'moderate' | 'strong';
  }>;

  // 전환
  transition_in?: 'cut' | 'fade' | 'dissolve' | 'match_cut' | 'pre_lap' | 'l_cut';
  transition_out?: 'cut' | 'fade' | 'dissolve' | 'match_cut' | 'j_cut';

  // 최종 출력 (compile 결과)
  motion_prompt: string;             // Video 생성기 입력 (50~80자, 동사 1~2개)
}

export interface ShotDesign {
  intent: ShotIntent;
  static_spec: ShotStaticSpec;
  dynamic_spec: ShotDynamicSpec;
}

// =====================================================================
// 샷 시퀀스 (최종 출력)
// =====================================================================

export interface ShotSequenceItem {
  shot_id: string;
  duration_seconds: number;

  // S 정보
  S: {
    scene_id: string;
    scene_purpose: string;
    emotion_beat: { start: string; end: string };
    character_action: string;
    dialogue?: string;
  };

  // C 정보
  C: {
    hook_type?: string;
    causal_link: { from: string | null; to: string | null };
    motif_active?: string;
    info_disclosure: string;
  };

  // V 정보
  V: {
    camera: { type: string; angle: string; movement: string };
    lighting: { key_fill_ratio: string; color_temp: string };
    composition: string;
    mood: string;
  };

  // 에셋 참조
  assets: {
    // appearance_key는 DB 저장 경계에서 scene narrative_time으로 해소된다.
    // 그 전 단계는 L4 asset_version만 운반하며 DB 모습을 추측하지 않는다.
    characters: Array<{ id: string; asset_version: string; appearance_key?: string; visible_parts?: string[] }>;
    locations: Array<{ id: string; asset_version: string }>;
    props?: Array<{ id: string; asset_version: string; first_appearance?: boolean }>;
  };

  // 첫 프레임 생성 (Qwen3 Image)
  first_frame_generation: {
    base_assets: string[];
    composition_prompt: string;
  };

  // 영상 생성 (Hunyuan Video 1.5)
  video_generation: {
    motion_prompt: string;
  };

  // 액션 예산 검증
  action_budget: {
    primary_action_count: number;
    secondary_action_count: number;
    camera_movement_complexity: 'none' | 'simple' | 'complex';
    environmental_changes: number;
    passed_validation: boolean;
  };

  // 연속성 메타
  continuity: {
    carry_forward_from: string | null;
    consistent_elements: string[];
    changes: string[];
    is_scene_transition: boolean;
  };

  // ── #p2-wiring 2026-08-04 ──
  // 원본 v4 설계의 shot_id — shotCheck 분할·리넘버 뒤에도 러프보드가 state.shotDesign 의
  // rich spec 을 올바른 샷에 조인하기 위한 provenance 포인터 (분할 자식은 부모 설계 상속).
  design_ref?: string;
  // #dialogue-join 2026-08-10: shotCheck 분할·리넘버 *전* 의 id (분할 자식 = 부모 id).
  //   대사 트랙은 데쿠파주 id 공간에 키가 잡혀 있는데 최종 시퀀스는 위치 기준으로 리넘버되므로,
  //   최종 shot_id 로 조인하면 대사가 엉뚱한 샷에 붙는다(f32b3f50 실측: 137샷 중 98샷 오배치).
  //   이 필드가 유일한 정합 조인 키다. 미보유(구 state)면 소비자가 직접 id 조인으로 폴백.
  source_shot_id?: string;
  // v4 static_spec 원본 — persist 가 shots.static_spec 으로 운반 (facet 렌더·prompt 캐시 소스).
  static_spec?: ShotStaticSpec;
  // v4 dynamic_spec 원본(#motion-contract 2026-08-07) — persist 가 shots.dynamic_spec 으로 운반.
  //   영상 생성의 모션 계약(카메라 static/방향/속도·인물 동사·시선 arc) 소스. static_spec 과 대칭.
  dynamic_spec?: ShotDynamicSpec;
  // shotCheck 채널1: CRITICAL/WARNING 제약 — persist 가 shots.check_notes 로 운반, 생성 프롬프트에 첨부.
  check_notes?: ShotCheckNote[];
  // #duration-surgery(2026-08-31): 의도적 롱테이크 태그 — 재배분 감액 면제. v4 가
  //   duration_justification "LONG TAKE — …" 마커로 선언하면 c_application 이 매핑한다.
  pacing_intent?: 'long_take';
  // #story-2: 샷별 감정 아치(intent.emotion_arc 운반) — 분할 자식은 미설정(연쇄 검사 skip).
  emotion_arc?: { from: string; to: string };
  // #coverage-first(2026-09-02): 데쿠파주 출처(intent 의 source_beats/shot_function 운반) —
  //   커버리지 결함 검출기(detectCoverageGapIssues)의 입력. 분할 자식·구 산출은 미설정.
  source_beats?: number[];
  shot_function?: ShotFunction;
}

export interface ShotSequence {
  project_id: string;
  total_shots: number;
  total_duration_seconds: number;
  depth_level: DepthLevel;
  shots: ShotSequenceItem[];
}

// =====================================================================
// 샷 단위 대사 트랙 (#dialogue-v4 2026-07-23) — 대사 스테이지(stages/dialogue.ts) 산출.
//   lab/exp2 블라인드 A/B에서 확정된 V4 구성: 보이스 프로파일 + 씬 순차 글로벌 메모리
//   + 3규율(침묵 예산·정보 공개 순서·명대사 금지). persist가 shots.dialogue_lines로 매핑한다.
// =====================================================================

/** 인물 보이스(어투) 프로파일 — 대사 스테이지 상류에서 캐스트로부터 설계 */
export interface VoiceProfile {
  character_id: string;
  name: string;
  speech_style: string;          // 말투 한 줄 (예: "무뚝뚝한 반말, 필요한 말만")
  formality: string;             // 반말/존댓말/혼용 + 상대별 변화
  sentence_length: string;
  verbal_tics: string[];         // 말버릇
  emotional_expression: string;  // 감정을 말로 드러내는 방식
  taboo: string;                 // 절대 쓰지 않을 말투/어휘
  example_lines: string[];
}

export interface ShotDialogueLine {
  character_id: string;
  line: string;
  delivery?: string;
}

export interface ShotDialogue {
  shot_id: string;               // decoupage 표준화 shot_id (shot_N)
  dialogue: ShotDialogueLine[];  // 빈 배열 = 침묵 샷 (정상)
  narration: string | null;      // 보이스오버 — 서사적으로 필요할 때만
  sound?: string[];              // 소리 메모(만화 효과음) — 원작 그대로 쓰는 대본만. 영상 지시문 · Editor 메모(2026-12-20 오너)
}

export interface SceneShotDialogue {
  scene_id: string;
  shots: ShotDialogue[];
}

/** 씬 순차 전개 메모리 — 대사 일관성 저장소 (V4의 "확립된 사실"이 정보 공개 순서의 진실) */
export interface DialogueMemory {
  established_facts: string[];
  relationship_state: string;
  tone_notes: string;
  notable_lines: { character_id: string; line: string }[];
}

/** 대사 스테이지 최종 산출 — writer_runs.state.dialogue */
export interface DialogueTrack {
  profiles: VoiceProfile[];
  scenes: SceneShotDialogue[];
}

// Render Spec 타입(`RenderPromptsOutput`/`T2IPrompt`/`TI2VPrompt`/`ShotGenerationPrompts`)은
// 본 파일 상단(50번대 줄)에 정의됨. l5_prompts.ts 참조.
// 향후 provider-specific 확장(seed/cfg/asset path/IP-Adapter 등)은 그 위에서.

// =====================================================================
// 통합 결과 (모든 단계 + 최종 샷 시퀀스)
// =====================================================================

export interface PipelineResult {
  project_id: string;
  input: PipelineInput;
  genre: Genre;
  narrativeStructure: NarrativeStructure;
  characters: Characters;
  scenes: Scenes;
  storyCheck: StoryCheckReport;
  visualIdentity: VisualIdentity;        // v0 (format+style)
  actVisualArc: ActVisualArc;            // v1 (막별 비주얼 아크)
  characterVisual: CharacterVisual;      // v2 (인물 비주얼)
  worldVisual: WorldVisual;              // v2 (월드 비주얼)
  sceneCinematography: SceneCinematography[];   // 씬 단위 비주얼 플랜
  decoupage: DecoupagePlan;              // 감독 beat→shot 분해 (#8 가시화)
  shotDesign: ShotDesign[];              // 샷 단위 3분할 (intent + static + dynamic)
  shotCheck: ShotCheckReport;
  shotSequence: ShotSequence;
  renderPrompts: RenderPromptsOutput;  // T2I + TI2V 최종 프롬프트
  metadata: {
    started_at: string;
    completed_at: string;
    total_duration_ms: number;
    llm_calls: {
      gemini: number;
      claude: number;
      local: number;
    };
  };
}
