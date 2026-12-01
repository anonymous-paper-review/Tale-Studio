'use client'

// 기록 상자(오너 2026-11-26 A4 · S3 · D2 · 2026-12-01 · 2026-12-02, 시안 없음) — 카드에 마우스를 올리면 카드 바로 아래에 판이 작은 칸으로 5칸까지 뜬다:
//   맨 앞 칸이 지금 판("지금"), 나머지가 지난 판 가장 새 것부터(넘치면 끝에 +N). 칸은 그림 · 영상 비율과 상관없이 모서리가 살짝 둥근
//   같은 크기 정사각형이다(오너 12/01 "영상 비율에 영향 안 받게"). 지난 칸을 누르면 그 판을 보여 주는 상세가 열리고, 상세의 [채택]이 그 판을
//   최종(지금) 판으로 만든다. 지금 칸 · +N 은 지난 판 없이 상세를 연다.
//   Artist · Storyboard · Director(스토리보드 카드 · 노드 보기 샷 노드 · 영상 카드)가 이 부품 하나를 같이 쓴다 — 고를 판은 lib/version-history 가 정하고,
//   여는 상세는 부르는 쪽이 정한다. 한 번도 다시 만들지 않아 지금 판뿐인 카드도 지금 판 한 칸으로 뜬다(오너 12/02). 그림 · 영상이 아직 없어
//   보일 판이 하나도 없으면 뜨지 않는다. 마우스로만 열린다(터치 · 키보드는 상세의 버전 줄 · Take 목록이 같은 일을 한다).
//   상자는 늘 카드 아래에 뜬다(오너 12/01 "무조건 카드 아래") — 화면 아래 끝이라 자리가 모자라면 상자는 화면 밖으로 잘릴 수 있고,
//   화면(스크롤 칸 · 노드 캔버스)을 저절로 옮기지도 위로 뒤집지도 않는다(오너 12/02 "자동으로 아래로 스크롤 … 안 되게"). 목록 끝 빈 자리(HistoryBoxRoom)가
//   있어 사람이 끝까지 내리면 마지막 줄 카드의 상자도 다 보인다.
//   미리 보기(오너 12/02 "히스토리 카드에 마우스 올리면 해당 내용들이 메인 카드에 보이게 — 프리뷰 느낌으로"): 지난 칸에 마우스를 올린 동안
//   카드의 그림 · 영상 자리(HistoryPreviewCover)가 그 판의 칸 그림과 같은 그림과 꼬리표("v2 미리보기")를 보인다. 지금 칸에 올리거나 상자를 떠나면 지금 판으로 돌아온다.
//   올리는 것만으로는 아무것도 저장 · 채택하지 않는다. 닫히는 동안 스친 칸은 받지 않고, 열 때마다 지금 판에서 시작한다.
//   작은 영상 칸 · 미리 보기는 저절로 틀지 않는다(design §10.3 마우스 올림 자동 재생 금지) — 썸네일, 없으면 첫 장면만.
//   휠(검토 hist2-review r1): 상자는 body 로 나가 있어 그 위의 휠이 목록 · 캔버스에 닿지 않는다 — 상자 위에서 굴리면 상자를 닫고 그 굴림을 카드 밑으로 넘긴다
//   (passWheelBelow). 카드 위에서 굴려 목록이 굴러가는 것만으로는 닫지 않는다(상자는 카드를 따라간다).
//   누르기(검토 2회차 F1): 닫히는 0.15초 동안에도 상자는 전처럼 마우스를 받는다 — 안 받게 하면 칸을 빨리 두 번 누를 때 둘째 클릭이 상자 밑 화면에 떨어진다.
//   상자 안을 누른 때는 적어 둔다(box-press) — 상자가 사라진 뒤 그 자리로 떨어진 느린 둘째 클릭을 Director 캔버스가 가려낸다.
//   약속: tests/director/version-history.test.ts · version-history-cards.test.ts · history-box-hold.test.ts · history-box-wheel.test.ts ·
//         history-box-double-click.test.ts · history-preview.test.ts · history-preview-cover.test.ts ·
//         tests/artist/history-preview-quality.test.ts · history-preview-swap.test.ts
import { createContext, useCallback, useContext, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import { ImageOff } from 'lucide-react'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { ThumbImage } from '@/components/thumb-image'
import { markHistoryBoxPress } from '@/components/version-history/box-press'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { HISTORY_STRIP_SIZE, type PastImageVersion } from '@/lib/version-history'

/** 작은 칸 하나 — label 은 화면 글(v3 · Take 2 · 3시간 전), note 는 마우스를 올리면 보이는 덧말. current = 카드에 보이는 지금 판. */
export interface VersionStripCard {
  id: string
  label: string
  thumbUrl: string | null
  videoUrl?: string | null
  note?: string | null
  /** 채택할 수 없는 판(다른 작품 스타일 등) — 흐리게 보이되 눌러 상세는 볼 수 있다. */
  dimmed?: boolean
  /** 지금 판 — 맨 앞 칸, "지금" 표시. 누르면 지난 판 없이 상세를 연다. */
  current?: boolean
}

const stop = (event: SyntheticEvent) => event.stopPropagation()

// 상자 치수(그리기 전에 자리를 정하려고 센다 — 아래 클래스와 같은 값). 칸 = 64 정사각(size-16) · 모서리 8(rounded-sm).
const CELL = 64
/** 칸 단추 안쪽(p-0.5). */
const CELL_PAD = 2
/** 그림과 이름 줄 사이(gap-1) + 이름 줄(text-micro 한 줄). */
const LABEL_SPACE = 4 + 17
/** 칸 사이(gap-1.5). */
const CELL_GAP = 6
/** 상자 안쪽(p-2) · 테두리(border). */
const BOX_PAD = 8
const BOX_BORDER = 1
/** "+N" 단추 폭(w-8). */
const MORE_W = 32
/** 카드와 상자 사이 · 화면 끝 여백. */
const GAP = 6
const EDGE = 8

/** 상자 크기 — 칸 수 · +N 단추로만 정해진다(카드 폭 · 그림 비율과 상관없다). */
export function stripBoxSize(cells: number, more: boolean): { width: number; height: number } {
  const count = Math.max(1, Math.min(HISTORY_STRIP_SIZE, cells))
  const cell = CELL + CELL_PAD * 2
  const frame = (BOX_PAD + BOX_BORDER) * 2
  return {
    width: count * cell + (count - 1) * CELL_GAP + (more ? CELL_GAP + MORE_W : 0) + frame,
    height: cell + LABEL_SPACE + frame,
  }
}

/** 상자를 놓을 자리(카드 기준) — 늘 카드 바로 아래(오너 12/01 "무조건 카드 아래", 위로 뒤집거나 카드에 겹치지 않는다).
 *  상자 폭은 칸 폭과 카드 폭 중 큰 쪽(칸은 그대로 64 정사각, 왼쪽부터) — 카드 어디에서 아래로 내려와도 마우스가 상자 위에 닿게.
 *  오른쪽 끝을 넘으면 왼쪽으로 민다. 화면 아래 끝이라 자리가 모자라도 같은 자리다 — 화면을 올리지 않는다(오너 12/02). */
export function stripPlace(
  /** 카드 자리 — getBoundingClientRect() 를 그대로 줘도 된다. 왼쪽 끝과 폭만 본다(아래 끝은 보지 않는다 — 화면 아래 끝이어도 자리가 같다). */
  rect: { left: number; width?: number } & Partial<DOMRectReadOnly>,
  cells: number,
  more: boolean,
  /** 창 폭만 본다(오른쪽 끝을 넘는지). */
  viewport: { width: number },
): { side: number; align: number } {
  const box = stripBoxSize(cells, more)
  const width = Math.max(box.width, Math.round(rect.width ?? 0))
  const overflowRight = rect.left + width - (viewport.width - EDGE)
  const align = overflowRight > 0 ? -Math.min(Math.round(overflowRight), Math.max(0, Math.round(rect.left - EDGE))) : 0
  return { side: GAP, align }
}

/** 목록 끝 빈 자리 높이 — 카드가 화면 아래 끝에 닿아 있어도 상자가 다 들어가는 높이(틈 + 상자 + 화면 끝 여백, 칸 수와 상관없다). */
export const HISTORY_BOX_ROOM = GAP + stripBoxSize(1, false).height + EDGE

/** 목록 끝 빈 자리(검토 rev-director 3) — 목록을 끝까지 내려도 마지막 줄 카드 아래에 상자가 들어갈 자리가 없으면 그 상자는 화면 아래로
 *  잘린 채 남는다(화면을 저절로 올리지 않는다 — 오너 12/02). 카드 목록(Storyboard 보드 · Director 스토리보드 보기 · Artist)의 스크롤 내용 맨 끝에 둔다. */
export function HistoryBoxRoom() {
  return <div aria-hidden data-testid="history-box-room" className="shrink-0" style={{ height: HISTORY_BOX_ROOM }} />
}

/** 줄 단위로 오는 휠(deltaMode 1)의 한 줄 높이. 쪽 단위(2)는 그 칸 높이로 센다. */
const WHEEL_LINE = 16
/** 스크롤 칸의 overflow 값. */
const SCROLLS = /(auto|scroll|overlay)/
/** 그 방향으로 더 굴릴 수 있나. */
const hasRoom = (delta: number, at: number, max: number) => (delta > 0 ? at < max - 0.5 : delta < 0 ? at > 0.5 : false)

/** 기록 상자가 받은 휠을 카드 밑으로 넘긴다(검토 hist2-review r1) — 상자 위에서 굴려도 카드 위에서 굴린 것처럼.
 *  1) 같은 굴림을 카드에 다시 보낸다 — 휠을 직접 듣는 화면(노드 캔버스의 이동 · 확대, 보드의 Ctrl+휠 축척)이 평소처럼 받는다.
 *  2) 아무도 받지 않았고 확대 몸짓(Ctrl — 트랙패드 두 손가락 벌리기도 Ctrl 로 온다)이 아니면, 카드가 든 스크롤 칸 가운데 그 방향으로 더 굴릴 수 있는
 *     가장 가까운 칸을 그만큼 굴린다 — 다시 보낸 굴림은 브라우저가 굴려 주지 않는다. ⌘ 를 누른 굴림은 카드 위에서처럼 굴린다(검토 2회차 참고 4). */
function passWheelBelow(card: HTMLElement | null, wheel: WheelEvent): void {
  if (!card) return
  const copy = new WheelEvent('wheel', {
    bubbles: true, cancelable: true, deltaX: wheel.deltaX, deltaY: wheel.deltaY, deltaMode: wheel.deltaMode,
    clientX: wheel.clientX, clientY: wheel.clientY, ctrlKey: wheel.ctrlKey, metaKey: wheel.metaKey, shiftKey: wheel.shiftKey, altKey: wheel.altKey,
  })
  const taken = !card.dispatchEvent(copy)
  if (taken || wheel.ctrlKey) return
  for (let pane = card.parentElement; pane; pane = pane.parentElement) {
    const style = getComputedStyle(pane)
    const unit = wheel.deltaMode === 1 ? WHEEL_LINE : wheel.deltaMode === 2 ? pane.clientHeight : 1
    const top = wheel.deltaY * unit
    const left = wheel.deltaX * unit
    const down = SCROLLS.test(style.overflowY) && hasRoom(top, pane.scrollTop, pane.scrollHeight - pane.clientHeight)
    const across = SCROLLS.test(style.overflowX) && hasRoom(left, pane.scrollLeft, pane.scrollWidth - pane.clientWidth)
    if (!down && !across) continue
    pane.scrollBy({ top: down ? top : 0, left: across ? left : 0, behavior: 'instant' })
    return
  }
}

/** 지금 미리 보는 판(기록 상자의 지난 칸에 마우스를 올린 동안) — 상자가 감싼 카드에 내려 준다. 없으면 null. */
export const HistoryPreviewContext = createContext<VersionStripCard | null>(null)

/** 카드가 지금 미리 보일 판 — 미리 보는 판이 없으면(마우스를 올리지 않음 · 지금 칸 · 상자 밖) null. */
export function useHistoryPreview(): VersionStripCard | null {
  return useContext(HistoryPreviewContext)
}

/** 미리 보기 자리(오너 12/02) — 카드의 그림 · 영상 자리(기준이 되는 relative 칸) 안에 둔다. 기록 상자의 지난 칸에 마우스를 올린 동안만
 *  그 판의 그림을 그 자리에 덮고 어느 판인지 꼬리표를 붙인다("v2 미리보기" · "Take 2 미리보기"). 그림 자리만 덮고 마우스를 받지 않아
 *  카드의 글 · 칩 · 단추는 그대로다. 그림은 그 판의 칸 그림과 같은 그림이다 — 보통은 시작 장이고, Storyboard 에서 화살표를 고친 판은 가운데 장(연출).
 *  시작 장이 밑 판과 같은 화살표 판을 시작 장으로 보이면 꼬리표만 바뀌고 그림은 안 바뀐 것처럼 보인다(12/02 리드 고침).
 *  영상 Take 는 썸네일, 없으면 첫 장면을 멈춘 채 보인다(저절로 틀지 않는다 — design §10.3).
 *  nameless: Artist 칸은 판 번호가 없어 이름이 그린 때("3시간 전")라 꼬리표를 "미리보기"로만 쓴다.
 *  raised: 다시 만드는 중이라 기다림 카드(NodeWaitCard, z-10)가 카드를 덮은 동안 — 미리 보기를 그 위로 올린다(검토 r4). 평소에는 올리지 않아
 *    그림 위 단추 · 상태(⤢ 상세 · 고름 상자 · 꼬리)가 미리 보기 위에 남는다.
 *  original: 카드가 지금 그림을 원본으로 보이는 자리(Artist 인물 시트) — 미리 보기도 원본으로 보인다(검토 r5). 원본을 받는 동안에는 작은 그림이 먼저 보인다.
 *    그 밖에는 카드처럼 작은 그림(썸네일)만. */
export function HistoryPreviewCover({ nameless = false, raised = false, original = false, className }: { nameless?: boolean; raised?: boolean; original?: boolean; className?: string }) {
  const t = useT()
  const preview = useHistoryPreview()
  if (!preview) return null
  const src = preview.thumbUrl
  const tag = nameless || !preview.label ? t('Preview') : t('{version} preview', { version: preview.label })
  return (
    // 마우스를 올린 동안만 잠깐 뜨는 그림이라 화면 읽기에는 알리지 않는다(aria-hidden) — 그림 단추 안에 놓여도 그 단추의 이름을 바꾸지 않는다.
    <span aria-hidden data-testid="history-preview" data-id={preview.id} className={cn('pointer-events-none absolute inset-0 block overflow-hidden bg-art-placeholder', raised && 'z-20', className)}>
      {src ? (
        <>
          <ThumbImage src={src} alt="" loading="eager" draggable={false} className="size-full object-cover" />
          {original ? (
            // 원본은 작은 그림 위에 겹친다 — 받는 동안에는 상자 칸에서 이미 받은 작은 그림이 보이고, 다 받으면 원본이 덮는다(원본만 두면 받는 동안 빈 칸이 번쩍인다).
            //   칸이 바뀌면 그림 요소를 새로 만든다(key) — 같은 요소를 다시 쓰면 새 원본을 받는 동안 브라우저가 앞 칸 원본을 붙들고 보인다(검토 2회차 F2).
            // eslint-disable-next-line @next/next/no-img-element -- 카드가 원본을 보이는 자리라 미리 보기도 원본(작은 그림으로 바꾸지 않는다)
            <img key={src} src={src} alt="" decoding="async" draggable={false} className="absolute inset-0 size-full object-cover" />
          ) : null}
        </>
      ) : preview.videoUrl ? (
        <video src={`${preview.videoUrl}#t=0.1`} muted playsInline preload="metadata" className="size-full object-cover" />
      ) : (
        <span className="flex size-full items-center justify-center text-subtle-foreground"><ImageOff className="size-5" aria-hidden /></span>
      )}
      {/* 어느 판을 미리 보는지 — 기록 상자의 "지금" 표시와 같은 꼴(그림 위 어두운 꼬리표). 이 글이 없으면 그 판을 채택한 것으로 읽힌다.
          좁은 그림 자리(세로 영상 프로젝트의 노드 보기 영상 칸은 폭 84)에서는 줄여 쓰지 않고 낱말 사이에서 두 줄로 꺾는다 — "미리보기"가 잘리면 꼬리표가 뜻을 잃는다. */}
      <span data-testid="history-preview-tag" className="absolute bottom-1.5 right-1.5 max-w-[calc(100%-0.75rem)] break-keep rounded-[6px] bg-black/55 px-1.5 py-px text-right text-micro font-semibold leading-tight text-foreground">
        {tag}
      </span>
    </span>
  )
}

/** 상자 안 칸들(지금 칸 + 지난 칸 + 넘치는 수). 마우스 올림 판 안에 들고, 시험은 이것만 그려 본다.
 *  칸에 마우스를 올리면 onPreview 로 알린다 — 지난 칸은 그 판, 지금 칸은 null(카드가 지금 판으로 돌아온다). 칸을 떠날 때 · 칸 사이 틈 · +N 위에서는
 *  알리지 않아 마지막으로 올린 판이 그대로 남는다(틈을 지날 때 카드 그림이 깜박이지 않게). */
export function VersionStrip({ cards, more, onOpen, onMore, onPreview }: {
  cards: readonly VersionStripCard[]
  more: number
  onOpen: (id: string) => void
  /** 지난 판 없이 상세 열기 — 지금 칸 · +N 이 부른다. */
  onMore: () => void
  /** 카드가 미리 보일 판(지난 칸의 id) · 지금 판으로 돌아가기(null). */
  onPreview?: (id: string | null) => void
}) {
  const t = useT()
  return (
    // 묶음 이름은 "판 기록" — 지금 칸이 들어 있어 "지난 판"이 아니다(검토 rev-director 11).
    <div role="group" aria-label={t('Version history')} data-testid="version-strip" className="flex items-start gap-1.5">
      {cards.map((card) => (
        <button
          key={card.id}
          type="button"
          onClick={() => (card.current ? onMore() : onOpen(card.id))}
          onPointerEnter={() => onPreview?.(card.current ? null : card.id)}
          title={[card.label, card.current ? t('Current') : null, card.note].filter(Boolean).join(' · ')}
          aria-label={card.current ? t('Open the current version in details') : t('Open {label} in details', { label: card.label })}
          aria-current={card.current ? 'true' : undefined}
          data-testid="version-strip-card"
          data-id={card.id}
          className={cn('flex w-[4.25rem] shrink-0 flex-col gap-1 rounded-md p-0.5 text-left transition-colors duration-100 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', card.dimmed && 'opacity-50')}
        >
          <span
            data-testid="version-strip-thumb"
            className={cn('relative block size-16 shrink-0 overflow-hidden rounded-sm bg-art-placeholder', card.current && 'ring-[1.5px] ring-stage')}
          >
            {card.thumbUrl ? (
              <ThumbImage src={card.thumbUrl} alt={card.label} className="size-full object-cover" />
            ) : card.videoUrl ? (
              <video src={`${card.videoUrl}#t=0.1`} muted playsInline preload="metadata" aria-hidden className="size-full object-cover" />
            ) : (
              <span className="flex size-full items-center justify-center text-subtle-foreground"><ImageOff className="size-3.5" aria-hidden /></span>
            )}
            {card.current ? (
              // 지금 판 표시 — 색(단계 색 테두리)만으로 말하지 않게 글로도(design §12). 그림 위 어두운 꼬리표는 노드 "실사" 표시와 같은 꼴.
              <span className="pointer-events-none absolute bottom-1 left-1 rounded-[6px] bg-black/55 px-1 py-px text-[10px] font-semibold leading-tight text-foreground">
                {t('Current')}
              </span>
            ) : null}
          </span>
          {/* 이름이 없는 칸(그린 때를 모르는 지금 그림)도 줄 높이는 그대로 둔다 — 상자 높이 셈(stripBoxSize)과 같게. */}
          <span className={cn('min-h-[17px] truncate px-0.5 font-num text-micro', card.current ? 'text-foreground' : 'text-muted-foreground')}>{card.label}</span>
        </button>
      ))}
      {more > 0 ? (
        <button
          type="button"
          onClick={onMore}
          aria-label={t('See all {count} more versions in details', { count: more })}
          title={t('See all {count} more versions in details', { count: more })}
          data-testid="version-strip-more"
          className="mt-[22px] w-8 shrink-0 rounded-full py-1 text-center font-num text-micro text-muted-foreground transition-colors duration-100 hover:bg-accent hover:text-foreground"
        >
          {`+${more}`}
        </button>
      ) : null}
    </div>
  )
}

/** 카드를 감싸 마우스를 올리면 아래에 상자를 띄운다. children 은 DOM 요소 하나(카드 · 노드 틀)여야 한다 — 그 요소가 상자의 기준이 된다.
 *  보일 판이 없으면 감싸기만 하고 뜨지 않는다(판이 생겨도 카드를 다시 그리지 않게 늘 감싼다). 누르면(끌기 · 고르기) 닫는다.
 *  카드 안 단추에 초점이 가도 열지 않는다(마우스로만 — 키보드는 상세가 같은 일을 한다).
 *  상자의 지난 칸에 마우스를 올린 동안 그 판을 카드에 내려 준다(HistoryPreviewContext) — 카드의 그림 자리(HistoryPreviewCover)가 미리 보인다. */
export function VersionHistoryHover({ cards, more, onOpen, onMore, onPreview, children }: {
  cards: readonly VersionStripCard[]
  more: number
  onOpen: (id: string) => void
  onMore: () => void
  /** 열린 상자의 칸에 마우스를 올릴 때만 불린다 — 지난 칸이면 그 판, 지금 칸이면 null. 미리 보기가 끝날 때(상자를 떠남 · 닫힘 · 카드를 누름)는
   *  불리지 않는다. 카드가 미리 보기가 시작될 때 할 일(트던 영상 멈추기)이 있을 때 준다. */
  onPreview?: (card: VersionStripCard | null) => void
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [place, setPlace] = useState({ side: GAP, align: 0 })
  // 미리 보는 판(지난 칸의 id) — 상자가 열려 있고 그 칸이 아직 있을 때만 카드에 내려 준다.
  const [previewId, setPreviewId] = useState<string | null>(null)
  const triggerRef = useRef<HTMLElement | null>(null)
  const has = cards.length > 0
  const preview = has && open && previewId ? cards.find((card) => card.id === previewId && !card.current) ?? null : null
  /** 상자를 닫는다 — 미리 보기도 함께 끝난다(카드는 지금 판으로). */
  const close = () => {
    setOpen(false)
    setPreviewId(null)
  }
  const changeOpen = (next: boolean) => {
    if (!next) {
      close()
      return
    }
    // 보일 판이 없으면 열림을 기억하지 않는다 — 기억해 두면 나중에 첫 그림이 생겼을 때 마우스가 없어도 상자가 저절로 뜬다.
    if (!has) return
    // 열 때 카드 자리를 재어 상자 자리를 정한다(stripPlace). 화면 아래 끝이라 자리가 모자라도 화면은 옮기지 않는다(오너 12/02).
    const trigger = triggerRef.current
    if (trigger) setPlace(stripPlace(trigger.getBoundingClientRect(), cards.length, more > 0, { width: window.innerWidth }))
    // 열 때는 늘 지금 판에서 시작한다 — 지난번에 보던 칸이 남아 있지 않게(검토 r2).
    setPreviewId(null)
    setOpen(true)
  }
  /** 칸에 마우스가 올라옴 — 열려 있을 때만 받는다. 닫히는 0.15초 동안에도 칸은 화면에 남아 마우스를 받는데, 그때 스친 칸이 다음에 열 때 미리 보이면 안 된다(검토 r2). */
  const previewCell = (id: string | null) => {
    if (!open) return
    setPreviewId(id)
    onPreview?.(id ? cards.find((card) => card.id === id && !card.current) ?? null : null)
  }
  // 상자 위의 휠(검토 r1) — 상자를 닫고 그 굴림을 카드 밑으로 넘긴다. 상자는 body 로 나가 있어 그 위의 휠은 목록 · 캔버스에 닿지 않는다
  //   (12/02 화면 확인, 상자 위 굴림 100: Director 스토리보드 보기 0 · 노드 캔버스 0 → 100 · 50). 브라우저 기본 동작은 막는다 — 브라우저가 상자 밑 목록을
  //   직접 굴릴 때도 있어(같은 확인에서 Storyboard · Artist 목록은 Chromium 이 굴렸다) 막지 않으면 두 번 굴러간다. React 의 onWheel 은 막을 수 없는 듣개라
  //   상자가 화면에 붙을 때 직접 단다. 닫히는 0.15초 동안에도 상자는 화면에 남아 마우스를 받는다 — 그동안 온 굴림도 이 듣개가 넘긴다
  //   (닫히는 상자가 마우스를 안 받게 하지는 않는다: 칸을 두 번 누를 때 둘째 클릭이 밑으로 샌다 — 검토 2회차 F1).
  const attachBox = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      // 이 굴림은 여기서 끝낸다 — 밑으로는 카드에 다시 보낸 것 하나만 간다. 상자는 React 에서 카드의 자식이라, 그대로 두면 카드를 감싼 화면의
      //   onWheel 이 같은 굴림을 두 번(상자에서 올라온 것 + 다시 보낸 것) 받는다.
      event.stopPropagation()
      setOpen(false)
      setPreviewId(null)
      passWheelBelow(triggerRef.current, event)
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => node.removeEventListener('wheel', onWheel)
  }, [])
  return (
    <HistoryPreviewContext.Provider value={preview}>
      <HoverCard open={has && open} onOpenChange={changeOpen} openDelay={250} closeDelay={120}>
        <HoverCardTrigger
          asChild
          onPointerDown={close}
          onFocus={(event) => event.preventDefault()}
          // 카드 안에서 연 확인 창 · 편집 창(body 로 나간 창)에 마우스가 들어가도 React 에서는 카드 안이라 열리려 한다 — 카드 자리 밖이면 열지 않는다.
          onPointerEnter={(event) => {
            triggerRef.current = event.currentTarget
            if (!event.currentTarget.contains(event.target as Node)) event.preventDefault()
          }}
        >
          {children}
        </HoverCardTrigger>
        {has ? (
          // 칸 크기는 그림 비율 · 카드 폭과 상관없다. 상자 폭은 칸 폭과 카드 폭 중 큰 쪽(카드 밑을 다 덮는다 — 카드 어디에서 아래로 내려와도
          //   마우스가 상자 위에 닿게). 자리는 stripPlace — 늘 카드 아래, 화면에서 부딪혀도 뒤집지 않는다.
          //   사람이 화면을 옮겨도(스크롤 · 캔버스 이동) 카드를 따라가게 매 장면 자리를 다시 잰다. 상세를 열면 닫는다.
          //   카드와 상자 사이 틈(6)은 보이지 않는 다리로 메운다 — 카드에서 상자로 마우스를 내리는 동안 상자가 닫히지 않게.
          //   상자 안을 누르는 것이 카드(고르기 · 끌기)로 번지지 않게 막는다 — 상자는 body 로 나가 있어도 React 에서는 카드 아래다.
          //   누른 때는 적어 둔다(markHistoryBoxPress) — 상자가 사라진 자리로 떨어진 둘째 클릭을 Director 캔버스가 가려낸다(검토 2회차 F1).
          //   닫히는 동안에도 마우스를 받는다 — 빨리 두 번 누른 둘째 클릭은 사라지는 상자가 받는다.
          //   마우스가 상자를 떠나면 미리 보기를 끝낸다(카드로 돌아가 상자가 아직 열려 있어도 카드는 지금 판을 보인다).
          <HoverCardContent
            ref={attachBox}
            side="bottom"
            align="start"
            sideOffset={place.side}
            alignOffset={place.align}
            avoidCollisions={false}
            updatePositionStrategy="always"
            className="relative w-auto max-w-none min-w-(--radix-hover-card-trigger-width) p-2 before:absolute before:inset-x-0 before:-top-2 before:h-2 before:content-['']"
            onClick={stop}
            onPointerDown={(event) => {
              stop(event)
              markHistoryBoxPress()
            }}
            onDoubleClick={stop}
            onPointerLeave={() => setPreviewId(null)}
            data-testid="version-history-hover"
          >
            <VersionStrip
              cards={cards}
              more={more}
              onOpen={(id) => { close(); onOpen(id) }}
              onMore={() => { close(); onMore() }}
              onPreview={previewCell}
            />
          </HoverCardContent>
        ) : null}
      </HoverCard>
    </HistoryPreviewContext.Provider>
  )
}

/** 실사 이미지 판(Director · Storyboard 가 같은 판 기록)의 작은 칸 — 이름 v{n}, 올린 그림 · 멈춘 뒤 끝난 그림은 덧말. currentId = 지금 판.
 *  칸 그림이 곧 그 판을 카드에 미리 보일 때의 그림이다(따로 싣지 않는다). */
export function imageVersionCards(versions: readonly PastImageVersion[], t: ReturnType<typeof useT>, currentId?: string | null): VersionStripCard[] {
  return versions.map((version) => ({
    id: version.id,
    label: `v${version.n}`,
    thumbUrl: version.thumbUrl,
    note: version.upload ? t('Uploaded image') : version.stopped ? t('Finished after it was stopped') : null,
    ...(currentId != null && version.id === currentId ? { current: true } : {}),
  }))
}
