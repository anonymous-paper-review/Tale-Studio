// 완료된 FAL 결과를 영속화 (webhook 핸들러 + poll reconcile 양쪽에서 공유).
//
// 캐릭터 뷰: FAL 이미지 URL → 바이트 회수 → Supabase storage 업로드 → characters 컬럼 갱신.
//            (옛 동기 generate-sheet 라우트의 3~4단계를 그대로 서버사이드로 이동)
// 수동 이미지: FAL 이미지 URL만 generation_jobs에 기록 — 실제 파일 저장은 호출부가 담당한다.
// 샷 영상:   linked job은 clip/job별 immutable Storage 경로에 보관하고 RPC로 take를 완료한다.
//            연결되지 않은 legacy job만 shots.video_url을 직접 갱신한다.
//
// 멱등성: 호출부와 DB 상태 가드가 중복 webhook을 차단한다. linked 영상은 upsert 없이 같은
//         clip/job 키만 재사용하며, DB 완료 실패는 queued 상태로 남겨 다음 webhook/poll이 재시도한다.
import { isBytePlusMediaHost, isBytePlusRequestId } from '@/lib/byteplus/video'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { keepsSourcePortrait } from '@/lib/artist/source-image'
import {
  claimGenerationJobFinalize,
  completeGenerationJob,
  GenerationJobFinalizeInProgressError,
  GenerationJobTerminalTransitionError,
  patchGenerationJobResponseSnapshotByRequestId,
  releaseGenerationJobFinalizeClaim,
  type GenerationJob,
} from '@/lib/generation-jobs'
import { selectCandidatesToEvict, type CandidateView } from '@/lib/image-provenance'
import { generationFilePath } from '@/lib/artist/image-files'
import { removeEvictedImageFiles } from '@/lib/artist/image-file-cleanup'
import { portraitUrlForSheet } from '@/lib/artist/portrait-file'
import { cropRoughGridFrames } from '@/lib/writer/rough-grid-crop'
import { sheetGeometry } from '@/lib/writer/rough-storyboard-grid'
import { fitStripFramesToCells } from '@/lib/director/sheet-fit'
import { parseProjectFormat } from '@/types/project'
import sharp from 'sharp'

/** #sheet-formats: 제출측이 스냅샷에 남긴 시트 포맷 — 크롭·방향 가드가 같은 지오메트리를 복원한다.
 *  없으면(구 잡·레거시) null = horizontal 좌표. */
function sheetFormatOfJob(job: GenerationJob) {
  return parseProjectFormat((job.input_snapshot as { sheet_format?: unknown } | null)?.sheet_format)
}
import { uploadThumbnail } from '@/lib/storage-thumb'
import { completeDirectorVideoAttempt } from '@/lib/director-video-takes'
import { buildFalResponseSnapshot } from '@/lib/fal/observability'
import { isFalMediaHost } from '@/lib/fal/media-host'
import {
  ImmutableObjectMismatchError,
  uploadImmutableObject,
} from '@/lib/storage/immutable-object'
import { storageKeySegment } from '@/lib/storage/key-segment'
import { updateStoryboardImage } from '@/lib/director/storyboard-image-store'
import { isJobCancelled } from '@/lib/director/job-cancellations'
import { finalizeRoughEndFrameJob } from '@/lib/writer/directing-edit'
import { finalizeRealEndFrameJob } from '@/lib/storyboard/real-directing-edit'
import { withFixedRealRead } from '@/lib/storyboard/real-arrow-edit'
import { withStoryboardVersion } from '@/lib/director/storyboard-image-versions'
import { mediaPublicUrl, mediaUpload } from '@/lib/storage/media'
import { editorMusicPath } from '@/lib/editor/music-path'

// Natural IDs stay in the database; new storage objects use the shared versioned,
// collision-resistant segment so every writer resolves the same namespace.

// 결정적 경로 + upsert 는 재생성 후에도 public URL 이 영원히 같다 → 브라우저/CDN(max-age=3600)이
//   옛 이미지를 계속 서빙하고, src 문자열이 동일해 React 재렌더도 없어 "재생성했는데 그대로"로 보인다
//   (턴어라운드가 저장소엔 있는데 화면은 옛 정면샷이던 버그, 2026-07-12). 업로드 시각 버전 쿼리로
//   캐시 키만 갈아준다 — 저장 객체는 한 개 그대로(단일 이미지 정책 유지). webhook 재전송 시 ?v 값만
//   달라질 뿐 같은 객체를 가리켜 재실행 무해성도 유지된다.
function versionedUrl(publicUrl: string): string {
  return `${publicUrl}?v=${Date.now()}`
}

function submittedIgnoredFields(job: GenerationJob): string[] {
  const snapshot = job.input_snapshot as { ignored_fields?: unknown } | null | undefined
  return Array.isArray(snapshot?.ignored_fields)
    ? snapshot.ignored_fields.filter((field): field is string => typeof field === 'string')
    : []
}

export async function recordFalResponseSnapshot(
  job: GenerationJob,
  falPayload: unknown,
): Promise<void> {
  if (falPayload === undefined) return
  try {
    await patchGenerationJobResponseSnapshotByRequestId(
      job.request_id,
      buildFalResponseSnapshot(falPayload, job.model, submittedIgnoredFields(job)),
    )
  } catch (e) {
    console.warn('[finalize] response snapshot capture failed:', e instanceof Error ? e.message : e)
  }
}
export type DirectorVideoPersistenceCode =
  | 'provider_fetch_retryable'
  | 'provider_fetch_terminal'
  | 'invalid_provider_result'
  | 'storage_retryable'
  | 'storage_conflict'
  | 'storage_terminal'
  | 'database_retryable'
  | 'database_constraint'
  | 'database_state'
  | 'database_terminal'

type RetryableDirectorVideoPersistenceCode = Extract<
  DirectorVideoPersistenceCode,
  'provider_fetch_retryable' | 'storage_retryable' | 'database_retryable'
>

export class DirectorVideoCompletionPersistenceError extends Error {
  readonly code: RetryableDirectorVideoPersistenceCode
  readonly cause: unknown

  constructor(code: RetryableDirectorVideoPersistenceCode, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    super(`director video persistence failed [${code}]: ${detail}`)
    this.name = 'DirectorVideoCompletionPersistenceError'
    this.code = code
    this.cause = cause
  }
}

export class DirectorVideoTerminalError extends Error {
  constructor(readonly code: Exclude<DirectorVideoPersistenceCode, RetryableDirectorVideoPersistenceCode>, message: string) {
    super(message)
    this.name = 'DirectorVideoTerminalError'
  }
}

/** fal 이미지 내려받기 실패 — 영상(providerVideoFetchFailure)과 같은 규칙(#image-persist-retryable). */
function providerImageFetchFailure(status: number): Error {
  if (status === 408 || status === 425 || status === 429 || status >= 500) {
    return new DirectorVideoCompletionPersistenceError('provider_fetch_retryable', new Error(`fal image fetch failed: ${status}`))
  }
  return new DirectorVideoTerminalError('provider_fetch_terminal', `fal image fetch failed: ${status}`)
}

function providerVideoFetchFailure(status: number): Error {
  if (status === 408 || status === 425 || status === 429 || status >= 500) {
    return new DirectorVideoCompletionPersistenceError('provider_fetch_retryable', new Error(`provider video fetch failed: ${status}`))
  }
  return new DirectorVideoTerminalError('provider_fetch_terminal', `provider video fetch failed: ${status}`)
}

const MAX_VIDEO_BYTES = 128 * 1024 * 1024
const VIDEO_DOWNLOAD_TIMEOUT_MS = 45_000
const MAX_VIDEO_REDIRECTS = 3

function assertValidVideoResponse(response: Response, bytes: Buffer): void {
  const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (contentType !== 'video/mp4' || !hasPlayableMp4Structure(bytes)) {
    throw new DirectorVideoTerminalError('invalid_provider_result', 'provider returned invalid MP4 video bytes')
  }
}

type IsoBox = { type: string; start: number; headerSize: number; end: number }
type IsoParseBudget = {
  boxesRemaining: number
  tableEntriesRemaining: number
  sampleValidationsRemaining: number
}

function readIsoBoxes(
  bytes: Buffer,
  start: number,
  end: number,
  budget: IsoParseBudget,
): IsoBox[] | null {
  const boxes: IsoBox[] = []
  for (let offset = start; offset < end;) {
    if (budget.boxesRemaining-- <= 0 || end - offset < 8) return null
    let size = bytes.readUInt32BE(offset)
    const type = bytes.subarray(offset + 4, offset + 8).toString('ascii')
    let headerSize = 8
    if (size === 1) {
      if (end - offset < 16) return null
      const largeSize = bytes.readBigUInt64BE(offset + 8)
      if (largeSize > BigInt(Number.MAX_SAFE_INTEGER)) return null
      size = Number(largeSize)
      headerSize = 16
    } else if (size === 0) {
      size = end - offset
    }
    if (size < headerSize || size > end - offset) return null
    boxes.push({ type, start: offset, headerSize, end: offset + size })
    offset += size
  }
  return boxes
}

function boxPayload(box: IsoBox): number {
  return box.start + box.headerSize
}

// Bound parser work independently of file size. A 128 MiB video with one-byte samples
// could otherwise force tens of millions of table/sample iterations.
const MAX_MP4_TABLE_ENTRIES = 1_000_000
const MAX_MP4_BOXES = 10_000

type SampleSizes = { count: number; fixedSize?: number; sizes?: number[] }
type MdatRange = { start: number; end: number }

function hasPlayableMp4Structure(bytes: Buffer): boolean {
  const budget: IsoParseBudget = {
    boxesRemaining: MAX_MP4_BOXES,
    tableEntriesRemaining: MAX_MP4_TABLE_ENTRIES,
    sampleValidationsRemaining: MAX_MP4_TABLE_ENTRIES,
  }
  const boxes = readIsoBoxes(bytes, 0, bytes.length, budget)
  if (!boxes || boxes[0]?.type !== 'ftyp' || boxes[0].end - boxes[0].start < 16) return false
  const moov = boxes.find((box) => box.type === 'moov')
  const mdats = mergeMdatRanges(boxes)
  if (!moov || mdats.length === 0) return false

  const moovChildren = readIsoBoxes(bytes, boxPayload(moov), moov.end, budget)
  if (!moovChildren) return false
  return moovChildren.some((trak) => trak.type === 'trak' && hasPlayableTrack(bytes, trak, mdats, budget))
}

