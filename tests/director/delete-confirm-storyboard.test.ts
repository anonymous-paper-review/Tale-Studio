// Director 스토리보드 보기에서도 Lumi 에게 한 지우기 부탁이 그 자리에서 확인 창을 띄우는지 검사한다
import { readFileSync } from 'node:fs'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 창 틀(Radix Dialog)은 포털로 그려 서버 렌더에는 안 나온다 — 열렸을 때 내용을 그 자리에 그리는 틀로 바꿔 창 내용을 본다.
vi.mock('@/components/ui/dialog', () => {
  const box = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
  return {
    Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) => (open ? createElement('div', { role: 'dialog' }, children) : null),
    DialogContent: box,
    DialogHeader: box,
    DialogTitle: box,
    DialogDescription: box,
    DialogFooter: box,
  }
})
// 노드 편집 팝업은 이 시험의 대상이 아니다.
vi.mock('@/features/director/canvas-popups/DirectorNodePopup', () => ({ DirectorNodePopup: () => null }))

import { StoryboardViewPopups } from '@/features/director/canvas-popups/StoryboardViewPopups'
import { useDirectorCanvasStore as director } from '@/stores/director-store'
import { useWriterStore as writer } from '@/stores/writer-store'
import { useLocaleStore } from '@/stores/locale-store'

let shotNodeId = ''
// 서버 렌더는 store 의 처음 상태를 읽는다(zustand getServerSnapshot) — 다른 화면 시험처럼 지금 상태를 처음 상태에 옮겨 그린다.
const render = (viewMode: 'node' | 'storyboard') => {
  for (const store of [director, writer, useLocaleStore] as Array<{ getState: () => object; getInitialState: () => object }>) {
    Object.assign(store.getInitialState(), store.getState())
  }
  return renderToStaticMarkup(createElement(StoryboardViewPopups, { viewMode }))
}

beforeEach(() => {
  useLocaleStore.setState({ locale: 'ko' })
  writer.setState({ sceneManifest: { scenes: [{ sceneId: 'sc_02' }] } as never, shots: [{ shotId: 'sh_02_03', sceneId: 'sc_02' }] as never })
  director.setState({ projectId: 'p-confirm', nodes: [], edges: [], deleteConfirmInfo: null })
  const d = director.getState()
  const sceneNodeId = d.addSceneNode({ x: 0, y: 0 }, 'sc_02')
  d.updateNodeData<'scene'>(sceneNodeId, { writerSceneId: 'sc_02' })
  shotNodeId = d.addShotNode(sceneNodeId, { x: 0, y: 0 }, 'sh_02_03')
  d.updateNodeData<'shot'>(shotNodeId, { writerShotId: 'sh_02_03' })
})

describe('스토리보드 보기의 지우기 확인 창', () => {
  // 왜: 확인 창이 노드 보기 캔버스(CanvasInner) 안에만 붙어 있어, 스토리보드 보기에서는 Lumi 가 "확인 창에서 승인하면 지워져요"라고 해도
  //   창이 뜨지 않았고(개발 서버 재현 2026-12-01), 나중에 노드 보기로 바꾸면 그때 옛 부탁의 창이 떴다. 번호 당기기(오너 "밀거나 땡기기")도 막혔다.
  it('스토리보드 보기에서 Lumi 에게 샷을 지워 달라고 하면 그 보기에서 바로 지우기 확인 창이 뜬다', () => {
    expect(render('storyboard')).toBe('')
    const result = director.getState().applyUpdates([{ type: 'requestDelete', id: shotNodeId }])
    expect(result.applied).toBe(1)
    const html = render('storyboard')
    expect(html).toContain('role="dialog"')
    expect(html).toContain('노드 삭제')
    expect(html).toContain('씬 1 · 샷 1')
    expect(html).toContain('삭제</button>')
    // 노드 보기에서는 캔버스 안의 창이 같은 부탁을 맡는다 — 바깥 창은 붙지 않아 둘이 겹치지 않는다.
    expect(render('node')).toBe('')
    // Director 화면은 지금 보기를 넘겨 이 창들을 붙인다.
    expect(readFileSync('src/app/studio/director/page.tsx', 'utf8')).toContain('<StoryboardViewPopups viewMode={viewMode} />')
  })
})
