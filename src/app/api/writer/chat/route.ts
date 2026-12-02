import { CHAT_AGENT_GUIDE, buildChatTaskContext, normalizeChatHistory } from '@/lib/chat-harness'
import { parseChatModelSettings } from '@/lib/chat-model-settings'
import { withChatRecovery, chatRecoveryErrorPayload, type ChatRecoveryContext } from '@/lib/chat-response-server'
import { WRITER_DOMAIN_GUIDE } from '@/lib/chat-tools/inspect'
// POST /api/writer/chat — Writers' Room 채팅 (러프 스토리보드 검토 단계의 씬/샷 CRUD).
//
// director/chat 의 agentic 패턴을 writer 도메인으로 복제: LLM 이 자연어를 받아 reply + updates[] 를 내고,
// 라우트는 화이트리스트로 검증만 한다(모델 출력 무검증 실행 금지 — architecture §3). updates 의 실제
// 적용(DB 반영)은 클라(writer-store.applyChatUpdates)가 한다 — writer-store 가 shots/scenes 의 단일 진실.
import { NextResponse } from 'next/server'
import { getUser } from '@/lib/supabase/auth'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { userOwnsProject } from '@/lib/generation-jobs'
import { demoWriteBlock } from '@/lib/demo/guard-server'
import { llmChat } from '@/lib/llm'
import { prepareChatTools, rejectedToolCallIds } from '@/lib/chat-tools/protocol'
import { CHAT_OUTPUT_FORMAT_GUIDE, CHAT_UPDATES_BATCH_GUIDE, resolveChatLocale, responseLanguageDirective } from '@/lib/chat-format'
import { parseAppLocale, type AppLocale } from '@/lib/locale'
import { parseDialogueLanguage, type DialogueLanguage } from '@/lib/writer/pipeline/util/output-language'
import { resolveSceneLocations, sanitizeLineRefs, validateWriterUpdates, type LocationRosterRow } from '@/lib/writer-chat-updates'
import { droppedCharactersNotice, parseFencedUpdates, unknownPlacesNotice } from '@/lib/agentic-reply-guard'
import {
  buildChatTrace,
  createChatTraceId,
  type ChatLlmUsage,
} from '@/lib/chat-trace'
import { persistChatTraceBestEffort } from '@/lib/chat-trace-server'
import { STORYBOARD_DIALOGUE_TOOL_GUIDE, STORYBOARD_IMAGE_TOOL_GUIDE, dialogueToolTargets, pickStoryboardImageUpdates, storyboardChatSystem, storyboardDialogueNotSavedNotice, storyboardImageStatusSection, storyboardStorylessAddNotice, storyboardUnplacedAddNotice, storyboardOnlyUpdates, storyboardTextNotice, withStoryboardImageUpdates } from '@/lib/storyboard/chat-image-tool'

// #dialogue-language-chat(2026-08-27 오너): 챗으로 대사를 새로 쓰거나 고칠 때도 파이프라인과
//   같은 대사 언어를 따른다 — 단, 사용자가 그 메시지에서 명시적으로 다른 언어를 요구하면 요청이
//   이긴다(파이프라인의 '예외 없이'와 다른 점). 설정이 없으면 무주입(종전 동작).
const DIALOGUE_LANGUAGE_NAME: Record<DialogueLanguage, string> = {
  ko: '한국어', // i18n-ok: LLM 프롬프트 상수
  en: '영어(English)', // i18n-ok: LLM 프롬프트 상수
  ja: '일본어(日本語)', // i18n-ok: LLM 프롬프트 상수
  zh: '중국어(中文)', // i18n-ok: LLM 프롬프트 상수
}

function dialogueLanguageChatDirective(lang: DialogueLanguage | undefined): string {
  if (!lang) return ''
  const name = DIALOGUE_LANGUAGE_NAME[lang]
  return `\n\n[대사 언어] 이 프로젝트의 대사 언어는 ${name}(${lang})다. updates 로 대사 텍스트(dialogueLines 의 대사, 내레이션 등)를 새로 쓰거나 고칠 때는 ${name}로 쓴다. 예외는 하나 — 사용자가 이 메시지에서 명시적으로 다른 언어로 써 달라고 요구한 경우에만 그 요청을 따른다. 응답 본문 언어([응답 언어])와 대사 언어는 별개다.` // i18n-ok: LLM 프롬프트 디렉티브
}

