// 카드에 마우스를 올리면 카드 바로 아래에 지금 판과 지난 판이 5칸까지 둥근 정사각형 칸으로 뜨고, 누르면 그 판의 상세가 열리며, 상세의 [채택]이 그 판을 지금(최종) 판으로 만든다 (오너 2026-11-26 D2 · A4 · S3 · 2026-12-01)
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/generation-queue', async (original) => ({
  ...await original<typeof import('@/lib/generation-queue')>(),
  useActiveGenerationJobs: () => [],
  useGenerationQueueStatus: () => 'ready',
}))
vi.mock('@/lib/use-debug-prompts', () => ({ useDebugPrompts: () => false }))
vi.mock('@/lib/billing/use-take-balance', () => ({ useTakeBalance: () => ({ balance: 100, mode: 'shadow', loading: false }) }))
vi.mock('@/lib/shots-cache', () => ({ invalidateShots: () => Promise.resolve() }))

import { DirectorShotDetail } from '@/features/director/shot-detail/director-shot-detail'
import { DirectorDetailPanel } from '@/features/director/canvas-panels/DirectorDetailPanel'
import { gridVideoView } from '@/features/director/canvas-views/StoryboardGridView'
import { HISTORY_BOX_ROOM, HistoryBoxRoom, VersionStrip, stripBoxSize, stripPlace } from '@/components/version-history/version-history-hover'
import { currentImageVersion, historyStrip, pastImageVersions, pastTakes, takeHistoryItem, takeHistoryStrip } from '@/lib/version-history'
import { shotDetailTakes } from '@/lib/director/shot-detail'
import { selectStoryboardVersion, withStoryboardVersion } from '@/lib/director/storyboard-image-versions'
import { useDirectorCanvasStore as director } from '@/stores/director-store'
import { useLocaleStore } from '@/stores/locale-store'
import { useProjectFormatStore } from '@/stores/project-format-store'
import type { StoryboardImage, VideoNodeData } from '@/types/director'

let shotId = ''

function setLocale(locale: 'ko' | 'en') {
  useLocaleStore.setState({ locale })
  Object.assign(useLocaleStore.getInitialState(), useLocaleStore.getState())
}
function syncStores() {
  Object.assign(director.getInitialState(), director.getState())
  Object.assign(useProjectFormatStore.getInitialState(), useProjectFormatStore.getState())
}
const render = (layout: 'popup' | 'panel', tab: 'image' | 'video' = 'image', initialTakeId: string | null = null) => {
  syncStores()
  return renderToStaticMarkup(createElement(DirectorShotDetail, { shotNodeId: shotId, initialTab: tab, initialTakeId, layout, onClose: () => {} }))
}
const version = (n: number) => ({
  id: `job-${n}`,
  url: `https://media.test/v${n}-s.png`,
  frames: { start: `https://media.test/v${n}-s.png`, direction: `https://media.test/v${n}-d.png`, end: `https://media.test/v${n}-e.png` },
  generatedAt: n,
  source: 'generated' as const,
})
/** v1 … v{count} 를 차례로 만든 그림 — 마지막에 만든 것이 지금 그림. selected 를 주면 그 판을 골라 둔다. */
function made(count: number, selected?: number): StoryboardImage {
  let image: StoryboardImage | null = null
  for (let n = 1; n <= count; n++) image = withStoryboardVersion(image, version(n), { select: true })
  return selected ? selectStoryboardVersion(image, `job-${selected}`)! : image!
}
const useImage = (image: StoryboardImage) => director.getState().updateNodeData<'shot'>(shotId, { storyboardImage: image })
function addTake(over: Partial<VideoNodeData>): string {
  const id = director.getState().addVideoTake(shotId)!
  director.getState().updateNodeData<'video'>(id, over)
  return id
}
const done = (n: number, over: Partial<VideoNodeData> = {}) =>
  addTake({ takeNumber: n, status: 'completed', lastAttemptStatus: 'completed', videoUrl: `https://media.test/take-${n}.mp4`, ...over })
