// 모습 추가 창 — [모습 추가하고 이미지 만들기]를 누르면 모습이 저장되는 대로 창이 닫히고 그림은 뒤에서 그린다. 창의 내용은 늘 그 창을 연 카드의 것이다 (오너 2026-12-01 Artist 줄)
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand/vanilla'

// 창 · 카드 부품을 함수로 불러 그 안의 요소(입력칸 · 단추 · 그림 자리)를 보고 누른다 — artist/history-cards 와 같은 방식(React 훅을 꾸민다).
//   부품마다 훅 칸을 따로 둔다(창과 카드를 번갈아 그린다). 칸을 바꾸는 함수는 그 부품의 칸을 기억한다(저장이 늦게 끝나도 제 창을 바꾼다).
//   layout effect 는 그리는 자리에서 바로 돈다.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0 }))
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useCallback: (callback: unknown) => callback,
  useMemo: (factory: () => unknown) => factory(),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  useDebugValue: () => {},
  useState: (initial: unknown) => {
    const slots = hooks.slots
    const slot = hooks.cursor++
    if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial
    return [slots[slot], (value: unknown) => { slots[slot] = typeof value === 'function' ? (value as (prev: unknown) => unknown)(slots[slot]) : value }]
  },
  useRef: (initial: unknown) => {
    const slot = hooks.cursor++
    if (!(slot in hooks.slots)) hooks.slots[slot] = { current: initial }
    return hooks.slots[slot]
  },
  useEffect: () => {},
  useLayoutEffect: (effect: () => void) => { effect() },
  useId: () => `id-${hooks.cursor++}`,
}))
vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla')
  const create = (initializer?: StateCreator<unknown>) => {
    if (!initializer) return create
    const store = createStore(initializer)
    return Object.assign((selector?: (state: unknown) => unknown) =>
      selector ? selector(store.getState()) : store.getState(), store)
  }
  return { create }
})

const mocks = vi.hoisted(() => ({
  poll: vi.fn(),
  quotaNotice: vi.fn(),
  rows: {} as Record<string, unknown[]>,
  single: {} as Record<string, unknown>,
}))
vi.mock('@/lib/demo/context', () => ({ isDemoSession: () => false }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn(), message: vi.fn() }) }))
vi.mock('@/lib/chat-persistence', () => ({ saveChatMessage: vi.fn(), saveChatTrace: vi.fn(), saveChatTracePatch: vi.fn(), loadLatestChatTrace: vi.fn() }))
vi.mock('@/lib/generation-notify', () => ({
  notifyGenerationComplete: vi.fn(),
  notifyGenerationFailed: vi.fn(),
  notifyGenerationFailure: vi.fn(),
  notifyBatchSummary: vi.fn(),
  notifyGenerationGaveUp: vi.fn(),
}))
vi.mock('@/lib/generation-jobs-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/generation-jobs-client')>()),
  pollGenerationJob: mocks.poll,
}))
vi.mock('@/lib/generation-quota-toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/generation-quota-toast')>()),
  notifyIfQuotaExceeded: mocks.quotaNotice,
}))
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      for (const name of ['select', 'eq', 'in', 'order', 'limit', 'update', 'is', 'insert', 'upsert']) q[name] = () => q
      q.then = (resolve: (value: unknown) => unknown) => resolve({ data: mocks.rows[table] ?? [], error: null })
      q.maybeSingle = async () => ({ data: mocks.single[table] ?? null, error: null })
      q.single = q.maybeSingle
      return q
    },
  }),
}))

import { AppearanceCreateDialog } from '@/features/artist/appearance-create-dialog'
import { LocationAppearanceCreateDialog } from '@/features/artist/location-appearance-create-dialog'
import { PropAppearanceCreateDialog } from '@/features/artist/prop-appearance-create-dialog'
import { CharacterPanel } from '@/features/artist/character-panel'
import { resetActionGuard } from '@/lib/action-guard'
import { saveChatMessage } from '@/lib/chat-persistence'
import { propSlotKey } from '@/lib/artist/props'
import { sameCharacterAppearanceSlot, useArtistStore, worldFailureKey } from '@/stores/artist-store'
import { useGlobalChatStore } from '@/stores/global-chat-store'
import { useLocaleStore } from '@/stores/locale-store'
import { useProjectStore } from '@/stores/project-store'
import type { CharacterAsset, PropAsset, SceneManifest, WorldAsset } from '@/types'

