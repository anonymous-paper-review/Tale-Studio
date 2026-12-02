// Storyboard 보드에서 샷을 더하는지 — 보드 머리 [+ 샷 추가]가 콘티와 같은 창 · 저장을 쓰고 스토리를 적어야 더하며, 더한 샷은 저장이 끝난 뒤 Storyboard 가 이어 그리는지 검사한다(오너 2026-12-02 "storyboard에서도 샷 추가 가능하게" · 리드)
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand/vanilla'

// 화면 함수를 직접 부른다(브라우저 없이) — conti-board-mount.test.ts 와 같은 방식: 훅은 자리 순서대로 값을 지키고, 효과는 바뀐 deps 만 다시 돈다.
const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  dirty: false,
  effects: [] as Array<{ effect: () => void | (() => void); deps?: readonly unknown[] }>,
  mounted: [] as Array<{ deps?: readonly unknown[]; cleanup: void | (() => void) } | undefined>,
}))
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>()
  const same = (a?: readonly unknown[], b?: readonly unknown[]) => !!a && !!b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
  const memo = (factory: () => unknown, deps?: readonly unknown[]) => {
    const slot = hooks.cursor++
    const prev = hooks.slots[slot] as { deps?: readonly unknown[]; value: unknown } | undefined
    if (prev && same(prev.deps, deps)) return prev.value
    const value = factory()
    hooks.slots[slot] = { deps, value }
    return value
  }
  const effect = (run: () => void | (() => void), deps?: readonly unknown[]) => { hooks.effects.push({ effect: run, deps }) }
  return {
    ...react,
    useState: (initial: unknown) => {
      const slot = hooks.cursor++
      if (!(slot in hooks.slots)) hooks.slots[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      return [hooks.slots[slot], (value: unknown) => {
        const next = typeof value === 'function' ? (value as (prev: unknown) => unknown)(hooks.slots[slot]) : value
        if (Object.is(next, hooks.slots[slot])) return
        hooks.slots[slot] = next
        hooks.dirty = true
      }]
    },
    useRef: (initial: unknown) => {
      const slot = hooks.cursor++
      if (!(slot in hooks.slots)) hooks.slots[slot] = { current: initial }
      return hooks.slots[slot]
    },
    useCallback: (callback: unknown, deps?: readonly unknown[]) => memo(() => callback, deps),
    useMemo: (factory: () => unknown, deps?: readonly unknown[]) => memo(factory, deps),
    useEffect: effect,
    useLayoutEffect: effect,
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
    useDebugValue: () => {},
    useId: () => ':add:',
  }
})

// 상점(zustand)은 리액트 없이 고른 값을 돌려준다 — conti-board-mount.test.ts 와 같다.
vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla')
  const create = (initializer?: StateCreator<unknown>) => {
    if (!initializer) return create
    const store = createStore(initializer)
    return Object.assign((selector?: (state: unknown) => unknown) => (selector ? selector(store.getState()) : store.getState()), store)
  }
  return { create }
})