function hasPlayableTrack(bytes: Buffer, trak: IsoBox, mdats: MdatRange[], budget: IsoParseBudget): boolean {
  const trakChildren = readIsoBoxes(bytes, boxPayload(trak), trak.end, budget)
  const mdia = trakChildren?.find((box) => box.type === 'mdia')
  const mdiaChildren = mdia && readIsoBoxes(bytes, boxPayload(mdia), mdia.end, budget)
  const hdlr = mdiaChildren?.find((box) => box.type === 'hdlr')
  const minf = mdiaChildren?.find((box) => box.type === 'minf')
  const minfChildren = minf && readIsoBoxes(bytes, boxPayload(minf), minf.end, budget)
  const stbl = minfChildren?.find((box) => box.type === 'stbl')
  const boxes = stbl && readIsoBoxes(bytes, boxPayload(stbl), stbl.end, budget)
  if (!hdlr || !isVideoHandler(bytes, hdlr) || !boxes) return false

  const stsd = boxes.find((box) => box.type === 'stsd')
  const stts = boxes.find((box) => box.type === 'stts')
  const stsc = boxes.find((box) => box.type === 'stsc')
  const stsz = boxes.find((box) => box.type === 'stsz')
  const chunkOffsets = boxes.find((box) => box.type === 'stco' || box.type === 'co64')
  if (!stsd || !stts || !stsc || !stsz || !chunkOffsets) return false

  const sampleSizes = readSampleSizes(bytes, stsz, budget)
  const offsets = readChunkOffsets(bytes, chunkOffsets, budget)
  const stsdCount = readTableCount(bytes, stsd, 8, budget)
  const sttsCount = readTimeToSampleCount(bytes, stts, budget)
  const chunkSamples = readSampleToChunk(bytes, stsc, offsets?.length ?? 0, stsdCount ?? 0, budget)
  if (
    !sampleSizes
    || !offsets
    || !stsdCount
    || sttsCount !== sampleSizes.count
    || !chunkSamples
    || sampleSizes.count > budget.sampleValidationsRemaining
  ) return false
  budget.sampleValidationsRemaining -= sampleSizes.count

  let sampleIndex = 0
  for (let chunkIndex = 0; chunkIndex < offsets.length; chunkIndex += 1) {
    let position = offsets[chunkIndex]
    for (let index = 0; index < chunkSamples[chunkIndex]; index += 1) {
      if (sampleIndex >= sampleSizes.count) return false
      const sampleSize = sampleSizes.fixedSize ?? sampleSizes.sizes?.[sampleIndex]
      if (!sampleSize || !isWithinMdat(position, sampleSize, mdats)) return false
      position += sampleSize
      sampleIndex += 1
    }
  }
  return sampleIndex === sampleSizes.count
}

function isVideoHandler(bytes: Buffer, box: IsoBox): boolean {
  const payload = boxPayload(box)
  return box.end - payload >= 12 && bytes.subarray(payload + 8, payload + 12).toString('ascii') === 'vide'
}

function readTableCount(
  bytes: Buffer,
  box: IsoBox,
  entrySize: number,
  budget: IsoParseBudget,
): number | null {
  const payload = boxPayload(box)
  if (box.end - payload < 8) return null
  const count = bytes.readUInt32BE(payload + 4)
  if (
    count === 0
    || count > MAX_MP4_TABLE_ENTRIES
    || count > budget.tableEntriesRemaining
    || count > Math.floor((box.end - payload - 8) / entrySize)
  ) return null
  budget.tableEntriesRemaining -= count
  return count
}

function readTimeToSampleCount(bytes: Buffer, box: IsoBox, budget: IsoParseBudget): number | null {
  const count = readTableCount(bytes, box, 8, budget)
  if (!count) return null
  const payload = boxPayload(box)
  let samples = 0
  for (let index = 0; index < count; index += 1) {
    const entryCount = bytes.readUInt32BE(payload + 8 + index * 8)
    if (entryCount === 0 || samples > MAX_MP4_TABLE_ENTRIES - entryCount) return null
    samples += entryCount
  }
  return samples
}

function readSampleToChunk(
  bytes: Buffer,
  box: IsoBox,
  chunkCount: number,
  stsdCount: number,
  budget: IsoParseBudget,
): number[] | null {
  const count = readTableCount(bytes, box, 12, budget)
  if (!count || chunkCount === 0) return null
  const payload = boxPayload(box)
  const entries: Array<{ firstChunk: number; samplesPerChunk: number }> = []
  for (let index = 0; index < count; index += 1) {
    const offset = payload + 8 + index * 12
    const firstChunk = bytes.readUInt32BE(offset)
    const samplesPerChunk = bytes.readUInt32BE(offset + 4)
    const descriptionIndex = bytes.readUInt32BE(offset + 8)
    if (
      firstChunk === 0
      || samplesPerChunk === 0
      || descriptionIndex === 0
      || descriptionIndex > stsdCount
      || (index === 0 && firstChunk !== 1)
      || (index > 0 && firstChunk <= entries[index - 1].firstChunk)
      || firstChunk > chunkCount
    ) return null
    entries.push({ firstChunk, samplesPerChunk })
  }

  const chunks: number[] = []
  for (let chunk = 1, entryIndex = 0; chunk <= chunkCount; chunk += 1) {
    while (entryIndex + 1 < entries.length && entries[entryIndex + 1].firstChunk <= chunk) entryIndex += 1
    chunks.push(entries[entryIndex].samplesPerChunk)
  }
  return chunks
}

function readSampleSizes(bytes: Buffer, box: IsoBox, budget: IsoParseBudget): SampleSizes | null {
  const payload = boxPayload(box)
  if (box.end - payload < 12) return null
  const fixedSize = bytes.readUInt32BE(payload + 4)
  const count = bytes.readUInt32BE(payload + 8)
  if (count === 0 || count > MAX_MP4_TABLE_ENTRIES) return null
  if (fixedSize > 0) return { count, fixedSize }
  if (count > budget.tableEntriesRemaining || count > Math.floor((box.end - payload - 12) / 4)) return null
  budget.tableEntriesRemaining -= count
  const sizes: number[] = []
  for (let index = 0; index < count; index += 1) {
    const size = bytes.readUInt32BE(payload + 12 + index * 4)
    if (size === 0) return null
    sizes.push(size)
  }
  return { count, sizes }
}

function readChunkOffsets(bytes: Buffer, box: IsoBox, budget: IsoParseBudget): number[] | null {
  const payload = boxPayload(box)
  if (box.end - payload < 8) return null
  const count = bytes.readUInt32BE(payload + 4)
  const entrySize = box.type === 'co64' ? 8 : 4
  if (
    count === 0
    || count > MAX_MP4_TABLE_ENTRIES
    || count > budget.tableEntriesRemaining
    || count > Math.floor((box.end - payload - 8) / entrySize)
  ) return null
  budget.tableEntriesRemaining -= count
  const offsets: number[] = []
  for (let index = 0; index < count; index += 1) {
    const offset = box.type === 'co64'
      ? Number(bytes.readBigUInt64BE(payload + 8 + index * 8))
      : bytes.readUInt32BE(payload + 8 + index * 4)
    if (!Number.isSafeInteger(offset)) return null
    offsets.push(offset)
  }
  return offsets
}

function mergeMdatRanges(boxes: IsoBox[]): MdatRange[] {
  const ranges: MdatRange[] = []
  for (const box of boxes) {
    if (box.type !== 'mdat' || boxPayload(box) >= box.end) continue
    const range = { start: boxPayload(box), end: box.end }
    const previous = ranges[ranges.length - 1]
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end)
    else ranges.push(range)
  }
  return ranges
}

function isWithinMdat(start: number, size: number, ranges: MdatRange[]): boolean {
  const end = start + size
  if (!Number.isSafeInteger(end)) return false
  let low = 0
  let high = ranges.length - 1
  while (low <= high) {
    const middle = low + Math.floor((high - low) / 2)
    const range = ranges[middle]
    if (start < range.start) high = middle - 1
    else if (start >= range.end) low = middle + 1
    else return end <= range.end
  }
  return false
}

function errorCode(error: unknown): string | undefined {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? (error as { code?: unknown }).code
    : undefined
  return typeof code === 'string' ? code : undefined
}

const TERMINAL_DATABASE_CODES = new Set(['23502', '23503', '23505', '23514', '3D000', '42P01', '42703', 'P0001', '28P01', '42501'])

function databaseTerminalPersistenceError(error: unknown): DirectorVideoTerminalError | null {
  const code = errorCode(error)
  if (code === '23502' || code === '23503' || code === '23505' || code === '23514') {
    return new DirectorVideoTerminalError('database_constraint', `director video persistence violated database constraint ${code}`)
  }
  if (code === 'P0001') return new DirectorVideoTerminalError('database_state', 'director video attempt is not eligible for completion')
  if (code && TERMINAL_DATABASE_CODES.has(code)) {
    return new DirectorVideoTerminalError('database_terminal', `director video persistence failed permanently [${code}]`)
  }
  return null
}
/**
 * 저장 실패를 "다시 하면 되는 것" 과 "다시 해도 안 되는 것" 으로 가른다(#image-persist-retryable 2026-09-08).
 *
 * 영상은 이 구분을 이미 하고 있었다(storage_retryable / database_retryable). 이미지는 맨몸 Error 라
 *   즉시 failed 로 굳었고, 이후 구제 경로가 전부 status==='queued' 조건이라 회수가 닿지 않았다 —
 *   fal 큐에 결과가 멀쩡히 있는데도 재생성(재과금) 외 방법이 없었다.
 *
 * 모르는 오류는 재시도 쪽으로 둔다. 재시도는 공짜이고(fal 은 이미 끝났다, 우리 스토리지에 넣는 것만
 *   다시 한다) 영구로 굳히면 되살릴 방법이 없기 때문이다 — 실패할 거면 값싼 쪽으로 실패한다.
 */