type Element = ReactElement<Record<string, unknown>>
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elements(node.props.children as ReactNode)]
}
const named = (name: string) => (node: Element) => typeof node.type === 'function' && node.type.name === name
const instances = new Map<string, unknown[]>()
function render(component: (props: Record<string, unknown>) => ReactNode, props: Record<string, unknown>, instance: string): Element[] {
  const slots = instances.get(instance) ?? []
  instances.set(instance, slots)
  hooks.slots = slots
  hooks.cursor = 0
  return elements(component(props))
}

// ── 화면에 있는 것: 인물 둘 · 배경 둘 · 소품 둘(모두 기본 그림이 있다) ──
const media = (name: string) => `https://media.test/${name}.png`
const person = (characterId: string, name: string): CharacterAsset => ({
  characterId, name, entityType: 'person', views: { main: null, back: null, sideLeft: null, sideRight: null }, viewCandidates: {},
  appearances: [{ appearanceKey: 'current', label: '현재', isDefault: true, narrativeTime: 'present', sheetUrl: media(characterId), portraitUrl: media(`${characterId}-face`), appearance: 'base look', appearanceNative: '기본 모습', viewCandidates: {} }],
} as CharacterAsset)
const place = (locationId: string, name: string): WorldAsset => ({
  locationId, name, sceneId: 'scene-1', wideShot: media(locationId), visualDescription: `the ${locationId}`, visualDescriptionNative: name, candidates: [], appearances: [],
} as WorldAsset)
const thing = (propId: string, name: string): PropAsset => ({
  propId, name, appearance: `the ${propId}`, appearanceNative: name, imageUrl: media(propId), sourceHash: null, origin: 'writer', appearances: [],
} as PropAsset)
const MANIFEST = {
  characters: [],
  locations: [
    { locationId: 'kitchen', name: '주방', visualDescription: 'the kitchen', timeOfDay: 'day', props: [] },
    { locationId: 'floor', name: '주방 바닥', visualDescription: 'the floor', timeOfDay: 'day', props: [] },
  ],
  scenes: [{ sceneId: 'scene-1', location: 'kitchen', timeOfDay: 'day', mood: '', narrativeSummary: '', originalTextQuote: '', charactersPresent: ['liam'], estimatedDurationSeconds: 30 }],
} as unknown as SceneManifest

// ── 서버: 모습 저장 · 그림 접수 · 생성 상태. 모습 저장은 붙잡아 두었다가 놓을 수 있다 ──
type Reply = { ok: boolean; status: number; json: () => Promise<unknown> }
const reply = (body: unknown, status = 200): Reply => ({ ok: status < 400, status, json: async () => body })
const SAVE_URLS = new Set(['/api/artist/character-appearance', '/api/artist/location-appearance', '/api/artist/prop-appearance'])
const KEY_OF: Record<string, string> = { '젊은 시절': 'young', '다친 모습': 'hurt', '늙은 모습': 'old', 겨울: 'winter', '녹슨 모습': 'rusty' }
let posts: Array<{ url: string; body: Record<string, unknown> }>
let holdSaves: boolean
let saveError: string | null
let propRefusal: boolean
let waitingSaves: Array<{ url: string; body: Record<string, unknown>; settle: (r: Reply) => void }>
let jobs: Map<string, { resolve: (url: string) => void; reject: (error: Error) => void }>

function savedReply(url: string, body: Record<string, unknown>): Reply {
  const appearanceKey = KEY_OF[String(body.label)] ?? 'look'
  if (url === '/api/artist/character-appearance') return reply({ ok: true, characterId: body.characterId, appearanceKey, label: body.label, narrativeTime: body.narrativeTime, appearance: `EN ${body.appearance}`, appearanceNative: body.appearance })
  if (url === '/api/artist/location-appearance') return reply({ ok: true, locationId: body.locationId, appearanceKey, label: body.label, narrativeTime: body.narrativeTime, visualDescription: `EN ${body.visualDescription}`, visualDescriptionNative: body.visualDescription })
  return reply({ ok: true, propId: body.propId, appearanceKey, label: body.label, narrativeTime: body.narrativeTime, appearance: `EN ${body.appearance}`, appearanceNative: body.appearance })
}
/** 붙잡아 둔 모습 저장 하나를 끝낸다 — error 를 주면 서버가 거절한다. */
function finishSave(error?: string) {
  const waiting = waitingSaves.shift()
  if (!waiting) throw new Error('no save is waiting')
  waiting.settle(error ? reply({ error }, 500) : savedReply(waiting.url, waiting.body))
}
const postsTo = (url: string) => posts.filter((post) => post.url === url)
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0)) }

