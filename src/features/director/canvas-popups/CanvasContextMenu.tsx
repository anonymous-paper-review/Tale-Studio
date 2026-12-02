'use client'

// 캔버스 우클릭 메뉴(#context-menu 2026-08-31) — 인터랙션 구분의 한 축.
//   좌클릭 = 선택(RF 기본) · 더블클릭 = 편집 모달 · 우클릭 = 이 메뉴.
// 노드 위: 편집 / 이미지 복사 / 이미지 다운로드 / 삭제.
// 빈 캔버스(#menu-simplify 2026-08-31 오너): 이미지 / 영상 / 프롬프트 노드 —
//   Scene 생성 항목은 제거 (씬은 Writer 동기화 소관, 캔버스의 주인공은 생성 노드).
//   영상 노드는 자체 설정과 영속 clip을 소유하며 부모 이미지 없이 한 장만 만든다.
//   [샷 추가](오너 2026-12-01 결정 13 (B))는 맨 위 — 누른 자리에서 가장 가까운 씬 샷 줄 맨 끝에 Storyboard 샷을 넣는다(lib/director/add-scene-shot).
//   이미지 노드 추가(씬 없는 자유 이미지 노드) · 빈 곳 더블클릭은 그대로다.

import { useEffect, useRef } from 'react'
import type { XYPosition } from '@xyflow/react'
import {
  Copy,
  Download,
  Edit,
  Film,
  ImageIcon,
  Plus,
  Trash2,
  Type,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useDirectorCanvasStore } from '@/stores/director-store'
import { useLocaleStore } from '@/stores/locale-store'
import { addShotNearPoint } from '@/lib/director/add-scene-shot'
import { nodeContextMenuItems } from '@/features/director/canvas-interaction'
import {
  copyImageUrlToClipboard,
  downloadImageUrl,
  nodePrimaryImageUrl,
} from '@/features/director/clipboard-image'
import { directorNodeLabel } from '@/features/director/node-label'
import { useBoardNodeNames } from '@/features/director/hooks/use-board-node-names'
import { useT } from '@/lib/i18n'

export type CanvasMenuState =
  | { type: 'node'; nodeId: string; x: number; y: number }
  | { type: 'pane'; x: number; y: number; flowPosition: XYPosition }

type Props = {
  state: CanvasMenuState | null
  onClose: () => void
}

function MenuButton({
  icon,
  label,
  destructive,
  onClick,
}: {
  icon: React.ReactNode
  label: string
  destructive?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs',
        'transition-colors hover:bg-accent',
        destructive ? 'text-destructive' : 'text-foreground',
      )}
    >
      {icon}
      {label}
    </button>
  )
}

