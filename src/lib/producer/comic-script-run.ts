// 만화 원고 → 대본 옮기기 한 번(서버 전용) — 채팅으로 올린 만화(produce/comic-script)와 시작 화면의 그대로 시작(produce/entry/start)이
//   같은 길로 옮긴다(2026-11-11 오너 결정 3 "채팅 길과 같은 것"). 답이 대본 해석기로 읽히지 않으면 한 번 다시 쓰게 한다.
//   notComic: 그림 모델이 만화 원고가 아니라고 답하면 옮기지 않는다(시작 화면만 — 사진 찍은 대본 · 메모는 읽은 글 그대로 쓴다).
//   나눠 읽기(2026-12-19 오너): 쪽(pages)을 주면 3쪽씩 묶어 함께 읽히고 쪽 순서대로 잇는다. 답이 글자 한도에 걸려 끊기면(cut)
//   그 묶음만 한 번 더 읽고, 그래도 끊기면 완성본으로 넘기지 않고 몇 쪽까지 읽었는지 돌려준다. 약속: tests/producer/comic-script-split.test.ts
import {
  buildComicScriptPrompt,
  buildComicSpeakerUnifyPrompt,
  comicSpeakers,
  dropUnreadableScreenText,
  renameComicSpeakers,
  checkComicScript,
  chunkComicPages,
  comicScriptRetryNote,
  extractComicScript,
  isNotComicReply,
  joinComicScripts,
  type ComicActionLanguage,
  type ComicPagePart,
  type ComicScriptStats,
} from '@/lib/producer/comic-script'
import { transcribeComic, unifyComicSpeakers } from '@/lib/producer/comic-script-llm'

type FailReason = 'not_comic' | 'empty' | 'not_script' | 'no_scenes' | 'model_error' | 'cut'

export type ComicScriptRun =
  | { ok: true; script: string; stats: ComicScriptStats; attempts: number }
  | { ok: false; reason: Exclude<FailReason, 'cut'> }
  | { ok: false; reason: 'cut'; pagesRead: number; pageCount: number }

type PartRun = { ok: true; script: string; attempts: number } | { ok: false; reason: FailReason }
/** 묶음 하나의 결과 — 한 쪽씩 다시 읽다 끊기면 그 묶음 안에서 몇 쪽까지 읽었는지(pagesRead)도 싣는다. */
type ChunkRun = PartRun | { ok: false; reason: 'cut'; pagesRead: number }

async function readPart(
  urls: string[],
  opts: { pageCount: number; actionLanguage: ComicActionLanguage; notComic?: boolean; part?: ComicPagePart },
): Promise<PartRun> {
  const prompt = buildComicScriptPrompt(opts)
  let lastReason: FailReason = 'not_script'
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const retry = lastReason === 'empty' || lastReason === 'not_script' || lastReason === 'no_scenes'
      const out = await transcribeComic(urls, attempt > 0 && retry ? prompt + comicScriptRetryNote(lastReason as 'empty' | 'not_script' | 'no_scenes') : prompt)
      if (opts.notComic && isNotComicReply(out.text)) return { ok: false, reason: 'not_comic' }
      // 글자 한도에 걸린 답은 끝까지 쓴 대본이 아니다 — 해석기가 읽어도 완성본으로 받지 않는다(2026-12-19 QA).
      if (out.stopReason === 'max_tokens') {
        lastReason = 'cut'
        continue
      }
      const script = extractComicScript(out.text)
      const check = checkComicScript(script)
      if (check.ok) return { ok: true, script, attempts: attempt + 1 }
      lastReason = check.reason
    } catch (error) {
      console.error('[comic-script] transcription failed:', error)
      lastReason = 'model_error'
    }
  }
  return { ok: false, reason: lastReason }
}

