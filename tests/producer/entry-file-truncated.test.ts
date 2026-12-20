// 시작 화면에 올린 파일의 글이 다 읽히지 않고 잘렸으면 파일 줄에 뒤가 잘렸다고 보인다 (오너 2026-12-19)
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/i18n', async () => {
  const { translate } = await import('@/lib/i18n/translate')
  return { translate, useT: () => (text: string, params?: Record<string, string | number>) => translate('ko', text, params) }
})

import { FileChip } from '@/features/entry/entry-parts'
import type { EntryFileMeta } from '@/lib/entry/draft'

const base = { name: '대본.txt', ext: 'txt', kind: 'text', size: 10, chars: 1200, uploadedAt: '2026-12-19T00:00:00.000Z' } as EntryFileMeta

describe('시작 화면 파일 줄', () => {
  it('글이 잘린 파일은 읽은 글자 수 옆에 뒤가 잘렸다고 보인다', () => {
    // 왜: 2026-12-19 QA — 100KB 넘는 글 파일 · 끊긴 그림 읽기는 뒤가 잘리는데 시작 화면은 읽은 글자 수만 보여 잘린 줄 몰랐다.
    const html = renderToStaticMarkup(createElement(FileChip, { file: { ...base, truncated: true } }))
    expect(html).toContain('1200자를 읽었어요')
    expect(html).toContain('뒤가 잘렸어요')
  })

  it('다 읽은 파일은 읽은 글자 수만 보인다', () => {
    // 왜: 정상 경로 고정.
    const html = renderToStaticMarkup(createElement(FileChip, { file: base }))
    expect(html).not.toContain('뒤가 잘렸어요')
  })
})
