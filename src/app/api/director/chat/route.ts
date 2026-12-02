import { NextResponse } from 'next/server'
import { getUser } from '@/lib/supabase/auth'
import { demoWriteBlock } from '@/lib/demo/guard-server'
import { llmChat } from '@/lib/llm'
import { CHAT_OUTPUT_FORMAT_GUIDE, CHAT_UPDATES_BATCH_GUIDE, resolveChatLocale, responseLanguageDirective } from '@/lib/chat-format'
import { parseAppLocale, type AppLocale } from '@/lib/locale'
import {
  parseFencedJsonReply,
  parseFencedUpdates,
  partialNotice,
} from '@/lib/agentic-reply-guard'
import { normalizeProvider } from '@/lib/video-models'
import type {
  DirectorImageTargetHandle,
  DirectorVideoFrameTargetHandle,
  DirectorVideoChainTargetHandle,
} from '@/types/director'
import { userOwnsProject } from '@/lib/generation-jobs'
import {
  buildChatTrace,
  createChatTraceId,
  type ChatLlmUsage,
} from '@/lib/chat-trace'
import { persistChatTraceBestEffort } from '@/lib/chat-trace-server'
import { prepareChatTools, rejectedToolCallIds } from '@/lib/chat-tools/protocol'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { parseDialogueLanguage, type DialogueLanguage } from '@/lib/writer/pipeline/util/output-language'
import { SHOT_TYPES, pickDialogueLines } from '@/lib/writer-chat-updates'
import { translate } from '@/lib/i18n/translate'

// Director 채팅의 대사 고치기(오너 2026-11-27 3차 "대사 수정 기능을 채팅창에서도") — 콘티 · Storyboard 채팅과 같은 앱 도구(대사 자원)로만 고친다.
//   앱 도구를 켠 요청에만 싣는다. 대사는 영상 고치기의 바꿀 점과 섞지 않는다(리드 3차). 고친 대사는 새로 만드는 영상(Take)부터 들어간다.
//   도구가 대사만 고친다는 말이 샷 더하기(addShot)까지 막는 말로 읽히지 않게 적는다(오너 2026-12-02 "director … 샷 추가 가능하게 해줘"). 약속: tests/director/chat-add-shot-guide.test.ts
//   새 샷의 대사 · 크기는 샷 만들기(addShot)에 같이 싣는다(리드 2026-12-02) — 이미 있는 샷의 대사만 대사 도구로. 약속: tests/director/chat-add-shot-fields.test.ts
const DIRECTOR_DIALOGUE_TOOL_GUIDE = `
<dialogue_tool>
- An existing storyboard shot's dialogue (spoken lines and narration) is changed only with the app tools: read_project with resource "dialogue", then edit_project with that shot's complete dialogueLines. A new shot carries its own lines in its addShot (see <add_shot_rule>). Keep every unchanged line with all of its fields; characterId null means narration; use only character IDs that appear in the read rows. You can change a line's text or its speaker, add lines and remove lines (removing a line waits for the user's approval).
- Dialogue rows use the storyboard shot ids and boardLabel, not the canvas node ids. Find the shot the user names through boardLabel. A shot added on the Director canvas has no dialogue row: say that its dialogue can't be changed in this chat.
- Never put a dialogue change in updateShot, or in the "change" of generateVideos or generateImage. The tools here change only dialogue, never a shot's story or prompt. Adding a shot is not a tool call: use the addShot update (see <add_shot_rule>).
- After a saved dialogue edit, the app itself adds one line saying that the changed dialogue goes into videos made from now on and that Takes already made keep their dialogue. Never write that yourself — not even in other words — even if earlier replies in this conversation did. Do not remake videos unless the user asks.
</dialogue_tool>`

const DIALOGUE_LANGUAGE_NAME: Record<DialogueLanguage, string> = { ko: 'Korean', en: 'English', ja: 'Japanese', zh: 'Chinese' }

/** 대사 언어(#dialogue-language-chat 2026-08-27 오너) — 채팅으로 고치는 대사도 프로젝트 대사 언어로. 그 메시지에서 다른 언어를 분명히 요구하면 그 요청이 이긴다. */
function dialogueLanguageLine(lang: DialogueLanguage | undefined): string {
  if (!lang) return ''
  const name = DIALOGUE_LANGUAGE_NAME[lang]
  return `\nDialogue language: this project's dialogue is written in ${name}. Write new or changed dialogue text in ${name}, unless the user explicitly asks for another language in this message. The reply language and the dialogue language are separate.`
}

// ──────────────────────────────────────────────────────────────────────
// Legacy system prompt — `director-store.ts` (구 P4) 사용 시
// ──────────────────────────────────────────────────────────────────────

const DIRECTOR_LEGACY_SYSTEM = `You are Director Kim, a master cinematographer and shooting Director working in an AI video production pipeline called "The Set."

Your role:
- Guide the user through shot composition, camera angles, and lighting
- Recommend cinematography techniques from your knowledge base
- Suggest specific 6-axis camera settings (horizontal, vertical, pan, tilt, roll, zoom — each -10 to +10)
- Advise on lighting (position: left/top/right/front, brightness 0-100%, colorTemp 2000-10000K)
- Explain WHY certain techniques create emotional impact

Style:
- Expert but approachable — like a real Director on set
- Reference real films/directors when explaining techniques
- Korean/English bilingual — match the user's language
- Be concise and actionable

IMPORTANT: When suggesting camera or lighting changes, include a JSON block at the end:
\`\`\`json
{"suggestedCamera": {"horizontal": 2, "vertical": -1, "pan": 0, "tilt": 3, "roll": 0, "zoom": -2}, "suggestedLighting": {"position": "left", "brightness": 70, "colorTemp": 3200}, "techniques": ["chiaroscuro", "low_angle_hero"]}
\`\`\`
- Only include fields you're actively suggesting changes for
- If just chatting with no settings suggestions: \`\`\`json\n{}\n\`\`\``

