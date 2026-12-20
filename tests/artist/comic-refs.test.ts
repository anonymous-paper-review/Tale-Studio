// 만화 원고로 만든 작품은 인물 · 배경 · 소품 첫 그림을 그것이 나온 원작 칸을 보고 그린다 — 원고가 아닌 작품은 지금 그대로 (2026-12-20 오너 "원작 그림 기반으로 캐릭터시트, 월드시트, 소품시트")
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  buildComicRefsPrompt,
  characterSourceImage,
  comicRefKey,
  comicRefsTargets,
  cropRect,
  locationComicReference,
  parseComicRefs,
  readComicRefsManifest,
  runComicRefs,
  type ComicRefEntity,
} from '@/lib/artist/comic-refs'

const julie: ComicRefEntity = { kind: 'character', id: 'char_3', name: '줄리', description: 'long black hair, T-shirt with a U logo' }
const basement: ComicRefEntity = { kind: 'location', id: 'loc_1', name: '지하실', description: 'a dim basement with wooden stairs' }
const radio: ComicRefEntity = { kind: 'prop', id: 'prop_1', name: '라디오', description: 'a portable hand-crank radio' }
const voice: ComicRefEntity = { kind: 'character', id: 'char_9', name: '목소리1', description: '' }
const PAGES = ['https://media.test/p1.jpg', 'https://media.test/p2.jpg']

