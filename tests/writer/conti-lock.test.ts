// Storyboard 가 열린 프로젝트의 Writer 콘티 샷 창 · 대사 탭 · 머리가 보기만 되는지와 잠그는 조건을 검사한다(오너 2026-12-02 "storyboard 넘어오면 writer에서 수정 못 하게 막아줘. (producer가 잠긴 것처럼)")
import { createElement, type ComponentType, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const data = vi.hoisted(() => ({
  locale: 'ko' as 'ko' | 'en',
  project: { projectId: 'p1', currentStage: 'conti', reachedStage: 'writer' } as Record<string, unknown>,
  path: '/studio/conti',
  writer: {
    sceneManifest: {
      scenes: [{ sceneId: 'sc_01', location: 'hall', timeOfDay: 'night', mood: '' }],
      characters: [{ characterId: 'mina', name: '미나' }],
      locations: [{ locationId: 'hall', name: '복도' }],
    },
    shots: [] as Array<Record<string, unknown>>,
    loadProject: vi.fn(),
    updateShot: vi.fn(),
  },
}))
vi.mock('@/stores/project-store', () => ({ useProjectStore: Object.assign((select: (s: unknown) => unknown) => select(data.project), { getState: () => data.project }) }))
vi.mock('@/stores/writer-store', () => ({
  useWriterStore: Object.assign((select: (s: unknown) => unknown) => select(data.writer), { getState: () => data.writer }),
  flushShotSave: vi.fn(async () => {}),
}))
vi.mock('@/stores/locale-store', () => ({ useLocaleStore: Object.assign((select: (s: unknown) => unknown) => select({ locale: data.locale }), { getState: () => ({ locale: data.locale }) }) }))
vi.mock('@/stores/global-chat-store', () => ({ useGlobalChatStore: Object.assign((select: (s: unknown) => unknown) => select({ handoffConfirm: null, loading: false, directorHandoff: null }), { getState: () => ({ requestNextStep: vi.fn() }) }) }))
vi.mock('next/navigation', () => ({ usePathname: () => data.path, useRouter: () => ({ push: () => {} }) }))
vi.mock('@/lib/i18n', async () => {
  const { translate } = await import('@/lib/i18n/translate')
  return { translate, useLocale: () => data.locale, useT: () => (text: string, params?: Record<string, string | number>) => translate(data.locale, text, params) }
})
vi.mock('@/hooks/use-guarded-action', () => ({ useGuardedAction: () => ({ run: vi.fn(), locked: false }) }))
vi.mock('@/features/writer/writer-tabs', () => ({ WriterTabs: () => null }))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() } }))
// 창은 열려 있을 때 내용을 그대로 그린다(정적 렌더에는 창 겉껍데기가 없다 — real-dialog-lines 와 같은 방법).
vi.mock('@/components/ui/dialog', async () => {
  const { createElement: h } = await import('react')
  type Props = { children?: ReactNode; className?: string; open?: boolean }
  const plain = (tag: string) => ({ children, className }: Props) => h(tag, { className }, children)
  return {
    Dialog: ({ open, children }: Props) => (open ? children : null),
    DialogContent: ({ children, className }: Props) => h('div', { className }, children),
    DialogHeader: plain('div'),
    DialogFooter: plain('div'),
    DialogTitle: plain('h2'),
    DialogDescription: plain('p'),
  }
})

import { contiLockedAt } from '@/lib/stage-gate'
import { StoryboardShotDialog } from '@/features/writer/storyboard-shot-dialog'
import { DialogueView } from '@/features/writer/dialogue-view'
import { WriterHeader } from '@/features/writer/writer-header'
import { translate } from '@/lib/i18n/translate'
import type { StageId } from '@/types'