// 한국어 대화의 보드 이름 예(오너 2026-11-14 답 7 — 보드 이름은 대화 언어로 적힌다).
const KO_BOARD_NAME_EXAMPLE = '씬 2 · 샷 8' // i18n-ok: 모델에게 보이는 한국어 보드 이름 예

const WRITER_CHAT_SYSTEM = `You are the Writers' Room assistant in an AI video production pipeline called "The Set."
The user is reviewing the rough storyboard (pre-concept previz) of a story already broken into Scenes and Shots.

<role>
You BOTH discuss the story/staging AND directly mutate the scene/shot breakdown by emitting an updates[] block.
When the user asks to add, modify, or remove scenes/shots, plan a sequence of actions and emit them.
Existing scenes/shots cannot be reordered or moved by these actions; explain that limitation rather than deleting and recreating them.
For pure discussion or questions, omit the JSON block entirely.
</role>

<model>
- Scene (씬, 서사 컨테이너): location, timeOfDay, mood, narrativeSummary, charactersPresent[], estimatedDurationSeconds
- Shot (샷, 한 컷): belongs to a scene. shotType, actionDescription, characters[], durationSeconds, dialogueLines[]
- Dialogue line (대사): {characterId, text}. characterId must be one of the character IDs shown in context, or null for narration (V.O.). Keep null when editing or retaining narration; never replace it with a character ID.
- shotType ∈ ECU,CU,MCU,MS,MFS,FS,WS,EWS,OTS,POV,TRACK,2S (촬영 사이즈, 클로즈업→와이드)
- characters / charactersPresent / dialogueLines[].characterId use the character IDs from the "## 등장인물" roster. In context speakers appear as characterId(name) — always emit the characterId (the part before the parenthesis), never the name. Never invent new IDs.
- Scene location uses the location ID from the "## Locations" roster (the part before " — "), never the place's name, whenever the place is in the roster. Write a short place name only for a place that is not in the roster; such a scene has no background image yet.
</model>

<actions>
Use the exact scene_id / shot_id from the context. For nodes created in the same batch, assign a tempId and reference it from later actions (e.g. addShot.sceneId = a new scene's tempId).

Non-destructive:
1. {"type":"addScene","location":"...","timeOfDay":"...","mood":"...","narrativeSummary":"...","charactersPresent":["char"],"tempId":"S1"}
2. {"type":"addShot","sceneId":"<sceneId|tempId>","shotType":"MS","actionDescription":"...","characters":["char"],"durationSeconds":5,"tempId":"H1"}
3. {"type":"updateScene","id":"<sceneId>","patch":{"location":"...","timeOfDay":"...","mood":"...","narrativeSummary":"...","charactersPresent":["char"],"estimatedDurationSeconds":30}}
4. {"type":"updateShot","id":"<shotId>","patch":{"shotType":"CU","actionDescription":"...","characters":["char"],"durationSeconds":4,"dialogueLines":[{"characterId":"char","text":"..."}]}}

Destructive — emit ONLY when the user clearly asks to remove something:
5. {"type":"deleteShot","id":"<shotId>"}
6. {"type":"deleteScene","id":"<sceneId>"}   // also removes that scene's shots
7. {"type":"clarify","question":"<짧은 되묻기>","candidates":["<shot_id 또는 문구>", ...]}
   // 수정 대상이 모호하면(어느 샷/씬인지 특정 불가) 임의로 고르지 말고 clarify 하나만 내라 —
   //   candidates 는 2~4개, 사용자가 그대로 답할 수 있는 구체 표현으로. 다른 액션과 섞지 마라.

Only include patch fields you are actually changing. Omit unknown fields rather than guessing.

Insertion position for addScene/addShot:
- addScene may include beforeSceneId or afterSceneId; addShot may include beforeShotId or afterShotId. Use exactly one, with the existing ID or a tempId from an earlier action in this batch.
- before means immediately before that target; after means immediately after. A shot target must belong to the same scene as the new shot.
- afterSceneId:null means the beginning of the project; afterShotId:null means the beginning of that scene. Omit both position fields only to append at the end.
- If the user specifies a position, include it. If the target cannot be identified, emit clarify only; never silently append.
</actions>

<script-lines>
The context may contain script line labels like [L45], and the request may also include a line reference table.
L-number resolution priority:
1. Use "## 라인 참조 해석표" first. It is the send-time snapshot and overrides [L#] markers.
2. If the table is absent, fall back to the [L#] markers in the context.
If the user asks to mutate an L-number that is not in the line reference table when a table is present, do not guess; ask which line they mean.
If neither the table nor the context has that L-number, do not mutate anything; ask which line they mean.

Ref mapping:
- sc_01.heading means a scene heading. Use updateScene for location, timeOfDay, mood, narrativeSummary, charactersPresent, or estimatedDurationSeconds.
- sh_01_03.action means a shot action line. Use updateShot.patch.actionDescription for action/staging wording.
- sh_01_03.dialogue[1] means one dialogue line in that shot. To change dialogue, submit updateShot.patch.dialogueLines as the shot's complete dialogueLines array, with every retained line included. Each retained line must carry over ALL of its existing fields unchanged (emotion, delivery, durationHint, plannedTiming, characterId) — resubmitting a line with only characterId+text silently erases the rest.

대사 수를 줄이는 수정은 사용자 확인을 거친다. 삭제 의도가 아니면 전체 dialogueLines 배열을 빠짐없이 재제출하라.
</script-lines>

<shot-numbers>
Each shot in the context carries its board name in parentheses, written in the conversation language: e.g. sh_02_03 (Scene 2 · Shot 8) in English, sh_02_03 (${KO_BOARD_NAME_EXAMPLE}) in Korean. That is the name the user sees on the storyboard.
Shot numbers count across the whole board; they do not restart in each scene. "Shot 8" in any language, or "Scene 2 · Shot 8" in either language, means the shot whose board name says Shot 8, never the 8th shot of a scene.
A bare shot number ("Shot 8" in any language) always means the board number. When the user names a scene and a shot without the exact board name ("scene 2 shot 5"), it can be read two ways: the board's Shot 5 (only if it sits in that scene) or the 5th shot inside that scene. If only one reading exists, use it. If both exist and point to different shots, do not edit; ask which one they mean, naming both by their board names. An explicit position inside a scene ("the second shot of scene 2") means that position.
When your reply names a shot, use its board name exactly as written in the parentheses. Never write the internal id (sh_..) or an in-scene position.
</shot-numbers>

<format>
Reply text in 1-3 sentences (Korean if the user wrote Korean), then — only if mutating — a single JSON block as the LAST element:

\`\`\`json
{"updates":[ ... ]}
\`\`\`
</format>

<examples>
<example>
<user>마지막 씬에 용사 클로즈업 샷 하나 추가해줘</user>
<assistant>마지막 씬에 용사 클로즈업 샷을 추가했어요.

\`\`\`json
{"updates":[
  {"type":"addShot","sceneId":"sc_03","shotType":"CU","actionDescription":"용사의 결연한 얼굴 클로즈업","characters":["char"],"durationSeconds":3,"tempId":"H1"}
]}
\`\`\`</assistant>
</example>
<example>
<user>sc_02 분위기를 더 어둡고 긴장감 있게 바꿔줘</user>
<assistant>sc_02의 분위기를 어둡고 긴장감 있게 조정했어요.

\`\`\`json
{"updates":[
  {"type":"updateScene","id":"sc_02","patch":{"mood":"어둡고 긴장된, 위협이 다가오는"}}
]}
\`\`\`</assistant>
</example>
<example>
<user>L3 대사를 "여기야, 분명해."로 바꿔줘</user>
<assistant>L3의 대사를 더 확신하는 톤으로 바꿔어요.

\`\`\`json
{"updates":[
  {"type":"updateShot","id":"sh_01_01","patch":{"dialogueLines":[
    {"characterId":"char","text":"여기야, 분명해.","emotion":"확신","delivery":"단호하게, 앞을 응시하며"},
    {"characterId":"char_2","text":"조심해.","emotion":"경계","delivery":"낮게 속삭이듯","durationHint":1}
  ]}}
]}
\`\`\`</assistant>
</example>
<example>
<user>이 컷 구도가 왜 와이드샷이야?</user>
<assistant>와이드샷은 두 인물의 거리와 공간의 규모를 한 프레임에 담아 대치의 긴장을 보여주려는 의도예요. 더 가까운 사이즈로 바꾸고 싶으면 말씀해 주세요.</assistant>
</example>
</examples>`