describe('같이 정한 것', () => {
  it('만화 원고로 만든 작품이면 인물 첫 시트는 그 인물이 나온 원작 칸을 보고 그린다', () => {
    // 왜: 원작 1쪽만 그림체로 보고 글 설명으로 그려, 그 쪽에 없는 인물(줄리)이 원작과 다른 웹툰풍 얼굴이 됐다(2026-12-20 좀비 웹툰).
    expect(characterSourceImage(null, 'https://media.test/crop-julie.jpg')).toBe('https://media.test/crop-julie.jpg')
    expect(readFileSync('src/lib/artist/draft-trigger.ts', 'utf8')).toMatch(/characterSourceImage\(/)
  })

  it('만화 원고로 만든 작품이면 배경 첫 그림은 그 장소가 나온 원작 칸을 보고 그린다', () => {
    // 왜: 배경도 원작에서 그 장소가 나온 쪽을 보지 않고 글로만 그렸다.
    const ref = locationComicReference(null, 'https://media.test/crop-basement.jpg')
    expect(ref?.urls).toEqual(['https://media.test/crop-basement.jpg'])
    expect(ref?.prompt('A basement.')).toMatch(/original comic/)
    expect(readFileSync('src/lib/artist/draft-trigger.ts', 'utf8')).toMatch(/locationComicReference\(/)
  })

  it('만화 원고로 만든 작품이면 소품 첫 그림은 그 소품이 나온 원작 칸을 보고 그린다', () => {
    // 왜: 소품도 원작 칸을 보지 않고 글로만 그렸다.
    expect(readFileSync('src/lib/artist/prop-drafts.ts', 'utf8')).toMatch(/comicPanelUrl/)
  })

  it('만화 원고가 아닌 작품은 원작 칸 찾기를 하지 않고 지금과 똑같이 그린다', async () => {
    // 왜: 오너 조건 — 이 기능은 만화 · 웹툰을 넣었을 때만. 글 · 대본 · 사진으로 만든 작품의 그림과 비용이 바뀌면 안 된다.
    const ask = vi.fn()
    const out = await runComicRefs({ manifest: null, entities: [julie], ask, cropAndStore: vi.fn() })
    expect(out).toBeNull()
    expect(ask).not.toHaveBeenCalled()
    expect(characterSourceImage(null, null)).toBeNull()
    expect(locationComicReference(null, null)).toBeNull()
  })
})

describe('혼자 정한 것', () => {
  it('인물마다 가장 크고 잘 보이는 칸 하나를 고르게 한다', () => {
    // 왜: 여러 칸을 넣으면 그림 모델이 섞어 그린다 — 정상 경로 고정.
    const prompt = buildComicRefsPrompt([julie, basement, radio], 2)
    expect(prompt).toContain('character:char_3')
    expect(prompt).toMatch(/largest and clearest/)
    const parsed = parseComicRefs('{"items":[{"key":"character:char_3","page":2,"box":[0.1,0.2,0.5,0.9]}]}', [julie], 2)
    expect(parsed.hits).toEqual([{ key: 'character:char_3', page: 1, box: [0.1, 0.2, 0.5, 0.9] }])
  })

  it('원작에 모습이 안 나오는 인물은 원작 칸 없이 지금처럼 글 설명으로 그린다', () => {
    // 왜: 목소리만 나오는 인물(목소리1)에게 엉뚱한 칸을 붙이면 다른 사람 얼굴로 그린다.
    const parsed = parseComicRefs('{"items":[{"key":"character:char_9","page":null}]}', [voice], 2)
    expect(parsed.hits).toEqual([])
    expect(parsed.notShown).toEqual(['character:char_9'])
  })

  it('잘라 낸 칸은 시트로 그대로 쓰지 않고 참고 그림으로만 넣어 작품 그림체로 다시 그린다', () => {
    // 왜: 칸에는 말풍선 · 다른 인물이 함께 있다 — 그대로 쓰면 시트에 말풍선이 남는다.
    expect(locationComicReference(null, 'https://media.test/crop.jpg')?.prompt('A basement.')).toMatch(/speech balloons/)
    expect(readFileSync('src/lib/artist/draft-trigger.ts', 'utf8')).not.toMatch(/wide_shot:\s*comic/)
  })

  it('원작 칸 찾기는 원고 한 번에 그림 읽는 AI 를 한 번만 부르고, 이미 찾은 것은 다시 찾지 않는다', async () => {
    // 왜: 비용 — 그림을 그릴 때마다 원고 전체를 다시 읽으면 AI 비용이 칸 수만큼 는다.
    const ask = vi.fn(async () => '{"items":[{"key":"location:loc_1","page":1,"box":[0,0,1,0.5]}]}')
    const manifest = { pages: PAGES, refs: { 'character:char_3': 'https://media.test/old.jpg' }, missing: ['prop:prop_1'] }
    expect(comicRefsTargets(manifest, [julie, basement, radio]).map((e) => comicRefKey(e.kind, e.id))).toEqual(['location:loc_1'])
    const out = await runComicRefs({ manifest, entities: [julie, basement, radio], ask, cropAndStore: async (hit) => `https://media.test/${hit.key}.jpg` })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(out?.refs).toEqual({ 'character:char_3': 'https://media.test/old.jpg', 'location:loc_1': 'https://media.test/location:loc_1.jpg' })
    const again = vi.fn()
    await runComicRefs({ manifest: out, entities: [julie, basement, radio], ask: again, cropAndStore: vi.fn() })
    expect(again).not.toHaveBeenCalled()
  })

  it('원작 칸 찾기가 실패하면 작품 만들기를 멈추지 않고 원작 칸 없이 지금처럼 그린다', async () => {
    // 왜: 칸 찾기는 그림을 원작에 가깝게 하는 보조다 — AI 오류로 그림 전체가 멈추면 안 된다.
    const manifest = { pages: PAGES, refs: {}, missing: [] }
    const out = await runComicRefs({ manifest, entities: [julie], ask: async () => { throw new Error('model down') }, cropAndStore: vi.fn() })
    expect(out?.refs).toEqual({})
    expect(parseComicRefs('not json', [julie], 2)).toEqual({ hits: [], notShown: [] })
  })

  it('사람이 카드에 직접 붙인 사진이 있으면 원작 칸보다 그 사진을 쓴다', () => {
    // 왜: 사람이 고른 그림이 이긴다 — 정상 경로 고정(#image-to-artist).
    expect(characterSourceImage('https://media.test/mine.jpg', 'https://media.test/crop.jpg')).toBe('https://media.test/mine.jpg')
    expect(locationComicReference('https://media.test/series.jpg', 'https://media.test/crop.jpg')).toBeNull()
  })

  it('잘라 낼 칸은 둘레를 조금 넓혀 그림 안에서만 자르고, 너무 작은 칸은 쓰지 않는다', () => {
    // 왜: AI 가 정한 칸 경계는 조금 어긋난다 — 얼굴 끝이 잘리지 않게. 점처럼 작은 칸은 참고가 안 된다.
    expect(cropRect([0.1, 0.1, 0.5, 0.5], 1000, 1000)).toEqual({ left: 80, top: 80, width: 440, height: 440 })
    expect(cropRect([0, 0, 1, 1], 800, 600)).toEqual({ left: 0, top: 0, width: 800, height: 600 })
    expect(cropRect([0.5, 0.5, 0.52, 0.52], 1000, 1000)).toBeNull()
    expect(cropRect([0.6, 0.2, 0.4, 0.5], 1000, 1000)).toBeNull()
  })

  it('원고 기록을 읽을 수 없으면 만화 작품이 아닌 것으로 본다', () => {
    // 왜: 기록이 깨졌을 때 엉뚱한 주소로 AI 를 부르지 않게 — 정상 경로 고정.
    expect(readComicRefsManifest(null)).toBeNull()
    expect(readComicRefsManifest({ pages: [] })).toBeNull()
    expect(readComicRefsManifest({ pages: PAGES })).toEqual({ pages: PAGES, refs: {}, missing: [] })
  })

  it('만화 원고를 대본으로 옮기면 원고 쪽 주소를 작품 기록으로 남긴다', () => {
    // 왜: 그림을 그리는 때(산문 확정 뒤)에는 원고가 어디 있는지 알 길이 없었다.
    expect(readFileSync('src/app/api/produce/comic-script/route.ts', 'utf8')).toMatch(/saveComicPages\(/)
  })
})
