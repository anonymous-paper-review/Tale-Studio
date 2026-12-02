// 더한 샷 채우기의 DB 쪽(오너 2026-11-27 N2) — 같은 씬 샷 · 씬 무대 · 화면 비율을 읽어 stage/added_shot 으로 계산하고, 바뀐 것만 저장한다.
//   부르는 곳: 샷을 더한 직후(POST /api/writer/added-shot-fill) · 러프를 그리기 직전(api/writer/rough-storyboard — 고친 뒤 옛 자리가 남지 않게).
//   쓰는 행 = 사람이 더한 샷(source 'manual') 중 파이프라인 설계가 없고 설계 칸이 비었거나 이 채우기가 채운 행뿐 — 쓰기 조건에도 같은 거르개를 건다.
//   같은 입력이면 같은 값이라 두 곳이 동시에 돌아도 같은 값을 쓴다. 약속: tests/writer/added-shot-fill.test.ts
//   한 샷 설계(w1202 B): 러프 길만 opts.design 을 켠다 — 이야기가 있는 더한 샷에 열쇠가 맞는 설계가 없으면 글 모델로 그 샷만 설계해 저장한다
//   (마감 안에 답이 없으면 지금 채우기). 샷을 더한 직후의 채우기는 모델을 부르지 않고, 저장된 설계(열쇠가 같으면)를 재료로 같은 값을 계산한다.
//   인물 표를 읽어(또는 받아) 인물 칸에 섞인 소품 id 를 사람으로 세지 않는다(w1202 A2). 약속: tests/writer/added-shot-design.test.ts
import { supabaseAdmin } from '@/lib/supabase/admin'
import type { Json } from '@/types/database'
import {
  addedShotDesignInputOf,
  addedShotNeedsDesign,
  fillAddedShot,
  isFillableAddedShot,
  type AddedShotRow,
} from '@/lib/writer/pipeline/stage/added_shot'
import {
  ADDED_DESIGN_VERSION,
  storedAddedDesignOf,
  type AddedDesignFailure,
  type StoredAddedDesign,
} from '@/lib/writer/pipeline/stage/added_shot_design'

const SHOT_COLUMNS =
  'shot_id, scene_id, source, sort_order, shot_type, characters, character_appearance_keys, camera_config, lighting_config, static_spec, dynamic_spec, design_ref, action_description, action_description_native'

/** 러프 길이 이미 읽은 것 — 넘기면 다시 읽지 않는다(리드 2026-11-27 속도). rows = 프로젝트 샷 전부(보드 순서), 채우기가 읽는 칸을 담은 행. */
export interface AddedShotPreloaded {
  rows: readonly AddedShotRow[]
  stageByScene: ReadonlyMap<string, unknown>
  format: string | null
  /** 프로젝트 인물 표의 id — 넘기면 다시 읽지 않는다(없으면 사람을 가르지 않는다). */
  people?: readonly string[]
  /** 인물 id → 보이는 이름(설계 지시문용). */
  names?: ReadonlyMap<string, string>
}

export interface AddedShotRefillOptions {
  /** 러프 길만 켠다 — 한 샷 설계(글 모델). timeoutMs 안에 답이 없으면 지금 채우기로 간다. */
  design?: { timeoutMs: number }
}

export interface AddedShotRefill {
  /** 지금 DB 에 있는 채운 칸(저장했으면 새 값, 못 썼으면 읽은 값). */
  static_spec: unknown
  character_appearance_keys: Record<string, string>
  /** 이번에 새로 저장했는가. */
  changed: boolean
}

/** 순서를 보지 않는 깊은 같음 — JSON 으로 오간 값끼리 견준다. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || b === null || a === undefined || b === undefined) return (a ?? null) === (b ?? null)
  if (typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((v, i) => sameJson(v, (b as unknown[])[i]))
  const ka = Object.keys(a as object).filter((k) => (a as Record<string, unknown>)[k] !== undefined)
  const kb = Object.keys(b as object).filter((k) => (b as Record<string, unknown>)[k] !== undefined)
  return ka.length === kb.length && ka.every((k) => sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/**
 * 더한 샷들의 빈 칸을 다시 채운다. 돌려주는 표 = 채울 수 있는 더한 샷만(파이프라인 샷 · 다른 설계 샷은 빠진다).
 *   preloaded 를 넘기면 읽지 않는다(러프 길). 읽기 실패는 던진다 — 아직 아무것도 쓰지 않았고, 부르는 쪽이 채우기 없이 지금처럼 간다.
 *   한 샷의 계산 · 쓰기 실패는 그 샷만 읽은 값으로 돌려준다 — 다른 샷은 그대로 채운다(2026-11-27 검토 rev-addshot 3).
 */
