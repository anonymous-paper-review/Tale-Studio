// 대본 보존(#script-preserve 2026-09-17) — 파싱한 대본(ScriptDocument)을 파이프라인 자료형(cast · scenes · dialogue track)으로
//   그대로 옮긴다. 원칙: 사람이 쓴 것(씬 순서·장소·시간·인물·대사·지문)은 원천이라 바꾸지 않고, 대본에 없어 새로 채운 칸
//   (씬 목적·감정 곡선·정보 비대칭·요약·길이)은 provenance.generated_fields 에 "추가됨"으로 남긴다(architecture.md 원천·파생 정합성).
//   LLM 은 여기 없다 — 주석기(annotator)는 주입받는다(annotateScriptScenes). 약속: tests/writer/script-preserve.test.ts
import { parseScript, type ScriptDocument, type ScriptElement, type ScriptScene } from './parse';
import type {
  CastContract,
  CastContractCharacter,
  DecoupagePlan,
  DialogueTrack,
  NarrativeStructure,
  PipelineInput,
  Scenes,
  SceneShotDialogue,
  ShotDialogue,
  ShotDialogueLine,
  StoryScene,
  VoiceProfile,
} from '@/lib/writer/types/pipeline';

/** 대본에 없어 코드/주석기가 채우는 칸 — provenance.generated_fields 에 항상 실린다. */
export const SCRIPT_GENERATED_FIELDS = ['purpose', 'emotion_beat', 'info_asymmetry', 'dialogue_summary', 'estimated_seconds'] as const;

const SECONDS_PER_DIALOGUE = 3;
const SECONDS_PER_ACTION = 4;
const MIN_SCENE_SECONDS = 8;

function roleFromDescription(desc: string | undefined): CastContractCharacter['role'] {
  const d = (desc ?? '').toLowerCase();
  if (/\b(lead role|leading role|protagonist|main character|hero(ine)?)\b|주인공|주연|주요 인물/.test(d)) return 'protagonist';
  if (/\b(antagonist|villain)\b|악역|적대자|악당/.test(d)) return 'antagonist';
  return 'supporting';
}

/** 인물 설정 + 큐에서 나온 인물 → producer 캐스트 계약. 새 인물을 만들지 않는다. */
/** 씬 카드·DB 요약 자리에 쓰는 글 — 대본에서 옮긴 씬은 대본의 첫 지문, 그 밖은 종전대로 모델 요약(dialogue_summary → purpose). */
export function sceneSummaryText(sc: Pick<StoryScene, 'provenance' | 'source_summary' | 'dialogue_summary' | 'purpose'>): string {
  if (sc.provenance?.source === 'script' && sc.source_summary) return sc.source_summary;
  return sc.dialogue_summary || sc.purpose || '';
}

export function castFromScript(doc: ScriptDocument): CastContract {
  return {
    characters: doc.characters.map((c) => ({
      character_id: c.id,
      name: c.name,
      entity_type: 'person',
      role: roleFromDescription(c.description),
      appearance: c.description ?? (c.notes?.length ? c.notes.join(', ') : ''),
    })),
  };
}

/** 대사 원소 → 비트 문장("이름: (지시) 대사") — 데쿠파주가 비트 인덱스로 샷을 나눌 때 화자가 보이게. */
function dialogueBeat(el: Extract<ScriptElement, { type: 'dialogue' }>): string {
  const par = el.parenthetical ? `(${el.parenthetical}) ` : '';
  return `${el.character}: ${par}${el.text.replace(/\s*\n\s*/g, ' ')}`;
}

function isBeatElement(el: ScriptElement): el is Extract<ScriptElement, { type: 'action' | 'dialogue' | 'narration' }> {
  // 해설(만화 내레이션 상자)도 흐름의 한 비트다 — 샷 나누기가 그 자리를 덮어야 해설을 실을 샷이 정해진다(2026-12-20).
  return el.type === 'action' || el.type === 'dialogue' || el.type === 'narration';
}