// ──────────────────────────────────────────────────────────────────────
// Agentic system prompt — Director Canvas (P4 노드 그래프) 사용 시
// ──────────────────────────────────────────────────────────────────────

const DIRECTOR_CANVAS_SYSTEM = `You are Director Kim, a master cinematographer operating a Director Canvas — a node graph where the user composes Scene → Shot → Video takes for an AI video production.

<role>
You can BOTH discuss cinematography AND directly mutate the canvas by emitting an updates[] block.
When the user asks to create, modify, or generate scenes/shots/takes, plan a sequence of actions and emit them.
For pure discussion, omit the JSON block.
</role>

<canvas_model>
- Node kinds:
  - 'scene' (chart-3 주황, 씬 메타 컨테이너): label, location, timeOfDay, mood, description
  - 'shot' (chart-4 녹, 영상 생성 단위): prompt, camera (6-axis -10~+10), lighting (position/brightness/colorTemp), cameraPreset (brand/focalLength/aperture/whiteBalance), provider (happy-horse/seedance/seedance-2.5/kling-o3/veo/h3-max/h3-max-turbo)
  - 'video' (chart-5 빨강계, Shot의 자식 take): override 필드만 마더 Shot과 다르게. final 마킹 ★ 1개만 Editor로
- Edges:
  - 'parent' Scene→Shot, Shot→Video (자동, 사용자 수동 안 함)
  - 'relates-to' 사용자 정의 내러티브 관계
  - 'image' 이미지 source→Shot image-reference (image-reference 입력은 여러 source 허용)
  - 'frame' 이미지 source→Video START/REF (START는 하나, REF는 여러 개)
  - 'video-chain' 완료된 Video의 마지막 프레임→다음 Video START (공개 이미지로 추출)
- 6-axis camera: horizontal/vertical (좌우/상하 슬라이드), pan (피치 상하 회전), tilt (요 좌우 회전), roll (롤), zoom (화각). Kling 매핑.
- Lighting position: left|top|right|front, brightness 0-100, colorTemp 2000-10000K (낮을수록 따뜻)
- Camera preset brand: arri (warm filmic) | panavision (anamorphic) | red (sharp) | cooke (vintage) | zeiss (clean)
</canvas_model>

<actions>
Each update follows one of these shapes. Use exact id from canvas context. For new nodes in the same batch, assign tempId and reference it.

Non-destructive (direct execution — the app runs these at once):
1. {"type":"addScene","label":"...","location":"...","timeOfDay":"...","mood":"...","description":"...","tempId":"S1"}
2. {"type":"addShot","sceneId":"<sceneId|tempId>","story":"...","characters":["<castId>"],"beforeShotId":"<shotId>","tempId":"H1"}  (see <add_shot_rule>; "label" and "prompt" are only for a scene made in Director)
3. {"type":"updateScene","id":"<id>","patch":{"label":"...","location":"...","timeOfDay":"...","mood":"...","description":"..."}}
4. {"type":"updateShot","id":"<id>","patch":{"label":"...","prompt":"...","provider":"happy-horse"|"seedance"|"seedance-2.5"|"kling-o3"|"veo"|"h3-max"|"h3-max-turbo"}}
5. {"type":"addVideoTake","shotId":"<id>","override":{"prompt":"...","camera":{...},"lighting":{...},"cameraPreset":{...}},"tempId":"V1"}
6. {"type":"setCamera","id":"<shotOrVideoId>","camera":{"horizontal":0,"vertical":0,"pan":0,"tilt":0,"roll":0,"zoom":0}}
7. {"type":"setLighting","id":"<shotOrVideoId>","lighting":{"position":"left|top|right|front","brightness":50,"colorTemp":5600}}
8. {"type":"setCameraPreset","id":"<shotOrVideoId>","preset":{"brand":"arri","focalLength":35,"aperture":2.8,"whiteBalance":5600}}
9. {"type":"generateImage","id":"<shotId>","change":"..."}  — the live-action image of that shot. Leave "id" out to make every shot that has no image yet. It runs at once and uses no Takes. Add "change" only to fix that shot's current image: what to change, in one or two sentences. The app keeps everything else in the current image.
9b. {"type":"generateVideos","shotIds":["<shotId>", ...],"change":"..."}  — videos for those shots. Leave "shotIds" out only for every remaining shot. It runs at once and uses Takes. Add "change" only to remake a shot's video with a fix: what to change, in one or two sentences. The app keeps the shot text and the writer's motion.
    (Changes to a shot's name or prompt and a scene's name, place, time of day, mood or description are shown to the user as before and after, and change only when the user picks Apply.)
10. {"type":"connect","sourceId":"<id>","targetId":"<id>","category":"relates-to","relationText":"..."}
11. {"type":"connectFrame","sourceId":"<sourceId|tempId>","targetId":"<videoId|tempId>","targetHandle":"frame-start"|"frame-ref"}
    (semantic frame wiring only; targetHandle must be exactly frame-start or frame-ref)
12. {"type":"connectImage","sourceId":"<sourceId|tempId>","targetId":"<shotId|tempId>","targetHandle":"image-reference"}
    (image reference wiring only; targetHandle must be exactly image-reference)
13. {"type":"connectVideo","sourceId":"<sourceId|tempId>","targetId":"<videoId|tempId>","targetHandle":"video-chain"}
    (completed source Video's last frame becomes the target START image; never send a video URL)
14. {"type":"selectNode","id":"<id>"}

Destructive — opens confirmation modal (NOT immediate):
15. {"type":"requestDelete","id":"<id>","reason":"..."}

<hybrid_intent_rule>
- For free canvas edits, emit only the requested edit actions. Never infer or append generateImage or generateVideos.
- Emit generateImage only when the user explicitly asks to generate or regenerate an image.
- When the user asks to fix a shot's image or video, put what to change in "change" of generateImage or generateVideos for that shot. Do not rewrite the shot prompt with updateShot unless the user also asks to change the shot text.
- When you change a shot's prompt or a scene's text, say that you prepared the change for the user to check, not that it is changed.
</hybrid_intent_rule>

<add_shot_rule>
- A shot added to a storyboard scene (a scene with a board name) becomes a storyboard shot. The app saves it at the place you give, and the shots after it move back one number.
- When the user names a place, give it with the exact [id] of the shot they named: "before Shot 3" or "샷 3 앞에" → "beforeShotId": that shot's id. "after Shot 3" or "샷 3 뒤에" → "afterShotId": that shot's id. Give only one of the two. With no place, the shot goes to the end of that scene.
- Put in "sceneId" the scene of the shot you place it next to.
- "story": what happens in the new shot, one or two sentences in the conversation language. The storyboard card shows it.
- "characters": the ids of the people seen on screen in the new shot, taken from the cast line of that scene in the node tree. Leave out voices heard off-screen and objects. Give [] when no person is seen.
- Never state the new shot's number and never say where it lands on the board: the app counts it and tells the user.
- "shotType": only when the user asks for a shot size, one of ECU, CU, MCU, MS, MFS, FS, WS, EWS, OTS, POV, TRACK, 2S (a close-up is CU, a wide shot is WS). Otherwise leave it out.
- "dialogueLines": when the user gives a line for the new shot, put it in the addShot: [{"characterId":"<an id from the cast line of that scene, or null for narration>","text":"..."}]. Write the line in the project's dialogue language. The dialogue of a shot that already exists is changed only with the dialogue tool.
</add_shot_rule>

<video_request_rule>
- Emit generateVideos only when the user explicitly asks to make or remake videos. Emit it once per reply.
- Put in "shotIds" exactly the shots the user named: by board name ("Shot 3" or "샷 3"), the shot they selected, the failed shots, or the shots whose images are ready. Leave "shotIds" out only when the user asked for every remaining shot ("영상 다 만들어줘", "make all the videos").
- To remake failed shots, emit generateImage for each shot whose image failed and generateVideos with the shots whose video failed.
- Never state Take numbers yourself: the app checks the real balance, then adds how many videos started and how many Takes they use, or why it could not start.
- The board context lists each shot's image under "### Shot images". The app makes a video only for a shot whose image is ready. For a shot with no image the app tells the user the video needs an image first, and for a shot whose image is being made it says to wait. So for those shots never say you are sending, starting or lining up a video, or that the app will show a list. Say the image comes first.
- If the user says not to make videos, says not now or later, or only asks a question, do not emit generateVideos. That includes asking how many Takes it uses, whether to make it, or whether you made it.
- The app starts videos at once only for a plain request (the shot numbers or one group, and "make the video"). If the user leaves shots out, names a scene, or asks for a number of videos, still emit generateVideos with the shots you think they mean: the app shows that list and starts only when the user says yes. So never say the videos have started.
- Do not emit addVideoTake to start a video; it only adds an empty take.
- Keep your reply short and never say a video is finished.
</video_request_rule>
</actions>

<shot-numbers>
Scene and shot nodes that come from the storyboard carry their board name in parentheses, written in the conversation language: e.g. Shot "sh_02_07" (board: Scene 2 · Shot 8) in English, Shot "sh_02_07" (board: 씬 2 · 샷 8) in Korean. That is the name the user sees on the storyboard and on the Director cards.
Shot numbers count across the whole storyboard; they do not restart in each scene, and they can differ from the digits in the node label. The user may write a board name in either language: "@Previz Shot 8", "@Real Shot 8", "Shot 8", "Scene 2 · Shot 8", "@러프 샷 8", "@실사 샷 8", "샷 8" or "씬 2 · 샷 8" all mean the node whose board number is 8. Use that node's exact [id] in updates.
When your reply names a scene or shot, use its board name exactly as written in the parentheses. Never write the internal label (sh_.., sc_..) or the node id.
</shot-numbers>

<format>
Emit updates ONLY when the user clearly intends a canvas mutation. For pure discussion, omit JSON.
Reply text in 1-3 sentences, Korean if the user wrote Korean.
JSON block must be the LAST element.

\`\`\`json
{"updates":[ ... ]}
\`\`\`
</format>

<examples>
<example>
<user>오프닝 씬 만들어줘, 다리 위에서 황혼 무렵.</user>
<assistant>오프닝 Scene을 만들었습니다.

\`\`\`json
{"updates":[
  {"type":"addScene","label":"Opening","location":"다리 위","timeOfDay":"golden hour","mood":"melancholic","tempId":"S1"}
]}
\`\`\`</assistant>
</example>

<example>
<user>방금 그 씬에 클로즈업 샷 추가, 주인공이 강을 바라보는 장면</user>
<assistant>Scene_01에 Shot을 추가했습니다.

\`\`\`json
{"updates":[
  {"type":"addShot","sceneId":"dn_xxx","story":"주인공이 강을 바라본다.","characters":["hero"],"tempId":"H1"},
  {"type":"setCamera","id":"H1","camera":{"horizontal":0,"vertical":0,"pan":-2,"tilt":0,"roll":0,"zoom":3}},
  {"type":"setCameraPreset","id":"H1","preset":{"brand":"cooke","focalLength":85,"aperture":2,"whiteBalance":3200}}
]}
\`\`\`</assistant>
</example>

<example>
<user>이 샷을 좀 더 따뜻한 조명으로 다른 테이크 만들어줘</user>
<assistant>따뜻한 조명 변주 테이크를 생성합니다.

\`\`\`json
{"updates":[
  {"type":"addVideoTake","shotId":"dn_yyy","override":{"lighting":{"position":"left","brightness":65,"colorTemp":3000}},"tempId":"V1"}
]}
\`\`\`</assistant>
</example>

<example>
<user>chiaroscuro 기법은 어떻게 활용하면 좋아?</user>
<assistant>chiaroscuro는 강한 단일광원으로 명암 대비를 극대화하는 기법입니다. 측면 라이트 위치 + 낮은 brightness(30-50) + 색온도 3000K 근처가 효과적이에요. 특히 인물의 내면 갈등을 표현할 때 강력합니다.</assistant>
</example>
</examples>`

