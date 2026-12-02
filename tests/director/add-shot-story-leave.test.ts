// Director 화면이 내려가면 [+ 샷] · 우클릭 [샷 추가]의 이야기 창을 닫는지 검사한다 (2026-12-02 검토 뒤 고침)
import { describe, expect, it, vi } from 'vitest'

// 화면에 붙이는 대신 효과(useEffect)만 받아 두고, 붙을 때 · 내려갈 때를 손으로 돌린다(대사 탭 시험과 같은 흉내).
const effects = vi.hoisted(() => ({ list: [] as Array<() => void | (() => void)> }))
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffect: (effect: () => void | (() => void)) => { effects.list.push(effect) },
}))

import { useCloseDirectorShotStoryOnLeave, useDirectorShotStoryStore } from '@/lib/director/add-scene-shot'

describe('이야기 창은 Director 화면이 내려가면 닫힌다', () => {
  // 왜: 창을 연 채 뒤로 가기 등으로 Director 를 떠나면 창 상태가 남아, 다음에 Director 를 열 때 창이 저절로 떴다(다른 프로젝트여도).
  //   붙을 때는 닫지 않는다 — 창은 화면이 붙은 뒤 사람이 단추를 눌러 연다.
  it('Director 화면이 내려가면 열린 이야기 창을 닫는다', () => {
    useDirectorShotStoryStore.getState().open('dn_scene')
    useCloseDirectorShotStoryOnLeave()
    const cleanup = effects.list.at(-1)?.()
    expect(useDirectorShotStoryStore.getState().sceneNodeId).toBe('dn_scene')
    if (typeof cleanup === 'function') cleanup()
    expect(useDirectorShotStoryStore.getState().sceneNodeId).toBeNull()
  })
})