/** 글자를 담은 단추의 여는 태그 — 꺼짐(disabled)을 본다. */
function buttonTag(out: string, label: string): string {
  const at = out.indexOf(label)
  expect(at, label).toBeGreaterThan(-1)
  const start = out.lastIndexOf('<button', at)
  return out.slice(start, out.indexOf('>', start) + 1)
}
const imageTab = () => readFileSync('src/features/director/shot-detail/shot-image-tab.tsx', 'utf8')

beforeEach(() => {
  director.setState({ projectId: 'history-project', nodes: [], edges: [], realBatchBusy: false, generatingNodeIds: {}, detailNodeId: null, detailVersionId: null, viewMode: 'storyboard' })
  shotId = director.getState().addShotNode(null, { x: 0, y: 0 })
  director.getState().updateNodeData<'shot'>(shotId, { writerShotId: 'sh_01_01' })
  useProjectFormatStore.setState({ format: 'horizontal_16:9' })
  setLocale('en')
})
afterEach(() => vi.unstubAllGlobals())

describe('지난 판 고르기', () => {
  it('기록 상자 5칸은 맨 앞이 지금 판이고 나머지는 지난 판이 가장 새 판부터 4개까지이며, 넘치는 판 수를 센다', () => {
    // 왜: 오너 12/01 "지금 버전도 5개의 리스트에 포함되어서 띄워줘" — 지금 판이 가장 새 판이 아닐 수 있어(채택한 옛 판) 맨 앞에 따로 둔다(d-history 혼자 정한 것 n). 지난 판은 가장 새 것이 왼쪽(m1126 d).
    const image = made(8, 3)
    const strip = historyStrip(pastImageVersions(image), currentImageVersion(image))
    expect(strip.shown.map((v) => `v${v.n}`)).toEqual(['v3', 'v8', 'v7', 'v6', 'v5'])
    expect(strip.more).toBe(3)
    expect(strip.shown[0]).toMatchObject({ id: 'job-3', thumbUrl: 'https://media.test/v3-s.png', upload: false, stopped: false })
    expect(strip.shown[1]).toMatchObject({ id: 'job-8', thumbUrl: 'https://media.test/v8-s.png', upload: false, stopped: false })
    // 지금 그림이 가장 새 판이면 지금 판 다음에 그 앞 판들.
    const three = made(3)
    expect(historyStrip(pastImageVersions(three), currentImageVersion(three)).shown.map((v) => v.n)).toEqual([3, 2, 1])
  })

  it('그림이 아직 없어 지금 판도 지난 판도 없으면 기록 상자는 뜨지 않는다', () => {
    // 왜: 빈 칸 하나짜리 상자는 고장처럼 보인다 — 러프만 있거나 처음 만드는 중이라 보일 판이 없으면 띄우지 않는다(d1202 혼자 정한 것 d). 마우스 올림 판은 보일 판이 있을 때만 열린다.
    expect(pastImageVersions(null)).toEqual([])
    expect(currentImageVersion(null)).toBeNull()
    expect(historyStrip(pastImageVersions(null), currentImageVersion(null))).toEqual({ shown: [], more: 0 })
    expect(historyStrip([])).toEqual({ shown: [], more: 0 })
    // 처음 만드는 중(그림 주소가 아직 없다)도 보일 판이 없다.
    const making = { url: '', status: 'generating', errorMessage: null, generatedAt: 0 } as StoryboardImage
    expect(historyStrip(pastImageVersions(making), currentImageVersion(making))).toEqual({ shown: [], more: 0 })
    expect(readFileSync('src/components/version-history/version-history-hover.tsx', 'utf8')).toMatch(/open=\{has && open\}/)
  })

  it('처음 만드는 중이거나 실패해 영상이 없는 첫 Take 뿐이면 Take 기록 상자는 뜨지 않고, 지난 Take 가 있으면 지금처럼 뜬다', () => {
    // 왜: 영상이 아직 없는 Take 하나만 든 상자는 빈 칸 하나라 고장처럼 보인다(d1202 혼자 정한 것 d). 다시 만드는 중이라 지난 영상이 있으면 그것을 보고 고를 수 있어야 한다(m1126 e).
    const take = (id: string, takeNumber: number, over: Partial<Parameters<typeof takeHistoryItem>[0]> = {}) =>
      takeHistoryItem({ id, takeNumber, status: 'completed', videoUrl: `https://media.test/${id}.mp4`, thumbnailUrl: null, cancelledAt: null, ...over })
    const empty = { shown: [], more: 0 }
    expect(takeHistoryStrip([], take('t1', 1, { status: 'generating', videoUrl: null }))).toEqual(empty)
    expect(takeHistoryStrip([], take('t1', 1, { status: 'failed', videoUrl: null }))).toEqual(empty)
    expect(takeHistoryStrip([], take('t1', 1, { status: 'pending', videoUrl: null }))).toEqual(empty)
    expect(takeHistoryStrip([], null)).toEqual(empty)
    // 다시 만드는 중인 Take 2(영상 없음) + 다 만든 Take 1 → 지금 칸(Take 2)과 Take 1.
    const remaking = takeHistoryStrip(pastTakes([{ id: 't1', takeNumber: 1, status: 'completed', videoUrl: 'https://media.test/t1.mp4' }], 't2'), take('t2', 2, { status: 'generating', videoUrl: null }))
    expect(remaking.shown.map((item) => item.id)).toEqual(['t2', 't1'])
    // 다 만든 Take 하나뿐이면 그 Take 한 칸.
    expect(takeHistoryStrip([], take('t1', 1)).shown.map((item) => item.id)).toEqual(['t1'])
  })

  it('Take 기록 상자는 카드가 트는 Take 를 맨 앞(지금)에 두고, 그 밖에는 다 만든 Take 만 가장 새 것부터 넣는다', () => {
    // 왜: 오너 12/01 "지금 버전도 5개의 리스트에 포함". 실패 · 만드는 중 Take 는 채택할 영상이 없다. 멈춘 뒤 끝난 Take 는 영상이 있어 ★ 로 고를 수 있다(m1126 e).
    const take = (id: string, takeNumber: number, over: Partial<Parameters<typeof pastTakes>[0][number]> = {}) =>
      ({ id, takeNumber, status: 'completed', videoUrl: `https://media.test/${id}.mp4`, thumbnailUrl: null, cancelledAt: null, ...over })
    const takes = [
      take('t1', 1, { thumbnailUrl: 'https://media.test/t1.jpg' }),
      take('t2', 2, { status: 'failed', videoUrl: null }),
      take('t3', 3, { status: 'generating', videoUrl: null }),
      take('t4', 4, { cancelledAt: '2026-11-26T01:00:00Z' }),
      take('t5', 5),
    ]
    const past = pastTakes(takes, 't5')
    expect(past.map((p) => p.id)).toEqual(['t4', 't1'])
    expect(past[0]).toMatchObject({ takeNumber: 4, stopped: true, thumbUrl: null, videoUrl: 'https://media.test/t4.mp4' })
    expect(past[1]).toMatchObject({ thumbUrl: 'https://media.test/t1.jpg', stopped: false })
    const strip = historyStrip(past, takeHistoryItem(takes[4]!))
    expect(strip.shown.map((p) => p.id)).toEqual(['t5', 't4', 't1'])
    expect(strip.shown[0]).toMatchObject({ takeNumber: 5, videoUrl: 'https://media.test/t5.mp4', stopped: false })
  })

  it('스토리보드 카드는 ★ 로 고른(채택한) Take 를 틀고, 고르지 않았으면 가장 새 완성 Take 를 튼다', () => {
    // 왜: 채택했는데 카드가 가장 새 Take 그대로면 채택이 안 된 것처럼 보인다 — 카드가 Editor 로 가는 Take 와 같아진다(혼자 정한 것 f).
    const rec = (id: string, take: number, over: Record<string, unknown> = {}) => ({
      id, take_number: take, created_at: `2026-11-26T0${take}:00:00Z`, status: 'completed' as const, url: `https://media.test/${id}.mp4`, is_final: false,
      last_attempt_status: 'completed' as const, last_attempt_at: `2026-11-26T0${take}:00:00Z`, last_attempt_error: null, cancelled_at: null, node: {} as never, ...over,
    })
    expect(gridVideoView([rec('t1', 1), rec('t2', 2)]).cardTake?.id).toBe('t2')
    expect(gridVideoView([rec('t1', 1, { is_final: true }), rec('t2', 2)]).cardTake?.id).toBe('t1')
  })
})

