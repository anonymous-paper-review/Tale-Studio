// 원작 그대로 쓰는 대본에서는 인물 카드의 변화 · 동기가 비어 있어도 콘티로 넘기기를 막지 않는다 (2026-12-20 좀비 웹툰 QA)
import { describe, expect, it } from 'vitest'
import { evaluateProducerGate, type BackgroundSource, type CastMember } from '@/lib/producer-gate'
import type { ProjectSettings } from '@/types'

const settings = { playtime: 1200, genre: 'horror', subGenre: '', format: 'horizontal_16:9', tone: [], targetEmotion: [], dialogueLanguage: 'ko' } as unknown as ProjectSettings
const background: BackgroundSource = { localId: 'b1', name: '거실', visualDescription: '어두운 거실', purpose: '사건이 시작되는 곳' } as BackgroundSource
// 채팅이 대본을 보고 새로 만든 인물 카드 — 이름 · 외모만 있고 변화 · 동기는 비어 있다.
const neighbor = { localId: 'c1', entityType: 'person', name: '이웃 할머니', appearance: '흰 머리, 카디건', origin: 'producer' } as unknown as CastMember
const gateOf = (preserveScript: boolean | null) =>
  evaluateProducerGate({ settings, storyReady: true, cast: [neighbor], backgrounds: [background], styleAnchorKey: 'custom_x', preserveScript, locale: 'ko' })

describe('원작 그대로 쓰는 대본의 인물 빈 칸', () => {
  it('원작 그대로 쓰는 대본이면 인물의 변화 · 동기가 비어 있어도 넘기기를 막지 않고 채우면 좋은 것으로만 알린다', () => {
    // 왜: 2026-12-20 좀비 웹툰 — 채팅이 대본에서 찾은 인물(Mrs. Clements)을 카드로 더했는데 변화 · 동기가 비어
    //   산문을 확정(잠금)한 뒤 씬 · 샷 나누기가 막혔다. 잠긴 카드는 채팅도 못 고쳐 끝까지 갈 길이 없었다.
    //   대본이 이미 정해져 있어 변화 · 동기로 이야기를 새로 짓지 않는다.
    const gate = gateOf(true)
    expect(gate.canHandoff).toBe(true)
    expect(gate.softMissing.map((i) => i.field)).toEqual(expect.arrayContaining(['cast:c1:arc', 'cast:c1:want']))
  })

  it('이야기를 새로 짓는 작품이면 지금처럼 인물의 변화 · 동기가 비면 넘기기를 막는다', () => {
    // 정상 경로 고정 — 각색 · 창작은 변화 · 동기가 이야기의 뼈대라 비우고 넘기지 않는다.
    const gate = gateOf(null)
    expect(gate.canHandoff).toBe(false)
    expect(gate.hardMissing.map((i) => i.field)).toEqual(expect.arrayContaining(['cast:c1:arc', 'cast:c1:want']))
  })

  it('원작 그대로 쓰는 대본이어도 인물의 외모가 비면 넘기기를 막는다', () => {
    // 왜: 외모는 인물 그림을 그리는 데 꼭 필요하다 — 대본 그대로여도 빠지면 그림을 못 그린다.
    const gate = evaluateProducerGate({ settings, storyReady: true, cast: [{ ...neighbor, appearance: '' } as CastMember], backgrounds: [background], styleAnchorKey: 'custom_x', preserveScript: true, locale: 'ko' })
    expect(gate.hardMissing.map((i) => i.field)).toContain('cast:c1:appearance')
  })
})