export function classifyMediaPersistenceFailure(
  error: unknown,
  layer: 'storage' | 'database',
): DirectorVideoCompletionPersistenceError | DirectorVideoTerminalError {
  const terminal = layer === 'storage'
    ? storageTerminalPersistenceError(error)
    : databaseTerminalPersistenceError(error)
  if (terminal) return terminal
  return new DirectorVideoCompletionPersistenceError(
    layer === 'storage' ? 'storage_retryable' : 'database_retryable',
    error,
  )
}

function storageTerminalPersistenceError(error: unknown): DirectorVideoTerminalError | null {
  const code = errorCode(error)?.toLowerCase()
  const statusValue = typeof error === 'object' && error !== null
    ? (error as { status?: unknown; statusCode?: unknown }).status
      ?? (error as { statusCode?: unknown }).statusCode
    : undefined
  const status = typeof statusValue === 'number'
    ? statusValue
    : typeof statusValue === 'string' ? Number(statusValue) : undefined
  if (
    (typeof status === 'number' && status >= 400 && status < 500 && ![408, 425, 429].includes(status))
    || ['400', '401', '403', '404', '422', 'accessdenied', 'unauthorized', 'forbidden', 'invalidrequest', 'invalidkey', 'nosuchbucket'].includes(code ?? '')
  ) {
    return new DirectorVideoTerminalError('storage_terminal', 'director video storage request failed permanently')
  }
  const message = error instanceof Error ? error.message.toLowerCase() : ''
  if (/(row-level security|storage policy|permission denied|authorization|malformed|invalid (?:key|request)|bucket .*not found)/.test(message)) {
    return new DirectorVideoTerminalError('storage_terminal', 'director video storage request failed permanently')
  }
  return null
}

function invalidProviderVideoUrl(): never {
  throw new DirectorVideoTerminalError('invalid_provider_result', 'invalid video url in provider result')
}

/** 도메인 판정(#fal-cdn-host) 밖의 추가 허용 호스트 — 셀프호스트/프록시용 escape hatch. */
function extraAllowedFalHosts(): Set<string> {
  const configured = process.env.FAL_MEDIA_ALLOWED_HOSTS?.split(',').map((host) => host.trim().toLowerCase()).filter(Boolean) ?? []
  return new Set(configured)
}

function assertValidProviderVideoUrl(videoUrl: string, provider: GenerationJob['provider'], fromBytePlus = false): URL {
  let parsed: URL
  try {
    parsed = new URL(videoUrl)
  } catch {
    return invalidProviderVideoUrl()
  }
  if (parsed.username || parsed.password) return invalidProviderVideoUrl()

  // fal 밖 제공자는 없다(2026-10-11 자체 호스팅 경로 제거) — 그 전에 저장된 예전 작업 행이
  //   뒤늦게 들어오면 기존 '잘못된 결과' 처리로 끝낸다.
  if (provider !== 'fal') return invalidProviderVideoUrl()

  // 호스트는 개별 이름이 아니라 fal.media 도메인 소속으로 판정한다(#fal-cdn-host 2026-08-01) —
  //   fal 이 v3b.fal.media 같은 새 CDN 호스트를 추가할 때마다 정상 영상이 죽던 문제.
  const host = parsed.hostname.toLowerCase()
  if (
    parsed.protocol !== 'https:'
    || parsed.port
    // BytePlus 직접 계약으로 만든 영상(2026-12-19)은 BytePlus 저장소 도메인만 더 받는다 — fal 작업에는 열지 않는다.
    || !(isFalMediaHost(host) || extraAllowedFalHosts().has(host) || (fromBytePlus && isBytePlusMediaHost(host)))
  ) {
    return invalidProviderVideoUrl()
  }
  return parsed
}

export async function readProviderVideoBytes(
  response: Response,
  maxBytes = MAX_VIDEO_BYTES,
  abort?: () => void,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (!response.ok) throw providerVideoFetchFailure(response.status)

  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    abort?.()
    throw new DirectorVideoTerminalError('invalid_provider_result', 'provider video exceeds maximum size')
  }
  if (!response.body) {
    throw new DirectorVideoCompletionPersistenceError(
      'provider_fetch_retryable',
      new Error('provider video response has no body'),
    )
  }

  const reader = response.body.getReader()
  const cancelBody = () => {
    void reader.cancel().catch(() => {
      // The timeout error remains authoritative after cancellation failure.
    })
  }
  signal?.addEventListener('abort', cancelBody, { once: true })
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        abort?.()
        cancelBody()
        throw new DirectorVideoTerminalError(
          'invalid_provider_result',
          'provider video exceeds maximum size',
        )
      }
      chunks.push(value)
    }
  } catch (error) {
    if (error instanceof DirectorVideoTerminalError) throw error
    throw new DirectorVideoCompletionPersistenceError('provider_fetch_retryable', error)
  } finally {
    signal?.removeEventListener('abort', cancelBody)
    reader.releaseLock()
  }
  if (signal?.aborted) {
    throw new DirectorVideoCompletionPersistenceError(
      'provider_fetch_retryable',
      new Error('provider video download timed out'),
    )
  }
  return Buffer.concat(chunks, total)
}

async function downloadProviderVideo(videoUrl: string, provider: GenerationJob['provider'], fromBytePlus = false): Promise<{ response: Response; bytes: Buffer }> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), VIDEO_DOWNLOAD_TIMEOUT_MS)
  let currentUrl = assertValidProviderVideoUrl(videoUrl, provider, fromBytePlus)
  try {
    for (let redirects = 0; redirects <= MAX_VIDEO_REDIRECTS; redirects += 1) {
      let response: Response
      try {
        response = await fetch(currentUrl, { redirect: 'manual', signal: controller.signal })
      } catch (error) {
        throw new DirectorVideoCompletionPersistenceError('provider_fetch_retryable', error)
      }
      if (response.status < 300 || response.status >= 400) {
        try {
          return {
            response,
            bytes: await readProviderVideoBytes(
              response,
              MAX_VIDEO_BYTES,
              () => controller.abort(),
              controller.signal,
            ),
          }
        } finally {
          if (!response.ok) await response.body?.cancel().catch(() => {})
        }
      }
      const location = response.headers.get('location')
      if (!location || redirects === MAX_VIDEO_REDIRECTS) {
        await response.body?.cancel().catch(() => {})
        throw new DirectorVideoTerminalError('invalid_provider_result', 'provider video redirect is invalid')
      }
      await response.body?.cancel().catch(() => {})
      currentUrl = assertValidProviderVideoUrl(new URL(location, currentUrl).toString(), provider, fromBytePlus)
    }
    throw new DirectorVideoTerminalError('invalid_provider_result', 'provider video redirect is invalid')
  } finally {
    clearTimeout(timeout)
  }
}


/** 캐릭터 뷰 이미지 영속화 → 저장된 publicUrl 반환. */
export async function finalizeCharacterViewJob(
  job: GenerationJob,
  falImageUrl: string,
  falPayload?: unknown,
): Promise<string> {
  const { workspaceId, characterId, appearanceKey, view } = job.target
  if (!workspaceId || !characterId || !appearanceKey || !view) {
    throw new Error('character_view job target missing workspaceId/characterId/appearanceKey/view')
  }
  await recordFalResponseSnapshot(job, falPayload)

  const imgRes = await fetch(falImageUrl)
  // 내려받기 실패도 일시·영구를 가른다 — 5xx·429 는 다시 하면 되고, 404 는 결과가 사라진 것이다.
  if (!imgRes.ok) throw providerImageFetchFailure(imgRes.status)
  const buf = Buffer.from(await imgRes.arrayBuffer())

  // 그릴 때마다 새 파일(작업 번호가 이름, 2026-10-28) — 한 칸에 파일이 하나뿐이면 카드 기록의 예전 그림이 모두 최신 그림을 가리켰다.
  //   같은 작업이 다시 마무리돼도 같은 파일이다(upsert). 카드 기록에서 빠지면 그 파일을 지운다(image-file-cleanup).
  const path = generationFilePath(`${workspaceId}/${job.project_id}/characters/${storageKeySegment(characterId)}/${storageKeySegment(appearanceKey)}_${view}`, job.id)
  const { error: upErr } = await mediaUpload(path, buf, { contentType: 'image/png', upsert: true })
  if (upErr) throw classifyMediaPersistenceFailure(upErr, 'storage')
  await uploadThumbnail(path, buf)
  const publicUrl = versionedUrl(
    mediaPublicUrl(path),
  )

  // 시트와 포트레이트는 character_appearances만 소유한다. 방향 뷰는 후보 이력만 갱신한다.
  if (view === 'main') {
    const { data: updatedAppearance, error: updErr } = await supabaseAdmin
      .from('character_appearances')
      .update({ sheet_url: publicUrl })
      .eq('project_id', job.project_id)
      .eq('character_id', characterId)
      .eq('appearance_key', appearanceKey)
      .select('appearance_key')
      .maybeSingle()
    if (updErr) throw updErr
    if (!updatedAppearance) throw new Error('character appearance sheet update matched no row')
  }

  // provenance(#57): 그 위에 character_image_candidates 행을 얹는다 — best-effort.
  //   지문이 어긋나 착지해도(생성 중 외모 변경) 폐기하지 않고 그대로 선택본으로 기록 →
  //   stale 판정(순수 함수)이 알아서 낡음으로 표시한다(architecture §5 — 착지 + 배지).
  await recordCharacterImageCandidate(job, characterId, appearanceKey, view, publicUrl).catch((e) => {
    console.warn('[finalize] candidate record failed (image landed):', e instanceof Error ? e.message : e)
  })

  // 대표 포트레이트(New UI 에셋 칩) — 사람 main 은 시트 좌상단 CHARACTER CONCEPT 크롭,
  //   사물/비-시트는 main 그대로. best-effort(실패해도 시트 착지는 유지).
  if (view === 'main') {
    await savePortraitFromMain(job, characterId, appearanceKey, buf, publicUrl, path).catch((e) => {
      console.warn('[finalize] portrait crop failed (sheet landed):', e instanceof Error ? e.message : e)
    })
  }

  await completeGenerationJob(job.id, publicUrl)
  return publicUrl
}

/**
 * main 착지분에서 대표 포트레이트를 파생해 characters.portrait 에 저장(028).
 *   사람(entity_type≠object) + 시트(landscape)면 좌상단 컨셉 박스 크롭 업로드, 아니면 main URL 그대로.
 */