// ── 창 하나를 연다 · 쓴다 · 누른다 · 닫는다 ──
type Kind = 'character' | 'background' | 'prop'
const KINDS: Kind[] = ['character', 'background', 'prop']
const DIALOG = { character: AppearanceCreateDialog, background: LocationAppearanceCreateDialog, prop: PropAppearanceCreateDialog }
const TARGET = { character: 'charId', background: 'locationId', prop: 'propId' } as const
const FIRST = { character: 'liam', background: 'kitchen', prop: 'watch' } as const
const SECOND = { character: 'dispatcher', background: 'floor', prop: 'phone' } as const
const LOOK: Record<Kind, readonly [string, string]> = { character: ['젊은 시절', '스무 살 무렵, 짧은 머리'], background: ['겨울', '눈이 쌓인 저녁의 주방'], prop: ['녹슨 모습', '녹이 슨 같은 시계'] }
const KEY = { character: 'young', background: 'winter', prop: 'rusty' } as const
const JOB = { character: 'sheet:liam:young', background: 'world:kitchen:winter', prop: 'prop:watch:rusty' } as const
const SAVE_URL = { character: '/api/artist/character-appearance', background: '/api/artist/location-appearance', prop: '/api/artist/prop-appearance' } as const

function popup(kind: Kind) {
  const onClose = vi.fn()
  let target: string | null = null
  const tree = () => render(DIALOG[kind] as never, { [TARGET[kind]]: target, onClose }, `popup:${kind}`)
  const find = (pick: (node: Element) => boolean) => tree().find(pick)
  // 창의 단추는 [모습 추가하고 이미지 만들기] 하나뿐이다(시점 고르기는 그냥 button).
  const submit = () => find(named('Button'))!
  const api = {
    onClose,
    /** 카드의 [+ 모습 추가] — 그 카드로 창을 연다. null 은 닫힘(✕ · Esc · 바깥 누르기 · 저장 뒤 닫기). */
    open(id: string | null) { target = id; tree(); return api },
    close() { return api.open(null) },
    type(label: string, text: string) {
      ;(find(named('Input'))!.props.onChange as (e: unknown) => void)({ target: { value: label } })
      ;(find(named('Textarea'))!.props.onChange as (e: unknown) => void)({ target: { value: text } })
      return api
    },
    /** 지금 보이는 단추를 누른다. */
    press() { (submit().props.onClick as () => void)(); return api },
    /** 화면이 다시 그려지기 전의 단추(앞서 그린 것)를 누른다 — 두 번 누르기 · 연타. */
    staleButton() { const button = submit(); return () => (button.props.onClick as () => void)() },
    get label() { return find(named('Input'))!.props.value },
    get text() { return find(named('Textarea'))!.props.value },
    get busy() { return submit().props['aria-busy'] === true },
    get disabled() { return submit().props.disabled === true },
    get error() { return (find((node) => node.props.role === 'alert')?.props.children as string | undefined) ?? null },
  }
  return api
}

/** 그 모습 칸이 그리는 중인가(카드가 보는 그 값). */
function drawing(kind: Kind, id: string = FIRST[kind]) {
  const state = useArtistStore.getState()
  if (kind === 'character') return state.generatingViews.some((slot) => sameCharacterAppearanceSlot(slot, id, KEY.character, 'main'))
  if (kind === 'background') return state.generatingLocations.includes(worldFailureKey(id, KEY.background))
  return state.generatingProps.includes(propSlotKey(id, KEY.prop))
}
/** 그 모습 칸의 그림. */
function lookImage(kind: Kind, id: string = FIRST[kind]) {
  const state = useArtistStore.getState()
  if (kind === 'character') return state.characterAssets.find((c) => c.characterId === id)?.appearances.find((a) => a.appearanceKey === KEY.character)?.sheetUrl ?? null
  if (kind === 'background') return state.worldAssets.find((w) => w.locationId === id)?.appearances?.find((a) => a.appearanceKey === KEY.background)?.wideShot ?? null
  return state.propAssets.find((p) => p.propId === id)?.appearances?.find((a) => a.appearanceKey === KEY.prop)?.imageUrl ?? null
}
const looksOf = (characterId: string) => useArtistStore.getState().characterAssets.find((c) => c.characterId === characterId)?.appearances.map((a) => a.appearanceKey)