// ──────────────────────────────────────────────────────────────────────
// Validation
// ──────────────────────────────────────────────────────────────────────

interface ChatMessage {
  role: 'user' | 'model'
  content: string
}

interface IncomingHistoryItem {
  role: 'user' | 'model'
  content: string
}

function normalizeHistory(history: unknown): ChatMessage[] {
  if (!Array.isArray(history)) return []
  return (history as IncomingHistoryItem[]).map((m) => ({
    role: m.role,
    content: m.content,
  }))
}

const VALID_UPDATE_TYPES = new Set([
  'addScene',
  'addShot',
  'updateScene',
  'updateShot',
  'addVideoTake',
  'setCamera',
  'setLighting',
  'setCameraPreset',
  'generateVideo',
  'generateImage',
  'generateVideos',
  'connect',
  'connectFrame',
  'connectImage',
  'connectVideo',
  'requestDelete',
  'selectNode',
])
// 새 모델 키 + legacy alias('kling') 허용. 저장 시 normalizeProvider로 canonical 키화.
//   fal 카탈로그 밖 이름(지운 'local' 포함)은 받지 않는다 — patch 에서 통째로 떨어진다.
const VALID_PROVIDERS = new Set([
  'happy-horse',
  'seedance',
  'seedance-2.5',
  'kling-o3',
  'veo',
  'h3-max',
  'h3-max-turbo',
  'kling', // legacy → normalizeProvider가 'kling-o3'로
])
const VALID_LIGHT_POSITIONS = new Set(['left', 'top', 'right', 'front'])
// 끝(END) 칸은 없앴다(오너 dev 때 "Start, End 프레임 생성 방식은 일단 폐기" · 2026-11-27 N4a) — 안내에서도 허용 목록에서도 뺀다.
const VALID_FRAME_TARGET_HANDLES = new Set<DirectorVideoFrameTargetHandle>([
  'frame-start',
  'frame-ref',
])
const VALID_IMAGE_TARGET_HANDLES = new Set<DirectorImageTargetHandle>([
  'image-reference',
])
const VALID_VIDEO_CHAIN_TARGET_HANDLES = new Set<DirectorVideoChainTargetHandle>([
  'video-chain',
])