describe('지난 판 줄', () => {
  it('지난 판 줄은 작은 카드마다 판 이름(v8 · Take 2)을 보이고, 넘치는 판이 있으면 끝에 +N 을 보인다', () => {
    // 왜: 오너 D2 · A4 "5개까지 작은 카드 형태로" — 더 있다는 것은 알게 하고 모든 판은 상세에서 본다(혼자 정한 것 c).
    const cards = historyStrip(pastImageVersions(made(8, 3))).shown.map((v) => ({ id: v.id, label: `v${v.n}`, thumbUrl: v.thumbUrl }))
    const out = renderToStaticMarkup(createElement(VersionStrip, { cards, more: 2, onOpen: () => {}, onMore: () => {} }))
    expect(out.match(/data-testid="version-strip-card"/g)).toHaveLength(5)
    for (const name of ['v8', 'v7', 'v6', 'v5', 'v4']) expect(out).toContain(`>${name}<`)
    expect(out).toContain('>+2<')
    expect(out).toContain('aria-label="Open v8 in details"')
    setLocale('ko')
    const ko = renderToStaticMarkup(createElement(VersionStrip, { cards, more: 2, onOpen: () => {}, onMore: () => {} }))
    expect(ko).toContain('aria-label="판 기록"')
    expect(ko).toContain('aria-label="v8 상세 열기"')
    expect(ko).toContain('상세에서 나머지 2개 판 보기')
    const takes = renderToStaticMarkup(createElement(VersionStrip, { cards: [{ id: 't2', label: 'Take 2', thumbUrl: null, videoUrl: 'https://media.test/t2.mp4' }], more: 0, onOpen: () => {}, onMore: () => {} }))
    expect(takes).toContain('>Take 2<')
    expect(takes).toContain('src="https://media.test/t2.mp4#t=0.1"')
    expect(takes).not.toContain('autoplay')
    expect(takes).not.toContain('data-testid="version-strip-more"')
  })
})