export async function runComicScript(
  imageUrls: string[],
  opts: { pageCount: number; actionLanguage: ComicActionLanguage; notComic?: boolean; pages?: string[][] },
): Promise<ComicScriptRun> {
  const pages = opts.pages?.length ? opts.pages : null
  const chunks = pages ? chunkComicPages(pages) : [{ urls: imageUrls, pageCount: opts.pageCount }]
  const pageCount = pages ? pages.length : opts.pageCount
  // 묶음은 함께 읽힌다 — 장면 번호는 이은 뒤 다시 매기므로 앞 묶음을 기다리지 않는다.
  const runs = await Promise.all(
    chunks.map(async (chunk): Promise<ChunkRun> => {
      const run = await readPart(chunk.urls, { ...opts, pageCount: chunk.pageCount, ...('part' in chunk && chunk.part ? { part: chunk.part } : {}) })
      if (run.ok || run.reason !== 'cut' || !pages || chunk.pageCount < 2 || !('part' in chunk) || !chunk.part) return run
      return readPagesOneByOne(pages, chunk.part, opts)
    }),
  )
  const failedAt = runs.findIndex((run) => !run.ok)
  if (failedAt >= 0) {
    const failed = runs[failedAt] as Extract<ChunkRun, { ok: false }>
    if (failed.reason === 'cut') {
      const pagesRead = chunks.slice(0, failedAt).reduce((sum, chunk) => sum + chunk.pageCount, 0) + ('pagesRead' in failed ? failed.pagesRead : 0)
      return { ok: false, reason: 'cut', pagesRead, pageCount }
    }
    return { ok: false, reason: failed.reason }
  }
  const done = runs as Array<Extract<PartRun, { ok: true }>>
  const joined = done.length === 1 ? done[0].script : await unifyNames(joinComicScripts(done.map((run) => run.script)))
  const script = dropUnreadableScreenText(joined)
  const check = checkComicScript(script)
  if (!check.ok) return { ok: false, reason: check.reason }
  return { ok: true, script, stats: check.stats, attempts: Math.max(...done.map((run) => run.attempts)) }
}

// 여러 쪽 묶음이 두 번 다 글자 한도에 걸리면(2026-12-21 QA — 칸이 빽빽한 일본어판 만화) 그 묶음을 한 쪽씩 함께 다시 읽어 잇는다.
//   한 쪽도 끊기면 그 쪽 앞까지만 읽은 것으로 돌려준다 — 끊긴 쪽 뒤를 지어내지 않는다. 약속: tests/producer/comic-dense-pages.test.ts
async function readPagesOneByOne(
  pages: string[][],
  part: ComicPagePart,
  opts: { actionLanguage: ComicActionLanguage; notComic?: boolean },
): Promise<ChunkRun> {
  const numbers = Array.from({ length: part.to - part.from + 1 }, (_, i) => part.from + i)
  const runs = await Promise.all(
    numbers.map((n) => readPart(pages[n - 1], { ...opts, pageCount: 1, part: { from: n, to: n, total: part.total } })),
  )
  const failedAt = runs.findIndex((run) => !run.ok)
  if (failedAt >= 0) {
    const failed = runs[failedAt] as Extract<PartRun, { ok: false }>
    return failed.reason === 'cut' ? { ok: false, reason: 'cut', pagesRead: failedAt } : failed
  }
  const done = runs as Array<Extract<PartRun, { ok: true }>>
  return { ok: true, script: joinComicScripts(done.map((run) => run.script)), attempts: Math.max(...done.map((run) => run.attempts)) }
}

// 나눠 읽었을 때만 — 묶음마다 같은 인물 이름이 갈린 것을 하나로 맞춘다. 실패하면 이은 대본 그대로(다듬기일 뿐이다).
async function unifyNames(script: string): Promise<string> {
  const speakers = comicSpeakers(script)
  if (speakers.length < 2) return script
  try {
    const mapping = await unifyComicSpeakers(script, speakers, buildComicSpeakerUnifyPrompt(script, speakers))
    return renameComicSpeakers(script, mapping)
  } catch (error) {
    console.error('[comic-script] speaker unify failed:', error)
    return script
  }
}