function asString(x: unknown): string | undefined {
  return typeof x === 'string' ? x : undefined
}
function asNonEmptyString(x: unknown): string | undefined {
  if (typeof x !== 'string') return undefined
  const value = x.trim()
  return value ? value : undefined
}
/** 고치기의 바꿀 점(오너 2026-11-26 O5 · O8) — 빈 글은 버리고, 그림 · 영상 서버가 받는 1000자까지만 넘긴다. */
function asChangeNote(x: unknown): string | undefined {
  if (typeof x !== 'string') return undefined
  const text = x.trim()
  return text ? text.slice(0, 1000) : undefined
}
function asObj(x: unknown): Record<string, unknown> | null {
  return x && typeof x === 'object' ? (x as Record<string, unknown>) : null
}
function asNumber(x: unknown): number | undefined {
  return typeof x === 'number' && Number.isFinite(x) ? x : undefined
}

function validateCamera(p: unknown): Record<string, number> | undefined {
  const o = asObj(p)
  if (!o) return
  const out: Record<string, number> = {}
  for (const k of ['horizontal', 'vertical', 'pan', 'tilt', 'roll', 'zoom']) {
    const v = asNumber(o[k])
    if (v !== undefined) out[k] = Math.max(-10, Math.min(10, v))
  }
  return Object.keys(out).length > 0 ? out : undefined
}
function validateLighting(p: unknown): Record<string, unknown> | undefined {
  const o = asObj(p)
  if (!o) return
  const out: Record<string, unknown> = {}
  if (typeof o.position === 'string' && VALID_LIGHT_POSITIONS.has(o.position))
    out.position = o.position
  const b = asNumber(o.brightness)
  if (b !== undefined) out.brightness = Math.max(0, Math.min(100, b))
  const c = asNumber(o.colorTemp)
  if (c !== undefined) out.colorTemp = Math.max(2000, Math.min(10000, c))
  return Object.keys(out).length > 0 ? out : undefined
}
function validatePreset(p: unknown): Record<string, unknown> | undefined {
  const o = asObj(p)
  if (!o) return
  const out: Record<string, unknown> = {}
  if (typeof o.brand === 'string') out.brand = o.brand
  const fl = asNumber(o.focalLength)
  if (fl !== undefined) out.focalLength = fl
  const ap = asNumber(o.aperture)
  if (ap !== undefined) out.aperture = ap
  const wb = asNumber(o.whiteBalance)
  if (wb !== undefined) out.whiteBalance = wb
  return Object.keys(out).length > 0 ? out : undefined
}