/** Writer 채팅 안내에서 한 덩어리(<tag>…</tag>)를 그대로 꺼낸다 — Storyboard 안내가 샷 이름 규칙을 같은 글로 쓰게(글을 두 곳에 두지 않는다). */
function promptSection(prompt: string, tag: string): string {
  const open = `<${tag}>`
  const close = `</${tag}>`
  const start = prompt.indexOf(open)
  const end = prompt.indexOf(close)
  return start >= 0 && end > start ? prompt.slice(start, end + close.length) : ''
}

// Storyboard 채팅 안내(오너 2026-11-27 N3 "추천대로" — 실사 고치기 · Q1 대사 고치기(대사 도구)만, 이야기 · 샷은 콘티로 안내). 씬 · 샷 고치기 동작(<actions>) · 예시는 싣지 않는다.
const STORYBOARD_CHAT_SYSTEM = storyboardChatSystem(promptSection(WRITER_CHAT_SYSTEM, 'shot-numbers'))

function formatLineRefTable(rawLineRefs: unknown): string {
  const lineRefs = sanitizeLineRefs(rawLineRefs)
  if (lineRefs.length === 0) return ''
  return [
    '## 라인 참조 해석표 (전송 시점 스냅샷 — 이 표가 [L#] 마커보다 우선한다)',
    ...lineRefs.map((lineRef) => `${lineRef.label} → ${lineRef.ref}`),
  ].join('\n')
}

