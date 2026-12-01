// Director 에서 Lumi 가 "샷 N 영상을 만들까요?"라고 되물었을 때 "그대로 해주고 영상 생성해줘"처럼 만들라는 말로 답해도 "응"으로 받아 그 샷 영상을 만든다 (오너 2026-12-01 결정 8)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DirectorNode } from '@/types/director'

const mocks = vi.hoisted(() => ({ run: vi.fn(), balance: { balance: 40 as number | null, mode: 'enforce' as 'enforce' | 'shadow' | 'off', failed: false } }))
vi.mock('@/lib/chat-persistence', () => ({ saveChatMessage: vi.fn(), saveChatTrace: vi.fn(), saveChatTracePatch: vi.fn(), loadLatestChatTrace: vi.fn() }))
vi.mock('@/lib/billing/use-take-balance', () => ({ fetchTakeBalance: vi.fn(async () => mocks.balance), refetchTakeBalance: vi.fn() }))
vi.mock('@/lib/director/video-batch-client', async (importOriginal) => ({ ...await importOriginal<typeof import('@/lib/director/video-batch-client')>(), runVideoBatch: mocks.run }))

import { useGlobalChatStore as chat } from '@/stores/global-chat-store'
import { useProjectStore as project } from '@/stores/project-store'
import { useDirectorCanvasStore as director } from '@/stores/director-store'
import { useWriterStore as writer } from '@/stores/writer-store'
import { useLocaleStore } from '@/stores/locale-store'
import { saysMakeIt } from '@/lib/director/chat-video-targets'
import { isApprovalUtterance } from '@/lib/pending-proposal'

const IMG = (id: string) => ({ status: 'completed', url: `https://media.test/${id}.png`, jobId: null })
function shot(id: string): DirectorNode {
  return { id, type: 'shot', position: { x: 0, y: 0 }, data: { kind: 'shot', label: `w-${id}`, writerShotId: `w-${id}`, derivedPrompt: `base prompt ${id}`, promptOverride: null, camera: { horizontal: 0, vertical: 0, pan: 0, tilt: 0, roll: 0, zoom: 0 }, lighting: { position: 'front', brightness: 50, colorTemp: 5600 }, cameraPreset: { brand: 'arri', focalLength: 35, aperture: 2.8, whiteBalance: 5600 }, provider: 'seedance', durationSeconds: 3, storyboardImage: IMG(id), referenceImages: [], imageInputs: [] } } as unknown as DirectorNode
}
// 보드: 씬 하나에 샷 넷, 모두 이미지가 있고 영상은 없다.
const NODES = () => ['s1', 's2', 's3', 's4'].map(shot)
const reply = (updates: unknown[], text = 'Okay.') => vi.stubGlobal('fetch', vi.fn(async () => Response.json({ reply: text, updates })))
const lastModel = () => chat.getState().messages.filter((m) => m.role === 'model').at(-1)?.content ?? ''
const runShots = () => (mocks.run.mock.calls[0]?.[1] as { shotIds?: string[] } | undefined)?.shotIds
async function startsBatch(_projectId: string, opts?: { shotIds?: readonly string[] }) {
  director.getState().beginVideoBatch(opts?.shotIds?.length ?? 0)
  director.setState({ videoBatchBusy: false })
  return { total: opts?.shotIds?.length ?? 0, started: opts?.shotIds?.length ?? 0, failed: 0 }
}
/** Lumi 가 샷 3 영상 하나를 되묻게 한다 — "Shall I make the video for Shot 3 (5 Takes)? Say yes to start." */
async function askShot3() {
  reply([{ type: 'generateVideos', shotIds: ['s3'] }])
  await chat.getState().sendMessage('영상 하나만 만들어줘')
  expect(lastModel()).toBe('Shall I make the video for Shot 3 (5 Takes)? Say yes to start.')
  expect(mocks.run).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.clearAllMocks()
  chat.getState().reset()
  project.getState().resetProject()
  project.setState({ currentStage: 'director', reachedStage: 'director', projectId: 'p-dir', projectLocale: 'en', projectLocaleLocked: true })
  useLocaleStore.setState({ locale: 'en' })
  writer.setState({ sceneManifest: { scenes: [{ sceneId: 'sc1' }] } as never, shots: ['s1', 's2', 's3', 's4'].map((id) => ({ shotId: `w-${id}`, sceneId: 'sc1' })) as never })
  director.setState({ projectId: 'p-dir', nodes: NODES(), edges: [], selectedNodeId: null, videoBatchBusy: false, realBatchBusy: false })
  mocks.balance = { balance: 40, mode: 'enforce', failed: false }
  mocks.run.mockImplementation(startsBatch)
})
afterEach(() => vi.unstubAllGlobals())