export async function refillAddedShots(
  projectId: string,
  shotIds: readonly string[],
  preloaded?: AddedShotPreloaded,
  opts?: AddedShotRefillOptions,
): Promise<Map<string, AddedShotRefill>> {
  const out = new Map<string, AddedShotRefill>()
  if (!shotIds.length) return out
  let rowsRead: readonly AddedShotRow[]
  if (preloaded) {
    rowsRead = preloaded.rows
  } else {
    const { data: shotRows, error: shotErr } = await supabaseAdmin
      .from('shots')
      .select(SHOT_COLUMNS)
      .eq('project_id', projectId)
      .order('sort_order')
    if (shotErr) throw new Error(`added-shot fill: shots read failed: ${shotErr.message}`)
    rowsRead = (shotRows ?? []) as unknown as AddedShotRow[]
  }
  const rows = (rowsRead as Array<AddedShotRow & { sort_order?: number | null }>)
    .map((row, index) => ({ row, index }))
    .sort((a, b) => (a.row.sort_order ?? 0) - (b.row.sort_order ?? 0) || a.index - b.index)
    .map(({ row }) => row)
  const wanted = new Set(shotIds)
  const targets = rows.filter((row) => wanted.has(row.shot_id) && isFillableAddedShot(row))
  if (!targets.length) return out

  let stageByScene: ReadonlyMap<string, unknown>
  let formatText: string | null
  if (preloaded) {
    stageByScene = preloaded.stageByScene
    formatText = preloaded.format
  } else {
    const sceneIds = [...new Set(targets.map((row) => row.scene_id).filter((id): id is string => typeof id === 'string'))]
    const [{ data: scenes, error: sceneErr }, { data: project, error: projectErr }] = await Promise.all([
      supabaseAdmin.from('scenes').select('scene_id, stage').eq('project_id', projectId).in('scene_id', sceneIds),
      supabaseAdmin.from('projects').select('settings').eq('id', projectId).maybeSingle(),
    ])
    if (sceneErr) throw new Error(`added-shot fill: scenes read failed: ${sceneErr.message}`)
    if (projectErr) throw new Error(`added-shot fill: project read failed: ${projectErr.message}`)
    stageByScene = new Map(((scenes ?? []) as Array<{ scene_id: string; stage: unknown }>).map((s) => [s.scene_id, s.stage]))
    const format = (project as { settings?: { format?: unknown } | null } | null)?.settings?.format
    formatText = typeof format === 'string' ? format : null
  }

  // 사람 가르기(w1202 A2) — 러프 길은 인물 표를 넘긴다. 넘기지 않은 미리 읽기는 지금처럼 가르지 않는다(다시 읽지 않게).
  let people: readonly string[] | undefined = preloaded?.people
  let names: ReadonlyMap<string, string> | undefined = preloaded?.names
  if (!preloaded) {
    const { data: chars, error: charErr } = await supabaseAdmin.from('characters').select('character_id, name').eq('project_id', projectId)
    if (charErr) throw new Error(`added-shot fill: characters read failed: ${charErr.message}`)
    const rowsOf = (chars ?? []) as Array<{ character_id: string; name?: string | null }>
    people = rowsOf.map((c) => c.character_id)
    names = new Map(rowsOf.map((c) => [c.character_id, c.name || c.character_id]))
  }

  // 한 샷 설계(w1202 B, 러프 길만) — 열쇠가 맞는 설계가 없고 실패를 기억하지 않는 이야기 있는 더한 샷만, 한꺼번에 · 같은 마감으로.
  //   마감이 0 이면(요청 시간이 모자란다) 부르지 않고 실패로도 남기지 않는다(검토 낮음 1).
  const now = Date.now()
  const designs = new Map<string, StoredAddedDesign>()
  const failures = new Map<string, AddedDesignFailure>()
  const needDesign = opts?.design && opts.design.timeoutMs > 0
    ? targets.filter((t) => addedShotNeedsDesign(t, people, stageByScene.get(t.scene_id ?? '') ?? null, now))
    : []
  if (needDesign.length && opts?.design) {
    try {
      const { designAddedShotOnce, loadAddedShotDesignRun } = await import('@/lib/writer/pipeline/util/added_shot_design_llm')
      const deadline = Date.now() + opts.design.timeoutMs
      const [run, { data: propRows }] = await Promise.all([
        loadAddedShotDesignRun(projectId),
        supabaseAdmin.from('props').select('prop_id, name').eq('project_id', projectId),
      ])
      const props = ((propRows ?? []) as Array<{ prop_id: string; name?: string | null }>).map((p) => ({ id: p.prop_id, name: p.name || p.prop_id }))
      await Promise.all(needDesign.map(async (target) => {
        const input = addedShotDesignInputOf({
          shot: target,
          sceneShots: rows.filter((row) => row.scene_id === target.scene_id),
          stage: stageByScene.get(target.scene_id ?? '') ?? null,
          format: formatText,
          people,
          names,
          props,
          lensVocabulary: run.lensByScene.get(target.scene_id ?? '') ?? null,
        })
        if (!input) return
        const result = await designAddedShotOnce(projectId, input, run, { deadline })
        if (result) designs.set(target.shot_id, { version: ADDED_DESIGN_VERSION, key: input.key, model: result.model, out: result.design })
        // 답이 없었다(실패 · 늦음 · 쓸 수 없는 답) — 그 열쇠를 잠깐 기억해 그릴 때마다 마감까지 기다리지 않는다(검토 낮음 1).
        else failures.set(target.shot_id, { key: input.key, reason: 'no_answer', at: Date.now() })
      }))
      // 같은 샷을 다른 요청이 먼저 설계해 저장했으면(같은 열쇠) 그 설계를 쓴다 — 러프와 저장된 설계가 갈리지 않게(검토 낮음 3).
      if (designs.size) {
        const { data: latest } = await supabaseAdmin.from('shots').select('shot_id, static_spec').eq('project_id', projectId).in('shot_id', [...designs.keys()])
        for (const row of (latest ?? []) as Array<{ shot_id: string; static_spec: unknown }>) {
          const theirs = storedAddedDesignOf(row.static_spec)
          const target = targets.find((t) => t.shot_id === row.shot_id)
          if (!theirs || !target || theirs.key !== designs.get(row.shot_id)?.key) continue
          designs.set(row.shot_id, theirs)
          target.static_spec = row.static_spec
        }
      }
    } catch (e) {
      console.warn('[added-shot fill] design skipped:', e instanceof Error ? e.message : e)
    }
  }

  for (const target of targets) {
    // 읽은 값 — 계산 · 쓰기에 실패하면 이 값을 돌려준다(러프는 DB 에 있는 그 칸으로 그린다).
    const stored = (): AddedShotRefill => ({
      static_spec: target.static_spec ?? null,
      character_appearance_keys: (target.character_appearance_keys ?? {}) as Record<string, string>,
      changed: false,
    })
    try {
      const fill = fillAddedShot({
        shot: target,
        sceneShots: rows.filter((row) => row.scene_id === target.scene_id),
        stage: stageByScene.get(target.scene_id ?? '') ?? null,
        format: formatText,
        people,
        now,
        // 이번에 설계했으면 그 답, 답이 없었으면 그 기록 — 둘 다 아니면 저장된 것 중 열쇠가 같은 것(fillAddedShot 이 고른다).
        ...(designs.has(target.shot_id) ? { design: designs.get(target.shot_id) } : {}),
        ...(failures.has(target.shot_id) ? { design: null, designFailure: failures.get(target.shot_id) } : {}),
      })
      if (!fill) continue
      const storedKeys = (target.character_appearance_keys ?? {}) as Record<string, string>
      if (sameJson(fill.static_spec, target.static_spec ?? null) && sameJson(fill.character_appearance_keys, storedKeys)) {
        out.set(target.shot_id, stored())
        continue
      }
      const { data: written, error: writeErr } = await supabaseAdmin
        .from('shots')
        .update({ static_spec: fill.static_spec as unknown as Json, character_appearance_keys: fill.character_appearance_keys })
        .eq('project_id', projectId)
        .eq('shot_id', target.shot_id)
        .eq('source', 'manual')
        .is('design_ref', null)
        .is('dynamic_spec', null)
        .or('static_spec.is.null,static_spec->added_fill.not.is.null')
        .select('shot_id')
      if (writeErr || !written?.length) {
        if (writeErr) console.warn(`[added-shot fill] ${target.shot_id} write skipped:`, writeErr.message)
        out.set(target.shot_id, stored())
        continue
      }
      target.static_spec = fill.static_spec
      target.character_appearance_keys = fill.character_appearance_keys
      out.set(target.shot_id, { static_spec: fill.static_spec, character_appearance_keys: fill.character_appearance_keys, changed: true })
    } catch (e) {
      console.warn(`[added-shot fill] ${target.shot_id} skipped:`, e instanceof Error ? e.message : e)
      try {
        out.set(target.shot_id, stored())
      } catch {
        // 읽은 값조차 읽히지 않는 행 — 돌려주지 않는다(부르는 쪽이 그 샷을 지금 칸 그대로 둔다).
      }
    }
  }
  return out
}