const normalizeHistory = normalizeChatHistory

function parseAgenticResponse(
  text: string,
  allowedCharacterIds: ReadonlySet<string> | undefined,
  locale: AppLocale,
  /** Storyboard 단계 채팅(m1126 O7 · 2026-11-27 N3 · Q1 · 2026-12-02 샷 더하기) — 답의 JSON 에서는 샷 더하기 · 실사 그림 요청(generateImage) · 되묻기만 받고
   *  기존 씬 · 샷 고치기는 떨군다(대사는 대사 도구로). */
  storyboardStage = false,
): {
  reply: string
  updates: unknown[]
  droppedCharacterIds: string[]
  /** Storyboard 채팅이 떨군 글 고치기 수 — 0 보다 크면 답 끝에 안내를 붙인다. */
  droppedTextEdits: number
  /** 떨군 것에 대사 고침이 섞인 샷 · 이야기 · 샷 고침이 섞였나 — 답 끝 안내를 고른다(검토 rev-flow-2-4 낮음 4). */
  droppedDialogueShotIds: string[]
  droppedStory: boolean
  /** 이야기가 빈 샷 더하기를 떨군 수 — 0 보다 크면 무슨 일이 일어나는지 알려 달라고 한다(2026-12-02). */
  storylessAdds: number
  /** 자리 검사를 못 넘은 샷 더하기 수 — 0 보다 크면 넣을 자리를 못 찾았다고 알린다(검토 rev-w-chat 낮음 1). */
  unplacedAdds: number
  parseStatus: string
  rawUpdateCount: number
  validUpdateCount: number
} {
  // 펜스 추출·복구·유출 방어·신호·부분 적용 안내는 공용 가드가 담당(#p4-json-guard).
  const dropped: string[] = []
  let droppedTextEdits = 0
  let droppedDialogueShotIds: string[] = []
  let droppedStory = false
  let storylessAdds = 0
  let unplacedAdds = 0
  const { reply, updates, raw, status } = parseFencedUpdates(
    text,
    'writer/chat',
    (raw) => {
      if (!storyboardStage) return withStoryboardImageUpdates(validateWriterUpdates(raw, allowedCharacterIds, dropped), [])
      // 샷 더하기는 콘티와 같은 검사로 넘기고 빠진 인물은 콘티처럼 알린다(오너 2026-12-02 "storyboard에서도 샷 추가"). 떨굴 글 고치기에서 빠진 인물은 알리지 않는다 —
      //   그 고치기 자체를 하지 않는다(대사는 대사 도구로 고치고, 그 검사가 인물을 거른다).
      const picked = storyboardOnlyUpdates(raw, allowedCharacterIds, dropped, pickStoryboardImageUpdates(raw))
      droppedTextEdits = picked.droppedTextEdits
      droppedDialogueShotIds = picked.droppedDialogueShotIds
      droppedStory = picked.droppedStory
      storylessAdds = picked.storylessAdds
      unplacedAdds = picked.unplacedAdds
      return picked.updates
    },
    locale,
  )
  return {
    reply,
    updates,
    droppedCharacterIds: dropped,
    droppedTextEdits,
    droppedDialogueShotIds,
    droppedStory,
    storylessAdds,
    unplacedAdds,
    parseStatus: status,
    rawUpdateCount: raw.length,
    validUpdateCount: updates.length,
  }
}