beforeEach(() => {
  instances.clear()
  resetActionGuard()
  vi.clearAllMocks()
  posts = []
  holdSaves = false
  saveError = null
  propRefusal = false
  waitingSaves = []
  jobs = new Map()
  mocks.rows = {}
  mocks.single = {}
  mocks.quotaNotice.mockReturnValue(false)
  mocks.poll.mockImplementation((jobId: string) => new Promise<string>((resolve, reject) => { jobs.set(jobId, { resolve, reject }) }))
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
    if (init?.method && init.method !== 'GET') posts.push({ url, body })
    if (SAVE_URLS.has(url)) {
      if (saveError) return reply({ error: saveError }, 500)
      if (holdSaves) return new Promise<Reply>((resolve) => { waitingSaves.push({ url, body, settle: resolve }) })
      return savedReply(url, body)
    }
    if (url === '/api/artist/generate-sheet') return reply({ ok: true, jobId: `sheet:${body.characterId}:${body.appearanceKey}`, status: 'queued' })
    if (url === '/api/artist/generate-world') return reply({ ok: true, jobId: `world:${body.locationId}:${body.appearanceKey}`, status: 'queued' })
    if (url === '/api/artist/generate-prop') {
      return propRefusal
        ? reply({ error: 'Too many images are being made at once', code: 'quota_exceeded', scope: 'user' }, 429)
        : reply({ ok: true, jobId: `prop:${body.propId}:${body.appearanceKey}`, status: 'queued' })
    }
    if (url.startsWith('/api/artist/generation-status')) return reply({ failures: [], queuedMain: [], worldFailures: [], queuedWorld: [], propFailures: [], queuedProps: [] })
    throw new Error(`Unexpected request: ${url}`)
  }))
  useLocaleStore.setState({ locale: 'ko' })
  useProjectStore.setState({ projectId: 'project-1', currentStage: 'artist' } as never)
  useGlobalChatStore.getState().reset()
  useArtistStore.setState({
    sceneManifest: MANIFEST,
    characterAssets: [person('liam', '리암'), person('dispatcher', '911 상담원')],
    worldAssets: [place('kitchen', '주방'), place('floor', '주방 바닥')],
    propAssets: [thing('watch', '리암의 은색 시계'), thing('phone', '수민의 휴대폰')],
    selectedCharacterAppearances: {}, selectedLocationAppearances: {}, selectedPropAppearances: {},
    generatingViews: [], generatingLocations: [], generatingProps: [],
    viewFailures: {}, worldFailures: {}, propFailures: {}, contentRefusals: {}, propContentRefusals: {},
    imageProvider: 'fal', error: null,
  } as never)
})