async function savePortraitFromMain(
  job: GenerationJob,
  characterId: string,
  appearanceKey: string,
  sheetBuf: Buffer,
  mainUrl: string,
  sheetPath: string,
): Promise<void> {
  const [{ data: ch }, { data: sourceRow }] = await Promise.all([
    supabaseAdmin
      .from('characters')
      .select('entity_type')
      .eq('project_id', job.project_id)
      .eq('character_id', characterId)
      .maybeSingle(),
    supabaseAdmin
      .from('character_appearances')
      .select('derived_from_url')
      .eq('project_id', job.project_id)
      .eq('character_id', characterId)
      .eq('appearance_key', appearanceKey)
      .maybeSingle(),
  ])

  // #image-to-artist(2026-09-17): 사용자가 올린 원본이 있는 모습은 그 원본이 대표 사진이다 — 시트 크롭으로 덮지 않는다.
  if (keepsSourcePortrait(sourceRow as { derived_from_url?: string | null } | null)) return

  // 사물 or 비-시트 폴백은 main 자체가 대표 그림이다. 사람 시트는 시트 파일 옆(같은 이름 + _portrait)에 잘라 둔다 —
  //   카드 기록에서 이 시트를 다시 골라도 같은 대표 얼굴 파일을 쓴다(select-candidate, 2026-10-28).
  const portraitUrl = await portraitUrlForSheet({ sheetPath, sheetBuf, sheetUrl: mainUrl, entityType: ch?.entity_type ?? null })

  const { data: updatedAppearance, error } = await supabaseAdmin
    .from('character_appearances')
    .update({ portrait_url: portraitUrl })
    .eq('project_id', job.project_id)
    .eq('character_id', characterId)
    .eq('appearance_key', appearanceKey)
    .select('appearance_key')
    .maybeSingle()
  if (error) throw error
  if (!updatedAppearance) throw new Error('character appearance portrait update matched no row')
}

/**
 * 착지한 이미지를 character_image_candidates 의 새 "선택본"으로 기록한다(#57).
 *   1) 슬롯의 기존 선택본 해제(partial-unique: 슬롯당 is_selected 1개) → 2) 새 후보 insert(is_selected=true)
 *   → 3) 보관 정리(미선택 최근 N장만, 선택본 보존). source_hash 는 submit 시점 input_snapshot 에서.
 *   view 가 없는(레거시) job 은 skip — 기존 view_* 미러만으로 동작.
 */
async function recordCharacterImageCandidate(
  job: GenerationJob,
  characterId: string,
  appearanceKey: string,
  viewKey: string | undefined,
  url: string,
): Promise<void> {
  // job.target.view = CharacterViewKey('main'|'back'|'sideLeft'|'sideRight'). object 단일 이미지는 'main'.
  const map: Record<string, CandidateView> = {
    main: 'main',
    back: 'back',
    sideLeft: 'side_left',
    sideRight: 'side_right',
  }
  const view = viewKey ? map[viewKey] : undefined
  if (!view) return

  const snapshot = job.input_snapshot as
    | { source_hash?: string; appearance_hash?: string }
    | null
    | undefined
  const sourceHash = snapshot?.source_hash ?? null
  const appearanceHash = snapshot?.appearance_hash ?? null

  // 1) 기존 선택본 해제.
  await supabaseAdmin
    .from('character_image_candidates')
    .update({ is_selected: false })
    .eq('project_id', job.project_id)
    .eq('character_id', characterId)
    .eq('appearance_key', appearanceKey)
    .eq('view', view)
    .eq('is_selected', true)

  // 2) 새 후보 = 선택본.
  const { error: insErr } = await supabaseAdmin.from('character_image_candidates').insert({
    project_id: job.project_id,
    character_id: characterId,
    appearance_key: appearanceKey,
    view,
    url,
    source_hash: sourceHash,
    appearance_hash: appearanceHash,
    job_id: job.id,
    is_selected: true,
  })
  if (insErr) throw insErr

  // 3) 보관 정리(#owner-keep-prev, 2026-08-31 오너 요청): 재생성해도 직전 이미지를 되돌릴 수 있어야 한다 —
  //    #5(2026-07-11)의 "비선택 전량 삭제" 정책을 되돌리고, 슬롯당 최근 CANDIDATE_RETENTION(5)장만
  //    남기는 예전 evict 정책(#57 원안)으로 복귀한다. 선택본은 항상 보존(evict 대상 아님).
  const { data: unselected } = await supabaseAdmin
    .from('character_image_candidates')
    .select('id, generated_at, url')
    .eq('project_id', job.project_id)
    .eq('character_id', characterId)
    .eq('appearance_key', appearanceKey)
    .eq('view', view)
    .eq('is_selected', false)
  const staleIds = selectCandidatesToEvict(
    (unselected ?? []).map((r) => ({
      id: r.id as string,
      isSelected: false,
      pinned: false,
      generatedAt: r.generated_at as string,
    })),
  )
  if (staleIds.length) {
    await supabaseAdmin.from('character_image_candidates').delete().in('id', staleIds)
    // 기록에서 빠진 그림의 파일도 지운다(그림마다 새 파일, 2026-10-28) — 버전 기록 · 지금 그림이 가리키는 파일은 남긴다.
    await removeEvictedImageFiles(job.project_id, job.target.workspaceId, (unselected ?? []).filter((r) => staleIds.includes(r.id as string)).map((r) => r.url as string))
  }
}

/** 공통: 원격 이미지 바이트 회수 → media 스토리지 업로드 → publicUrl. */
export async function uploadImageFromUrl(
  remoteUrl: string,
  path: string,
  opts?: { minBytes?: number },
): Promise<string> {
  const imgRes = await fetch(remoteUrl)
  // 내려받기 실패도 일시·영구를 가른다 — 5xx·429 는 다시 하면 되고, 404 는 결과가 사라진 것이다.
  if (!imgRes.ok) throw providerImageFetchFailure(imgRes.status)
  const buf = Buffer.from(await imgRes.arrayBuffer())
  // 검은/빈 이미지 방어 — klein 등은 입력 모더레이션에 걸리면 에러가 아니라 검은 이미지(수 KB)를 반환한다.
  //   completed 로 저장하면 재생성해도 같은 검정(seed 무관) → throw 로 failed 처리해, 호출부(webhook)가
  //   job 을 실패로 기록하고 다음 재생성의 safeMode(서사·동사 제거) 재시도를 깨우게 한다. (2026-06-25)
  if (opts?.minBytes && buf.length < opts.minBytes) {
    throw new Error(
      `image too small (${buf.length}b < ${opts.minBytes}) — likely blank/moderated output`,
    )
  }
  const { error: upErr } = await mediaUpload(path, buf, { contentType: 'image/png', upsert: true })
  if (upErr) throw classifyMediaPersistenceFailure(upErr, 'storage')
  await uploadThumbnail(path, buf)
  return versionedUrl(mediaPublicUrl(path))
}

/** 수동·단일 편집 이미지 영속화 — 외부 결과 URL만 잡에 기록한다.
 *   저장소/shot 갱신은 실제 결과를 소비하는 기존 호출부가 맡는다. */
export async function finalizeImageGenerationJob(
  job: GenerationJob,
  falImageUrl: string,
  falPayload?: unknown,
): Promise<string> {
  await recordFalResponseSnapshot(job, falPayload)
  // D10 ②(2026-11-22): 러프 끝 장 작업이면 끝 장을 바꿔 끼운다 — 작업 번호를 기다리던 화면이 그 뒤 샷 목록을 다시 읽는다.
  if (job.target.roughEnd) return finalizeRoughEndFrameJob(job, falImageUrl)
  await completeGenerationJob(job.id, falImageUrl)
  return falImageUrl
}

/**
 * 착지한 월드 이미지를 location_image_candidates 의 새 선택본으로 기록(#57, AC18 — 캐릭터 대칭).
 *   024 미적용 환경에선 update/insert 에러를 흡수(locations 컬럼 미러만으로 동작). best-effort.
 */
async function recordLocationImageCandidate(
  job: GenerationJob,
  locationId: string,
  view: string,
  url: string,
  /** 약속 C10: 배경 모습(변형) 키 — 후보 슬롯은 (location, view, variant_key). null = 기본 모습. */
  variantKey: string | null = null,
): Promise<void> {
  const snapshot = job.input_snapshot as
    | { source_hash?: string; appearance_hash?: string }
    | null
    | undefined
  const sourceHash = snapshot?.source_hash ?? null
  const appearanceHash = snapshot?.appearance_hash ?? null
  const slot = { project_id: job.project_id, location_id: locationId, view }
  const clearQ = supabaseAdmin
    .from('location_image_candidates')
    .update({ is_selected: false })
    .match(slot)
    .eq('is_selected', true)
  const clear = await (variantKey ? clearQ.eq('variant_key', variantKey) : clearQ.is('variant_key', null))
  if (clear.error) return // 024 미적용 → best-effort skip(locations 미러만 동작)
  const ins = await supabaseAdmin.from('location_image_candidates').insert({
    project_id: job.project_id,
    location_id: locationId,
    view,
    url,
    source_hash: sourceHash,
    appearance_hash: appearanceHash,
    job_id: job.id,
    is_selected: true,
    variant_key: variantKey,
  })
  if (ins.error) return
  // 보관 정리(약속 B4, 2026-09-04): #6 의 "비선택 전량 삭제"를 되돌려 캐릭터(#owner-keep-prev)와 같이
  //   슬롯당 최근 CANDIDATE_RETENTION(5)장을 남긴다 — 재생성해도 직전 이미지로 되돌릴 수 있다. 선택본은 보존.
  const unselectedQ = supabaseAdmin
    .from('location_image_candidates')
    .select('id, generated_at, url')
    .match(slot)
    .eq('is_selected', false)
  const { data: unselected } = await (variantKey ? unselectedQ.eq('variant_key', variantKey) : unselectedQ.is('variant_key', null))
  const staleIds = selectCandidatesToEvict(
    (unselected ?? []).map((r) => ({
      id: r.id as string,
      isSelected: false,
      pinned: false,
      generatedAt: r.generated_at as string,
    })),
  )
  if (staleIds.length) {
    await supabaseAdmin.from('location_image_candidates').delete().in('id', staleIds)
    await removeEvictedImageFiles(job.project_id, job.target.workspaceId, (unselected ?? []).filter((r) => staleIds.includes(r.id as string)).map((r) => r.url as string))
  }
}

