// Editor 에서 샷을 열면 그 샷의 소리 메모(만화 효과음)가 보인다 (2026-12-20 오너 "editor 단계에 볼 수 있는 메모가 있어야")
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  ;(globalThis as { window?: unknown }).window = globalThis
  return { projectId: 'project-sound-memo' as string | null }
})
vi.mock('@/stores/project-store', () => ({
  useProjectStore: Object.assign((pick: (s: { projectId: string | null }) => unknown) => pick({ projectId: mocks.projectId }), {
    getState: () => ({ projectId: mocks.projectId }),
  }),
}))

import { useEditorStore } from '@/stores/editor-store'
import { useLocaleStore } from '@/stores/locale-store'
import { SourceMonitor } from '@/features/editor/source-monitor'
import type { Shot } from '@/types'

const shot = (shotId: string, soundCues?: string[]): Shot =>
  ({ shotId, sceneId: 'sc_1', shotType: 'MS', actionDescription: '', characters: [], durationSeconds: 3, generationMethod: 'T2V', dialogueLines: [], camera: {}, lighting: {}, referenceImageUrl: null, ...(soundCues ? { soundCues } : {}) }) as unknown as Shot
function html(el: ReturnType<typeof createElement>) {
  for (const store of [useLocaleStore, useEditorStore] as Array<{ getState: () => object; getInitialState: () => object }>) Object.assign(store.getInitialState(), store.getState())
  return renderToStaticMarkup(el)
}

beforeEach(() => useLocaleStore.setState({ locale: 'ko' }))
afterEach(() => useLocaleStore.setState({ locale: 'en' }))

describe('Editor 소리 메모', () => {
  it('Editor 에서 연 샷에 소리 메모가 있으면 효과음 메모로 보인다', () => {
    // 왜: 오너 결정 — 효과음은 Editor 에서 소리를 입힐 때 볼 수 있어야 한다.
    useEditorStore.setState({ shots: [shot('shot_1', ['쾅', '끼익'])], videoClips: [] })
    const out = html(createElement(SourceMonitor, { shotId: 'shot_1' }))
    expect(out).toContain('효과음')
    expect(out).toContain('쾅')
    expect(out).toContain('끼익')
  })

  it('소리 메모가 없는 샷은 효과음 메모 줄을 싣지 않는다', () => {
    // 왜: 정상 경로 고정 — 효과음 없는 작품(대부분)의 Editor 화면이 바뀌면 안 된다.
    useEditorStore.setState({ shots: [shot('shot_1')], videoClips: [] })
    expect(html(createElement(SourceMonitor, { shotId: 'shot_1' }))).not.toContain('data-testid="shot-sound-memo"')
  })

  it('Editor 를 열 때 샷에 저장된 소리 메모를 읽어 온다', () => {
    // 왜: 화면이 메모를 그릴 수 있어도 불러오기가 저장 칸을 안 옮기면 늘 비어 보인다.
    expect(readFileSync('src/stores/editor-store.ts', 'utf8')).toMatch(/soundCues:\s*[^\n]*sound_cues/)
  })
})