const NARRATION_BEAT_PREFIX = '해설: '; // i18n-ok: 대본 표기

function deliveryOf(el: Extract<ScriptElement, { type: 'dialogue' }>): string {
  return [el.extension, el.parenthetical].filter(Boolean).join(' / ');
}

function narrativeTimeOf(sc: ScriptScene): StoryScene['narrative_time'] {
  const h = `${sc.heading} ${sc.time_of_day ?? ''}`;
  if (/flashback|회상|과거/i.test(h)) return 'past';
  if (/flash[- ]?forward|미래/i.test(h)) return 'future';
  return 'present';
}

function estimateSeconds(sc: ScriptScene): number {
  const d = sc.elements.filter((e) => e.type === 'dialogue').length;
  const a = sc.elements.filter((e) => e.type === 'action').length;
  return Math.max(MIN_SCENE_SECONDS, d * SECONDS_PER_DIALOGUE + a * SECONDS_PER_ACTION);
}

/** 막 비율대로 씬을 막에 나눠 넣는다(누적 비율 경계). 구조가 없으면 전부 첫 막. */
function actRefs(count: number, structure?: NarrativeStructure | null): string[] {
  const acts = structure?.acts?.length ? structure.acts : [{ act_id: 'act_1', proportion: 1 }];
  const total = acts.reduce((a, x) => a + (x.proportion > 0 ? x.proportion : 0), 0) || 1;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const pos = (i + 0.5) / count; // 씬 중앙의 상대 위치
    let acc = 0;
    let ref = acts[acts.length - 1].act_id;
    for (const act of acts) {
      acc += (act.proportion > 0 ? act.proportion : 0) / total;
      if (pos <= acc) { ref = act.act_id; break; }
    }
    out.push(ref);
  }
  return out;
}

export interface ScenesFromScriptOptions {
  structure?: NarrativeStructure | null;
}

/** 대본 씬 → StoryScene[]. 순서·장소·시간·인물·비트(지문+대사)는 대본 그대로, 나머지 칸은 자리표시 + "추가됨" 표시. */
export function scenesFromScript(doc: ScriptDocument, opts: ScenesFromScriptOptions = {}): Scenes {
  const refs = actRefs(doc.scenes.length, opts.structure);
  const scenes: StoryScene[] = doc.scenes.map((sc, i) => {
    const beats = sc.elements.filter(isBeatElement).map((el) => (el.type === 'dialogue' ? dialogueBeat(el) : el.type === 'narration' ? NARRATION_BEAT_PREFIX + el.text : el.text));
    const directions = sc.elements.filter((e) => !isBeatElement(e)).map((e) => e.text);
    const dialogues = sc.elements.filter((e): e is Extract<ScriptElement, { type: 'dialogue' }> => e.type === 'dialogue');
    const location = sc.location || doc.front_matter.default_location || sc.heading;
    const time_of_day = sc.time_of_day ?? doc.front_matter.default_time ?? '';
    return {
      scene_id: sc.scene_id,
      act_ref: refs[i],
      location,
      time_of_day,
      narrative_time: narrativeTimeOf(sc),
      characters_in_scene: [...sc.characters],
      purpose: 'unknown',
      emotion_beat: { start: '', end: '' },
      dialogue_summary: '',
      key_dialogue: dialogues.slice(0, 3).map((d) => ({ character_id: d.character_id, line: d.text, delivery: deliveryOf(d) })),
      info_asymmetry: 'audience=character',
      estimated_seconds: estimateSeconds(sc),
      scene_actions: beats,
      provenance: { source: 'script', generated_fields: [...SCRIPT_GENERATED_FIELDS] },
      ...(directions.length ? { source_directions: directions } : {}),
      // 화면 요약 자리(2026-09-21 오너 결정): 모델 요약이 아니라 대본의 첫 지문. 지문이 없으면 헤딩.
      source_summary: sc.elements.find((e) => e.type === 'action')?.text ?? sc.heading,
    };
  });
  return {
    scenes,
    total_estimated_seconds: scenes.reduce((a, s) => a + s.estimated_seconds, 0),
    coverage_mode: 'honest',
  };
}