/** 월드 샷(wide/establishing) 이미지 영속화 → locations[column] 갱신. */
export async function finalizeWorldShotJob(
  job: GenerationJob,
  falImageUrl: string,
  falPayload?: unknown,
): Promise<string> {
  const { workspaceId, locationId, column } = job.target
  if (!workspaceId || !locationId || !column) {
    throw new Error('world_shot job target missing workspaceId/locationId/column')
  }
  await recordFalResponseSnapshot(job, falPayload)
  // 약속 C10: 변형(모습)은 location_appearances 행의 wide_shot 을, 기본 모습은 locations[column] 을 갱신한다.
  const appearanceKey = job.target.appearanceKey && job.target.appearanceKey !== 'default' ? job.target.appearanceKey : null
  // 그릴 때마다 새 파일(작업 번호가 이름, 2026-10-28) — 캐릭터 시트와 같은 까닭.
  const path = generationFilePath(appearanceKey
    ? `${workspaceId}/${job.project_id}/locations/${storageKeySegment(locationId)}_${storageKeySegment(appearanceKey)}_${column}`
    : `${workspaceId}/${job.project_id}/locations/${storageKeySegment(locationId)}_${column}`, job.id)
  const publicUrl = await uploadImageFromUrl(falImageUrl, path)

  if (appearanceKey) {
    const { error } = await supabaseAdmin
      .from('location_appearances')
      .update({ [column]: publicUrl, updated_at: new Date().toISOString() })
      .eq('project_id', job.project_id)
      .eq('location_id', locationId)
      .eq('appearance_key', appearanceKey)
    if (error) throw error
  } else {
    const { error } = await supabaseAdmin
      .from('locations')
      .update({ [column]: publicUrl })
      .eq('project_id', job.project_id)
      .eq('location_id', locationId)
    if (error) throw error
  }
  // world 후보 히스토리 기록(AC18, 캐릭터 019/023과 대칭). 024 미적용이면 best-effort skip.
  await recordLocationImageCandidate(job, locationId, column, publicUrl, appearanceKey)

  await completeGenerationJob(job.id, publicUrl)
  return publicUrl
}

/**
 * 착지한 소품 그림을 prop_image_candidates 의 그 칸(소품 × 모습) 새 선택본으로 기록(m1126 A4 기록, 리드 R3 — 배경 recordLocationImageCandidate 와 같은 규칙).
 *   칸마다 선택본 하나 + 안 고른 것 최근 CANDIDATE_RETENTION(5)장. 표가 없는 환경(마이그레이션 전)에선 오류를 흡수한다 — 소품 행 그림만으로 돈다. best-effort.
 */
async function recordPropImageCandidate(job: GenerationJob, propId: string, appearanceKey: string, url: string): Promise<void> {
  const snapshot = job.input_snapshot as { source_hash?: string | null } | null | undefined
  const slot = { project_id: job.project_id, prop_id: propId, appearance_key: appearanceKey }
  const clear = await supabaseAdmin.from('prop_image_candidates').update({ is_selected: false }).match(slot).eq('is_selected', true)
  if (clear.error) return // 표가 없다(마이그레이션 전) → 기록 없이 진행
  const ins = await supabaseAdmin.from('prop_image_candidates').insert({
    ...slot,
    url,
    source_hash: snapshot?.source_hash ?? null,
    job_id: job.id,
    is_selected: true,
  })
  if (ins.error) return
  const { data: unselected } = await supabaseAdmin
    .from('prop_image_candidates')
    .select('id, generated_at, url')
    .match(slot)
    .eq('is_selected', false)
  const staleIds = selectCandidatesToEvict(
    (unselected ?? []).map((r) => ({ id: r.id as string, isSelected: false, pinned: false, generatedAt: r.generated_at as string })),
  )
  if (staleIds.length) {
    await supabaseAdmin.from('prop_image_candidates').delete().in('id', staleIds)
    await removeEvictedImageFiles(job.project_id, job.target.workspaceId, (unselected ?? []).filter((r) => staleIds.includes(r.id as string)).map((r) => r.url as string))
  }
}

/**
 * 소품 그림 영속화(D7 2026-11-22) → props.image_url · source_hash 갱신. 그릴 때마다 새 파일(작업 번호가 이름) — 인물 · 배경과 같다.
 *   지문(source_hash)은 제출 때 스냅샷에 남긴 "생김새 + 그림체" — 카드가 "설명 바뀜" · "그림체 바뀜"을 가린다(lib/artist/prop-image).
 *   소품 모습(m1126 A3): target.appearanceKey 가 있으면 그 모습 행(prop_appearances)의 그림만 바꾸고 기본 그림은 그대로 둔다.
 *   지난 그림 기록(m1126 A4): 그 칸(소품 × 모습)의 새 선택본으로 prop_image_candidates 에 남긴다(best-effort).
 */
export async function finalizePropImageJob(
  job: GenerationJob,
  falImageUrl: string,
  falPayload?: unknown,
): Promise<string> {
  const { workspaceId, propId } = job.target
  if (!workspaceId || !propId) {
    throw new Error('prop_image job target missing workspaceId/propId')
  }
  await recordFalResponseSnapshot(job, falPayload)
  const appearanceKey = job.target.appearanceKey && job.target.appearanceKey !== 'default' ? job.target.appearanceKey : null
  const path = generationFilePath(
    appearanceKey
      ? `${workspaceId}/${job.project_id}/props/${storageKeySegment(propId)}_${storageKeySegment(appearanceKey)}_image`
      : `${workspaceId}/${job.project_id}/props/${storageKeySegment(propId)}_image`,
    job.id,
  )
  const publicUrl = await uploadImageFromUrl(falImageUrl, path)
  const snapshot = job.input_snapshot as { source_hash?: string | null } | null | undefined
  const { error } = appearanceKey
    ? await supabaseAdmin
        .from('prop_appearances')
        .update({ image_url: publicUrl, source_hash: snapshot?.source_hash ?? null })
        .eq('project_id', job.project_id)
        .eq('prop_id', propId)
        .eq('appearance_key', appearanceKey)
    : await supabaseAdmin
        .from('props')
        .update({ image_url: publicUrl, source_hash: snapshot?.source_hash ?? null })
        .eq('project_id', job.project_id)
        .eq('prop_id', propId)
  if (error) throw error
  await recordPropImageCandidate(job, propId, appearanceKey ?? 'default', publicUrl).catch((e) => {
    console.warn('[finalize] prop candidate record skipped:', job.id, e instanceof Error ? e.message : e)
  })
  await completeGenerationJob(job.id, publicUrl)
  return publicUrl
}

// ── 리페인트 레퍼런스 시트 정리 (#ref-sheet-ttl, 2026-08-19 오너 결정 B안) ──
//   합성 레퍼런스 시트(real_grid_ref_*/_storyboard_ref_strip)는 fal 이 가져간 뒤 역할이 끝나는
//   일회용인데 삭제 로직이 없어 무한 누적됐다(실측 267장 — storage 쿼터 초과 기여).
//   finalize 성공 시 지운다. 실패는 무해(로그만) — 일괄 청소가 잇는다. 이름 패턴 가드로만
//   지워 다른 자산 오삭제를 방어한다(templates 청소와 같은 원칙). 실패 잡의 ref 는 남지만
//   드물고, 주기 청소 스크립트가 커버한다.

const REF_SHEET_PATTERN = /\/shots\/(real_grid_ref_\d+_|[^/]*_storyboard_ref_strip\.png$)/

/** ref 시트 public URL → storage 경로. ref 시트 패턴이 아니면 null (테스트 전용 export). */
export function _refSheetStoragePath(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const clean = url.split('?')[0]
  const marker = '/storage/v1/object/public/media/'
  const i = clean.indexOf(marker)
  if (i === -1) return null
  const path = clean.slice(i + marker.length)
  return REF_SHEET_PATTERN.test(`/${path}`) ? path : null
}

async function cleanupRefSheet(job: GenerationJob): Promise<void> {
  try {
    const snap = job.input_snapshot as { ref_grid_url?: unknown; strip_ref_url?: unknown } | null
    const path = _refSheetStoragePath(snap?.ref_grid_url) ?? _refSheetStoragePath(snap?.strip_ref_url)
    if (!path) return
    const { error } = await supabaseAdmin.storage.from('media').remove([path])
    if (error) throw error
  } catch (e) {
    console.error('[finalize] ref sheet cleanup skipped:', job.id, e instanceof Error ? e.message : e)
  }
}

/** 실사 프레임 파일 자리 — 작업마다 새 이름(_g{작업 id})이라 다시 만들어도 옛 버전 그림이 남는다. 끝말(_storyboard_{프레임}.png)은 그대로. */
function storyboardFramePath(base: string, seg: string, jobId: string, frame: 'start' | 'direction' | 'end'): string {
  return `${base}/${seg}_g${jobId}_storyboard_${frame}.png`
}

/**
 * 실사 3프레임 스트립(#real-strip 2026-07-22) 영속화 — 스트립 원본 업로드 → strip1 크롭 →
 *   샷별 3프레임 업로드 → shots.storyboard_image 를 frames shape(url=start 하위호환)로 갱신.
 *   잡 result_url 은 start 프레임 — 레거시 클라 폴링(url 만 소비)이 대표 프레임을 받는다.
 */