describe('지난 판 줄 자리', () => {
  it('기록 상자는 늘 카드 바로 아래에 뜨고, 화면 아래 끝이라 자리가 모자라도 위로 가거나 카드에 겹치지 않는다', () => {
    // 왜: 오너 12/01 "해당 박스가 무조건 카드 아래에 뜨게 해줘(지금은 카드 아래가 화면에 안 나올 경우 카드 위에 박스가 나와)" · 12/02 "자동으로 아래로 스크롤되는데 안 되게" —
    //   자리가 모자라면 상자는 화면 아래로 잘릴 수 있고, 화면을 올리지도 위로 뒤집지도 않는다(d1202 혼자 정한 것 e).
    const viewport = { width: 1440, height: 900 }
    const { width } = stripBoxSize(5, false)
    expect(stripPlace({ bottom: 400, left: 100 }, 5, false, viewport)).toEqual({ side: 6, align: 0 })
    // 화면 아래 끝에 닿은 카드 · 아래 끝이 화면 밖인 카드도 같은 자리(카드 아래 6)다 — 모자란 높이를 세지 않고, 위로 뒤집지 않는다.
    expect(stripPlace({ bottom: 830, left: 100 }, 5, false, viewport)).toEqual({ side: 6, align: 0 })
    expect(stripPlace({ bottom: 1000, left: 100 }, 5, false, viewport)).toEqual({ side: 6, align: 0 })
    const source = readFileSync('src/components/version-history/version-history-hover.tsx', 'utf8')
    expect(source).toMatch(/side="bottom"/)
    expect(source).toMatch(/avoidCollisions=\{false\}/)
    // 오른쪽 끝 카드는 상자를 왼쪽으로 민다(상자 폭은 카드 폭이 아니라 칸 수로 정해진다).
    expect(stripPlace({ bottom: 300, left: 1300 }, 5, false, viewport).align).toBe(-(1300 + width - (1440 - 8)))
    expect(stripBoxSize(2, false).width).toBeLessThan(width)
    expect(stripBoxSize(5, true).width).toBeGreaterThan(width)
  })

  it('기록 상자 폭은 칸 폭과 카드 폭 중 큰 쪽이라, 카드 어디에서 아래로 내려와도 마우스가 상자 위에 닿는다', () => {
    // 왜: 칸이 둘뿐인 상자(160)는 넓은 카드(420) 밑의 일부만 덮는다 — 카드 가운데 · 오른쪽에서 곧장 아래로 내린 마우스가 상자 밖이라 상자가 닫혔다(12/01 Artist 배경 카드, 브라우저 확인).
    //   칸 크기는 그대로(64 정사각) — 넓어진 자리는 빈 바탕이다. 화면을 올리지 않아도(오너 12/02) 카드에서 상자로 내려가는 이 길은 그대로 필요하다(d1202 혼자 정한 것 f).
    const viewport = { width: 1440, height: 900 }
    const card = { bottom: 300, left: 1020, width: 420 }
    // 넓은 카드가 오른쪽 끝에 닿아 있으면 상자(카드 폭)도 화면 안으로 민다 — 칸 폭(160)만 셌다면 밀 일이 없다.
    expect(stripPlace(card, 2, false, viewport).align).toBe(-(1020 + 420 - (1440 - 8)))
    expect(stripPlace({ bottom: 300, left: 1020 }, 2, false, viewport).align).toBe(0)
    expect(stripPlace({ ...card, left: 100 }, 2, false, viewport).align).toBe(0)
    const source = readFileSync('src/components/version-history/version-history-hover.tsx', 'utf8')
    expect(source).toContain('min-w-(--radix-hover-card-trigger-width)')
    // 카드와 상자 사이 틈(6)은 보이지 않는 다리가 잇는다 — 틈을 지나는 동안 상자가 닫히지 않는다.
    expect(source).toContain("before:absolute before:inset-x-0 before:-top-2 before:h-2 before:content-['']")
  })
})