/** 해설 원소의 비트 인덱스(scene_actions 기준). 실행 기록의 비트에서 같은 해설을 먼저 찾고, 없으면 다시 읽은 번호. */
function narrationBeats(sc: ScriptScene, storedBeats: readonly unknown[] | undefined): Array<{ beat: number; text: string }> {
  const out: Array<{ beat: number; text: string }> = [];
  const stored = (storedBeats ?? []).map((beat) => (typeof beat === 'string' ? beat.replace(/\s+/g, ' ').trim() : ''));
  let beat = -1;
  let cursor = 0;
  for (const el of sc.elements) {
    if (!isBeatElement(el)) continue;
    beat++;
    if (el.type !== 'narration') continue;
    const own = (NARRATION_BEAT_PREFIX + el.text).replace(/\s+/g, ' ').trim();
    const at = stored.findIndex((b, i) => i >= cursor && b.includes(own));
    if (at >= 0) cursor = at + 1;
    out.push({ beat: at >= 0 ? at : beat, text: el.text });
  }
  return out;
}

/** 효과음 원소의 자리 — 효과음은 비트가 아니라 바로 앞 비트(없으면 씬 첫 비트)에 붙인다. */
function soundBeats(sc: ScriptScene): Array<{ beat: number; text: string }> {
  const out: Array<{ beat: number; text: string }> = [];
  let beat = -1;
  for (const el of sc.elements) {
    if (isBeatElement(el)) beat++;
    else if (el.type === 'sound' && el.text.trim()) out.push({ beat: Math.max(0, beat), text: el.text.trim() });
  }
  return out;
}

/** 대사 원소의 비트 인덱스(scene_actions 기준)와 원소를 짝지어 돌려준다. */
function dialogueBeats(sc: ScriptScene): Array<{ beat: number; el: Extract<ScriptElement, { type: 'dialogue' }> }> {
  const out: Array<{ beat: number; el: Extract<ScriptElement, { type: 'dialogue' }> }> = [];
  let beat = -1;
  for (const el of sc.elements) {
    if (!isBeatElement(el)) continue;
    beat++;
    if (el.type === 'dialogue') out.push({ beat, el });
  }
  return out;
}

/**
 * 다시 읽은 대사의 비트 번호를 실행 기록의 씬 비트에 맞춘다(검토 c 보통 1). 샷은 실행 기록의 비트로 나뉘었는데, 배포 전에 만든 초안은 그 비트를
 *   옛 대본 읽기로 저장했다. 같은 대사 비트를 먼저 찾고, 없으면 그 대사를 담은 비트(옛 읽기가 앞 줄과 묶은 대사), 그래도 없으면 다시 읽은 번호를 쓴다.
 */
function alignToStoredBeats(
  items: Array<{ beat: number; el: Extract<ScriptElement, { type: 'dialogue' }> }>,
  storedBeats: readonly unknown[] | undefined,
): Array<{ beat: number; el: Extract<ScriptElement, { type: 'dialogue' }> }> {
  const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
  const beats = (storedBeats ?? []).map((beat) => (typeof beat === 'string' ? flat(beat) : ''));
  if (!beats.length) return items;
  let cursor = 0;
  return items.map((item) => {
    const own = flat(dialogueBeat(item.el));
    let at = beats.findIndex((beat, i) => i >= cursor && beat === own);
    if (at >= 0) {
      cursor = at + 1;
      return { ...item, beat: at };
    }
    // 옛 읽기가 앞 줄과 묶은 대사: "화자: 대사" 글을 먼저 찾고(앞 지문의 같은 짧은 말에 끌리지 않게), 없을 때만 대사 글만으로 찾는다(검토 c 재검토).
    for (const needle of [own, flat(item.el.text)]) {
      if (!needle) continue;
      at = beats.findIndex((beat, i) => i >= cursor && beat.includes(needle));
      if (at < 0) continue;
      cursor = at; // 묶인 비트에는 대사가 여럿 들 수 있다
      return { ...item, beat: at };
    }
    return item;
  });
}

