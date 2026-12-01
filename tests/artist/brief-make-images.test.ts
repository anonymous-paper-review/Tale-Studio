// 그림을 아직 그리지 않은 Artist 에 들어오면 채팅 첫 안내는 컨셉이 준비됐다고 하지 않고 [이미지 만들기]를 누르라고 한다 (오너 2026-12-01 · 운영 903c010a 제보)
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/chat-persistence', () => ({ saveChatMessage: vi.fn(), saveChatTrace: vi.fn(), saveChatTracePatch: vi.fn(), loadLatestChatTrace: vi.fn() }))

import { ARTIST_BRIEF_TEXT, artistBriefFor, artistBriefText, offerArtistBrief } from '@/lib/artist/brief'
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

  it('예전 컨셉 안내만 남은 프로젝트도 그림을 기다리는 동안 들어오면 [이미지 만들기] 안내를 한 번 남긴다', () => {
    // 왜: 그 말이 이 상태에서 틀렸다 — 한 번만 말하는 규칙 그대로면 제보한 프로젝트(903c010a)는 영영 [이미지 만들기] 안내를 받지 못한다.
    useGlobalChatStore.setState({ messages: [
      { id: 'o1', stage: 'artist', role: 'model', content: 'Artist 화면을 열었어요.' },
      { id: 'o2', stage: 'artist', role: 'model', content: OLD_BRIEF },
    ] as never })
    const content = artistBriefFor(tKo, { phase: 'ready', concepts: CONCEPTS, anyImage: false })!
    expect(offerArtistBrief('project-qa', content)).toBe(true)
    expect(artistLines()).toEqual(['Artist 화면을 열었어요.', OLD_BRIEF, content])
    // 다시 들어와도 한 번뿐이다.
    useGlobalChatStore.setState({ recordedSuggestionIds: [], suggestion: null })
    expect(offerArtistBrief('project-qa', content)).toBe(true)
    expect(artistLines()).toHaveLength(3)
  })

  it('사람이 Artist 채팅에서 말을 걸었어도 그림을 기다리는 동안 들어오면 [이미지 만들기] 안내를 한 번 남긴다', () => {
    // 왜: 인사가 아니라 어떻게 시작하는지 알리는 안내다 — 그림이 안 생겨 채팅에 물어본 사람에게 가장 필요하다.
    useGlobalChatStore.setState({ messages: [{ id: 'u1', stage: 'artist', role: 'user', content: '그림이 왜 안 생겨요?' }] as never })
    const content = artistBriefFor(tKo, { phase: 'ready', concepts: CONCEPTS, anyImage: false })!
    expect(offerArtistBrief('project-qa', content)).toBe(true)
    expect(artistLines()).toEqual(['그림이 왜 안 생겨요?', content])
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