// 이 시험을 위해 지은 샷 — 미나가 한 줄, 내레이션이 한 줄, 세 장 러프가 다 있다.
const panel = { url: 'https://x/s.png', status: 'completed', errorMessage: null, generatedAt: 1, frames: { start: 'https://x/s.png', direction: 'https://x/d.png', end: 'https://x/e.png' } }
const SHOT = {
  shotId: 'sh_01_01', sceneId: 'sc_01', sortOrder: 0, shotType: 'MS', actionDescription: '미나가 문을 연다', characters: ['mina'], durationSeconds: 4,
  generationMethod: 'T2V', camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }, lighting: { position: 'front', brightness: 50, colorTemp: 5000 },
  dialogueLines: [{ characterId: 'mina', text: '가자.', emotion: '', delivery: '', durationHint: 1 }, { characterId: null, text: '밤이었다.', emotion: '', delivery: '', durationHint: 1 }],
  roughStoryboard: panel,
}
const LOCK_NOTICE = 'This project has moved on to Storyboard, so the rough storyboard is confirmed. You can view and export it, but not change it. Edit dialogue and add shots in Storyboard or Director.'
const SHOT_VIEW_NOTE = 'The rough storyboard is confirmed, so you can view this shot but not change it.'
const shotDialog = (readOnly: boolean) =>
  renderToStaticMarkup(createElement(StoryboardShotDialog, { shotId: SHOT.shotId, panel: panel as never, onOpenChange: () => {}, readOnly }))
// 대사 탭은 붙은 화면 단계를 props 로 받는다(작업 공간이 주소로 정해 넘긴다).
const dialogueTab = (stage: 'conti' | 'writer') => renderToStaticMarkup(createElement(DialogueView as ComponentType<{ stage: 'conti' | 'writer' }>, { stage }))

beforeEach(() => {
  data.locale = 'ko'
  data.path = '/studio/conti'
  data.project = { projectId: 'p1', currentStage: 'conti', reachedStage: 'writer' }
  data.writer.shots = [structuredClone(SHOT)]
})

describe('언제 Writer 콘티가 잠기는가', () => {
  // 왜(리드 기준 "도달 단계 ≥ writer"): Storyboard 가 한 번이라도 열렸으면 실사 · 영상이 그 콘티로 만들어진다 — 예전 흐름 프로젝트도 Storyboard 를 열었으면 같다.
  it('도달 단계가 Storyboard 이상이면 Writer 콘티가 잠기고, 그 전이면 잠기지 않는다', () => {
    const locked = (['entry', 'producer', 'conti', 'artist', 'writer', 'director', 'editor'] as StageId[]).filter((stage) => contiLockedAt(stage))
    expect(locked).toEqual(['writer', 'director', 'editor'])
    expect(contiLockedAt(null)).toBe(false)
  })
})

describe('잠긴 콘티의 샷 창', () => {
  // 왜(오너 "producer 처럼"): 카드를 눌러 내용은 확인하되 바꾸지는 못하게 — 고치면 Storyboard 실사 · Director 영상과 어긋난다.
  it('Storyboard 가 열린 프로젝트의 콘티 샷 창은 보기만 된다 — 이야기 · 대사 · 샷 타입 · 길이 · 세 장을 보이고 고치기 · 다시 그리기 단추는 없다', () => {
    const html = shotDialog(true)
    expect(html).toContain(translate('ko', SHOT_VIEW_NOTE))
    for (const shown of ['미나가 문을 연다', '가자.', '밤이었다.', '미나', '내레이션', 'MS', '4초', 'data-testid="rough-frames-still"']) expect(html, shown).toContain(shown)
    // 고치는 칸 · 단추가 없다: 이야기 칸, 대사 칸 · 줄 더하기 · 빼기, 샷 타입 고르기, 길이 단추, 다시 그리기.
    for (const gone of ['data-testid="shot-edit-story"', '<input', '<textarea', 'shot-edit-apply-start', '이 장만 다시 만들기', '연출만 다시 만들기', 'aria-label="삭제"', 'aria-label="짧게"', 'aria-label="길게"', '시작 고치기']) {
      expect(html, gone).not.toContain(gone)
    }
  })

  // 왜: 정상 경로 고정 — Storyboard 가 아직 열리지 않은 콘티는 지금처럼 샷 창에서 고친다.
  it('아직 Storyboard 가 열리지 않은 콘티의 샷 창은 지금처럼 고친다', () => {
    const html = shotDialog(false)
    expect(html).toContain('data-testid="shot-edit-story"')
    expect(html).toContain('shot-edit-apply-start')
    expect(html).not.toContain(translate('ko', SHOT_VIEW_NOTE))
  })
})