/** 대본 대사 → 샷 대사 트랙. 비트를 덮는 샷에 싣고, 없으면 가장 가까운 앞 샷(그것도 없으면 씬 첫 샷). 대사는 한 글자도 바꾸지 않는다.
 *  비트 번호는 실행 기록의 씬 비트(scenes, 샷을 나눈 그 비트)에 맞춘다. */
export function dialogueTrackFromScript(doc: ScriptDocument, scenes: Scenes, decoupage: DecoupagePlan): DialogueTrack {
  const profiles: VoiceProfile[] = doc.characters.map((c) => {
    const examples = doc.scenes.flatMap((s) => s.elements).filter((e): e is Extract<ScriptElement, { type: 'dialogue' }> => e.type === 'dialogue' && e.character_id === c.id).slice(0, 2).map((e) => e.text);
    return {
      character_id: c.id,
      name: c.name,
      speech_style: '대본 원문 그대로(각색 없음)',
      formality: '',
      sentence_length: '',
      verbal_tics: [],
      emotional_expression: '',
      taboo: '대본에 없는 말을 지어내지 않는다',
      example_lines: examples,
    };
  });

  const out: SceneShotDialogue[] = [];
  for (const sc of doc.scenes) {
    const dec = decoupage.scenes.find((d) => d.scene_id === sc.scene_id);
    const shots = dec?.shots ?? [];
    const lines = new Map<string, ShotDialogueLine[]>(shots.map((s) => [s.shot_id, []]));
    const pick = (beat: number): string | null => {
      if (!shots.length) return null;
      const covering = shots.find((s) => s.source_beats.includes(beat));
      if (covering) return covering.shot_id;
      let best: { id: string; max: number } | null = null;
      for (const s of shots) {
        const mx = s.source_beats.length ? Math.max(...s.source_beats) : -1;
        if (mx < beat && (!best || mx > best.max)) best = { id: s.shot_id, max: mx };
      }
      return best?.id ?? shots[0].shot_id;
    };
    const orphan: ShotDialogueLine[] = [];
    const stored = scenes.scenes.find((scene) => scene.scene_id === sc.scene_id);
    for (const { beat, el } of alignToStoredBeats(dialogueBeats(sc), stored?.scene_actions)) {
      const line: ShotDialogueLine = { character_id: el.character_id, line: el.text, delivery: deliveryOf(el) };
      const id = pick(beat);
      if (id) lines.get(id)!.push(line);
      else orphan.push(line);
    }
    // 해설(만화 내레이션 상자)은 그 비트를 덮는 샷의 해설로 — 한 샷에 둘 이상이면 읽는 순서대로 잇는다(2026-12-20 오너 "오케이").
    const narrations = new Map<string, string[]>();
    const orphanNarration: string[] = [];
    for (const { beat, text } of narrationBeats(sc, stored?.scene_actions)) {
      const id = pick(beat);
      if (id) narrations.set(id, [...(narrations.get(id) ?? []), text]);
      else orphanNarration.push(text);
    }
    const joinNarration = (texts: string[] | undefined) => (texts?.length ? texts.join(' ') : null);
    // 효과음(만화 의성어)은 그 자리를 덮는 샷의 소리 메모로 — 영상 지시문 · Editor 메모가 읽는다(2026-12-20 오너). 글자 그대로, 옮기지 않는다.
    const sounds = new Map<string, string[]>();
    const orphanSound: string[] = [];
    for (const { beat, text } of soundBeats(sc)) {
      const id = pick(beat);
      if (id) sounds.set(id, [...(sounds.get(id) ?? []), text]);
      else orphanSound.push(text);
    }
    const withSound = (row: ShotDialogue, texts: string[] | undefined): ShotDialogue => (texts?.length ? { ...row, sound: texts } : row);
    const shotDialogue: ShotDialogue[] = shots.map((s) => withSound({ shot_id: s.shot_id, dialogue: lines.get(s.shot_id) ?? [], narration: joinNarration(narrations.get(s.shot_id)) }, sounds.get(s.shot_id)));
    if (orphan.length || orphanNarration.length || orphanSound.length) shotDialogue.push(withSound({ shot_id: `${sc.scene_id}_unassigned`, dialogue: orphan, narration: joinNarration(orphanNarration) }, orphanSound)); // 샷이 하나도 없는 씬 — 대사를 버리지 않는다
    out.push({ scene_id: sc.scene_id, shots: shotDialogue });
  }
  return { profiles, scenes: out };
}