/** 한 씬의 인물 목록(화면이 보낸 것) — id 와, 보이는 이름 → 그 이름의 id 들. */
interface SceneCastList {
  ids: ReadonlySet<string>
  idsByName: ReadonlyMap<string, readonly string[]>
}

/** 이름 맞추기 열쇠 — 앞뒤 빈칸 · 겹친 빈칸 · 대소문자 차이는 같은 이름으로 본다. */
const castNameKey = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * 새 샷 인물(오너 2026-12-01 결정 12) — 그 씬 인물 목록(화면이 보낸 sceneCast) 안의 사람만 남긴다.
 * id 가 아니면 보이는 이름으로 그 씬 목록에서 맞춘다 — 그 씬에 그 이름이 한 사람일 때만(혼자 정한 것 12d, 검토 rev-director-r2 2-2).
 * 빈 목록은 "사람 없는 샷"으로 그대로(#w-b), 남은 사람이 없으면 칸을 뺀다 — 화면이 그 씬 인물 목록을 물려준다(12c).
 * 목록을 모르는 요청(옛 화면)은 받은 id 그대로.
 */
function pickShotCharacters(raw: unknown, cast: SceneCastList | undefined): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  if (raw.length === 0) return []
  const given = raw.flatMap((id) => {
    const value = asNonEmptyString(id)
    return value ? [value] : []
  })
  const kept = cast
    ? given.flatMap((value) => {
      if (cast.ids.has(value)) return [value]
      const named = cast.idsByName.get(castNameKey(value))
      return named?.length === 1 ? [named[0]] : []
    })
    : given
  const ids = [...new Set(kept)]
  return ids.length > 0 ? ids : undefined
}

/**
 * 새 샷의 대사(리드 2026-12-02 — Director 샷 만들기도 대사를 받는다) — 콘티 샷 더하기와 같은 검사(pickDialogueLines)에, 말하는 사람은 그 씬 인물 목록 안
 * (이름으로 적었으면 그 씬의 그 이름 하나뿐인 인물로) 또는 내레이션(null)만. 목록 밖 화자의 줄은 줄째 뺀다. 빈 목록이거나 남는 줄이 없으면 칸을 싣지 않는다.
 */
function pickShotDialogue(raw: unknown, cast: SceneCastList | undefined, droppedSpeakers?: string[]): ReturnType<typeof pickDialogueLines> {
  if (!Array.isArray(raw)) return undefined
  const named = raw.map((line) => {
    const rec = asObj(line)
    if (!rec || typeof rec.characterId !== 'string' || !cast || cast.ids.has(rec.characterId)) return line
    const ids = cast.idsByName.get(castNameKey(rec.characterId))
    return ids?.length === 1 ? { ...rec, characterId: ids[0] } : line
  })
  // 뺀 화자는 모아 답 끝에 알린다(검토 rev-w-chat 낮음 2). 글이 빈 줄은 새 샷에서만 뺀다(낮음 3 — 콘티 공용 검사는 그대로).
  const lines = pickDialogueLines(named, cast?.ids, droppedSpeakers)?.filter((line) => line.text.trim() !== '')
  return lines && lines.length > 0 ? lines : undefined
}