describe('같이 정한 것', () => {
  it('"샷 3 영상을 만들까요?"에 "그대로 해주고 영상 생성해줘"처럼 만들라는 말로 답하면 "응"처럼 그 샷 영상을 만든다', async () => {
    // 왜: 운영 903c010a 12/01 01:19 — 오너가 "그대로 해주고 영상 생성해줘"라고 답했는데 앱이 되묻기를 버리고 "어느 샷의 영상을 만들까요?"라고 다시 물었다(오너 결정 8).
    await askShot3()
    await chat.getState().sendMessage('그대로 해주고 영상 생성해줘')
    expect(runShots()).toEqual(['s3'])
    expect(lastModel()).toBe('Started making videos for Shot 3 · 5 Takes. Progress shows on the line above the cards.')
  })

  it('만들라는 말이라도 물음표가 있으면 시작하지 않고 되묻기를 그대로 둔 채 다시 묻는다', async () => {
    // 왜: 오너 결정 8 "물음표가 있으면 받지 않는다" — "만들어줘?"는 되묻는 말이다(Take 를 쓰는 일이라 분명할 때만). "네?"와 같은 규칙.
    await askShot3()
    await chat.getState().sendMessage('영상 만들어줘?')
    expect(mocks.run).not.toHaveBeenCalled()
    expect(lastModel()).toBe('Shall I start? Please answer yes or no.')
    // 되묻기는 그대로 남아 있어 이제 "응"이면 만든다.
    await chat.getState().sendMessage('응')
    expect(runShots()).toEqual(['s3'])
  })

  it('만들라는 말이라도 "말고"가 있으면 되물은 목록으로 만들지 않는다', async () => {
    // 왜: 오너 결정 8 "'말고'가 있으면 받지 않는다" — "그거 말고 …"는 되물은 것과 다른 부탁이다. 그 말은 지금처럼 Lumi 가 읽는다.
    await askShot3()
    reply([])
    await chat.getState().sendMessage('그거 말고 영상 만들어줘')
    expect(mocks.run).not.toHaveBeenCalled()
  })
})