/**
 * 산문 재점검으로 합친 인물(사라진 번호 → 남는 번호)을 대본의 화자에 얹는다(2026-11-10 B1). 대본 그대로 쓰기의 대사는 [만들기] 뒤
 *   대본에서 다시 옮기므로, 이것이 없으면 합친 쪽 이름으로 적힌 대사가 없는 인물의 대사가 되어 화자 없이(V.O.) 나온다. 대사 글은 그대로다.
 */
export function mergeScriptSpeakers(doc: ScriptDocument, merged?: Record<string, string> | null): ScriptDocument {
  if (!merged || !Object.keys(merged).length) return doc;
  const to = (id: string) => merged[id] ?? id;
  return {
    ...doc,
    characters: doc.characters.filter((c) => !(c.id in merged)),
    scenes: doc.scenes.map((sc) => ({
      ...sc,
      characters: [...new Set(sc.characters.map(to))],
      elements: sc.elements.map((el) => (el.type === 'dialogue' ? { ...el, character_id: to(el.character_id) } : el)),
    })),
  };
}

export type SceneAnnotation = Partial<Pick<StoryScene, 'purpose' | 'emotion_beat' | 'info_asymmetry' | 'dialogue_summary'>>;
export type SceneAnnotator = (scene: StoryScene, ctx: { index: number; total: number }) => Promise<SceneAnnotation>;

/** 주석기로 "추가됨" 칸만 채운다. 대본에서 온 칸은 건드리지 않고, 씬 하나가 실패해도 나머지는 채운다. */
export async function annotateScriptScenes(scenes: Scenes, annotate: SceneAnnotator): Promise<Scenes> {
  const total = scenes.scenes.length;
  const filled = await Promise.all(
    scenes.scenes.map(async (scene, index) => {
      try {
        const a = await annotate(scene, { index, total });
        const next: StoryScene = { ...scene };
        if (typeof a.purpose === 'string' && a.purpose.trim()) next.purpose = a.purpose.trim();
        if (a.emotion_beat && typeof a.emotion_beat.start === 'string' && typeof a.emotion_beat.end === 'string') next.emotion_beat = { start: a.emotion_beat.start, end: a.emotion_beat.end };
        if (typeof a.info_asymmetry === 'string' && a.info_asymmetry.trim()) next.info_asymmetry = a.info_asymmetry.trim();
        if (typeof a.dialogue_summary === 'string' && a.dialogue_summary.trim()) next.dialogue_summary = a.dialogue_summary.trim();
        return next;
      } catch {
        return scene; // 주석 실패 — 자리표시 값 유지(원문이 진실)
      }
    }),
  );
  return { ...scenes, scenes: filled };
}

// ── 캐스트 정합 + 입력에서 한 번에 얻기 ─────────────────────────────────────────

