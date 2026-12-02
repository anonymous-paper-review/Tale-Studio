// Storyboard 샷 팝업이 콘티 그림 없는 샷을 그리러 Writer 로 보내지 않고 그리는 중 · 저절로 그림 · 이야기 없음을 사실대로 말하는지 검사한다(w-live 찾은 것 1 · 리드 2026-12-02)
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const data = vi.hoisted(() => ({
  locale: 'ko' as 'ko' | 'en',
  demo: false,
  /** 팝업이 그린 대사 줄(DialogueLineRow)의 props — 정적 그리기에는 누르기가 없어 시험이 대신 부른다. */
  rows: [] as Array<Record<string, unknown>>,
  saves: [] as Array<{ shotId: string; lines: unknown }>,
  escape: null as null | ((event: unknown) => void),
  project: { projectId: 'p1' },
  writer: {
    sceneManifest: { scenes: [{ sceneId: 's1', location: '', timeOfDay: '' }], characters: [{ characterId: 'mina', name: '미나' }], locations: [] },
    shots: [] as Array<Record<string, unknown>>,
  },
  images: { projectId: 'p1', images: {} as Record<string, unknown> },
  // Storyboard 이어 그리기 — 보낸 샷(pending)과 도는 중(running).
  fill: { projectId: 'p1', pending: {} as Record<string, true>, running: false },
}))
vi.mock('@/lib/storyboard/rough-fill-store', async (original) => {
  const actual = await original<typeof import('@/lib/storyboard/rough-fill-store')>()
  return {
    ...actual,
    useRoughFillStore: Object.assign((select: (s: unknown) => unknown) => select(data.fill), { getState: () => data.fill }),
    useRoughFillPending: (projectId: string | null) => actual.roughFillPendingOf(data.fill, projectId),
  }
})
vi.mock('@/stores/project-store', () => ({ useProjectStore: Object.assign((select: (s: unknown) => unknown) => select(data.project), { getState: () => data.project }) }))
vi.mock('@/stores/writer-store', () => ({ useWriterStore: Object.assign((select: (s: unknown) => unknown) => select(data.writer), { getState: () => data.writer }) }))
vi.mock('@/lib/demo/context', async (original) => ({ ...(await original<typeof import('@/lib/demo/context')>()), isDemoSession: () => data.demo }))
// 저장은 대사 탭과 같은 길(dialogue-line-save) — 무엇을 저장하려 했는지만 받는다.
vi.mock('@/features/writer/dialogue-line-save', async (original) => ({
  ...(await original<typeof import('@/features/writer/dialogue-line-save')>()),
  saveShotDialogue: async (shotId: string, lines: unknown) => { data.saves.push({ shotId, lines }) },
}))
vi.mock('@/features/writer/dialogue-line-row', async (original) => {
  const real = await original<typeof import('@/features/writer/dialogue-line-row')>()
  const { createElement: h } = await import('react')
  return { ...real, DialogueLineRow: (props: Parameters<typeof real.DialogueLineRow>[0]) => { data.rows.push(props as unknown as Record<string, unknown>); return h(real.DialogueLineRow, props) } }
})
vi.mock('@/lib/storyboard/real-images-store', () => ({ useStoryboardRealImages: Object.assign((select: (s: unknown) => unknown) => select(data.images), { getState: () => ({ load: vi.fn(async () => {}) }) }) }))
vi.mock('@/lib/generation-queue', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), useActiveGenerationJobs: () => [] }))
vi.mock('@/stores/global-chat-store', () => ({ useGlobalChatStore: Object.assign(() => null, { getState: () => ({ sendMessage: vi.fn(), loading: false }) }) }))
vi.mock('@/stores/locale-store', () => ({ useLocaleStore: Object.assign((select: (s: unknown) => unknown) => select({ locale: data.locale }), { getState: () => ({ locale: data.locale }) }) }))
vi.mock('@/stores/chat-ui-store', () => ({ useChatUiStore: Object.assign(() => null, { getState: () => ({ setCollapsed: vi.fn() }) }) }))
vi.mock('@/components/lumi/lumi', () => ({ Lumi: () => null }))
vi.mock('@/lib/i18n', async () => {
  const { translate } = await import('@/lib/i18n/translate')
  return { translate, useLocale: () => data.locale, useT: () => (text: string, params?: Record<string, string | number>) => translate(data.locale, text, params) }
})
// 창은 열려 있을 때 내용을 그대로 그린다(정적 렌더에는 창 겉껍데기가 없다 — real-dialog · real-arrow-dialog 와 같은 방법).
vi.mock('@/components/ui/dialog', async () => {
  const { createElement: h } = await import('react')
  type Props = { children?: ReactNode; className?: string; open?: boolean }
  const plain = (tag: string) => ({ children, className }: Props) => h(tag, { className }, children)
  return {
    Dialog: ({ open, children }: Props) => (open ? children : null),
    // 창 닫기의 Esc 처리를 받아 둔다 — 시험이 Esc 를 대신 누른다.
    DialogContent: ({ children, className, onEscapeKeyDown }: Props & { onEscapeKeyDown?: (event: unknown) => void }) => {
      data.escape = onEscapeKeyDown ?? null
      return h('div', { className }, children)
    },
    DialogHeader: plain('div'),
    DialogFooter: plain('div'),
    DialogTitle: plain('h2'),
    DialogDescription: plain('p'),
  }
})