async function finalizeStoryboardStripJob(
  job: GenerationJob,
  falImageUrl: string,
  falPayload?: unknown,
): Promise<string> {
  const { workspaceId, writerShotId } = job.target
  if (!workspaceId || !writerShotId) {
    throw new Error('shot_storyboard strip job target missing workspaceId/writerShotId')
  }
  await recordFalResponseSnapshot(job, falPayload)

  const res = await fetch(falImageUrl)
  if (!res.ok) throw new Error(`fal strip image fetch failed: ${res.status}`)
  const stripBuf = Buffer.from(await res.arrayBuffer())
  // 빈/모더레이션 출력 방어 — 정상 스트립은 수백 KB.
  if (stripBuf.length < 50_000) {
    throw new Error(`strip image too small (${stripBuf.length}b) — likely blank/moderated output`)
  }

  const upload = async (path: string, buf: Buffer): Promise<string> => {
    const { error } = await mediaUpload(path, buf, { contentType: 'image/png', upsert: true })
    if (error) throw error
    return versionedUrl(mediaPublicUrl(path))
  }

  const seg = storageKeySegment(writerShotId)
  const base = `${workspaceId}/${job.project_id}/shots`
  // #no-originals(2026-08-24 오너): 시트/스트립 원본은 저장하지 않는다 — 파싱(하이브리드 크롭)은
  //   이 버퍼에서 1회 실행되고 저장본을 다시 읽는 경로가 없으며, 소비처(표시·영상 ref·재생성
  //   ref 합성) 전부 크롭 프레임만 쓴다(DB 실측: url/frames 가 원본을 가리키는 행 0). 원본이
  //   버킷의 ~42%(1.2GB) 를 차지했다. 디버그용 원본은 response_snapshot 의 fal CDN URL 로
  //   ~60일간 조회 가능.

  // #real-strip-guard: 모델이 시트 계약을 어기고 단일컷을 반환하면(실측: 액자 테두리 단일컷)
  //   고정 크롭이 액자째 3분할하던 침묵 실패 대신 — 테두리 인셋 크롭한 단일컷을 3프레임에 복제.
  //   #sheet-formats: 계약 방향은 시트 지오메트리를 따른다 — 레거시 적층은 세로가 정상(가로=위반),
  //   세로 포맷 가로 3열(1536×1024)은 가로가 정상(세로=위반). 구 잡(sheet_format 없음)은 종전 그대로.
  const sheetFmt = sheetFormatOfJob(job)
  const [expW, expH] = sheetGeometry('strip1', sheetFmt).repaintCanvas.split('x').map(Number)
  const wantLandscape = expW > expH
  const stripMeta = await sharp(stripBuf).metadata()
  const sw = stripMeta.width ?? 0
  const sh = stripMeta.height ?? 0
  let frames: { start: Buffer; direction: Buffer; end: Buffer }
  if (sw > 0 && sh > 0 && (wantLandscape ? sw <= sh : sw >= sh)) {
    console.warn(`[finalize] real strip 계약 위반(요청 ${expW}x${expH}, 반환 ${sw}x${sh}) — 단일컷 인셋 폴백`)
    const ix = Math.round(sw * 0.04)
    const iy = Math.round(sh * 0.06)
    const inset = await sharp(stripBuf)
      .extract({ left: ix, top: iy, width: sw - ix * 2, height: sh - iy * 2 })
      .png()
      .toBuffer()
    frames = { start: inset, direction: inset, end: inset }
  } else {
    // #repaint-crop: 실사 표면 — 연필 휴리스틱 대신 스펙 셀 고정+인셋 (rough-grid-crop 주석 참조)
    ;[frames] = await cropRoughGridFrames(stripBuf, 'strip1', 1, sheetFmt, 'repaint')
    // 비율로만 그리는 모델(Nano Banana 2, 리드 Q2 길 a)이 시트를 가장 가까운 비율로 그려 왔으면 세 칸을 칸 모양으로 가운데를 남겨 맞춘다.
    //   정한 크기 그대로 온 시트(2% 안)는 그대로다(sheet-fit.ts).
    const geometry = sheetGeometry('strip1', sheetFmt)
    const cellAspect = ((geometry.cols[0][1] - geometry.cols[0][0]) * expW) / ((geometry.rows[0][1] - geometry.rows[0][0]) * expH)
    frames = await fitStripFramesToCells(frames, { width: sw, height: sh }, { width: expW, height: expH }, cellAspect)
  }
  // 경로를 변수로 뽑아 원본 업로드와 썸네일 생성이 **같은 문자열**을 쓴다 — 문자열을 두 번
  //   쓰면 오타 하나로 짝이 어긋나고, 404 폴백 때문에 조용히 원본이 나간다(#thumb-pipeline).
  //   작업마다 새 이름(_g{작업 id}) — 옛 버전의 그림을 덮지 않는다(디자이너 11/13 D6 · 오너 2026-11-14 답 5번).
  const startPath = storyboardFramePath(base, seg, job.id, 'start')
  const directionPath = storyboardFramePath(base, seg, job.id, 'direction')
  const endPath = storyboardFramePath(base, seg, job.id, 'end')
  const [startUrl, directionUrl, endUrl] = await Promise.all([
    upload(startPath, frames.start),
    upload(directionPath, frames.direction),
    upload(endPath, frames.end),
  ])
  // 3프레임 모두 썸네일 — 화면(RoughFrameCycle)이 3장을 동시에 마운트한다. start 만 만들면
  //   나머지 2장은 영원히 원본 폴백(2026-07-17~08-12 의 30% 생성률이 정확히 이 모양이었다).
  await Promise.all([
    uploadThumbnail(startPath, frames.start),
    uploadThumbnail(directionPath, frames.direction),
    uploadThumbnail(endPath, frames.end),
  ])

  // 버전 하나를 쌓고 지금 그림으로 — 위 칸(url = start 하위 호환 대표 프레임 · frames)은 이 버전을 비춘다.
  //   화면에서 멈춘 작업(오너 7번)이면 기록에만 넣고 지금 그림은 그대로 둔다.
  //   지금 그림을 참고로 고친 작업(채팅 고치기 — 작업 기록 fix_base_frames)이면 그 바탕 판의 실사 줄(N4b 화살표를 읽은 줄)을 새 판이 잇는다(리드 A 2026-11-27).
  const stopped = await isJobCancelled(job.id)
  const fixBase = (job.input_snapshot as { fix_base_frames?: { direction?: unknown; end?: unknown } } | null)?.fix_base_frames
  const fixedFrom = typeof fixBase?.direction === 'string' && typeof fixBase.end === 'string' ? { direction: fixBase.direction, end: fixBase.end } : null
  await updateStoryboardImage(job.project_id, writerShotId, (current) => {
    const next = withStoryboardVersion(current, {
      id: job.id,
      url: startUrl,
      frames: { start: startUrl, direction: directionUrl, end: endUrl },
      generatedAt: Date.now(),
      source: 'generated',
      // 약속 I4: 참조한 러프의 시각 — 러프가 바뀌면 "러프 바뀜"(자동 재생성은 하지 않는다, 오너 I5).
      roughGeneratedAt: job.target.roughGeneratedAt ?? null,
      ...(stopped ? { cancelled: true as const } : {}),
    }, { select: !stopped })
    return stopped ? next : withFixedRealRead(next, fixedFrom, { direction: directionUrl, end: endUrl })
  })

  await completeGenerationJob(job.id, startUrl)
  await cleanupRefSheet(job) // #ref-sheet-ttl — 일회용 합성 레퍼런스 회수(성공 후, 무해 실패)
  return startUrl
}

/** 샷 스토리보드 이미지(I2I) 영속화 → shots.storyboard_image(JSONB) 갱신(writerShotId 있을 때). */
export async function finalizeShotStoryboardJob(
  job: GenerationJob,
  falImageUrl: string,
  falPayload?: unknown,
): Promise<string> {
  // 실사 가운데 장 화살표 고치기의 끝 장(오너 2026-11-27 N4b) — 화살표를 저장한 그 판의 끝 장만 바꿔 끼운다(새 판을 만들지 않는다).
  //   [멈추기]로 멈춘 작업은 끼우지 않는다(실패로 끝나 화면이 "그대로예요"를 알린다).
  if (job.target.realEnd) {
    await recordFalResponseSnapshot(job, falPayload)
    return finalizeRealEndFrameJob(job, falImageUrl, { stopped: await isJobCancelled(job.id) })
  }
  // 스트립 잡(#real-strip): target.gridVariant === 'strip1' 이 판별 신호.
  if (job.target.gridVariant === 'strip1') {
    return finalizeStoryboardStripJob(job, falImageUrl, falPayload)
  }
  const { workspaceId, writerShotId } = job.target
  if (!workspaceId || !writerShotId) {
    throw new Error('shot_storyboard job target missing workspaceId/writerShotId')
  }
  await recordFalResponseSnapshot(job, falPayload)
  // 작업마다 새 이름(_g{작업 id}) — 옛 버전의 그림을 덮지 않는다(오너 2026-11-14 답 5번).
  const path = `${workspaceId}/${job.project_id}/shots/${storageKeySegment(writerShotId)}_g${job.id}_storyboard_image.png`
  const publicUrl = await uploadImageFromUrl(falImageUrl, path)

  // upload-image 라우트와 같은 모양 + 버전 하나(ShotNode/StoryboardGridView 는 위 칸만 읽는다). 멈춘 작업이면 기록에만.
  const stopped = await isJobCancelled(job.id)
  await updateStoryboardImage(job.project_id, writerShotId, (current) => withStoryboardVersion(current, {
    id: job.id,
    url: publicUrl,
    generatedAt: Date.now(),
    source: 'generated',
    roughGeneratedAt: job.target.roughGeneratedAt ?? null,
    ...(stopped ? { cancelled: true as const } : {}),
  }, { select: !stopped }))

  await completeGenerationJob(job.id, publicUrl)
  return publicUrl
}

/**
 * 실사 4샷 그리드(#real-grid 2026-08-06) 영속화 — 러프 그리드 경로의 실사판.
 *   시트 계약 위반(요청 캔버스와 방향 불일치) 시 명시 실패 — 해당 샷들은 단일 스트립 재생성으로 복구(이원화).
 */