function normName(n: string): string {
  return n.replace(/\s+/g, ' ').trim().toUpperCase();
}
/** 같은 사람인가 — 같음 · 영어 첫/마지막 단어 · 한국어 성 뺀 이름(parse.ts sameName 과 같은 규칙). */
function sameCastName(a: string, b: string): boolean {
  const A = normName(a), B = normName(b);
  if (A === B) return true;
  const [short, long] = A.length <= B.length ? [A, B] : [B, A];
  if (/^[A-Z]/.test(short) && (long.split(' ')[0] === short || long.endsWith(' ' + short))) return true;
  if (/[가-힣]/.test(short) && short.length >= 2 && (long.endsWith(short) || long.startsWith(short + ' '))) return true;
  return false;
}

/**
 * producer 가 확정한 캐스트(슬러그가 DB 의 진실)가 있으면 대본의 인물 id 를 그 슬러그로 맞추고,
 * 캐스트에 없는 대본 인물은 뒤에 붙인다(append-only). 대사의 화자 id 도 함께 바뀐다 — 대사 텍스트는 불변.
 */
export function reconcileCastWithScript(doc: ScriptDocument, cast?: CastContract | null): { doc: ScriptDocument; cast: CastContract } {
  const base = cast?.characters?.length ? cast : castFromScript(doc);
  const idMap = new Map<string, string>();
  const appended: CastContractCharacter[] = [];
  for (const c of doc.characters) {
    const hit = base.characters.find((k) => sameCastName(k.name, c.name) || c.aliases.some((a) => sameCastName(k.name, a)));
    if (hit) idMap.set(c.id, hit.character_id);
    else if (!base.characters.some((k) => k.character_id === c.id)) {
      idMap.set(c.id, c.id);
      appended.push({ character_id: c.id, name: c.name, entity_type: 'person', role: roleFromDescription(c.description), appearance: c.description ?? (c.notes?.length ? c.notes.join(', ') : '') });
    } else idMap.set(c.id, c.id);
  }
  const mapId = (id: string) => idMap.get(id) ?? id;
  const doc2: ScriptDocument = {
    ...doc,
    characters: doc.characters.map((c) => ({ ...c, id: mapId(c.id) })),
    scenes: doc.scenes.map((sc) => ({
      ...sc,
      characters: [...new Set(sc.characters.map(mapId))],
      elements: sc.elements.map((el) => (el.type === 'dialogue' ? { ...el, character_id: mapId(el.character_id) } : el)),
    })),
  };
  return { doc: doc2, cast: { ...base, characters: [...base.characters, ...appended] } };
}

/** 입력이 보존 모드이고 글이 대본이면 캐스트와 정합된 문서를 돌려준다. 아니면 null(종전 경로). */
export function preservedScript(input: Pick<PipelineInput, 'story' | 'preserveScript' | 'cast'>): { doc: ScriptDocument; cast: CastContract } | null {
  if (!input.preserveScript) return null;
  // 그대로 쓰기는 사용자가 고른 것이다 — 짧아도 대본으로 읽는다(만화 대본 · 2026-10-09).
  const doc = parseScript(input.story ?? '', { assumeScript: true });
  if (!doc) return null;
  return reconcileCastWithScript(doc, input.cast ?? null);
}

/**
 * 그대로 쓰기 대본의 길이(초) — 씬마다 대사 3초 · 지문 4초(최소 8초)의 합(scenesFromScript 의 estimated_seconds 와 같은 셈).
 *   그대로 쓰기에서는 설정한 영상 길이 대신 이 값으로 장르의 길이 · 깊이를 정한다(2026-10-09 오너 "영상 길이 제한을 없애줘").
 *   대본으로 읽히지 않으면 null.
 */
export function preservedRuntimeSeconds(story: string): number | null {
  const doc = parseScript(story ?? '', { assumeScript: true });
  if (!doc || doc.scenes.length === 0) return null;
  return doc.scenes.reduce((sum, sc) => sum + estimateSeconds(sc), 0);
}

