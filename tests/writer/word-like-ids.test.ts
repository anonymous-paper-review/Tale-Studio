// 인물 이름이 "목소리 A"처럼 영어 한 글자 · 흔한 영어 낱말만 남을 때, 그 낱말이 대사 · 그림 지시문의 보통 낱말을 인물 이름으로 바꾸지 않는다
import { describe, expect, it } from 'vitest'
import { slugifyName, assignCastSlugs } from '@/lib/cast-slug'
import { parseScript } from '@/lib/writer/script/parse'
import { resolveEntityNames } from '@/lib/writer/resolve-entity-names'
import { replaceSlugs } from '@/lib/script-lines'

describe('영어 한 글자 · 흔한 낱말 이름의 인물 번호', () => {
  it('이름에서 영어 한 글자만 남는 인물(목소리 A)은 그 글자를 인물 번호로 쓰지 않는다', () => {
    // 왜: 2026-12-20 좀비 웹툰 시험 — "목소리 A"의 번호가 a 가 되어 영어 관사 a 마다 "목소리 A"로 바뀌었다(샷 140개 중 123개).
    expect(slugifyName('목소리 A')).not.toBe('a')
    expect(slugifyName('목소리 B')).not.toBe('b')
    const ids = assignCastSlugs([{ name: '목소리 A' }, { name: '목소리 B' }]).map((m) => m.character_id)
    expect(new Set(ids).size).toBe(2)
    expect(ids).not.toContain('a')
  })

  it('이름에서 흔한 영어 낱말(the · an · I)만 남는 인물도 그 낱말을 인물 번호로 쓰지 않는다', () => {
    // 왜: "그 남자 The"·"I" 같은 이름도 같은 고장을 낸다 — 문장마다 있는 낱말이라서.
    for (const name of ['The 남자', '그 An', 'I']) expect(['the', 'an', 'i']).not.toContain(slugifyName(name))
  })

  it('영어 이름이 제대로 있으면(Viper King · Kim) 지금처럼 그 이름을 번호로 쓴다', () => {
    // 왜: 정상 경로 고정.
    expect(slugifyName('Viper King')).toBe('viper_king')
    expect(slugifyName('지아 Kim')).toBe('kim')
  })

  it('대본을 읽을 때 말하는 사람이 "목소리 A"면 그 인물 번호는 a 가 아니다', () => {
    // 왜: 만화 원고를 옮긴 대본은 이 길로 인물을 만든다(2026-12-20 시험의 a 가 여기서 났다).
    const doc = parseScript('S#1. 거리 - 밤\n\n목소리 A: OH YOU\'RE SUCH A BABY.\n목소리 B: IT WASN\'T THAT SCARY.\n', { assumeScript: true })
    const ids = (doc?.characters ?? []).map((c) => c.id)
    expect(ids.length).toBeGreaterThanOrEqual(2)
    expect(ids).not.toContain('a')
    expect(ids).not.toContain('b')
  })
})

describe('문장 속 번호를 이름으로 바꿀 때', () => {
  it('번호가 영어 한 글자(a)인 인물이 있어도 대사 속 관사 A · a 는 인물 이름으로 바꾸지 않는다', () => {
    // 왜: 이미 번호 a 로 만들어진 프로젝트(2026-12-20 좀비 웹툰)도 다시 만들 때 대사 · 그림 지시문이 망가지지 않게.
    const entities = [{ id: 'a', name: '목소리 A' }, { id: 'b', name: '목소리 B' }]
    expect(resolveEntityNames("OH YOU'RE SUCH A BABY", entities)).toBe("OH YOU'RE SUCH A BABY")
    expect(resolveEntityNames('An extreme wide shot of a quiet street', entities)).toBe('An extreme wide shot of a quiet street')
  })

  it('번호가 흔한 영어 낱말(the)인 인물이 있어도 문장 속 the 는 그대로 둔다', () => {
    // 왜: 같은 고장의 다른 낱말 — 그림 지시문은 영어 문장이라 the 가 어디에나 있다.
    expect(resolveEntityNames('the man opens the door', [{ id: 'the', name: '그 사람' }])).toBe('the man opens the door')
  })

  it('화면 · 내보내기용 이름 바꾸기도 번호가 a 인 인물 때문에 대사 속 관사 A 를 바꾸지 않는다', () => {
    // 왜: 콘티 내보내기 · 씬 스토리 화면도 같은 낱말 바꾸기를 따로 쓴다 — 거기서도 "SUCH 목소리 A BABY"가 되지 않게.
    expect(replaceSlugs("OH YOU'RE SUCH A BABY", [{ slug: 'a', name: '목소리 A' }], '')).toBe("OH YOU'RE SUCH A BABY")
  })

  it('보통 번호(char_2 · viper_king)는 지금처럼 이름으로 바꾼다', () => {
    // 왜: 정상 경로 고정.
    const entities = [{ id: 'char_2', name: '지아' }, { id: 'viper_king', name: 'Viper King' }]
    expect(resolveEntityNames('char_2 looks at viper_king', entities)).toBe('지아 looks at Viper King')
  })

  it('이름에서 숫자만 남는 인물(목소리1 · 목소리2)은 그 숫자를 인물 번호로 쓰지 않는다', () => {
    // 왜: 2026-12-20 좀비 웹툰 재시험 — "목소리2"의 번호가 2 가 되어 채팅의 "씬 2 샷 6"이 "씬 목소리2 샷 6"으로 바뀌었다.
    expect(slugifyName('목소리1')).not.toBe('1')
    expect(slugifyName('목소리2')).not.toBe('2')
    const doc = parseScript('S#1. 거리 - 밤\n남자가 걷는다.\n목소리1: 누구야?\n목소리2: 나야.', { assumeScript: true })!
    expect(doc.characters.map((c) => c.id)).not.toContain('1')
    expect(doc.characters.map((c) => c.id)).not.toContain('2')
  })

  it('번호가 숫자(2)인 인물이 있어도 글 속 숫자는 인물 이름으로 바꾸지 않는다', () => {
    // 왜: 씬 · 샷 번호와 채널 2 같은 글 속 숫자가 인물 이름으로 바뀌면 화면 · 채팅 · 그림 지시가 엉뚱해진다.
    expect(resolveEntityNames('씬 2 샷 6, CHANNEL 2 NEWS', [{ id: '2', name: '목소리2' }])).toBe('씬 2 샷 6, CHANNEL 2 NEWS')
    expect(replaceSlugs('씬 2 샷 6', [{ slug: '2', name: '목소리2' }], '')).toBe('씬 2 샷 6')
  })
})
