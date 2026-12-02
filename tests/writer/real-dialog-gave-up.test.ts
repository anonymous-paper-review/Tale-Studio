// Storyboard 샷 팝업이 반복 실패로 멈춘 샷을 그리는 중 · 저절로 그림이라 하지 않고 멈춘 까닭과 Writer 콘티 카드의 [패널 생성]을 알리는지 검사한다(검토 rev-w-lock 중간 1 · 리드 2026-12-02)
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
  // Storyboard 이어 그리기 — 보낸 샷(pending) · 반복 실패로 멈춘 샷(gaveUp) · 도는 중(running).
  fill: { projectId: 'p1', pending: {} as Record<string, true>, gaveUp: {} as Record<string, true>, running: false },
}))
vi.mock('@/lib/storyboard/rough-fill-store', async (original) => {
  const actual = await original<typeof import('@/lib/storyboard/rough-fill-store')>()
  return {
    ...actual,
    useRoughFillStore: Object.assign((select: (s: unknown) => unknown) => select(data.fill), { getState: () => data.fill }),
    useRoughFillPending: (projectId: string | null) => actual.roughFillPendingOf(data.fill, projectId),
    useRoughFillGaveUp: (projectId: string | null) => actual.roughFillGaveUpOf(data.fill, projectId),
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

// 이 시험을 위해 지은 샷 — g 는 콘티 그림이 없고 이야기가 있으며 서버가 반복 실패로 멈춘 샷이다.
const dialog = (shotId: string) => renderToStaticMarkup(createElement(RealShotDialog, { shotId, onOpenChange: () => {} }))
const STOPPED = "Drawing stopped after repeated failures. Press Generate panel on this shot's card in Writer's rough storyboard."

beforeEach(() => {
  data.locale = 'ko'
  data.demo = false
  data.rows = []
  data.fill = { projectId: 'p1', pending: {}, gaveUp: { g: true }, running: true }
  data.writer.shots = [
    { shotId: 'g', sceneId: 's1', shotType: 'MS', durationSeconds: 4, actionDescription: '우산을 접는다', roughStoryboard: null, dialogueLines: [] },
  ]
})

describe('반복 실패로 멈춘 샷의 Storyboard 샷 팝업', () => {
  // 왜(검토 rev-w-lock 중간 1): 서버는 멈춘 샷을 건너뛴다 — 이어 그리기가 돌아도 "그리는 중"이 아니고, 이 화면이 저절로 그리지도 않는다.
  //   카드와 같은 말로 멈춘 까닭과 다시 그리는 곳(Writer 콘티의 그 카드 — 잠긴 콘티에서는 [패널 생성])을 알린다.
  it('Storyboard 샷 팝업은 반복 실패로 멈춘 샷이면 이어 그리기가 돌아도 그리는 중이라 하지 않고 멈춘 까닭과 Writer 콘티 카드의 [패널 생성]을 알린다', () => {
    const html = dialog('g')
    expect(html).toContain('여러 번 실패해 그리기를 멈췄어요. Writer 콘티에서 이 샷 카드의 [패널 생성]을 눌러 주세요.')
    expect(html).not.toContain('콘티 그림을 그리고 있어요')
    expect(html).not.toContain(translate('ko', 'Storyboard draws it automatically while this screen is open.'))
    data.locale = 'en'
    expect(dialog('g')).toContain(STOPPED.replace(/'/g, '&#x27;'))
  })
})