async function finalizeRealGridJob(
  job: GenerationJob,
  falImageUrl: string,
  falPayload?: unknown,
): Promise<string> {
  const { workspaceId, writerShotIds, gridVariant } = job.target
  if (!workspaceId || !writerShotIds?.length) {
    throw new Error('real grid job target missing workspaceId/writerShotIds')
  }
  await recordFalResponseSnapshot(job, falPayload)

  const res = await fetch(falImageUrl)
  if (!res.ok) throw new Error(`fal real grid fetch failed: ${res.status}`)
  const gridBuf = Buffer.from(await res.arrayBuffer())
  if (gridBuf.length < 50_000) {
    throw new Error(`real grid too small (${gridBuf.length}b) — likely blank/moderated output`)
  }
  const meta = await sharp(gridBuf).metadata()
  // #fal-canvas(2026-08-17): 계약 방향 = 요청 캔버스 방향. 종전 "가로 아니면 위반"은 캔버스가
  //   포맷 파생(vertical → 세로 시트)이 되면서 오판 — snapshot.image_size 로 요청 방향을 읽는다.
  //   스냅샷에 없는 구 잡은 가로 계약 유지. 정방형 요청은 방향 판정 자체가 무의미라 통과.
  const reqSize = /^(\d+)x(\d+)$/.exec(
    String((job.input_snapshot as { image_size?: unknown } | null)?.image_size ?? ''),
  )
  const [reqW, reqH] = reqSize ? [Number(reqSize[1]), Number(reqSize[2])] : [1536, 1024]
  const gotW = meta.width ?? 0
  const gotH = meta.height ?? 1
  if (reqW !== reqH && reqW > reqH !== gotW > gotH) {
    throw new Error(
      `real grid 계약 위반(요청 ${reqW}x${reqH}, 반환 ${gotW}x${gotH}) — 단일 스트립 재생성으로 복구하세요`,
    )
  }

  const upload = async (path: string, buf: Buffer): Promise<string> => {
    const { error } = await mediaUpload(path, buf, { contentType: 'image/png', upsert: true })
    if (error) throw error
    return versionedUrl(mediaPublicUrl(path))
  }

  const base = `${workspaceId}/${job.project_id}/shots`
  // #no-originals(2026-08-24 오너): 그리드 원본은 저장하지 않는다 — 크롭은 버퍼에서 1회,
  //   저장본을 다시 읽는 경로·소비처 없음(근거는 strip 경로의 같은 태그 주석).
  //   잡 result_url 은 첫 샷 start 프레임(대표) — 소비처 3곳 모두 값 내용 비의존 실측
  //   (director 재수화 / CAS 내부 비교 / rough 뷰는 의도적 미사용).

  const perShot = await cropRoughGridFrames(
    gridBuf,
    gridVariant ?? 'grid4',
    writerShotIds.length,
    sheetFormatOfJob(job),
    'repaint', // #repaint-crop: 실사 표면 — 스펙 셀 고정+인셋
  )
  const stoppedSheet = await isJobCancelled(job.id)
  let representativeUrl = ''
  for (let i = 0; i < writerShotIds.length; i++) {
    const shotId = writerShotIds[i]
    const seg = storageKeySegment(shotId)
    const frames = perShot[i]
    // 업로드·썸네일이 같은 경로 문자열을 공유 + 3프레임 전부 생성 (#thumb-pipeline — 위 strip 경로와 동일 규칙).
    //   작업마다 새 이름 — 한 장(4샷)이라도 샷마다 자기 버전 파일이다.
    const startPath = storyboardFramePath(base, seg, job.id, 'start')
    const directionPath = storyboardFramePath(base, seg, job.id, 'direction')
    const endPath = storyboardFramePath(base, seg, job.id, 'end')
    const [startUrl, directionUrl, endUrl] = await Promise.all([
      upload(startPath, frames.start),
      upload(directionPath, frames.direction),
      upload(endPath, frames.end),
    ])
    if (!representativeUrl) representativeUrl = startUrl
    await Promise.all([
      uploadThumbnail(startPath, frames.start),
      uploadThumbnail(directionPath, frames.direction),
      uploadThumbnail(endPath, frames.end),
    ])

    // 샷마다 버전 하나를 쌓고 지금 그림으로 — url 은 하위 호환 대표 프레임(start) [#real-grid-final].
    //   화면에서 멈춘 장(오너 7번)이면 넷 다 기록에만 넣고 지금 그림은 그대로 둔다.
    await updateStoryboardImage(job.project_id, shotId, (current) => withStoryboardVersion(current, {
      id: job.id,
      url: startUrl,
      frames: { start: startUrl, direction: directionUrl, end: endUrl },
      generatedAt: Date.now(),
      source: 'generated',
      roughGeneratedAt: job.target.roughGeneratedAtByShot?.[shotId] ?? null,
      ...(stoppedSheet ? { cancelled: true as const } : {}),
    }, { select: !stoppedSheet }))
  }

  await completeGenerationJob(job.id, representativeUrl)
  await cleanupRefSheet(job) // #ref-sheet-ttl — 일회용 합성 레퍼런스 회수(성공 후, 무해 실패)
  return representativeUrl
}

/**
 * 러프 그리드(#rough-grid 2026-07-22) 영속화 — 잡 1개 = 그리드 1장 = 샷 최대 4개.
 *   셀 크롭(cropRoughGridFrames) → 샷별 3프레임 업로드 →
 *   shots.rough_storyboard 를 3프레임 shape(url=start 하위호환)로 갱신.
 *   그리드 원본은 저장하지 않는다(#no-originals — strip 경로의 같은 태그 주석 참조).
 */
async function finalizeRoughGridJob(
  job: GenerationJob,
  falImageUrl: string,
  falPayload?: unknown,
): Promise<string> {
  const { workspaceId, writerShotIds, gridVariant } = job.target
  if (!workspaceId || !writerShotIds?.length) {
    throw new Error('rough grid job target missing workspaceId/writerShotIds')
  }
  await recordFalResponseSnapshot(job, falPayload)

  const res = await fetch(falImageUrl)
  if (!res.ok) throw new Error(`fal grid image fetch failed: ${res.status}`)
  const gridBuf = Buffer.from(await res.arrayBuffer())
  // 빈/모더레이션 출력 방어 — 정상 그리드는 수백 KB.
  if (gridBuf.length < 50_000) {
    throw new Error(`grid image too small (${gridBuf.length}b) — likely blank/moderated output`)
  }

  const upload = async (path: string, buf: Buffer): Promise<string> => {
    const { error } = await mediaUpload(path, buf, { contentType: 'image/png', upsert: true })
    if (error) throw error
    return versionedUrl(mediaPublicUrl(path))
  }

  const base = `${workspaceId}/${job.project_id}/shots`

  const perShot = await cropRoughGridFrames(
    gridBuf,
    gridVariant ?? 'grid4',
    writerShotIds.length,
    sheetFormatOfJob(job),
  )
  let representativeUrl = ''
  for (let i = 0; i < writerShotIds.length; i++) {
    const shotId = writerShotIds[i]
    const seg = storageKeySegment(shotId)
    const frames = perShot[i]
    // 업로드·썸네일이 같은 경로 문자열을 공유 + 3프레임 전부 생성 (#thumb-pipeline — storyboard 경로와 동일 규칙).
    const startPath = `${base}/${seg}_rough_start.png`
    const directionPath = `${base}/${seg}_rough_direction.png`
    const endPath = `${base}/${seg}_rough_end.png`
    const [startUrl, directionUrl, endUrl] = await Promise.all([
      upload(startPath, frames.start),
      upload(directionPath, frames.direction),
      upload(endPath, frames.end),
    ])
    if (!representativeUrl) representativeUrl = startUrl
    await Promise.all([
      uploadThumbnail(startPath, frames.start),
      uploadThumbnail(directionPath, frames.direction),
      uploadThumbnail(endPath, frames.end),
    ])

    const { error } = await supabaseAdmin
      .from('shots')
      .update({
        rough_storyboard: {
          url: startUrl, // 하위 호환 대표 프레임 (구 소비처는 url 만 읽음)
          frames: { start: startUrl, direction: directionUrl, end: endUrl },
          status: 'completed',
          errorMessage: null,
          generatedAt: Date.now(),
        },
      })
      .eq('project_id', job.project_id)
      .eq('shot_id', shotId)
    if (error) throw error
  }

  await completeGenerationJob(job.id, representativeUrl)
  return representativeUrl
}

/** 러프 스토리보드 패널(writer 탭, mannequin previz) 영속화 → shots.rough_storyboard(JSONB) 갱신. */
export async function finalizeShotRoughStoryboardJob(
  job: GenerationJob,
  falImageUrl: string,
  falPayload?: unknown,
): Promise<string> {
  // 그리드 잡(#rough-grid): target.writerShotIds 존재가 판별 신호 — 단일 패널(구버전) 경로와 분기.
  if (job.target.writerShotIds?.length) {
    return finalizeRoughGridJob(job, falImageUrl, falPayload)
  }
  const { workspaceId, writerShotId } = job.target
  if (!workspaceId || !writerShotId) {
    throw new Error('shot_rough_storyboard job target missing workspaceId/writerShotId')
  }
  await recordFalResponseSnapshot(job, falPayload)
  const path = `${workspaceId}/${job.project_id}/shots/${storageKeySegment(writerShotId)}_rough_storyboard.png`
  // klein 모더레이션 검은 이미지(~2KB) 방어 — 정상 러프 스케치는 수백 KB. 작으면 throw → failed →
  //   재생성 시 safeMode(폭력 동사·구도 레이어 제외)로 자동 우회. (shot_9 검은 화면 버그, 2026-06-25)
  const publicUrl = await uploadImageFromUrl(falImageUrl, path, { minBytes: 20_000 })

  // RoughStoryboardImage shape (src/types/shot.ts — writer 러프 보드가 소비).
  const { error } = await supabaseAdmin
    .from('shots')
    .update({
      rough_storyboard: {
        url: publicUrl,
        status: 'completed',
        errorMessage: null,
        generatedAt: Date.now(),
      },
    })
    .eq('project_id', job.project_id)
    .eq('shot_id', writerShotId)
  if (error) throw error

  await completeGenerationJob(job.id, publicUrl)
  return publicUrl
}

/** 목각 previz 영상(#previz-video 2026-07-22) 영속화 → shots.previz_video(JSONB) 갱신.
 *   video_clips(테이크/리테이크·Node 뷰) 밖의 단순 파생물 — 러프 프레임에서 결정론적 재생성 가능.
 */