import { RealShotDialog } from '@/features/storyboard/real-shot-dialog'
import { translate } from '@/lib/i18n/translate'

// 이 시험을 위해 지은 샷 — n 은 콘티 그림이 없고 이야기가 있다, e 는 콘티 그림도 이야기도 없다.
const dialog = (shotId: string) => renderToStaticMarkup(createElement(RealShotDialog, { shotId, onOpenChange: () => {} }))
const AUTO = 'Storyboard draws it automatically while this screen is open.'

beforeEach(() => {
  data.locale = 'ko'
  data.demo = false
  data.rows = []
  data.fill = { projectId: 'p1', pending: {}, running: false }
  data.writer.shots = [
    { shotId: 'n', sceneId: 's1', shotType: 'MS', durationSeconds: 4, actionDescription: '버스가 선다', roughStoryboard: null, dialogueLines: [] },
    { shotId: 'e', sceneId: 's1', shotType: 'MS', durationSeconds: 4, actionDescription: '', roughStoryboard: null, dialogueLines: [] },
  ]
})

describe('콘티 그림이 없는 Storyboard 샷 팝업', () => {
  // 왜(리드 2026-12-02): Storyboard 화면이 있으면 Writer 콘티는 늘 잠겨 있다 — 그리러 Writer 로 보내지 않는다.
  it('Storyboard 샷 팝업은 콘티 그림이 없으면 Writer 로 보내지 않고 이 화면을 열어 두면 저절로 그린다고 말한다', () => {
    const html = dialog('n')
    expect(html).toContain(translate('ko', AUTO))
    expect(html).not.toMatch(/Writer 콘티에서 그린|Draw it in Writer/)
  })

  // 왜(w-live 찾은 것 1): 이어 그리기가 서버에 고르게 보낸 동안(설계 10초 남짓)에도 그리는 중인데 "없어요"만 보였다.
  it('Storyboard 샷 팝업은 그 샷 콘티 그림을 그리는 중이면 그리는 중이라고 말한다', () => {
    data.fill = { projectId: 'p1', pending: {}, running: true }
    const html = dialog('n')
    expect(html).toContain('콘티 그림을 그리고 있어요')
    expect(html).not.toContain(translate('ko', AUTO))
  })

  // 왜: 이야기가 빈 샷은 그리지 못한다 — 잠긴 콘티 카드와 같은 말.
  it('Storyboard 샷 팝업은 이야기가 빈 샷이면 그릴 수 없다고 말한다', () => {
    const html = dialog('e')
    expect(html).toContain('이야기가 없는 샷이라 그릴 수 없어요.')
    expect(html).not.toContain(translate('ko', AUTO))
  })
})