const data = vi.hoisted(() => ({
  demo: false,
  // 샷 더하기 창이 읽는 보드 — 씬 하나(미나가 나온다) · 샷 하나.
  writer: {
    sceneManifest: { scenes: [{ sceneId: 'sc_01', sortOrder: 0, location: 'hall', timeOfDay: 'night', mood: '', narrativeSummary: '정류장', originalTextQuote: '', charactersPresent: ['mina'], estimatedDurationSeconds: 5 }], characters: [{ characterId: 'mina', name: '미나' }], locations: [] },
    shots: [{ shotId: 'sh_01_01', sceneId: 'sc_01', sortOrder: 0, actionDescription: '미나가 돌아본다' }],
    addShot: async () => null,
    addScene: async () => null,
    loadProject: async () => {},
  },
  fills: [] as string[],
  listeners: new Set<(event: { projectId: string; shotId: string; origin: string; saved: Promise<boolean> }) => void>(),
}))
vi.mock('@/lib/demo/context', async (original) => ({ ...(await original<typeof import('@/lib/demo/context')>()), isDemoSession: () => data.demo }))
vi.mock('@/lib/i18n', async () => {
  const { translate } = await import('@/lib/i18n/translate')
  return { translate, useLocale: () => 'ko', useT: () => (text: string, params?: Record<string, string | number>) => translate('ko', text, params) }
})
// Storyboard 이어 그리기 — 서버 요청 대신 몇 번 보냈는지만 센다. 빠진 샷 고르기 · 시작 규칙은 진짜.
vi.mock('@/lib/storyboard/rough-fill', async (original) => ({
  ...(await original<typeof import('@/lib/storyboard/rough-fill')>()),
  fillMissingRoughs: async (projectId: string) => { data.fills.push(projectId) },
}))
vi.mock('@/lib/storyboard/rough-fill-store', () => ({ useRoughFillStore: (select: (s: unknown) => unknown) => select({ running: false }) }))
vi.mock('@/lib/writer/use-writer-status', () => ({ useWriterStatus: () => ({ status: null }) }))
vi.mock('@/lib/shots-cache', () => ({ invalidateShots: vi.fn(async () => {}) }))
vi.mock('@/stores/writer-store', () => ({
  useWriterStore: Object.assign((select: (s: unknown) => unknown) => select(data.writer), { getState: () => data.writer }),
  onShotAdded: (listener: (event: { projectId: string; shotId: string; origin: string; saved: Promise<boolean> }) => void) => {
    data.listeners.add(listener)
    return () => data.listeners.delete(listener)
  },
}))

import { StoryboardAddShot } from '@/features/storyboard/add-shot'
import { AddItemDialog } from '@/features/writer/add-item-dialog'
import { useStoryboardRoughFill } from '@/features/storyboard/use-rough-fill'
import { addItemReady } from '@/lib/writer/add-item-ready'
import { translate } from '@/lib/i18n/translate'