describe('기록 상자 모양 · 자리 (오너 2026-12-01)', () => {
  const cards = [
    { id: 'now', label: 'Take 2', thumbUrl: null, videoUrl: 'https://media.test/t2.mp4', current: true },
    { id: 't1', label: 'Take 1', thumbUrl: 'https://media.test/t1.jpg' },
  ]

  it('기록 상자의 작은 칸은 그림 · 영상 비율과 상관없이 모서리가 살짝 둥근 같은 크기 정사각형이다', () => {
    // 왜: 오너 12/01 "모양 round가 약간 들어간 정사각형으로 해서 영상 비율에 영향 안 받게" — 세로 영상 프로젝트는 칸이 세로로 길어 상자가 컸다(12/01 화면 확인).
    useProjectFormatStore.setState({ format: 'vertical_9:16' })
    syncStores()
    const out = renderToStaticMarkup(createElement(VersionStrip, { cards, more: 0, onOpen: () => {}, onMore: () => {} }))
    const thumbs = [...out.matchAll(/<span[^>]*data-testid="version-strip-thumb"[^>]*>/g)].map((m) => m[0])
    expect(thumbs).toHaveLength(2)
    for (const tag of thumbs) {
      expect(tag).toMatch(/class="[^"]*\bsize-16\b/)
      expect(tag).toMatch(/class="[^"]*\brounded-sm\b/)
    }
    expect(out).not.toContain('aspect-ratio')
  })

  it('기록 상자 묶음은 "판 기록"으로 읽히고, 지금 칸은 "지금 판 상세 열기"로 읽힌다', () => {
    // 왜: 지금 칸이 든 묶음을 "지난 판"으로 읽으면 화면 읽기 프로그램이 지금 판을 지난 판으로 알린다(검토 rev-director 11).
    const out = renderToStaticMarkup(createElement(VersionStrip, { cards, more: 0, onOpen: () => {}, onMore: () => {} }))
    expect(out).toContain('aria-label="Version history"')
    expect(out).toContain('aria-label="Open the current version in details"')
    expect(out).toContain('aria-label="Open Take 1 in details"')
    setLocale('ko')
    const ko = renderToStaticMarkup(createElement(VersionStrip, { cards, more: 0, onOpen: () => {}, onMore: () => {} }))
    expect(ko).toContain('aria-label="판 기록"')
    expect(ko).toContain('aria-label="지금 판 상세 열기"')
  })

  it('목록 끝에는 기록 상자가 들어갈 빈 자리를 둔다 — 마지막 줄 카드도 목록을 끝까지 내리면 상자를 카드 아래에 다 볼 수 있다', () => {
    // 왜: 화면을 저절로 올리지 않으니(오너 12/02) 마지막 줄 카드의 상자는 사람이 목록을 끝까지 내려야 다 보인다 — 끝에 빈 자리가 없으면 더 내릴 곳이 없어
    //   상자가 화면 아래로 잘린 채 남는다(Storyboard · Director 스토리보드 · Artist, 검토 rev-director 3).
    //   빈 자리는 카드와 상자 사이 틈(6) + 상자 높이 + 화면 끝 여백(8)보다 작지 않다(칸 수 · +N 과 상관없다).
    for (const cells of [1, 2, 5]) for (const more of [false, true]) {
      expect(HISTORY_BOX_ROOM).toBeGreaterThanOrEqual(6 + stripBoxSize(cells, more).height + 8)
    }
    const room = renderToStaticMarkup(createElement(HistoryBoxRoom))
    expect(room).toContain(`height:${HISTORY_BOX_ROOM}px`)
    expect(room).toContain('aria-hidden="true"')
  })

  it('기록 상자 맨 앞 지금 칸에는 "지금" 표시가 붙는다', () => {
    // 왜: 지금 판이 가장 새 판이 아닐 수 있다(채택한 옛 판) — 어느 칸이 카드에 보이는 판인지 글로 알린다(색만으로 말하지 않는다, d-history 혼자 정한 것 n).
    const out = renderToStaticMarkup(createElement(VersionStrip, { cards, more: 0, onOpen: () => {}, onMore: () => {} }))
    const buttons = [...out.matchAll(/<button[^>]*data-testid="version-strip-card"[^>]*>/g)].map((m) => m[0])
    expect(buttons[0]).toContain('aria-current="true"')
    expect(buttons[1]).not.toContain('aria-current')
    expect(out).toContain('>Current<')
    setLocale('ko')
    expect(renderToStaticMarkup(createElement(VersionStrip, { cards, more: 0, onOpen: () => {}, onMore: () => {} }))).toContain('>지금<')
  })

  it('한 번도 다시 만들지 않아 지금 판뿐이면 기록 상자에 지금 판 한 칸만 보인다', () => {
    // 왜: 오너 12/02 "지금 한 번도 재생성이 안 된 카드도 스크롤되는데 이런 카드들도 히스토리 뜨게 해줘 (현재 버전만 나오게)" — 상자가 뜨는 카드와 안 뜨는 카드가 갈려
    //   마우스를 올려도 아무 일이 없는 카드가 고장처럼 보였다(d-history 혼자 정한 것 p 를 뒤집는다).
    const one = made(1)
    expect(pastImageVersions(one)).toEqual([])
    const strip = historyStrip(pastImageVersions(one), currentImageVersion(one))
    expect(strip.shown.map((v) => `v${v.n}`)).toEqual(['v1'])
    expect(strip.more).toBe(0)
    // 버전 기록이 없는 옛 그림(한 번도 다시 만들지 않음)도 지금 그림 v1 한 칸이다.
    const legacy = { url: 'https://media.test/old.png', status: 'completed', errorMessage: null, generatedAt: 5 } as StoryboardImage
    expect(historyStrip(pastImageVersions(legacy), currentImageVersion(legacy)).shown.map((v) => [v.n, v.thumbUrl])).toEqual([[1, 'https://media.test/old.png']])
    // 상자에는 "지금" 표시가 붙은 칸 하나뿐이고 +N 은 없다.
    const oneCard = strip.shown.map((v) => ({ id: v.id, label: `v${v.n}`, thumbUrl: v.thumbUrl, current: true }))
    const out = renderToStaticMarkup(createElement(VersionStrip, { cards: oneCard, more: strip.more, onOpen: () => {}, onMore: () => {} }))
    expect(out.match(/data-testid="version-strip-card"/g)).toHaveLength(1)
    expect(out).toContain('aria-current="true"')
    expect(out).toContain('>Current<')
    expect(out).not.toContain('data-testid="version-strip-more"')
  })
})