export async function finalizeShotPrevizVideoJob(
  job: GenerationJob,
  videoUrl: string,
  falPayload?: unknown,
): Promise<string> {
  const { workspaceId, writerShotId } = job.target
  if (!workspaceId || !writerShotId) {
    throw new Error('shot_previz_video job target missing workspaceId/writerShotId')
  }
  await recordFalResponseSnapshot(job, falPayload)
  // fal CDN 영상 → storage 영속(만료 방지). 실패는 잡 실패로 승격(재생성 유도).
  const res = await fetch(videoUrl)
  if (!res.ok) throw new Error(`previz video fetch failed: ${res.status}`)
  const bytes = Buffer.from(await res.arrayBuffer())
  const path = `${workspaceId}/${job.project_id}/shots/${storageKeySegment(writerShotId)}_previz.mp4`
  const { error: upErr } = await mediaUpload(path, bytes, { contentType: 'video/mp4', upsert: true })
  if (upErr) throw classifyMediaPersistenceFailure(upErr, 'storage')
  const publicUrl = versionedUrl(
    mediaPublicUrl(path),
  )
  const { error } = await supabaseAdmin
    .from('shots')
    .update({
      previz_video: {
        url: publicUrl,
        status: 'completed',
        errorMessage: null,
        generatedAt: Date.now(),
      },
    })
    .eq('project_id', job.project_id)
    .eq('shot_id', writerShotId)
  if (error) throw error
  await completeGenerationJob(job.id, publicUrl)
  return publicUrl
}

/** Persist a v2 take immutably; retain legacy shot_video behavior for unlinked jobs. */
export async function finalizeShotVideoJob(
  job: GenerationJob,
  videoUrl: string,
  falPayload?: unknown,
): Promise<string> {
  await recordFalResponseSnapshot(job, falPayload)
  if (job.video_clip_id) {
    const workspaceId = job.target.workspaceId
    if (!workspaceId) throw new DirectorVideoTerminalError('database_state', 'linked shot_video job target missing workspaceId')
    const { response, bytes } = await downloadProviderVideo(videoUrl, job.provider, isBytePlusRequestId(job.request_id))
    assertValidVideoResponse(response, bytes)
    const path = `${workspaceId}/${job.project_id}/videos/${job.video_clip_id}/${job.id}.mp4`
    try {
      await uploadImmutableObject(path, bytes, 'video/mp4')
    } catch (error) {
      if (error instanceof ImmutableObjectMismatchError) {
        throw new DirectorVideoTerminalError('storage_conflict', error.message)
      }
      const terminalError = storageTerminalPersistenceError(error)
      if (terminalError) throw terminalError
      throw new DirectorVideoCompletionPersistenceError('storage_retryable', error)
    }
    const publicUrl = mediaPublicUrl(path)
    if (!publicUrl) throw new DirectorVideoTerminalError('database_state', `video public URL derivation failed: ${path}`)
    try {
      await completeDirectorVideoAttempt(job.project_id, job.id, job.video_clip_id, publicUrl, path)
    } catch (error) {
      const terminalError = databaseTerminalPersistenceError(error)
      if (terminalError) throw terminalError
      throw new DirectorVideoCompletionPersistenceError('database_retryable', error)
    }
    return publicUrl
  }

  const { writerShotId } = job.target
  if (writerShotId) {
    const { error } = await supabaseAdmin
      .from('shots')
      .update({ video_url: videoUrl, updated_at: new Date().toISOString() })
      .eq('project_id', job.project_id)
      .eq('shot_id', writerShotId)
    if (error) throw error
  }
  await completeGenerationJob(job.id, videoUrl)
  return videoUrl
}
export type FinalizeProviderResult =
  | { media: 'image'; url: string; payload?: unknown }
  | { media: 'video'; url: string; payload?: unknown }
  | { media: 'audio'; url: string; payload?: unknown }

/**
 * Editor [생성] 음악 한 곡 마무리(2026-11-26 m1126 E1) — fal 결과 mp3 를 보관함 {ws}/{project}/editor/music/{곡}.mp3 에 바뀌지 않는 파일로
 *   올리고, **작업을 먼저 끝으로 바꾼 뒤** 곡 행(editor_music)을 끝 상태와 그 주소로 적는다(검토 rev-billing 2026-11-26).
 *   곡 행이 먼저면, 마무리 도중 큐에서 작업을 지워 Take 를 돌려받거나 완료 전이가 실패해 Take 를 돌려줘도 곡이 완성으로 남았다(공짜 곡).
 *   작업을 끝으로 못 바꾸면(이미 실패 · 지워짐) 곡 행은 만드는 중 그대로 두고 목록이 작업 상태로 실패를 적는다. 완료 전이의 잠깐 DB 오류는
 *   다시 할 수 있는 실패로 남겨 다음 웹훅 · 폴링이 같은 파일로 마무리한다. 작업이 끝난 뒤 곡 행 쓰기가 실패하면 던지지 않는다 — 목록이 작업의
 *   결과 주소로 곡을 끝으로 고쳐 적는다(music-server.ts listEditorMusic).
 *   내려받기는 영상과 같은 길(downloadProviderVideo): fal.media 도메인만 · 크기 · 시간 제한 · 일시/영구 실패 구분. 일시 실패는 queued 로 남겨
 *   다음 웹훅 · 폴링이 다시 한다(fal 이 이미 만들었으니 공짜다). 약속: tests/job/editor-music-job.test.ts
 */
export async function finalizeEditorMusicJob(
  job: GenerationJob,
  audioUrl: string,
  falPayload?: unknown,
): Promise<string> {
  const { workspaceId, musicId } = job.target
  if (!workspaceId || !musicId) {
    throw new DirectorVideoTerminalError('database_state', 'editor_music job target missing workspaceId/musicId')
  }
  await recordFalResponseSnapshot(job, falPayload)
  const { bytes } = await downloadProviderVideo(audioUrl, job.provider)
  if (bytes.byteLength === 0) throw new DirectorVideoTerminalError('invalid_provider_result', 'empty audio in provider result')
  const path = editorMusicPath(workspaceId, job.project_id, musicId)
  try {
    await uploadImmutableObject(path, bytes, 'audio/mpeg')
  } catch (error) {
    if (error instanceof ImmutableObjectMismatchError) throw new DirectorVideoTerminalError('storage_conflict', error.message)
    throw classifyMediaPersistenceFailure(error, 'storage')
  }
  const publicUrl = mediaPublicUrl(path)
  if (!publicUrl) throw new DirectorVideoTerminalError('database_state', `music public URL derivation failed: ${path}`)
  try {
    await completeGenerationJob(job.id, publicUrl)
  } catch (error) {
    // 이미 실패 · 지워진 작업(큐에서 지워 Take 를 돌려받음 등)은 그대로 올린다 — 곡 행을 끝으로 적지 않는다.
    if (error instanceof GenerationJobTerminalTransitionError) throw error
    throw classifyMediaPersistenceFailure(error, 'database')
  }
  const { error } = await supabaseAdmin
    .from('editor_music')
    .update({ status: 'completed', url: publicUrl, error: null, completed_at: new Date().toISOString() })
    .eq('id', musicId)
    .eq('project_id', job.project_id)
  if (error) console.error('[finalize] editor_music row update failed; list will heal from the job result:', musicId, error.message)
  return publicUrl
}

function assertNever(value: never): never {
  throw new Error(`unsupported generation job kind: ${String(value)}`)
}

/**
 * 종류별 마무리로 보내기 전에 자리를 찍는다(2026-11-24). 웹훅과 폴링이 같은 순간 "끝났다"를 받으면 둘 다 내려받아
 *   저장했다(운영 재현 60장 중 12장). 아래 종류별 함수의 마지막 CAS(completeGenerationJob)는 상태만 지켰고 내려받기·올리기·후보 행은 못 막았다.
 *   자리를 못 찍으면 내려받기 전에 GenerationJobFinalizeInProgressError 로 멈춘다 — 실패가 아니라 내 차례가 아님이다.
 *   저장 도중 오류가 나면 자리를 풀고(못 풀어도 2분 뒤 이어받는다) 그 오류를 그대로 올린다 — 호출처의 일시·영구 구분은 그대로다.
 */
export async function finalizeGenerationJob(job: GenerationJob, result: FinalizeProviderResult): Promise<string> {
  if (!(await claimGenerationJobFinalize(job.id))) throw new GenerationJobFinalizeInProgressError(job.id)
  try {
    return await finalizeGenerationJobByKind(job, result)
  } catch (error) {
    try {
      await releaseGenerationJobFinalizeClaim(job.id)
    } catch (releaseError) {
      console.warn('[finalize] claim release failed:', job.id, releaseError instanceof Error ? releaseError.message : releaseError)
    }
    throw error
  }
}

async function finalizeGenerationJobByKind(job: GenerationJob, result: FinalizeProviderResult): Promise<string> {
  switch (job.kind) {
    case 'image_generation':
      if (result.media !== 'image') throw new Error('image_generation requires an image result')
      return finalizeImageGenerationJob(job, result.url, result.payload)
    case 'character_view':
      if (result.media !== 'image') throw new Error('character_view requires an image result')
      return finalizeCharacterViewJob(job, result.url, result.payload)
    case 'world_shot':
      if (result.media !== 'image') throw new Error('world_shot requires an image result')
      return finalizeWorldShotJob(job, result.url, result.payload)
    case 'prop_image':
      if (result.media !== 'image') throw new Error('prop_image requires an image result')
      return finalizePropImageJob(job, result.url, result.payload)
    case 'shot_storyboard':
      if (result.media !== 'image') throw new Error('shot_storyboard requires an image result')
      return finalizeShotStoryboardJob(job, result.url, result.payload)
    case 'storyboard_real_grid':
      if (result.media !== 'image') throw new Error('storyboard_real_grid requires an image result')
      return finalizeRealGridJob(job, result.url, result.payload)
    case 'shot_rough_storyboard':
      if (result.media !== 'image') throw new Error('shot_rough_storyboard requires an image result')
      return finalizeShotRoughStoryboardJob(job, result.url, result.payload)
    case 'shot_video':
      if (result.media !== 'video') throw new Error('shot_video requires a video result')
      return finalizeShotVideoJob(job, result.url, result.payload)
    case 'shot_previz_video':
      if (result.media !== 'video') throw new Error('shot_previz_video requires a video result')
      return finalizeShotPrevizVideoJob(job, result.url, result.payload)
    case 'editor_music':
      if (result.media !== 'audio') throw new Error('editor_music requires an audio result')
      return finalizeEditorMusicJob(job, result.url, result.payload)
    default:
      return assertNever(job.kind)
  }
}