describe('같이 정한 것', () => {
  it('[모습 추가하고 이미지 만들기]를 누르면 그림이 다 될 때까지 기다리지 않고 모습이 저장되는 대로 창이 닫힌다', async () => {
    // 왜: 오너 2026-12-01 "누르면 팝업에서 다른 행동 못 하게 되는데 수정 · 생성하면 팝업 닫히고 큐 돌아서 생성되게" — 인물 · 배경 · 소품 창이 같은 단추다.
    for (const kind of KINDS) {
      const ui = popup(kind).open(FIRST[kind]).type(...LOOK[kind]).press()
      await vi.waitFor(() => expect(ui.onClose, kind).toHaveBeenCalledTimes(1))
      // 창이 닫힐 때 그림은 아직 그리는 중이다(작업은 접수됐고 끝나지 않았다).
      expect(jobs.has(JOB[kind]), kind).toBe(true)
      expect(drawing(kind), kind).toBe(true)
      expect(lookImage(kind), kind).toBeNull()
    }
  })

  it('창이 닫힌 뒤에도 새 모습의 그림은 이어서 그려지고, 다 그리면 그 모습 칸에 들어간다', async () => {
    // 왜: 창을 닫는 것은 기다림만 없앤다 — 그림은 큐(서버 작업)에서 이어 그려져 카드의 그 모습 칸에 들어가야 한다.
    for (const kind of KINDS) {
      const ui = popup(kind).open(FIRST[kind]).type(...LOOK[kind]).press()
      await vi.waitFor(() => expect(ui.onClose, kind).toHaveBeenCalledTimes(1))
      await vi.waitFor(() => expect(jobs.has(JOB[kind]), kind).toBe(true))
      const done = media(`${FIRST[kind]}-${KEY[kind]}`)
      if (kind === 'prop') {
        mocks.single.prop_appearances = { prop_id: 'watch', appearance_key: 'rusty', label: '녹슨 모습', narrative_time: 'past', appearance: 'EN 녹이 슨 같은 시계', appearance_native: '녹이 슨 같은 시계', image_url: done, source_hash: null }
      }
      jobs.get(JOB[kind])!.resolve(done)
      await vi.waitFor(() => expect(lookImage(kind), kind).toBe(done))
      await vi.waitFor(() => expect(drawing(kind), kind).toBe(false))
    }
  })

  it('모습 추가 창을 닫았다가 다른 카드에서 열면 앞 카드에서 쓰던 이름 · 설명 · 진행 표시가 없는 빈 창이 뜬다', async () => {
    // 왜: 오너 "이 상태에서 다른 카드 수정 시 이전 내용이 팝업에도 들어가 있음" — 창 하나를 카드들이 같이 쓰므로 열 때마다 비워야 한다.
    holdSaves = true
    for (const kind of KINDS) {
      const ui = popup(kind).open(FIRST[kind]).type(...LOOK[kind]).press()
      expect(ui.busy, kind).toBe(true)
      ui.close().open(SECOND[kind])
      expect(ui.label, kind).toBe('')
      expect(ui.text, kind).toBe('')
      expect(ui.busy, kind).toBe(false)
      expect(ui.error, kind).toBeNull()
    }
  })

  it('저장하는 동안 창을 닫고 다른 카드의 창을 열어도, 앞 저장이 끝날 때 새 창을 닫거나 비우지 않는다', async () => {
    // 왜: 지금은 앞 카드의 저장 · 그림이 끝나는 순간 다른 카드로 새로 연 창이 저절로 닫히고 글이 지워진다(2026-12-01 개발 서버 재현, 73초 뒤).
    holdSaves = true
    const ui = popup('character').open('liam').type('젊은 시절', '스무 살 무렵, 짧은 머리').press()
    ui.close().open('dispatcher').type('다친 모습', '왼팔에 붕대')
    finishSave()
    await vi.waitFor(() => expect(looksOf('liam')).toEqual(['current', 'young']))
    // 앞 카드의 그림까지 다 그려져도 마찬가지다.
    await vi.waitFor(() => expect(jobs.has('sheet:liam:young')).toBe(true))
    jobs.get('sheet:liam:young')!.resolve(media('liam-young'))
    await settle()
    expect(ui.onClose).not.toHaveBeenCalled()
    expect(ui.label).toBe('다친 모습')
    expect(ui.text).toBe('왼팔에 붕대')
    expect(ui.busy).toBe(false)
  })
})

