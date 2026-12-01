// 그림을 아직 그리지 않은 Artist 에 들어오면 채팅 첫 안내는 컨셉이 준비됐다고 하지 않고 [이미지 만들기]를 누르라고 한다 (오너 2026-12-01 · 운영 903c010a 제보)
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/chat-persistence', () => ({ saveChatMessage: vi.fn(), saveChatTrace: vi.fn(), saveChatTracePatch: vi.fn(), loadLatestChatTrace: vi.fn() }))

import { ARTIST_BRIEF_TEXT, artistBriefCounts, artistBriefFor, artistBriefPhaseKnown, artistBriefText, offerArtistBrief } from '@/lib/artist/brief'
import { artistPhase } from '@/lib/artist/breakdown'
import { translate } from '@/lib/i18n/translate'
import { KO } from '@/lib/i18n/messages-ko'
import { useGlobalChatStore } from '@/stores/global-chat-store'
import { useProjectStore } from '@/stores/project-store'

const tKo = (text: string, params?: Record<string, string | number>) => translate('ko', text, params)
const tEn = (text: string, params?: Record<string, string | number>) => translate('en', text, params)
const COUNTS = { count: 3, worldCount: 2 }
const artistLines = () => useGlobalChatStore.getState().messages.filter((m) => m.stage === 'artist').map((m) => m.content)
const OLD_BRIEF = translate('ko', ARTIST_BRIEF_TEXT, COUNTS)
/** 화면이 지금 첫 안내로 지은 글(컨셉 · 수) — 말할 때가 되면 화면이 artistBriefText 로 짓는다. */
const CONCEPTS = artistBriefText(tKo, COUNTS)
const BUTTON_KO = `[${KO['Make images']}]`