type Element = ReactElement<Record<string, unknown>>
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elements(node.props.children as ReactNode)]
}
function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children)
  return ''
}
const same = (a?: readonly unknown[], b?: readonly unknown[]) => !!a && !!b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
/** 부품 · 훅을 그려 붙인다 — 바뀐 deps 의 효과만 다시 돌고, 그 사이 상태가 바뀌면 가라앉을 때까지 다시 그린다. 마지막 결과를 돌려준다. */
function commit<T>(render: () => T): T {
  let out: T
  for (let pass = 0; pass < 10; pass++) {
    hooks.dirty = false
    hooks.cursor = 0
    hooks.effects = []
    out = render()
    hooks.effects.forEach(({ effect, deps }, index) => {
      const prev = hooks.mounted[index]
      if (prev && same(prev.deps, deps)) return
      if (typeof prev?.cleanup === 'function') prev.cleanup()
      hooks.mounted[index] = { deps, cleanup: effect() }
    })
    if (!hooks.dirty) return out!
  }
  throw new Error('kept re-rendering')
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

// 이 시험을 위해 지은 보드 — 샷 a 는 콘티 그림이 있고, 샷 new 는 방금 더해 콘티 그림이 아직 없다(스토리는 있다).
const rough = { url: 'https://x/a.png', status: 'completed', frames: { start: 's', direction: 'd', end: 'e' } }
const shots = [
  { shotId: 'a', roughStoryboard: rough, actionDescription: '미나가 돌아본다' },
  { shotId: 'new', roughStoryboard: undefined, actionDescription: '버스가 선다' },
] as never
const fill = () => useStoryboardRoughFill({ projectId: 'p1', shots, roughDrawing: new Set(), activeJobs: [], locale: 'ko' })

beforeEach(() => {
  hooks.slots = []
  hooks.mounted = []
  data.demo = false
  data.fills = []
  data.listeners.clear()
})

describe('Storyboard 보드의 [+ 샷 추가]', () => {
  // 왜(오너 "storyboard에서도 샷 추가 가능하게"): Storyboard 가 열리면 콘티가 잠겨 Storyboard 단계에서 샷을 더하는 곳이 채팅뿐이었다 —
  //   콘티에서 사라진 [+ 샷 추가]를 같은 창(어디에 · 스토리 · 크기 · 연출) · 같은 저장으로 Storyboard 보드에 둔다(리드).
  //   잠긴 Writer 에는 이야기를 적을 곳이 없어 스토리를 적어야 더한다(리드 결정 (a)와 같은 결).
  it('Storyboard 보드의 [+ 샷 추가]를 누르면 콘티와 같은 샷 더하기 창이 스토리를 적어야 더하는 모양으로 열린다', () => {
    let tree = elements(commit(() => StoryboardAddShot()))
    const button = tree.find((node) => node.props['data-testid'] === 'storyboard-add-shot')
    expect(textOf(button)).toBe('샷 추가')
    expect(tree.some((node) => node.type === AddItemDialog)).toBe(false)
    ;(button!.props.onClick as () => void)()
    tree = elements(commit(() => StoryboardAddShot()))
    const dialog = tree.find((node) => node.type === AddItemDialog)
    expect(dialog?.props).toMatchObject({ open: true, mode: 'shot', contextSceneId: null, requireStory: true })
    // [+ 씬 추가]는 두지 않는다(오너는 샷만).
    expect(tree.map(textOf).join(' ')).not.toContain('씬 추가')
    // 창을 닫으면 내려간다.
    ;(dialog!.props.onOpenChange as (open: boolean) => void)(false)
    expect(elements(commit(() => StoryboardAddShot())).some((node) => node.type === AddItemDialog)).toBe(false)
  })

  // 왜(혼자 정한 것): 공유 보기에서는 저장이 되지 않는다(writer-store addShot 이 공유 보기를 건너뛴다) — 눌러도 아무 일이 없는 단추를 두지 않는다.
  it('공유 보기에서는 Storyboard 보드에 [+ 샷 추가]가 없다', () => {
    data.demo = true
    expect(elements(commit(() => StoryboardAddShot()))).toEqual([])
  })
})

describe('샷 더하기 창의 [샷 추가] 단추', () => {
  // 왜: 이야기 없이 더한 샷은 콘티 그림을 그리지 못하고(서버가 건너뛴다), 잠긴 Writer 에서는 나중에 이야기를 적을 곳도 없다.
  it('Storyboard 의 샷 더하기 창은 자리를 골라도 스토리를 적기 전에는 [샷 추가]가 꺼져 있고, 스토리를 적어야 더할 수 있다고 알린다', () => {
    expect(addItemReady({ placed: true, submitting: false, mode: 'shot', requireStory: true, story: '  ' })).toBe(false)
    expect(addItemReady({ placed: true, submitting: false, mode: 'shot', requireStory: true, story: '버스가 선다' })).toBe(true)
    expect(addItemReady({ placed: false, submitting: false, mode: 'shot', requireStory: true, story: '버스가 선다' })).toBe(false)
    const key = 'Adding the shot draws its rough from the story right away. Write the story first to add it.'
    expect(translate('ko', key)).toBe('샷을 더하면 스토리로 러프를 바로 그려요. 스토리를 적어야 더할 수 있어요.')
    expect(translate('ko', 'Write the story on the right to add it.')).toBe('오른쪽에 스토리를 적으면 더할 수 있어요.')
  })

  // 왜: 잠긴 Writer 에는 더한 뒤 등장인물을 고칠 곳이 없다 — Storyboard 창이 "추가 후 조정 가능"이라고 하면 거짓이다(콘티 창은 지금 말 그대로).
  it('Storyboard 의 샷 더하기 창은 씬에서 물려받는 등장인물을 보이되 더한 뒤 고칠 수 있다고 하지 않는다', () => {
    const open = (requireStory: boolean) => {
      hooks.slots = []
      hooks.mounted = []
      const render = () => AddItemDialog({ open: true, mode: 'shot', contextSceneId: null, onOpenChange: () => {}, requireStory })
      const gap = elements(commit(render)).find((node) => typeof node.props.onToggle === 'function')
      ;(gap!.props.onToggle as (gap: unknown) => void)(gap!.props.gap)
      return elements(commit(render)).map(textOf).join(' ')
    }
    const storyboard = open(true)
    expect(storyboard).toContain('미나')
    expect(storyboard).toContain('(씬에서 상속)')
    expect(storyboard).not.toContain('추가 후 조정 가능')
    expect(open(false)).toContain('(씬에서 상속, 추가 후 조정 가능)')
  })

  // 왜(통합 확인 w-qa 찾은 것 1): 씬 등장 목록에 소품이 섞인 프로젝트에서 창의 등장 줄이 "미나, umbrella (씬에서 상속)"으로 보였는데,
  //   저장되는 샷은 사람만 물려받는다(w1202 A). 창도 저장과 같은 함수로 사람만 이름으로 보인다 — 콘티 · Storyboard 두 창 모두.
  //   인물 표가 비어 사람을 가를 수 없으면 저장처럼 씬 등장 목록 그대로 보인다.
  it('샷 더하기 창의 등장 줄은 저장과 같은 규칙으로 씬 등장 목록 중 사람만 이름으로 보이고, 인물 표가 비면 씬 등장 목록 그대로 보인다', () => {
    const manifest = data.writer.sceneManifest as { scenes: Array<{ charactersPresent: string[] }>; characters: unknown[] }
    const original = structuredClone(manifest)
    const open = (requireStory: boolean) => {
      hooks.slots = []
      hooks.mounted = []
      const render = () => AddItemDialog({ open: true, mode: 'shot', contextSceneId: null, onOpenChange: () => {}, requireStory })
      const gap = elements(commit(render)).find((node) => typeof node.props.onToggle === 'function')
      ;(gap!.props.onToggle as (gap: unknown) => void)(gap!.props.gap)
      return elements(commit(render)).map(textOf).join(' ')
    }
    try {
      manifest.scenes[0].charactersPresent = ['mina', 'umbrella']
      for (const requireStory of [true, false]) {
        const text = open(requireStory)
        expect(text).toContain('미나')
        expect(text).not.toContain('umbrella')
      }
      manifest.characters = []
      expect(open(true)).toContain('mina, umbrella')
    } finally {
      manifest.scenes[0].charactersPresent = original.scenes[0].charactersPresent
      manifest.characters = original.characters
    }
  })

  // 왜: 정상 경로 고정 — 콘티(잠기기 전)는 지금처럼 자리만 고르면 스토리 없이도 더하고, 나중에 샷 창에서 스토리를 적는다.
  it('콘티의 샷 더하기 창은 지금처럼 자리만 고르면 스토리 없이도 더한다', () => {
    expect(addItemReady({ placed: true, submitting: false, mode: 'shot', requireStory: false, story: '' })).toBe(true)
    expect(addItemReady({ placed: true, submitting: true, mode: 'shot', requireStory: false, story: '' })).toBe(false)
  })
})

describe('더한 샷의 콘티 그림', () => {
  // 왜(리드 "더한 샷은 지금처럼 Storyboard 보드가 러프를 저절로 그린다"): 샷은 저장 전에 화면에 먼저 들어간다 — 그 순간 이어 그리기가 보내면
  //   서버에는 아직 그 샷이 없어 건너뛰고(특히 중간에 넣어 뒤 번호를 미는 동안), 이 화면은 한 번 맡긴 샷을 다시 맡지 않아 그리지 않은 채 남았다.
  it('더한 샷이 저장되면 Storyboard 이어 그리기가 그 샷을 다시 맡는다 — 화면에 먼저 넣은 순간 서버가 못 보고 건너뛰었어도', async () => {
    commit(fill)
    expect(data.fills).toEqual(['p1'])
    // 같은 화면에서 다시 그려도 이미 맡긴 샷은 다시 보내지 않는다(지금 규칙).
    commit(fill)
    expect(data.fills).toEqual(['p1'])
    for (const listener of data.listeners) listener({ projectId: 'p1', shotId: 'new', origin: 'board', saved: Promise.resolve(true) })
    await settle()
    commit(fill)
    expect(data.fills).toEqual(['p1', 'p1'])
  })

  // 왜: 정상 경로 고정 — 저장하지 못한 샷(되돌림)이나 다른 프로젝트의 샷 때문에 이어 그리기를 다시 보내지 않는다.
  it('저장하지 못한 샷이나 다른 프로젝트에 더한 샷은 다시 맡지 않는다', async () => {
    commit(fill)
    for (const listener of data.listeners) {
      listener({ projectId: 'p1', shotId: 'new', origin: 'board', saved: Promise.resolve(false) })
      listener({ projectId: 'p2', shotId: 'new', origin: 'board', saved: Promise.resolve(true) })
    }
    await settle()
    commit(fill)
    expect(data.fills).toEqual(['p1'])
  })
})