describe('상세의 [채택] — 이미지', () => {
  it('지난 이미지 판 작은 카드를 누르면 상세가 열리고 이미지 탭이 그 판의 시작 · 끝 그림과 [채택]을 보인다', () => {
    // 왜: 오너 D2 "과거 클릭 후 상세페이지로 들어가면 '채택'" — 스토리보드형은 팝업, 노드형은 왼쪽 패널이 같은 상세다.
    useImage(made(2))
    director.getState().openShotDetail(shotId, 'image', { versionId: 'job-1' })
    const out = render('popup')
    expect(out).toContain('data-testid="shot-detail-viewing"')
    expect(out).toContain('Viewing v1 · Current v2')
    expect(out).toContain('src="https://media.test/v1-s.png"')
    expect(out).toContain('src="https://media.test/v1-e.png"')
    expect(out).not.toContain('src="https://media.test/v2-e.png"')
    expect(out).toMatch(/aria-pressed="false"[^>]*data-viewing="true"[^>]*>v1</)
    expect(out).toMatch(/aria-pressed="true"[^>]*>v2</)
    expect(buttonTag(out, '>Adopt<')).not.toMatch(/\sdisabled=""/)
    setLocale('ko')
    const ko = render('popup')
    expect(ko).toContain('보는 판 v1 · 지금 그림 v2')
    expect(ko).toContain('>채택<')
    expect(ko).toContain('>지금 그림 보기<')
    // 노드형: 같은 상세가 왼쪽 패널에.
    director.getState().setViewMode('node')
    director.getState().openShotDetail(shotId, 'image', { versionId: 'job-1' })
    syncStores()
    expect(renderToStaticMarkup(createElement(DirectorDetailPanel))).toContain('data-testid="shot-detail-viewing"')
  })

  it('[채택]을 누르면 다시 만들지 않고(Take 0) 그 판이 지금 그림이 되며, 보던 판 표시는 사라진다', async () => {
    // 왜: 채택은 고르기다 — 그림을 새로 만들지 않아 Take 가 들지 않는다(버전 칩과 같은 길, 11/14 답 5).
    expect(imageTab()).toMatch(/if \(await selectStoryboardImageVersion\(nodeId, viewing\.id\)\) setDetailVersion\(null\)/)
    expect(imageTab()).toMatch(/onAdopt=\{\(\) => void adopt\(\)\}/)
    expect(imageTab()).toMatch(/onClick=\{onAdopt\} data-testid="shot-detail-adopt"/)
    const two = made(2)
    useImage(two)
    director.getState().openShotDetail(shotId, 'image', { versionId: 'job-1' })
    const fetcher = vi.fn().mockResolvedValue(Response.json({ image: selectStoryboardVersion(two, 'job-1') }))
    vi.stubGlobal('fetch', fetcher)
    expect(await director.getState().selectStoryboardImageVersion(shotId, 'job-1')).toBe(true)
    director.getState().setDetailVersion(null)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0]![0]).toBe('/api/director/storyboard-image/version')
    const out = render('popup')
    expect(out).not.toContain('data-testid="shot-detail-viewing"')
    expect(out).toMatch(/aria-pressed="true"[^>]*>v1</)
    expect(out).toContain('src="https://media.test/v1-e.png"')
  })

  it('채택하지 않고 [지금 그림 보기]나 지금 그림 칩을 누르면 지금 그림으로 돌아간다', () => {
    // 왜: 보기만 하고 나갈 길(혼자 정한 것 h) — 지금 그림 칩은 지금처럼 그 판 그대로다(혼자 정한 것 i).
    expect(imageTab()).toMatch(/onBack=\{\(\) => \{ setAdoptError\(null\); setDetailVersion\(null\) \}\}/)
    expect(imageTab()).toMatch(/onClick=\{onBack\}>\{t\('Back to current'\)\}/)
    expect(imageTab()).toMatch(/if \(active\) \{ setDetailVersion\(null\); return \}/)
    useImage(made(2))
    director.getState().openShotDetail(shotId, 'image', { versionId: 'job-1' })
    director.getState().setDetailVersion(null)
    const out = render('popup')
    expect(out).not.toContain('data-testid="shot-detail-viewing"')
    expect(out).toContain('src="https://media.test/v2-e.png"')
  })

  it('판 없이 상세를 열거나 상세를 닫으면 보던 지난 판을 비운다', () => {
    // 왜: ⤢ 로 다시 연 상세가 예전에 보던 지난 판을 띄우면 지금 그림인 줄 안다.
    useImage(made(2))
    director.getState().openShotDetail(shotId, 'image', { versionId: 'job-1' })
    director.getState().openShotDetail(shotId, 'image')
    expect(director.getState().detailVersionId).toBeNull()
    director.getState().openShotDetail(shotId, 'image', { versionId: 'job-1' })
    director.getState().closeShotDetail()
    expect(director.getState().detailVersionId).toBeNull()
  })

  it('그림을 다시 만드는 중에는 [채택]이 꺼진다', () => {
    // 왜: 만드는 중에 채택하면 끝난 새 그림이 그 채택을 덮는다 — 끝난 뒤에 채택한다(혼자 정한 것).
    useImage({ ...made(2), status: 'generating' })
    director.getState().openShotDetail(shotId, 'image', { versionId: 'job-1' })
    const tag = buttonTag(render('popup'), '>Adopt<')
    expect(tag).toMatch(/\sdisabled=""/)
    expect(tag).toContain('title="You can adopt it after the image is remade."')
  })
})