// ── Artist 화면을 바로 열었을 때(새로 고침 · 목록 · 다른 브라우저) 화면이 그 순간 고르는 첫 안내 — page.tsx 와 같은 순서:
//   단계(artistPhase) → 단계가 확인됐나(Writer 상태 · 그림 상태를 읽었다) → 안내 글. 샷이 나뉜 프로젝트(새 흐름)다.
type Screen = {
  /** Writer 진행 상태 — 아직 못 읽었으면 null. */
  status: { started: boolean; pipeline_completed?: boolean } | null
  /** 그림 작업 기록이 있었나 — 생성 상태를 아직 못 읽었으면 null. */
  imagesStarted: boolean | null
  /** 생성 상태를 읽은 때 — 못 읽었으면 null. */
  serverDrawCheckedAt: number | null
  anyImage: boolean
  drawing: boolean
  /** Storyboard 를 이미 열었나(도달 단계) — 단계 확인 전에는 저장된 단계(Artist)로 짐작한다. */
  storyboardOpened?: boolean
  /** 이 프로젝트의 단계 확인(verifyWriterGate)이 끝났나 — 주지 않으면 끝난 것으로 본다. */
  stageChecked?: boolean
}
const DESIGNED = { started: true, pipeline_completed: true }
const PEOPLE = [{ entityType: 'person' as const }, { entityType: 'person' as const }, { entityType: 'person' as const }]
const PLACES = [{}, {}]
function screenBrief(screen: Screen): string | null {
  const shotCount = 3
  const phase = artistPhase({ proseLocked: true, draftRun: false, status: screen.status, hasAssets: true, artistCompleted: screen.storyboardOpened ?? false, shotsExist: shotCount > 0, imagesStarted: screen.imagesStarted, anyImage: screen.anyImage, drawing: screen.drawing, allDrawn: false })
  const imageStateKnown = screen.imagesStarted !== null || screen.serverDrawCheckedAt !== null
  const briefPhaseKnown = artistBriefPhaseKnown({ writerStatus: screen.status, shotsExist: shotCount > 0, imageStateKnown, stageChecked: screen.stageChecked ?? true })
  const briefCounts = artistBriefCounts({ ready: true, phase, characters: PEOPLE, worlds: PLACES })
  return briefPhaseKnown ? artistBriefFor(tKo, { phase, concepts: briefCounts ? artistBriefText(tKo, briefCounts) : null, anyImage: screen.anyImage }) : null
}
/** 화면이 바뀔 때마다 첫 안내를 다시 고르고, 한 번 마치면(true) 그 화면에서는 더 고르지 않는다(page.tsx 의 artistBriefedRef). */
function openArtist(...screens: Screen[]) {
  for (const screen of screens) if (offerArtistBrief('project-qa', screenBrief(screen))) return
}
/** Artist 화면(page.tsx)이 위와 같은 순서로 고르는지 — 단계가 확인된 뒤에만 첫 안내 글을 짓는다. */
function expectScreenWaitsForPhase() {
  const page = readFileSync('src/app/studio/artist/page.tsx', 'utf8')
  expect(page).toMatch(/const briefPhaseKnown = artistBriefPhaseKnown\(\{ writerStatus, shotsExist: shotCount > 0, imageStateKnown, stageChecked: writerGateChecked \}\)/)
  expect(page).toMatch(/const writerGateChecked = useWriterGateChecked\(projectId\)/)
  expect(page).toMatch(/const artistBriefContent = briefPhaseKnown \? artistBriefFor\(/)
}

beforeEach(() => {
  useGlobalChatStore.getState().reset()
  useGlobalChatStore.setState({ messagesLoadedProjectId: 'project-qa' })
  useProjectStore.setState({ projectId: 'project-qa', currentStage: 'artist', reachedStage: 'artist' })
})
afterEach(() => useGlobalChatStore.getState().reset())

describe('같이 정한 것', () => {
  it('Artist에 들어왔는데 그림이 아직 없으면, 채팅은 컨셉이 준비됐다고 하지 않고 [이미지 만들기]를 누르라고 안내한다', () => {
    // 왜: 운영 903c010a "artist 생성이 안 됨" — 11/27 흐름부터 Artist 는 [이미지 만들기]를 기다리는데 첫 안내가 "컨셉을 준비했어요 … 고치고 싶은 인물이나 배경을 알려주세요"라고 해 다 된 것처럼 들렸다.
    const content = artistBriefFor(tKo, { phase: 'ready', concepts: CONCEPTS, anyImage: false })!
    expect(offerArtistBrief('project-qa', content)).toBe(true)
    expect(artistLines()).toEqual([content])
    expect(content).toContain(BUTTON_KO)
    expect(content.startsWith('아직 그림이 없어요.')).toBe(true)
    expect(content).not.toMatch(/컨셉을 준비/)
    // 영어 화면도 같은 말(단추 이름은 화면 글자 그대로).
    const english = artistBriefFor(tEn, { phase: 'ready', concepts: CONCEPTS, anyImage: false })!
    expect(english).toContain(`Press ${'Make images'}`)
    expect(english).not.toMatch(/concepts ready/)
    // Artist 화면이 화면 단계(그림을 기다림)와 그림 유무를 넘겨 이 문장을 고른다.
    const page = readFileSync('src/app/studio/artist/page.tsx', 'utf8')
    expect(page).toMatch(/artistBriefFor\(t, \{ phase, concepts: briefCounts \? artistBriefText\(t, briefCounts\) : null, anyImage: anyArtistImage \}\)/)
  })
})

describe('혼자 정한 것', () => {
  it('그림이 일부만 있고 [이미지 만들기]를 기다리면, 남은 그림을 [이미지 만들기]로 그리라고 안내한다', () => {
    // 왜: 올린 그림(레퍼런스)이 카드에 보이는데 "아직 그림이 없어요"라고 하면 틀린다 — [이미지 만들기]는 그림이 없는 카드만 그린다.
    const content = artistBriefFor(tKo, { phase: 'ready', concepts: CONCEPTS, anyImage: true })!
    expect(content.startsWith('아직 그림이 없는 카드가 있어요.')).toBe(true)
    expect(content).toContain(`${BUTTON_KO}를 누르면 남은 인물 · 배경 · 소품 그림을 그려요`)
    expect(content).not.toMatch(/컨셉을 준비/)
  })

  it('그림을 그리기 시작했거나 다 있으면 첫 안내는 지금처럼 컨셉과 인물 · 배경 수를 말한다', () => {
    // 왜: 정상 경로 고정 — 그림이 있거나 그리는 중이면 [이미지 만들기] 단추가 없고, 지금 문장이 맞는 말이다.
    expect(artistBriefFor(tKo, { phase: 'cards', concepts: CONCEPTS, anyImage: true })).toBe(artistBriefText(tKo, COUNTS))
    expect(artistBriefFor(tKo, { phase: 'cards', concepts: CONCEPTS, anyImage: true })).toBe(OLD_BRIEF)
    expect(artistBriefFor(tKo, { phase: 'done', concepts: CONCEPTS, anyImage: true })).toBe(OLD_BRIEF)
    // 말할 때가 아니면(카드가 아직 없음 · 디자인 중) 아무것도 말하지 않는다.
    expect(artistBriefFor(tKo, { phase: 'ready', concepts: null, anyImage: false })).toBeNull()
  })

  it('[이미지 만들기] 안내를 했으면 그림이 나온 뒤 컨셉 안내를 또 하지 않는다', () => {
    // 왜: 첫 안내는 프로젝트에 한 번(디자이너 QA 1차 관찰 49) — [이미지 만들기] 안내에 고치기 · @ 안내가 이미 들어 있다.
    offerArtistBrief('project-qa', artistBriefFor(tKo, { phase: 'ready', concepts: CONCEPTS, anyImage: false }))
    // 그림을 그린 뒤 다시 들어왔다(새로 고침 · 다른 브라우저).
    useGlobalChatStore.setState({ recordedSuggestionIds: [], suggestion: null })
    expect(offerArtistBrief('project-qa', artistBriefFor(tKo, { phase: 'cards', concepts: CONCEPTS, anyImage: true }))).toBe(true)
    expect(artistLines()).toHaveLength(1)
    expect(artistLines()[0]).not.toMatch(/컨셉을 준비/)
  })

  it('레퍼런스 그림이 일부 있는 프로젝트를 Artist 에서 바로 열면, 그림 상태를 읽은 뒤 남은 그림을 [이미지 만들기]로 그리라고 안내하고 컨셉 안내는 남기지 않는다', () => {
    // 왜: 바로 열면 첫 화면은 그림 상태를 아직 못 읽어 "그림이 보이니 그리기 시작했다"로 짐작하고 컨셉 안내를 저장했다(검토 rev-other-r2 #1 A) — 한 번 규칙 때문에 바른 안내가 영영 안 나온다.
    openArtist(
      { status: DESIGNED, imagesStarted: null, serverDrawCheckedAt: null, anyImage: true, drawing: false },
      { status: DESIGNED, imagesStarted: false, serverDrawCheckedAt: 1, anyImage: true, drawing: false },
    )
    expect(artistLines()).toEqual([artistBriefFor(tKo, { phase: 'ready', concepts: CONCEPTS, anyImage: true })])
    expect(artistLines().join('\n')).not.toMatch(/컨셉을 준비/)
    // Artist 화면은 자동 그리기와 같은 두 막이(Writer 상태 · 그림 상태를 읽었다)를 지난 뒤에만 첫 안내를 고른다.
    expectScreenWaitsForPhase()
  })

  it('그리는 중인 프로젝트를 Artist 에서 바로 열면, [이미지 만들기]를 누르라는 안내를 남기지 않는다', () => {
    // 왜: 바로 열면 첫 화면은 그림 0장 · 그림 상태 모름 · 그리는 중 표시 없음이라 "그림을 기다린다"로 짐작하고 누르라는 안내를 저장했다(검토 #1 B) — 곧 단추가 사라지고 그림이 나오는데 틀린 안내가 남는다.
    openArtist(
      { status: DESIGNED, imagesStarted: null, serverDrawCheckedAt: null, anyImage: false, drawing: false },
      { status: DESIGNED, imagesStarted: true, serverDrawCheckedAt: 1, anyImage: false, drawing: true },
    )
    expect(artistLines().join('\n')).not.toContain(BUTTON_KO)
    // 그리는 중이면 지금 첫 안내(컨셉 · 수)다.
    expect(artistLines()).toEqual([OLD_BRIEF])
    expectScreenWaitsForPhase()
  })

  it('Writer 상태를 늦게 읽어도 그림이 없는 프로젝트에 컨셉 안내를 내지 않고, 상태를 읽은 뒤 [이미지 만들기]를 누르라고 안내한다', () => {
    // 왜: Writer 상태가 자산보다 늦게 오면(서버 함수가 처음 깨는 때 등) 첫 화면의 단계는 기본값 '다 만듦'이라 그림 0장 프로젝트에도 컨셉 안내가 나갔다(검토 #1 C).
    openArtist(
      { status: null, imagesStarted: false, serverDrawCheckedAt: 1, anyImage: false, drawing: false },
      { status: DESIGNED, imagesStarted: false, serverDrawCheckedAt: 1, anyImage: false, drawing: false },
    )
    expect(artistLines()).toEqual([artistBriefFor(tKo, { phase: 'ready', concepts: CONCEPTS, anyImage: false })])
    expectScreenWaitsForPhase()
  })

  it('Storyboard 를 이미 연 프로젝트를 Artist 에서 바로 열면, 단계 확인이 끝나기 전에 [이미지 만들기] 안내를 남기지 않는다', () => {
    // 왜: 바로 열면 도달 단계는 저장된 단계(Artist)로 시작해 단계 확인이 끝나야 "Storyboard 를 열었다"로 바뀐다 — 그 사이 "그림을 기다린다"로 짐작하고
    //   단추가 없는 화면에 누르라는 안내가 남았다(2026-12-01 개발 서버 사본 861ada09 에서 확인).
    openArtist(
      { status: DESIGNED, imagesStarted: false, serverDrawCheckedAt: 1, anyImage: false, drawing: false, storyboardOpened: false, stageChecked: false },
      { status: DESIGNED, imagesStarted: false, serverDrawCheckedAt: 1, anyImage: false, drawing: false, storyboardOpened: true, stageChecked: true },
    )
    expect(artistLines().join('\n')).not.toContain(BUTTON_KO)
    expect(artistLines()).toEqual([OLD_BRIEF])
    expectScreenWaitsForPhase()
  })

  it('채팅으로 Artist로 넘어와도 같은 Artist 화면이 같은 규칙으로 첫 안내를 한다', () => {
    // 왜: "Artist로 넘겨주세요"로 들어온 길은 "Artist 화면을 열었어요."만 말하고 첫 안내는 Artist 화면이 한다 — 길마다 다른 안내가 나오지 않게.
    const callers: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const file = path.join(dir, name)
        if (statSync(file).isDirectory()) walk(file)
        else if (/\.(ts|tsx)$/.test(name) && file !== path.join('src', 'lib', 'artist', 'brief.ts') && /offerArtistBrief\(/.test(readFileSync(file, 'utf8'))) callers.push(file)
      }
    }
    walk('src')
    expect(callers).toEqual([path.join('src', 'app', 'studio', 'artist', 'page.tsx')])
  })
})