describe('혼자 정한 것', () => {
  it('모습 저장이 실패하면 창이 그대로 남아 이유를 보이고 쓴 글을 지우지 않는다', async () => {
    // 왜: 저장(이름 · 설명 · 번역)은 몇 초뿐이라 창이 기다려도 막히지 않는다 — 실패했을 때 쓴 글을 다시 쓰지 않게 창을 남긴다.
    saveError = 'Character not found'
    const ui = popup('character').open('liam').type('젊은 시절', '스무 살 무렵, 짧은 머리').press()
    await vi.waitFor(() => expect(ui.error).toBe('Character not found'))
    expect(ui.onClose).not.toHaveBeenCalled()
    expect(ui.label).toBe('젊은 시절')
    expect(ui.text).toBe('스무 살 무렵, 짧은 머리')
    expect(ui.busy).toBe(false)
    expect(ui.disabled).toBe(false)
    expect(postsTo('/api/artist/generate-sheet')).toHaveLength(0)
  })

  it('인물 카드에서 모습을 추가하면 카드가 새 모습 칸으로 옮겨 그리는 중을 보인다', async () => {
    // 왜: 배경 · 소품 카드는 이미 새 모습 칸으로 옮긴다 — 인물 카드만 기본 모습에 머물러 그리는 중이 보이지 않았다(창이 닫히면 볼 곳이 카드뿐이다).
    const ui = popup('character').open('liam').type('젊은 시절', '스무 살 무렵, 짧은 머리').press()
    await vi.waitFor(() => expect(ui.onClose).toHaveBeenCalledTimes(1))
    const card = render(CharacterPanel as never, { columns: 2 }, 'panel')
    const chip = (label: string) => card.find((node) => node.type === 'button' && node.props.children === label)!
    expect(chip('젊은 시절').props['aria-pressed']).toBe(true)
    const liamPicture = card.filter(named('ImagePlaceholder'))[0]
    expect(liamPicture.props).toMatchObject({ imageUrl: null, generating: true })
    // 다른 인물 카드는 제 기본 모습 그대로다.
    expect(card.filter((node) => node.type === 'button' && node.props['aria-pressed'] === true).map((node) => node.props.children)).toEqual(['젊은 시절', '현재'])
  })

  it('채팅 승인으로 만든 인물 모습도 카드가 그 모습 칸으로 옮긴다', async () => {
    // 왜: 배경 모습은 채팅으로 만들어도 카드가 새 모습으로 옮긴다 — 인물만 다르면 채팅으로 만든 모습이 그리는 중인지 카드에서 안 보인다.
    void useArtistStore.getState().createAppearance('liam', '늙은 모습', '흰 머리', 'future', { generate: true, actor: 'chat', onJob: () => {} })
    await vi.waitFor(() => expect(jobs.has('sheet:liam:old')).toBe(true))
    expect(useArtistStore.getState().selectedCharacterAppearances).toEqual({ liam: 'old' })
  })

  it('인물 카드가 보던 모습을 지우면 카드는 기본 모습으로 돌아간다', async () => {
    // 왜: 고른 모습을 스토어가 기억하게 되면서(배경 · 소품과 같다) 지운 모습을 계속 가리키면 카드가 빈 그림이 된다 — 소품 모습 지우기와 같은 규칙.
    const ui = popup('character').open('liam').type('젊은 시절', '스무 살 무렵, 짧은 머리').press()
    await vi.waitFor(() => expect(ui.onClose).toHaveBeenCalledTimes(1))
    await useArtistStore.getState().deleteAppearance('liam', 'young')
    expect(useArtistStore.getState().selectedCharacterAppearances).toEqual({})
    const card = render(CharacterPanel as never, { columns: 2 }, 'panel')
    expect(card.filter((node) => node.type === 'button' && node.props['aria-pressed'] === true).map((node) => node.props.children)).toEqual(['현재', '현재'])
  })

  it('저장하는 동안 창을 닫아도 저장과 그림은 이어지고, 그때 저장이 실패하면 채팅에 알린다', async () => {
    // 왜: 막지 않는 것이 오너 요청이다 — 닫아도 하던 일은 끝까지 가고, 닫힌 창 대신 남는 기록(채팅)이 실패를 말해야 한다.
    holdSaves = true
    const ui = popup('character').open('liam').type('젊은 시절', '스무 살 무렵, 짧은 머리').press()
    ui.close()
    finishSave()
    await vi.waitFor(() => expect(postsTo('/api/artist/generate-sheet').map((post) => post.body.appearanceKey)).toEqual(['young']))
    expect(ui.onClose).not.toHaveBeenCalled()

    ui.open('liam').type('다친 모습', '왼팔에 붕대').press()
    ui.close()
    finishSave('The server is busy')
    await vi.waitFor(() => expect(useGlobalChatStore.getState().messages.map((message) => message.content).join('\n')).toMatch(/⚠.*The server is busy/))
    expect(looksOf('liam')).toEqual(['current', 'young'])
    // 다시 열면 빈 창이다(실패 안내는 창에 남지 않는다).
    ui.open('liam')
    expect([ui.label, ui.text, ui.error, ui.busy]).toEqual(['', '', null, false])
  })

  it('저장 중 다른 프로젝트로 옮기면 앞 프로젝트의 저장 실패를 지금 프로젝트 채팅에 적지 않는다', async () => {
    // 왜: 창을 닫고 바로 다른 프로젝트를 열면 앞 프로젝트의 늦은 실패 안내가 지금 프로젝트의 대화 기록에 남았다(리드 검토 rev-other #3) — 그 모습이 있던 프로젝트가 열려 있을 때만 알린다.
    holdSaves = true
    const ui = popup('character').open('liam').type('젊은 시절', '스무 살 무렵, 짧은 머리').press()
    ui.close()
    useProjectStore.setState({ projectId: 'project-2' } as never)
    useGlobalChatStore.getState().reset()
    finishSave('The server is busy')
    await settle()
    expect(looksOf('liam')).toEqual(['current'])
    expect(useGlobalChatStore.getState().messages.map((message) => message.content).join('\n')).not.toMatch(/The server is busy/)
    expect(vi.mocked(saveChatMessage).mock.calls.flat().join('\n')).not.toMatch(/The server is busy/)
  })

  it('저장 중에 단추를 여러 번 눌러도 모습은 하나만 생기고 그림도 한 번만 그린다', async () => {
    // 왜: 두 번 누르기 · 연타로 같은 모습 둘 · 그림 둘(과금)이 생기지 않게 — 화면이 다시 그려지기 전에 들어온 누름도 막는다.
    holdSaves = true
    const ui = popup('character').open('liam').type('젊은 시절', '스무 살 무렵, 짧은 머리')
    const first = ui.staleButton()
    first()
    first()
    ui.press().press()
    expect(postsTo('/api/artist/character-appearance')).toHaveLength(1)
    finishSave()
    await vi.waitFor(() => expect(ui.onClose).toHaveBeenCalledTimes(1))
    await settle()
    expect(postsTo('/api/artist/character-appearance')).toHaveLength(1)
    expect(postsTo('/api/artist/generate-sheet')).toHaveLength(1)
    expect(looksOf('liam')).toEqual(['current', 'young'])
  })

  it('창을 닫으면 쓰던 글은 버리고, 같은 카드에서 다시 열어도 빈 창이다', () => {
    // 왜: "창의 내용은 그 창을 연 카드의 것"을 가장 단순하게 지킨다 — 닫은 창의 글이 다음 열기로 넘어가지 않는다.
    for (const kind of KINDS) {
      const ui = popup(kind).open(FIRST[kind]).type(...LOOK[kind])
      expect(ui.label, kind).toBe(LOOK[kind][0])
      ui.close().open(FIRST[kind])
      expect([ui.label, ui.text, ui.busy], kind).toEqual(['', '', false])
    }
  })

  it('채팅 승인으로 만드는 모습은 그림이 끝날 때까지 지켜본다', async () => {
    // 왜: 채팅은 승인한 일의 완료 · 실패를 말해야 한다 — 창의 단추만 기다림을 없앤다(이번 요청 밖은 그대로).
    const receipts: string[] = []
    let finished = false
    const run = useArtistStore.getState().createAppearance('liam', '늙은 모습', '흰 머리', 'future', {
      generate: true, actor: 'chat', onJob: (receipt) => receipts.push(receipt.status),
    }).then(() => { finished = true })
    await vi.waitFor(() => expect(jobs.has('sheet:liam:old')).toBe(true))
    await settle()
    expect(finished).toBe(false)
    expect(receipts).toEqual(['queued'])
    jobs.get('sheet:liam:old')!.resolve(media('liam-old'))
    await run
    expect(finished).toBe(true)
    // 돌아왔을 때 그림은 이미 그 모습 칸에 들어가 있다.
    expect(useArtistStore.getState().characterAssets[0].appearances.find((a) => a.appearanceKey === 'old')?.sheetUrl).toBe(media('liam-old'))
  })

  it('사람이 누른 소품 그림이 자리가 없어 거절되면 안내를 띄우고, 자동 이어 그리기는 조용히 멈춘다', async () => {
    // 왜: 창이 바로 닫히므로 안내가 없으면 왜 그리지 않는지 알 수 없다 — 인물 · 배경 그림과 같은 안내. 자동 그리기는 지금처럼 카드 [그리기]로 남긴다.
    propRefusal = true
    mocks.quotaNotice.mockReturnValue(true)
    await expect(useArtistStore.getState().generateProp('watch', 'ui')).resolves.toBe('quota')
    expect(mocks.quotaNotice).toHaveBeenCalledWith(429, expect.objectContaining({ code: 'quota_exceeded' }))
    mocks.quotaNotice.mockClear()
    await expect(useArtistStore.getState().generateProp('phone', 'auto')).resolves.toBe('quota')
    expect(mocks.quotaNotice).not.toHaveBeenCalled()
  })
})