describe('상세의 [채택] — 영상', () => {
  it('지난 Take 작은 카드를 누르면 영상 탭이 그 Take 를 먼저 보이고, 그 Take 의 [☆ 채택]이 그 Take 를 ★ 최종으로 만든다', () => {
    // 왜: 오너 D2 "과거 클릭 후 상세페이지로 들어가면 '채택'" — 영상의 채택은 ★ 최종(Editor 로 가는 Take)이다. 세 탭 같은 말(혼자 정한 것 g).
    const t1 = done(1, { videoClipId: 'clip-1' })
    done(2, { videoClipId: 'clip-2' })
    director.getState().openShotDetail(t1, 'video')
    expect(director.getState()).toMatchObject({ detailNodeId: t1, detailTab: 'video' })
    const out = render('popup', 'video', t1)
    expect(out).toMatch(/data-testid="shot-detail-take-preview"[\s\S]*Take 1/)
    expect(out).toContain('>☆ Adopt<')
    expect(out).not.toContain('Set as final')
    setLocale('ko')
    expect(render('popup', 'video', t1)).toContain('>☆ 채택<')
    expect(readFileSync('src/features/director/shot-detail/shot-video-tab.tsx', 'utf8')).toMatch(/onClick=\{\(\) => void markFinal\(take, true\)\} data-testid="shot-detail-take-adopt">\{t\('☆ Adopt'\)\}/)
    // 채택 = ★ 최종 저장(지금 있는 길) — 누른 즉시 ★ 가 그 Take 로 옮는다. 저장 답은 기다리지 않는다(시험에서는 오지 않는 답).
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    void director.getState().setVideoFinal(t1, true)
    expect(shotDetailTakes(director.getState().nodes, shotId).final).toEqual({ id: t1, auto: false })
  })
})
