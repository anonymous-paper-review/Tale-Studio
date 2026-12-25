// S1: 내러티브 구조, POV, 주제, CDQ
import { changeLevelBlock } from '@/lib/writer/pipeline/change-level';
import { seriesBlock } from '@/lib/writer/pipeline/series-block';
import { generateJson, describeAxisConfig, type LlmAxisConfig } from '@/lib/writer/llm/dispatch';
import { NarrativeStructureSchema } from '@/lib/writer/pipeline/schemas';
import { outputLanguageClause } from '@/lib/writer/pipeline/util/output-language';
import { foldActs, isShortRuntime, shortRuntimeStructureBlock, SHORT_RUNTIME_MAX_ACTS } from '@/lib/writer/pipeline/runtime-fit';
import type { Genre, NarrativeStructure, PipelineInput, Dramaturgy } from '@/lib/writer/types/pipeline';
import type { PipelineLogger } from '@/lib/writer/logger';

export async function runNarrativeStructure(
  input: PipelineInput,
  genre: Genre,
  logger: PipelineLogger,
  axisConfig: LlmAxisConfig,
  // s0.5 드라마투르그 진단 — *참고 재료*. 미전달(기본)이면 프롬프트는 배선 전과 완전히 동일하다.
  dramaturgy?: Dramaturgy | null,
): Promise<NarrativeStructure> {
  await logger.markStage('narrativeStructure', 'started');

  const systemInstruction = `당신은 영상 제작의 S1(내러티브 구조) 디자이너이다.
주어진 스토리와 genre를 바탕으로 구조 유형, POV, 주제, 중심 극적 질문(CDQ)을 결정한다.

구조 유형 (우열이 아니라 서로 다른 형태다 — 스토리의 실제 형태에 맞는 것을 고른다):
- 3-act: 설정→대립→해소의 선형 인과. 목표를 향한 갈등이 세워지고 고조됐다 풀릴 때. (막 3개)
- kishōtenketsu (기승전결): 갈등·악당 없이 도입→전개→전환(예상 밖 국면)→여운. 정적·관조·일상·대비가 핵심일 때(동아시아 전통). (막 4개)
- hero's journey: 평범한 세계→모험의 부름→시련·조력자→최대 시험→변화한 채 귀환. 주인공의 성장·변신 여정이 중심일 때.
- non-linear: 시간순이 아닌 배열(회상·플래시포워드·교차 편집). 과거 사건이 현재의 의미를 결정하거나 시점이 뒤섞일 때.
- circular: 끝이 시작으로 돌아오거나 같은 국면이 반복되는 순환. 시간 루프·반복·데자뷔·수미상관이 핵심 장치일 때.

먼저 스토리의 형태를 판별하라: 선형 인과 / 갈등 없는 대비 / 성장 여정 / 시간 비선형 / 반복·순환. 그 형태에 가장 맞는 구조를 고르고, 억지로 3-act에 끼워 맞추지 마라. acts 수는 고른 구조를 따른다(3-act=3, 기승전결=4 등).

CDQ (Central Dramatic Question):
- yes/no로 답할 수 있는 하나의 질문
- 1막 끝에 제기되고 클라이맥스에서 답해짐
- 5가지 속성 충족: 명확성, 개인적 stakes, 불확실성, 보편성, 긴급성

깊이 레벨 ${genre.depth_level} 권장:
- D1: 구조 없음 — 한 순간/한 비트. CDQ 생략 가능, theme 한 단어
- D2: 미니 구조 — setup → action → result 1줄씩. CDQ 약식
- D3: 단순 구조 (3-act 또는 기승전결, 서브플롯 0)
- D4: 표준 구조 + 가벼운 서브플롯 1개
- D5: 표준 구조 + 서브플롯 1~2개
- D6: 다층 구조 + 서브플롯 2~3개
- D7: 다층 구조 + 서브플롯 다수 + 에피소드 연속성 가능
${outputLanguageClause(input.outputLocale)}`;

  // 드라마투르그 진단 블록 — 강제가 아니라 재료. CDQ 는 여전히 s1 이 정한다(후보 채택·개선·기각 자유).
  const diag = dramaturgy?.dramatic_diagnosis;
  const dramaturgyBlock = diag
    ? `[드라마투르그 진단 — 참고 재료 (강제 아님)]
구조를 잡기 전 드라마투르그가 이 스토리를 읽고 남긴 진단이다. 판단 재료로만 쓰고, 동의하지 않으면 무시해도 된다.
- stakes(주인공이 잃을 것): ${diag.stakes || '(없음)'}
- 얇은 전개 지점: ${diag.weak_beats.length ? diag.weak_beats.map((b) => `「${b}」`).join(' / ') : '(없음)'}
- CDQ 후보: ${diag.cdq_candidates.length ? diag.cdq_candidates.map((q) => `「${q}」`).join(' / ') : '(없음)'}
  → central_dramatic_question 은 네가 정한다. 후보가 좋으면 채택하거나 다듬어 쓰고, 아니면 새로 써라.
- 결말 검산: ${diag.ending_check || '(없음)'}

`
    : '';

  // 고른 길이 맞춤(오너 2026-11-10 ③): 15초 이하는 산문을 1~2씬으로 — 씬 수 ≥ 막 수 규칙은 그대로라 막을 1~2개로 쓰게 한다.
  const short = isShortRuntime(input);
  const shortBlock = short ? shortRuntimeStructureBlock() : '';

  const userPrompt = `${dramaturgyBlock}${changeLevelBlock(input)}${seriesBlock(input)}[스토리]
${input.story}

[genre]
${JSON.stringify(genre, null, 2)}

${shortBlock}[출력 형식 - JSON]
{
  "structure_type": "string",
  "acts": [
    {"act_id": "string", "purpose": "string", "proportion": number}
  ],
  "pov": "string",
  "theme": "string",
  "central_dramatic_question": "string (yes/no question)",
  "turning_point_position": number (0~1)
}

acts의 proportion 합은 1.0이어야 함.`;

  const raw = await askStructure(userPrompt, systemInstruction, axisConfig);

  await logger.saveLlmCall('narrativeStructure', {
    prompt: userPrompt,
    response: JSON.stringify(raw, null, 2),
    model: describeAxisConfig(axisConfig),
    provider: axisConfig.provider,
  });

  // 지시를 어기고 막을 3개 이상 내도 15초 이하면 앞뒤 두 막으로 합친다 — 막마다 씬이 생겨 장면이 늘지 않게.
  const result = short ? foldActs(raw, SHORT_RUNTIME_MAX_ACTS) : raw;

  await logger.saveStage('03_s1_narrativeStructure.json', result);
  await logger.markStage('narrativeStructure', 'completed', result !== raw ? { folded_acts: `${raw.acts.length}→${result.acts.length}` } : undefined);
  return result;
}