describe('잠긴 콘티의 대사 탭', () => {
  // 왜(오너 11/27 "대사의 경우 director까지도 수정할 수 있게"): 대사는 Storyboard · Director 에서 고친다 — 잠긴 Writer 대사 탭은 읽기만.
  it('Storyboard 가 열린 프로젝트의 콘티 대사 탭은 줄을 눌러 고칠 수 없고 [대사 만들기]가 없다', () => {
    const html = dialogueTab('conti')
    expect(html).toContain('가자.')
    expect(html).not.toContain('role="button"')
    expect(html).not.toContain('대사 생성')
    expect(html).not.toContain('대사 재생성')
    expect(html).not.toContain('샷 1 고치기 창 열기')
    expect(html).not.toContain('대사를 누르면 그 자리에서 고칠 수 있어요')
  })

  // 왜: 정상 경로 고정 — 같은 대사 탭을 쓰는 Storyboard 는 Storyboard 가 열려 있어도 지금처럼 줄을 눌러 고친다.
  it('Storyboard 대사 탭은 지금처럼 줄을 눌러 고친다', () => {
    data.path = '/studio/writer'
    data.project = { projectId: 'p1', currentStage: 'writer', reachedStage: 'writer' }
    const html = dialogueTab('writer')
    expect(html).toMatch(/role="button"[^>]*data-testid="dialogue-line"|data-testid="dialogue-line"[^>]*role="button"/)
  })

  // 왜: 정상 경로 고정 — Storyboard 가 아직 열리지 않은 콘티의 대사 탭은 지금처럼 고친다.
  it('아직 Storyboard 가 열리지 않은 콘티의 대사 탭은 지금처럼 줄을 눌러 고치고 [대사 만들기]가 있다', () => {
    data.project = { projectId: 'p1', currentStage: 'conti', reachedStage: 'artist' }
    const html = dialogueTab('conti')
    expect(html).toMatch(/role="button"[^>]*data-testid="dialogue-line"|data-testid="dialogue-line"[^>]*role="button"/)
    expect(html).toContain('대사 재생성')
  })
})

describe('잠긴 콘티의 머리', () => {
  // 왜(산문 잠금과 같은 모양): 왜 못 고치는지와 어디서 고치는지를 알린다 — 오너의 검수 표면은 이 문장이다.
  it('Storyboard 가 열린 프로젝트의 콘티 머리는 "확정" 꼬리표와 잠금 안내를 보인다', () => {
    const ko = renderToStaticMarkup(createElement(WriterHeader, { locked: true }))
    expect(ko).toContain('data-testid="conti-locked-banner"')
    expect(ko).toContain(translate('ko', LOCK_NOTICE))
    expect(ko).toContain('확정')
    data.locale = 'en'
    const en = renderToStaticMarkup(createElement(WriterHeader, { locked: true }))
    expect(en).toContain('This project has moved on to Storyboard, so the rough storyboard is confirmed.')
    expect(translate('ko', LOCK_NOTICE)).not.toBe(LOCK_NOTICE)
    for (const text of [translate('ko', LOCK_NOTICE), LOCK_NOTICE, translate('ko', SHOT_VIEW_NOTE)]) expect(text).not.toContain('—')
  })

  // 왜: 정상 경로 고정 — 잠기지 않은 콘티 머리에는 잠금 안내가 없다.
  it('아직 Storyboard 가 열리지 않은 콘티 머리에는 잠금 안내가 없다', () => {
    const html = renderToStaticMarkup(createElement(WriterHeader, {}))
    expect(html).not.toContain('conti-locked-banner')
  })
})