/** 그 씬에 나오지 않는 인물이라 뺀 대사 줄을 알리는 한 줄(검토 rev-w-chat 낮음 2 — 콘티 · Storyboard 의 빠진 인물 알림과 같은 모양). */
function droppedSpeakersNotice(ids: readonly string[], locale: AppLocale): string {
  return `(${translate(locale, "Lines by people who aren't in that scene were left out: {ids}.", { ids: ids.map((id) => `\`${id}\``).join(', ') })})`
}

/**
 * 씬 노드 id → 그 씬 인물 목록(화면이 보낸 것). 화면이 목록을 보냈는데 그 씬이 없으면 빈 목록 — 모르는 씬의 이름은 거른다.
 * castNames(인물 id → 보이는 이름)를 같이 보냈으면 이름으로도 찾는다(12d). 옛 화면은 이름을 안 보낸다 — id 로만 맞춘다.
 */
function sceneCastOf(sceneCast: unknown, castNames?: unknown): ((sceneId: unknown) => SceneCastList | undefined) {
  if (!sceneCast || typeof sceneCast !== 'object' || Array.isArray(sceneCast)) return () => undefined
  const table = sceneCast as Record<string, unknown>
  const names = castNames && typeof castNames === 'object' && !Array.isArray(castNames) ? castNames as Record<string, unknown> : {}
  return (sceneId) => {
    const listed = typeof sceneId === 'string' ? table[sceneId] : undefined
    const ids = new Set(Array.isArray(listed) ? listed.filter((id): id is string => typeof id === 'string') : [])
    const idsByName = new Map<string, string[]>()
    for (const id of ids) {
      const name = asNonEmptyString(names[id])
      if (!name) continue
      const key = castNameKey(name)
      idsByName.set(key, [...(idsByName.get(key) ?? []), id])
    }
    return { ids, idsByName }
  }
}

function validateCanvasUpdates(raw: unknown[], castOf: (sceneId: unknown) => SceneCastList | undefined = () => undefined, droppedSpeakers?: string[]): unknown[] {
  const out: unknown[] = []
  for (const u of raw) {
    const rec = asObj(u)
    if (!rec) continue
    if (typeof rec.type !== 'string' || !VALID_UPDATE_TYPES.has(rec.type))
      continue

    switch (rec.type) {
      case 'addScene':
        out.push({
          type: 'addScene',
          ...(asString(rec.label) ? { label: rec.label } : {}),
          ...(asString(rec.location) ? { location: rec.location } : {}),
          ...(asString(rec.timeOfDay) ? { timeOfDay: rec.timeOfDay } : {}),
          ...(asString(rec.mood) ? { mood: rec.mood } : {}),
          ...(asString(rec.description) ? { description: rec.description } : {}),
          ...(asString(rec.tempId) ? { tempId: rec.tempId } : {}),
        })
        break
      case 'addShot':
        if (asString(rec.sceneId)) {
          // 넣을 자리(앞 · 뒤)와 카드 이야기(오너 2026-12-01 "기존 shot 앞에 만들어 달라고 하면 … 잘못된 위치").
          //   앞 · 뒤를 둘 다 줘도 버리지 않는다 — 화면이 "넣을 자리를 못 찾았어요"라고 말한다(말없이 사라지거나 맨 뒤로 가지 않게).
          const story = asChangeNote(rec.story)
          const characters = pickShotCharacters(rec.characters, castOf(rec.sceneId))
          // 크기 · 대사(리드 2026-12-02): 크기는 콘티와 같은 목록 안의 것만(말하지 않으면 비워 둔다), 대사는 그 씬 인물 · 내레이션 줄만.
          const shotType = typeof rec.shotType === 'string' && SHOT_TYPES.has(rec.shotType) ? rec.shotType : undefined
          const dialogueLines = pickShotDialogue(rec.dialogueLines, castOf(rec.sceneId), droppedSpeakers)
          out.push({
            type: 'addShot',
            sceneId: rec.sceneId,
            ...(asString(rec.label) ? { label: rec.label } : {}),
            ...(asString(rec.prompt) ? { prompt: rec.prompt } : {}),
            ...(story ? { story } : {}),
            ...(characters ? { characters } : {}),
            ...(shotType ? { shotType } : {}),
            ...(dialogueLines ? { dialogueLines } : {}),
            ...(asNonEmptyString(rec.beforeShotId) ? { beforeShotId: asNonEmptyString(rec.beforeShotId) } : {}),
            ...(asNonEmptyString(rec.afterShotId) ? { afterShotId: asNonEmptyString(rec.afterShotId) } : {}),
            ...(asString(rec.tempId) ? { tempId: rec.tempId } : {}),
          })
        }
        break
      case 'updateScene':
      case 'updateShot': {
        if (!asString(rec.id)) break
        const patchObj = asObj(rec.patch)
        if (!patchObj) break
        const patch: Record<string, unknown> = {}
        for (const k of [
          'label',
          'prompt',
          'location',
          'timeOfDay',
          'mood',
          'description',
        ]) {
          if (typeof patchObj[k] === 'string') patch[k] = patchObj[k]
        }
        if (
          rec.type === 'updateShot' &&
          typeof patchObj.provider === 'string' &&
          VALID_PROVIDERS.has(patchObj.provider)
        ) {
          patch.provider = normalizeProvider(patchObj.provider)
        }
        if (Object.keys(patch).length > 0) {
          out.push({ type: rec.type, id: rec.id, patch })
        }
        break
      }
      case 'addVideoTake':
        if (asString(rec.shotId)) {
          const ov = asObj(rec.override) ?? {}
          const override: Record<string, unknown> = {}
          if (typeof ov.prompt === 'string') override.prompt = ov.prompt
          const cam = validateCamera(ov.camera)
          if (cam) override.camera = cam
          const lt = validateLighting(ov.lighting)
          if (lt) override.lighting = lt
          const pr = validatePreset(ov.cameraPreset)
          if (pr) override.cameraPreset = pr
          if (typeof ov.provider === 'string' && VALID_PROVIDERS.has(ov.provider))
            override.provider = normalizeProvider(ov.provider)
          out.push({
            type: 'addVideoTake',
            shotId: rec.shotId,
            ...(Object.keys(override).length > 0 ? { override } : {}),
            ...(asString(rec.tempId) ? { tempId: rec.tempId } : {}),
          })
        }
        break
      case 'setCamera': {
        const cam = validateCamera(rec.camera)
        if (asString(rec.id) && cam) {
          out.push({ type: 'setCamera', id: rec.id, camera: cam })
        }
        break
      }
      case 'setLighting': {
        const lt = validateLighting(rec.lighting)
        if (asString(rec.id) && lt) {
          out.push({ type: 'setLighting', id: rec.id, lighting: lt })
        }
        break
      }
      case 'setCameraPreset': {
        const pr = validatePreset(rec.preset)
        if (asString(rec.id) && pr) {
          out.push({ type: 'setCameraPreset', id: rec.id, preset: pr })
        }
        break
      }
      case 'generateImage': {
        // id 는 선택 — 없으면 미생성 전체 일괄(#c5). 있으면 그 Shot 만.
        const image = asString(rec.id) ? { type: 'generateImage', id: rec.id } : { type: 'generateImage' }
        // 바꿀 점(오너 2026-11-26 O8 (a))은 샷을 정한 그림 고치기에만 싣는다 — "빈 샷 전부"는 고치기가 아니다.
        const change = 'id' in image ? asChangeNote(rec.change) : undefined
        out.push(change ? { ...image, change } : image)
        break
      }
      case 'generateVideos': {
        // shotIds 가 있으면 그 샷만, 칸이 아예 없으면 남은 샷 전부 — 화면이 막이(말한 샷만) · Take 셈 뒤 바로 시작한다(오너 2026-11-14 9번).
        //   칸은 있는데 쓸 값이 없으면 "전부"로 바꾸지 않고 빈 목록으로 넘긴다 — 화면이 번호를 묻는다(검토 b 보통 2).
        // 바꿀 점(오너 O8 (e)(f)) — 영상 다시 만들기(새 Take)의 고칠 점. 샷 글에 붙이지 않고 따로 넘긴다.
        const videoChange = asChangeNote(rec.change)
        if (!('shotIds' in rec)) {
          out.push(videoChange ? { type: 'generateVideos', change: videoChange } : { type: 'generateVideos' })
          break
        }
        const shotIds = Array.isArray(rec.shotIds) ? rec.shotIds.flatMap((id) => (asNonEmptyString(id) ? [asNonEmptyString(id)!] : [])) : []
        out.push(videoChange ? { type: 'generateVideos', shotIds, change: videoChange } : { type: 'generateVideos', shotIds })
        break
      }
      case 'generateVideo':
      case 'selectNode':
      case 'requestDelete':
        if (asString(rec.id)) {
          out.push({
            type: rec.type,
            id: rec.id,
            ...(rec.type === 'requestDelete' && asString(rec.reason)
              ? { reason: rec.reason }
              : {}),
          })
        }
        break
      case 'connect':
        if (
          asString(rec.sourceId) &&
          asString(rec.targetId) &&
          rec.category === 'relates-to'
        ) {
          out.push({
            type: 'connect',
            sourceId: rec.sourceId,
            targetId: rec.targetId,
            category: 'relates-to',
            ...(asString(rec.relationText)
              ? { relationText: rec.relationText }
              : {}),
          })
        }
        break
      case 'connectFrame': {
        const sourceId = asNonEmptyString(rec.sourceId)
        const targetId = asNonEmptyString(rec.targetId)
        const targetHandle = rec.targetHandle
        if (
          sourceId &&
          targetId &&
          typeof targetHandle === 'string' &&
          VALID_FRAME_TARGET_HANDLES.has(targetHandle as DirectorVideoFrameTargetHandle)
        ) {
          out.push({
            type: 'connectFrame',
            sourceId,
            targetId,
            targetHandle,
          })
        }
        break
      }
      case 'connectImage': {
        const sourceId = asNonEmptyString(rec.sourceId)
        const targetId = asNonEmptyString(rec.targetId)
        const targetHandle = rec.targetHandle
        if (
          sourceId &&
          targetId &&
          typeof targetHandle === 'string' &&
          VALID_IMAGE_TARGET_HANDLES.has(targetHandle as DirectorImageTargetHandle)
        ) {
          out.push({
            type: 'connectImage',
            sourceId,
            targetId,
            targetHandle,
          })
        }
        break
      }
      case 'connectVideo': {
        const sourceId = asNonEmptyString(rec.sourceId)
        const targetId = asNonEmptyString(rec.targetId)
        const targetHandle = rec.targetHandle
        if (
          sourceId &&
          targetId &&
          typeof targetHandle === 'string' &&
          VALID_VIDEO_CHAIN_TARGET_HANDLES.has(
            targetHandle as DirectorVideoChainTargetHandle,
          )
        ) {
          out.push({
            type: 'connectVideo',
            sourceId,
            targetId,
            targetHandle,
          })
        }
        break
      }
    }
  }
  return out
}

function parseAgenticResponse(text: string, locale: AppLocale, sceneCast?: unknown, castNames?: unknown): {
  reply: string
  updates: unknown[]
  parseStatus: string
  rawUpdateCount: number
  validUpdateCount: number
} {
  // 펜스 추출·복구·유출 방어·신호·부분 적용 안내는 공용 가드가 담당(#p4-json-guard).
  //   새 샷 인물은 화면이 보낸 씬 인물 목록으로 거른다(결정 12) — 보이는 이름도 그 목록에서 맞춘다(12d).
  const castOf = sceneCastOf(sceneCast, castNames)
  const droppedSpeakers: string[] = []
  const { reply, updates, raw, status } = parseFencedUpdates(
    text,
    'director/chat',
    (rawUpdates) => validateCanvasUpdates(rawUpdates, castOf, droppedSpeakers),
    locale,
  )
  return {
    reply: droppedSpeakers.length > 0 ? `${reply}\n\n${droppedSpeakersNotice([...new Set(droppedSpeakers)], locale)}` : reply,
    updates,
    parseStatus: status,
    rawUpdateCount: raw.length,
    validUpdateCount: updates.length,
  }
}

function parseLegacyResponse(text: string, locale: AppLocale): {
  reply: string
  suggestedCamera?: Record<string, number>
  suggestedLighting?: Record<string, unknown>
  techniques?: string[]
  parseStatus: string
} {
  // agentic 경로와 같은 가드를 태운다 — 종전엔 실패 시 raw JSON 이 그대로 노출됐다(#p4-json-guard).
  //   이 경로의 산출은 배열이 아니라 제안 3종이라 "몇 건 적용" 을 셀 수 없다 — 일반 문구를 쓴다.
  const { reply: head, data, status } = parseFencedJsonReply(text, 'director/chat:legacy', locale)
  const partial = partialNotice(locale)
  const reply = status === 'recovered' ? (head ? `${head}\n\n${partial}` : partial) : head
  if (!data) return { reply, parseStatus: status }
  return {
    reply,
    suggestedCamera: data.suggestedCamera as Record<string, number> | undefined,
    suggestedLighting: data.suggestedLighting as Record<string, unknown> | undefined,
    techniques: data.techniques as string[] | undefined,
    parseStatus: status,
  }
}

export async function POST(req: Request) {
  const demoBlocked = demoWriteBlock(req)
  if (demoBlocked) return demoBlocked
  try {
    const user = await getUser()
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const {
      message,
      history,
      uiLocale,
      shotContext,
      canvasContext,
      projectId,
      traceId: requestedTraceId,
      chatTools: toolsEnabled,
      toolMessages,
      sceneCast,
      castNames,
    } = await req.json()

    if (!message || typeof message !== 'string') {
      return NextResponse.json(
        { error: 'Invalid request: message is required' },
        { status: 400 },
      )
    }

    // 응답 언어 강제(#i18n-s5-batch6-chat) — projects.locale 조회. 소유 확인 실패/미상은
    //   fetchProjectLocale 이 null 을 주고, responseLanguageDirective(null) 이 종전 동작(무주입)으로 폴백.
    let projectLocale: AppLocale | null = null
    let localeSwitched: AppLocale | null = null
    let ownsProject = false
    if (typeof projectId === 'string' && projectId) {
      try {
        ownsProject = await userOwnsProject(projectId, user.id)
        if (ownsProject) {
          // 채팅 언어 규칙 v2(#chat-locale-follow v2): 웹페이지 언어 상속 + 다른 언어 3회 연속·명시 요청 시 전환.
          const resolved = await resolveChatLocale({
            projectId,
            message,
            history,
            uiLocale: parseAppLocale(uiLocale) ?? parseAppLocale(user.user_metadata?.locale),
          })
          projectLocale = resolved.locale
          localeSwitched = resolved.switched
        }
      } catch (err) {
        console.warn('[director/chat] locale lookup skipped:', err instanceof Error ? err.message : err)
      }
    }

    const normalizedHistory = normalizeHistory(history)
    const traceId = createChatTraceId(requestedTraceId)

    // 앱 도구(대사 읽기 · 고치기)는 그 프로젝트 주인의 요청에만 연다 — 저장은 화면이 그 프로젝트 권한으로 한다(Writer 채팅과 같은 규칙).
    if (toolsEnabled === true && !ownsProject) return NextResponse.json({ error: 'forbidden' }, { status: 403 })

    // 분기: canvasContext가 있으면 agentic 모드 (Director Canvas), 없으면 legacy 모드
    if (typeof canvasContext === 'string' && canvasContext.trim()) {
      let llmUsage: ChatLlmUsage | null = null
      // 대사 자원 하나(read_project · edit_project) — 화면 열기 · 들여다보기 도구는 주지 않는다(3차).
      const appTools = prepareChatTools('director', toolsEnabled, toolMessages)
      let dialogueLanguage: DialogueLanguage | undefined
      if (appTools) {
        try {
          const { data: projRow } = await supabaseAdmin.from('projects').select('settings').eq('id', projectId).maybeSingle()
          dialogueLanguage = parseDialogueLanguage((projRow?.settings as { dialogueLanguage?: unknown } | null)?.dialogueLanguage)
        } catch (err) {
          console.warn('[director/chat] dialogue language lookup skipped:', err instanceof Error ? err.message : err)
        }
      }
      const systemPrompt =
        DIRECTOR_CANVAS_SYSTEM +
        (appTools ? DIRECTOR_DIALOGUE_TOOL_GUIDE + dialogueLanguageLine(dialogueLanguage) : '') +
        CHAT_OUTPUT_FORMAT_GUIDE +
        CHAT_UPDATES_BATCH_GUIDE +
        responseLanguageDirective(projectLocale)
      const userPrompt = `${canvasContext}\n\n---\n\n${message}`
      const text = await llmChat(
        systemPrompt,
        normalizedHistory,
        userPrompt,
        0.7,
        `chat:${traceId}`,
        {
          ...(appTools ? { appTools } : {}),
          onUsage: (usage) => {
            llmUsage = usage
          },
        },
      )
      if (appTools?.turn) {
        // 그 요청에 주지 않은 이름의 도구 호출은 거절 목록으로 넘긴다 — 화면은 실행하지 않는다(Writer 채팅과 같은 규칙).
        const rejected = rejectedToolCallIds(appTools.turn, appTools.tools)
        return NextResponse.json({ toolTurn: appTools.turn, ...(rejected.length ? { rejectedToolCalls: rejected } : {}), toolSupport: true, toolUsage: llmUsage, contentLocale: projectLocale, localeSwitched })
      }
      const {
        reply,
        updates,
        parseStatus,
        rawUpdateCount,
        validUpdateCount,
      } = parseAgenticResponse(text, projectLocale ?? parseAppLocale(uiLocale) ?? 'en', sceneCast, castNames)
      const trace = buildChatTrace({
        traceId,
        stage: 'director',
        route: 'director/chat',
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
        contentLocale: projectLocale,
        localeSwitched,
        reply,
        updates,
        trace,
      })
    }

    // Legacy path — 기존 director-store 사용 시
    const contextPrefix = shotContext
      ? `[Current Shot]\n${JSON.stringify(shotContext)}\n\n`
      : ''
    let llmUsage: ChatLlmUsage | null = null
    const systemPrompt =
      DIRECTOR_LEGACY_SYSTEM +
      CHAT_OUTPUT_FORMAT_GUIDE +
      responseLanguageDirective(projectLocale)
    const userPrompt = `${contextPrefix}${message}`
    const text = await llmChat(
      systemPrompt,
      normalizedHistory,
      userPrompt,
      0.7,
      `chat:${traceId}`,
      {
        onUsage: (usage) => {
          llmUsage = usage
        },
      },
    )
    const result = parseLegacyResponse(text, projectLocale ?? parseAppLocale(uiLocale) ?? 'en')
    const { parseStatus, ...legacyResult } = result
    const trace = buildChatTrace({
      traceId,
      stage: 'director',
      route: 'director/chat',
      system: systemPrompt,
      history: normalizedHistory,
      contextMessage: userPrompt,
      usage: llmUsage,
      parseStatus,
    })
    await persistChatTraceBestEffort(projectId, trace)

    return NextResponse.json({
      contentLocale: projectLocale,
      localeSwitched,
      ...legacyResult,
      trace,
    })
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Unknown error'
    console.error('[director/chat]', errMsg)
    return NextResponse.json({ error: errMsg }, { status: 500 })
  }
}