/**
 * 구조안 하나를 받는다(2026-12-02, tests/writer/structure-list-answer.test.ts).
 *   웹 검색을 켠 Gemini 는 답 모양을 강제할 수 없어 가끔 구조안을 여러 개 목록으로 준다 — 11/23 운영에서 한 이야기가
 *   8번 연속 목록으로 와 산문 초안이 6번 실패했다(안은 셋 다 멀쩡했다).
 *   1) 하나면 그대로, 목록이면 모양이 맞는 첫 안을 쓴다(다른 단계의 목록 받기와 같은 방식 — dialogue · c_application_2).
 *   2) 맞는 안이 없으면 같은 곳에 다시 묻지 않고 Claude 에 한 번 더 묻는다 — 답 모양을 강제할 수 있다. 이 이야기는 웹 검색이 빠진다.
 *   3) 그것도 틀리면 실패로 알린다(#p4-json-guard — 틀린 모양으로 조용히 넘어가지 않는다).
 */
// 모델 이름은 claude.ts 의 기본값을 따른다(C 축 기본과 같다) — 여기서 따로 적지 않는다.
const STRUCTURE_FALLBACK: LlmAxisConfig = { provider: 'claude' };

async function askStructure(userPrompt: string, systemInstruction: string, axisConfig: LlmAxisConfig): Promise<NarrativeStructure> {
  const strictOpts = {
    systemInstruction,
    temperature: 0.6,
    // #p4-json-guard: 산출 스키마가 타입 전집합이라 생성 강제까지 켠다(schemas.ts 참조).
    schema: NarrativeStructureSchema,
    enforceSchema: true,
  };
  // Claude 는 답 모양을 강제하므로 종전 그대로 묻는다 — 틀리면 dispatch 가 실패로 알린다.
  if (axisConfig.provider === 'claude') {
    return generateJson<NarrativeStructure>(userPrompt, axisConfig, { ...strictOpts, webSearch: true });
  }
  // 모양 검사는 여기서 한다 — 목록 답을 받아 주려면 dispatch 의 검사보다 먼저 봐야 한다.
  const raw = await generateJson<unknown>(userPrompt, axisConfig, {
    systemInstruction,
    temperature: 0.6,
    webSearch: true, // #p4-websearch: 스토리 축 — 오마쥬/실존 레퍼런스 접지
  });
  const picked = pickStructure(raw);
  if (picked) return picked;
  const issues = describeIssues(raw);
  console.warn(`[s1] 구조안 모양이 맞지 않음 (${describeAxisConfig(axisConfig)}): ${issues} → Claude 로 한 번 더 묻는다`);
  return generateJson<NarrativeStructure>(userPrompt, STRUCTURE_FALLBACK, { ...strictOpts, webSearch: false, maxTokens: 8192 });
}

/** 하나면 그 안, 목록이면 모양이 맞는 첫 안. 맞는 안이 없으면 null. */
export function pickStructure(raw: unknown): NarrativeStructure | null {
  const candidates = Array.isArray(raw) ? raw : [raw];
  for (const candidate of candidates) {
    if (NarrativeStructureSchema.safeParse(candidate).success) return candidate as NarrativeStructure;
  }
  return null;
}

function describeIssues(raw: unknown): string {
  const first = Array.isArray(raw) ? `목록 ${raw.length}개` : typeof raw;
  const v = NarrativeStructureSchema.safeParse(Array.isArray(raw) ? raw[0] : raw);
  const issues = v.success ? '' : v.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join(' | ');
  return `${first}${issues ? ` · ${issues}` : ''}`;
}