export const maxDuration = 300

export async function POST(req: Request) {
  return withChatRecovery(req, (context) => handlePost(req, context))
}

async function handlePost(req: Request, context: ChatRecoveryContext) {
  const demoBlocked = demoWriteBlock(req)
  if (demoBlocked) return demoBlocked
  let llmUsage: ChatLlmUsage | null = null
  try {
    const user = await getUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const {
      message,
      modelSettings: rawModelSettings, taskContext,
      history,
      uiLocale,
      writerContext,
      lineRefs,
      projectId,
      chatTools: toolsEnabled,
      chatWorkflow,
      chatDomain,
      toolMessages,
      traceId: requestedTraceId,
      storyboardImages,
    } = await req.json()
    const modelSettings = parseChatModelSettings(rawModelSettings)
    if (!modelSettings) return NextResponse.json({ error: 'Invalid chat model settings' }, { status: 400 })
    if (!message || typeof message !== 'string')
      return NextResponse.json({ error: 'Invalid request: message is required' }, { status: 400 })

    // 인물 id 정본 로스터(#F-003 R1) — DB 가 진실. 클라가 보내는 writerContext 의 로스터는
    //   프롬프트용 표시일 뿐 검증 근거가 아니다. 프롬프트("Never invent new IDs")는 보조 방어 —
    //   실측(dc531572): 모델이 girl/tracker 를 발명해 그대로 저장됐고 하류 에셋 조인이 전부
    //   끊겼다(architecture §3 "모델 출력의 무검증 실행 금지" 위반). projectId 미전달(구 클라)이면
    //   무필터로 종전 동작.
    let allowedCharacterIds: ReadonlySet<string> | undefined
    // 씬 장소를 이을 Artist 배경 목록(W6 2026-11-26) — 인물 목록처럼 DB 가 진실. 못 읽으면 undefined(장소를 바꾸지 않는다).
    let locationRoster: LocationRosterRow[] | undefined
    let projectLocale: AppLocale | null = null
    let localeSwitched: AppLocale | null = null
    let dialogueLanguage: DialogueLanguage | undefined
    if (typeof projectId === 'string' && projectId) {
      if (!(await userOwnsProject(projectId, user.id))) {
        return NextResponse.json({ error: 'forbidden' }, { status: 403 })
      }
      // 로스터(#F-003 R1)·응답 언어(#i18n-s5-batch6-chat)·대사 언어(#dialogue-language-chat) 병렬 조회.
      const [{ data: roster }, locale, { data: projRow }, { data: locationRows, error: locationError }] = await Promise.all([
        supabaseAdmin.from('characters').select('character_id').eq('project_id', projectId),
        // 채팅 언어 규칙 v2(#chat-locale-follow v2): 웹페이지 언어 상속 + 다른 언어 3회 연속·명시 요청 시 전환.
        resolveChatLocale({
          projectId,
          message,
          history,
          uiLocale: parseAppLocale(uiLocale) ?? parseAppLocale(user.user_metadata?.locale),
        }),
        supabaseAdmin.from('projects').select('settings').eq('id', projectId).maybeSingle(),
        supabaseAdmin.from('locations').select('location_id, name').eq('project_id', projectId),
      ])
      locationRoster = locationError ? undefined : (locationRows ?? []).filter((row): row is LocationRosterRow => typeof row.location_id === 'string' && row.location_id.length > 0)
      allowedCharacterIds = new Set(
        (roster ?? []).map((r) => r.character_id as string).filter(Boolean),
      )
      projectLocale = locale.locale
      localeSwitched = locale.switched
      dialogueLanguage = parseDialogueLanguage(
        (projRow?.settings as { dialogueLanguage?: unknown } | null)?.dialogueLanguage,
      )
    }

    // Storyboard 실사 그림 도구(오너 2026-11-26 m1126 O7 "채팅으로") — Storyboard 단계 채팅 요청에만 싣는다(콘티 채팅은 Artist 앞이라 실사를 못 그린다).
    //   샷마다 실사가 있는지 · 지금 판을 문맥에 싣는다. 못 읽으면 그 덩어리 없이 간다(도구는 그대로).
    //   Storyboard 채팅은 실사 고치기와 대사 고치기만 한다(오너 2026-11-27 N3 · Q1) — 씬 · 샷 고치기 동작 없는 안내 · 도구는 읽기와 대사 자원만 고치기
    //   (Director 채팅과 같은 대사 도구, 리드 "도구 하나로") · 답의 JSON 에서 받는 것은 그림 요청과 되묻기만.
    const imageTool = storyboardImages === true && typeof projectId === 'string' && !!projectId
    const imageStatus = imageTool
      ? await supabaseAdmin
          .from('shots')
          .select('shot_id, storyboard_image')
          .eq('project_id', projectId)
          .order('sort_order')
          .then(({ data, error }) => (error || !data ? '' : storyboardImageStatusSection(data as Array<{ shot_id: string; storyboard_image: unknown }>)))
      : ''

    if (toolsEnabled === true && (typeof projectId !== 'string' || !projectId)) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
    // Storyboard 요청은 고치기 도구를 대사 자원만으로(오너 Q1, 리드 "도구 하나로"), Writer 실행 다시 돌리기 없이(오너 N3, 검토 rev-flow 리드 2 · 7).
    const appTools = prepareChatTools('writer', toolsEnabled, toolMessages, chatWorkflow, chatDomain, { edit: imageTool ? 'dialogue' : true, resume: !imageTool })

    const normalizedHistory = normalizeHistory(history)
    const contextSections = [
      formatLineRefTable(lineRefs),
      typeof writerContext === 'string' && writerContext.trim() ? writerContext : '',
      imageStatus,
    ].filter(Boolean)
    const ctx = contextSections.length > 0 ? `${contextSections.join('\n\n')}\n\n---\n\n` : ''
    const traceId = createChatTraceId(requestedTraceId)
    const systemPrompt = imageTool
      ? CHAT_AGENT_GUIDE +
        (chatDomain === true ? WRITER_DOMAIN_GUIDE : '') +
        STORYBOARD_CHAT_SYSTEM +
        STORYBOARD_IMAGE_TOOL_GUIDE +
        STORYBOARD_DIALOGUE_TOOL_GUIDE +
        CHAT_OUTPUT_FORMAT_GUIDE +
        CHAT_UPDATES_BATCH_GUIDE +
        responseLanguageDirective(projectLocale) +
        dialogueLanguageChatDirective(dialogueLanguage)
      : CHAT_AGENT_GUIDE +
        (chatDomain === true ? WRITER_DOMAIN_GUIDE : '') +
        WRITER_CHAT_SYSTEM +
        CHAT_OUTPUT_FORMAT_GUIDE +
        CHAT_UPDATES_BATCH_GUIDE +
        responseLanguageDirective(projectLocale) +
        dialogueLanguageChatDirective(dialogueLanguage)
    const userPrompt = `${ctx}${buildChatTaskContext(taskContext)}${message}`

    context.start()
    const text = await llmChat(
      systemPrompt,
      normalizedHistory,
      userPrompt,
      0.5,
      `chat:${traceId}`,
      {
        appTools,
        modelSettings,
        signal: context.signal,
        recovery: context.recovery,
        onUsage: (usage) => {
          llmUsage = usage
          context.onUsage(usage)
        },
      },
    )
    if (appTools?.turn) {
      // 그 요청에 주지 않은 이름의 도구 호출은 거절한다 — 화면은 거절 목록의 호출을 실행하지 않고 쓸 수 없다는 결과를 모델에 돌려준다(리드 2 · architecture §3).
      const rejected = rejectedToolCallIds(appTools.turn, appTools.tools)
      return NextResponse.json({ toolTurn: appTools.turn, ...(rejected.length ? { rejectedToolCalls: rejected } : {}), toolSupport: true, toolUsage: llmUsage, contentLocale: projectLocale, localeSwitched })
    }

    // 답 끝에 붙는 안내(못 읽음 · 일부만 · 빠진 인물 · 배경에 없는 장소)는 답과 같은 채팅 언어로 — 프로젝트가 없으면 화면 언어(2026-11-10 오너).
    const replyLocale: AppLocale = projectLocale ?? parseAppLocale(uiLocale) ?? 'en'
    const {
      reply,
      updates,
      droppedCharacterIds,
      droppedDialogueShotIds,
      droppedStory,
      storylessAdds,
      unplacedAdds,
      parseStatus,
      rawUpdateCount,
      validUpdateCount,
    } = parseAgenticResponse(text, allowedCharacterIds, replyLocale, imageTool)
    // 드롭 표면화 — 침묵 드롭은 이 사고(무검증 저장)와 같은 함정을 반대 방향으로 판다.
    const dropped = [...new Set(droppedCharacterIds)]
    // 씬 장소를 배경 id 로 잇고(배경 이름으로 적었어도), 배경 목록에 없는 새 장소면 답 끝에 알린다(W6 2026-11-26).
    const placed = resolveSceneLocations(updates, locationRoster)
    const notices = [
      dropped.length ? droppedCharactersNotice(dropped, replyLocale) : null,
      placed.unknownPlaces.length ? unknownPlacesNotice(placed.unknownPlaces, replyLocale) : null,
      // Storyboard 채팅이 답의 JSON 으로 글 고치기를 냈으면 떨구고 사실을 알린다(오너 2026-11-27 N3 — 이야기 · 샷은 콘티에서, 대사는 대사 도구로).
      //   대사를 고쳐 저장했다는 "새로 만드는 영상부터" 한 줄은 화면이 도구 결과를 보고 붙인다(receipt dialogueEditNote — Director 와 같은 한 줄).
      //   떨군 것에 대사가 섞였으면 대사가 저장되지 않았다고도 알린다 — 대사만 떨궜으면 이야기 · 샷 안내는 붙이지 않는다(대사는 여기서 고칠 수 있다, rev-flow-2-4 낮음 4).
      //   이번 차례에 대사 도구로 고친 샷의 되풀이는 세지 않는다 — 그 결과는 화면의 실행 결과가 알린다(재검토 71db3c21 낮음).
      droppedStory ? storyboardTextNotice(replyLocale) : null,
      // 이야기가 빈 샷 더하기는 더하지 않고 이야기를 묻는다(2026-12-02 — Director 채팅 · 단추와 같은 말).
      storylessAdds > 0 ? storyboardStorylessAddNotice(replyLocale) : null,
      // 자리 검사를 못 넘은 샷 더하기도 말없이 사라지지 않게(검토 rev-w-chat 낮음 1 — Director 채팅과 같은 말).
      unplacedAdds > 0 ? storyboardUnplacedAddNotice(replyLocale) : null,
      droppedDialogueShotIds.some((shotId) => !dialogueToolTargets(toolMessages).has(shotId)) ? storyboardDialogueNotSavedNotice(replyLocale) : null,
    ].filter((notice): notice is string => !!notice)
    const replyOut = notices.length ? `${reply}\n\n${notices.join('\n\n')}` : reply
    const trace = buildChatTrace({
      traceId,
      stage: 'writer',
      route: 'writer/chat',
      system: systemPrompt,
      history: normalizedHistory,
      contextMessage: userPrompt,
      usage: llmUsage,
      parseStatus,
      rawUpdateCount,
      validUpdateCount,
    })
    await persistChatTraceBestEffort(projectId, trace)

    return NextResponse.json({
      toolSupport: !!appTools,
      contentLocale: projectLocale,
      localeSwitched,
      reply: replyOut,
      // 답 끝에 붙인 안내 줄을 따로도 준다 — 화면이 답을 실행 결과로 바꿔도 그 아래에 남긴다(검토 rev-w-chat 낮음 7).
      notices,
      updates: placed.updates,
      trace,
    })
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Unknown error'
    console.error('[writer/chat]', errMsg)
    return NextResponse.json({ error: errMsg, ...chatRecoveryErrorPayload(err), ...(llmUsage ? { toolUsage: llmUsage } : {}) }, { status: 500 })
  }
}
