// 만화 원고로 만든 작품은 첫 묶음 뒤에 이어서 그리는 인물 시트·배경 첫 그림도 원작 칸을 참고 그림으로 넣는다
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { firstDrawComicRef } from '@/lib/artist/comic-refs'

const sheetRoute = readFileSync('src/app/api/artist/generate-sheet/route.ts', 'utf8')
const worldRoute = readFileSync('src/app/api/artist/generate-world/route.ts', 'utf8')

const refs = new Map([
  ['character:rt', 'https://example.test/comic-refs/rt.jpg'],
  ['location:moon_base', 'https://example.test/comic-refs/base.jpg'],
])

describe('자동 초안 첫 묶음 뒤에 그리는 그림도 원작 칸을 쓴다 (2026-12-21 First Woman 시험)', () => {
  // 왜: 자동 초안은 처음 몇 장만 서버가 그리고 나머지는 Artist 화면이 이어 그린다. 시험 작품에서 인물 9명 중 6명,
  //   배경 17곳 중 14곳이 이 길로 그려져 원작 칸 없이 나왔다(RT 로봇이 원작과 다른 사람형 로봇으로 그려짐).
  it('만화 작품에서 인물의 첫 시트를 그릴 때는 그 인물이 나온 원작 칸을 참고 그림으로 넣는다', () => {
    expect(firstDrawComicRef(refs, 'character', 'rt', false)).toBe('https://example.test/comic-refs/rt.jpg')
    expect(sheetRoute).toContain("firstDrawComicRef(await readComicRefs(projectId), 'character', characterId, false)")
  })

  // 왜: 시트가 이미 있으면 그 시트가 정체성 기준이다. 다시 그리기 버튼은 이번 고침의 범위가 아니다(지금 그대로).
  it('이미 그린 인물이나 장소를 다시 그릴 때는 원작 칸을 새로 넣지 않는다', () => {
    expect(firstDrawComicRef(refs, 'character', 'rt', true)).toBeNull()
    expect(firstDrawComicRef(refs, 'location', 'moon_base', true)).toBeNull()
  })

  // 왜: 사용자가 직접 올린 사진은 사람이 고른 기준이라 원작 칸보다 앞선다. 정상 경로 고정.
  it('사람이 올린 사진이 있으면 원작 칸 대신 그 사진을 쓴다', () => {
    expect(sheetRoute).toMatch(/const sourceImageUrl = typeof appearance\.derived_from_url === 'string' && appearance\.derived_from_url\s*\?\s*\(appearance\.derived_from_url as string\)\s*:\s*firstSheet/)
  })

  // 왜: 배경도 자동 초안 첫 3곳 뒤로는 화면이 이어 그려, 원작 칸을 못 받았다.
  it('만화 작품에서 배경의 첫 그림을 그릴 때는 그 장소가 나온 원작 칸을 참고 그림으로 넣는다', () => {
    expect(firstDrawComicRef(refs, 'location', 'moon_base', false)).toBe('https://example.test/comic-refs/base.jpg')
    expect(worldRoute).toContain("firstDrawComicRef(await readComicRefs(projectId), 'location', locationId, false)")
    expect(worldRoute).toContain('placeRef && !(await currentWideShot(projectId, locationId)) ? locationComicReference(null, placeRef)')
  })

  // 왜: 만화가 아닌 작품에는 원작 칸 기록이 없다. 그 작품들의 그림 입력은 바뀌면 안 된다(오너 "기존 흐름 영향 X").
  it('만화가 아닌 작품은 원작 칸이 없어 참고 그림이 지금과 같다', () => {
    expect(firstDrawComicRef(new Map(), 'character', 'rt', false)).toBeNull()
    expect(firstDrawComicRef(new Map(), 'location', 'moon_base', false)).toBeNull()
  })
})