export function CanvasContextMenu({ state, onClose }: Props) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const openPopup = useDirectorCanvasStore((s) => s.openPopup)
  const openDeleteConfirm = useDirectorCanvasStore((s) => s.openDeleteConfirm)
  const addShotNode = useDirectorCanvasStore((s) => s.addShotNode)
  const addStandaloneVideo = useDirectorCanvasStore((s) => s.addStandaloneVideo)
  const addPromptNode = useDirectorCanvasStore((s) => s.addPromptNode)
  const selectNode = useDirectorCanvasStore((s) => s.selectNode)
  // 내려받기 파일 이름도 카드와 같은 보드 번호("Shot_8", 오너 2026-11-02 "전체 번호로 통일").
  const boardNames = useBoardNodeNames()

  // 바깥 클릭·Esc 로 닫기 — mousedown 캡처라 메뉴 안 클릭은 stopPropagation 불필요
  useEffect(() => {
    if (!state) return
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    const focusFrame = requestAnimationFrame(() => {
      ref.current
        ?.querySelector<HTMLElement>('[role="menuitem"]')
        ?.focus()
    })
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
        return
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
      const items = Array.from(
        ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
      )
      if (items.length === 0) return
      e.preventDefault()
      const current = items.indexOf(document.activeElement as HTMLElement)
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? items.length - 1
            : e.key === 'ArrowDown'
              ? (current + 1 + items.length) % items.length
              : (current - 1 + items.length) % items.length
      items[next]?.focus()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      cancelAnimationFrame(focusFrame)
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKey)
      const previous = previousFocusRef.current
      requestAnimationFrame(() => {
        if (previous?.isConnected && previous !== document.body) {
          previous.focus()
          return
        }
        document.querySelector<HTMLElement>('.react-flow')?.focus()
      })
    }
  }, [state, onClose])

  if (!state) return null

  const menuBody = (() => {
    if (state.type === 'pane') {
      return (
        <>
          <MenuButton
            icon={<Plus className="size-3.5 text-muted-foreground" />}
            label={t('Add shot')}
            onClick={() => {
              // 결정 13 (B): 누른 자리에서 가장 가까운 씬 샷 줄의 맨 끝에 Storyboard 샷(번호 · 보드 순서 · 다시 열어도 남음). 넣은 카드는 고르지 않는다.
              //   2026-12-02 Writer 잠금: 보드 씬 줄이면 바로 더하지 않고 이야기 창을 연다(lib/director/add-scene-shot).
              onClose()
              void addShotNearPoint(state.flowPosition, useLocaleStore.getState().locale)
            }}
          />
          <MenuButton
            icon={<ImageIcon className="size-3.5 text-chart-4" />}
            label={t('Add image node')}
            onClick={() => {
              // Higgsfield 식 빈 생성 노드 — Scene 없이 독립 생성(부모 엣지 없음).
              const id = addShotNode(null, state.flowPosition)
              if (id) selectNode(id)
              onClose()
            }}
          />
          <MenuButton
            icon={<Film className="size-3.5 text-chart-5" />}
            label={t('Add video node')}
            onClick={() => {
              onClose()
              void addStandaloneVideo(state.flowPosition)
                .then((videoId) => {
                  if (videoId) selectNode(videoId)
                  else toast.error(t('Failed to add video node.'))
                })
                .catch(() => toast.error(t('Failed to add video node.')))
            }}
          />
          <MenuButton
            icon={<Type className="size-3.5 text-muted-foreground" />}
            label={t('Add prompt node')}
            onClick={() => {
              const id = addPromptNode(state.flowPosition)
              if (id) selectNode(id)
              onClose()
            }}
          />
        </>
      )
    }

    const nodes = useDirectorCanvasStore.getState().nodes
    const node = nodes.find((n) => n.id === state.nodeId)
    if (!node) return null
    const imageUrl = nodePrimaryImageUrl(nodes, state.nodeId)
    const items = nodeContextMenuItems(node.data.kind, !!imageUrl)
    if (items.length === 0) return null
    const filenameBase =
      directorNodeLabel(node.data, boardNames).replace(/[^\w가-힣-]+/g, '_') || 'image' // i18n-ok: 파일명 정제용 한글 문자 범위

    return (
      <>
        {items.includes('edit') && (
          <MenuButton
            icon={<Edit className="size-3.5" />}
            label={t('Edit')}
            onClick={() => {
              // #panel-unify: shot/video는 좌측 패널, scene만 모달(그리드 뷰 경로).
              if (node.data.kind === 'scene') openPopup(state.nodeId)
              else selectNode(state.nodeId)
              onClose()
            }}
          />
        )}
        {items.includes('copy-image') && imageUrl && (
          <MenuButton
            icon={<Copy className="size-3.5" />}
            label={t('Copy image')}
            onClick={() => {
              onClose()
              void copyImageUrlToClipboard(imageUrl)
                .then(() => toast.success(t('Image copied to clipboard.')))
                .catch(() => toast.error(t('Failed to copy image.')))
            }}
          />
        )}
        {items.includes('download-image') && imageUrl && (
          <MenuButton
            icon={<Download className="size-3.5" />}
            label={t('Download image')}
            onClick={() => {
              onClose()
              void downloadImageUrl(imageUrl, `${filenameBase}.png`).catch(() =>
                toast.error(t('Failed to download image.')),
              )
            }}
          />
        )}
        {items.includes('delete') && (
          <MenuButton
            icon={<Trash2 className="size-3.5" />}
            label={t('Delete')}
            destructive
            onClick={() => {
              openDeleteConfirm(state.nodeId)
              onClose()
            }}
          />
        )}
      </>
    )
  })()

  if (!menuBody) return null

  return (
    <div
      ref={ref}
      role="menu"
      className="fixed z-50 min-w-44 rounded-md border border-border bg-popover p-1 shadow-md"
      style={{ left: state.x, top: state.y }}
    >
      {menuBody}
    </div>
  )
}