describe('혼자 정한 것', () => {
  it('되물은 샷이 아닌 번호를 대며 만들라고 하면 "응"이 아니라 새 부탁으로 받는다', async () => {
    // 왜: "샷 2 영상 만들어줘"는 되물은 샷 3 에 대한 대답이 아니다 — 샷 3 을 만들면 말하지 않은 샷에 Take 를 쓴다(오너 11/14 9번).
    await askShot3()
    reply([])
    await chat.getState().sendMessage('샷 2 영상 만들어줘')
    expect(runShots()).not.toEqual(['s3'])
  })

  it('되물은 그 샷 번호를 대며 만들라고 하면 "응"으로 받는다', async () => {
    // 왜: "샷 3 다시 만들어줘"는 되물은 샷 3 을 그대로 만들라는 대답이다.
    await askShot3()
    await chat.getState().sendMessage('샷 3 다시 만들어줘')
    expect(runShots()).toEqual(['s3'])
  })

  it('만들라는 말에 바꿀 점이 붙으면("더 어둡게 해서 만들어줘") "응"이 아니라 새 부탁으로 받는다', async () => {
    // 왜: 바꿀 점을 빼고 그대로 만들면 사람이 말한 것과 다른 영상에 Take 를 쓴다 — 그 말은 지금처럼 Lumi 가 읽는다.
    await askShot3()
    reply([])
    await chat.getState().sendMessage('조명 더 어둡게 해서 만들어줘')
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('만들지 말라는 말은 만들라는 말이 아니다 — "만들지 마"는 만들지 않고, "취소 · 아니"는 지금처럼 "영상은 만들지 않았어요"라고 답한다', async () => {
    // 왜: "만들지 마" · "생성하지 마"에는 만들라는 낱말이 들어 있다 — 부정어가 있으면 받지 않는다.
    await askShot3()
    reply([])
    await chat.getState().sendMessage('영상 만들지 마')
    expect(mocks.run).not.toHaveBeenCalled()
    await askShot3()
    await chat.getState().sendMessage('취소')
    expect(mocks.run).not.toHaveBeenCalled()
    expect(lastModel()).toBe('I did not make any videos.')
  })

  it('영어 화면에서도 "Go ahead and make it" · "generate the video" 같은 만들라는 말을 "yes"로 받는다', async () => {
    // 왜: 되묻는 말이 "Say yes to start."라 영어로도 만들라는 말로 답한다.
    await askShot3()
    await chat.getState().sendMessage('Go ahead and make it')
    expect(runShots()).toEqual(['s3'])
  })

  it('영어로 다시 만들라는 말("make it again" · "remake it" · "redo it" · "regenerate the video")도 한국어 "다시 만들어줘"처럼 "yes"로 받는다', async () => {
    // 왜: 검토(rev-director-r2 1-1) — 한국어 "다시 만들어줘"는 받는데 영어 "make it again" · "remake it"은 받지 않아 같은 대답이 화면 언어에 따라 갈렸다.
    await askShot3()
    await chat.getState().sendMessage('make it again')
    expect(runShots()).toEqual(['s3'])
    const asked = new Set([3])
    for (const said of ['다시 만들어줘', 'make it again', 'remake it', 'redo it', 'regenerate the video', 'Remake shot 3', 'please redo it now', 'make the video again']) {
      expect(saysMakeIt(said, asked), said).toBe(true)
    }
    // 물음표 · 부정어 · 범위를 바꾸는 말 · 다른 샷 · 바꿀 점 · 만드는 낱말이 없는 말은 여전히 받지 않는다.
    for (const said of ['make it again?', "don't remake it", 'remake them all', 'regenerate shot 2', 'remake it darker', 'again']) {
      expect(saysMakeIt(said, asked), said).toBe(false)
    }
  })

  it('만들라는 말을 받는 것은 Director 영상 되묻기에서만이다 — 다른 확인(Take 카드 등)은 지금처럼 승인 말만 받는다', async () => {
    // 왜: 오너 결정 8 은 영상 되묻기 한 곳이다. 확인 카드의 승인 낱말까지 넓히면 사람이 고르지 않은 카드가 승인될 수 있다.
    expect(isApprovalUtterance('그대로 해주고 영상 생성해줘')).toBe(false)
    expect(isApprovalUtterance('좋아')).toBe(true)
  })

  it('만들라는 말로 받는 범위 — 만드는 낱말이 있고, 나머지는 "그대로 · 영상 · 그 샷 번호"처럼 뜻을 바꾸지 않는 말뿐일 때', () => {
    // 왜: 받는 말을 낱말 목록으로 좁혀 두면 바꿀 점 · 다른 샷이 섞인 부탁을 "응"으로 잘못 받지 않는다(모르는 낱말이 하나라도 있으면 Lumi 가 읽는다).
    const asked = new Set([3])
    for (const said of ['그대로 해주고 영상 생성해줘', '영상 만들어줘', '응 만들어', '바로 진행해 주세요', '그냥 생성해', '만들어 주세요', 'ㄱㄱ', '샷 3 영상 만들어줘', 'make it', 'Generate the video please', 'yes, go ahead and make it', 'start it']) {
      expect(saysMakeIt(said, asked), said).toBe(true)
    }
    // 범위를 바꾸는 말(다 · 모두 · 전부 · all)은 되물은 목록에 대한 대답이 아니다 — "영상 다 다시 만들어줘"는 새 부탁이다.
    for (const said of ['만들어줘?', '그거 말고 만들어줘', '영상 만들지 마', '생성하지 말고 기다려', '샷 2 영상 만들어줘', '더 밝게 만들어줘', '그대로', '좋아요', "don't make it", 'make it darker', 'make shot 2 instead', '', '영상 다 다시 만들어줘', '전부 만들어줘', 'make them all']) {
      expect(saysMakeIt(said, asked), said).toBe(false)
    }
  })
})
