'use client'

// 기록 상자(오너 2026-11-26 A4 · S3 · D2 · 2026-12-01, 시안 없음) — 카드에 마우스를 올리면 카드 바로 아래에 판이 작은 칸으로 5칸까지 뜬다:
//   맨 앞 칸이 지금 판("지금"), 나머지가 지난 판 가장 새 것부터(넘치면 끝에 +N). 칸은 그림 · 영상 비율과 상관없이 모서리가 살짝 둥근
//   같은 크기 정사각형이다(오너 12/01 "영상 비율에 영향 안 받게"). 지난 칸을 누르면 그 판을 보여 주는 상세가 열리고, 상세의 [채택]이 그 판을
//   최종(지금) 판으로 만든다. 지금 칸 · +N 은 지난 판 없이 상세를 연다.
//   Artist · Storyboard · Director(스토리보드 카드 · 노드 보기 샷 노드 · 영상 카드)가 이 부품 하나를 같이 쓴다 — 고를 판은 lib/version-history 가 정하고,
//   여는 상세는 부르는 쪽이 정한다. 지난 판이 없으면 뜨지 않는다. 마우스로만 열린다(터치 · 키보드는 상세의 버전 줄 · Take 목록이 같은 일을 한다).
//   상자는 늘 카드 아래에 뜬다(오너 12/01 "무조건 카드 아래") — 화면 아래 끝이라 자리가 모자라면 카드가 든 스크롤 칸을 그만큼 내리고,
//   Director 노드 캔버스는 REVEAL_EVENT 를 받아 캔버스를 그만큼 위로 민다.
//   작은 영상 칸은 저절로 틀지 않는다(design §10.3 마우스 올림 자동 재생 금지) — 썸네일, 없으면 첫 장면만.
//   약속: tests/director/version-history.test.ts · version-history-cards.test.ts
import { useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import { ImageOff } from 'lucide-react'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { ThumbImage } from '@/components/thumb-image'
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
 *  상자 폭은 칸 폭과 카드 폭 중 큰 쪽(칸은 그대로 64 정사각, 왼쪽부터) — 화면을 올린 뒤 카드 아래에 있던 마우스가 상자 위에 놓이게.
 *  오른쪽 끝을 넘으면 왼쪽으로 민다. reveal = 화면 아래 끝이라 모자란 높이 — 그만큼 화면을 올려 상자를 다 보인다(revealBelow). */
export function stripPlace(
  rect: { bottom: number; left: number; width?: number },
  cells: number,
  more: boolean,
  viewport: { width: number; height: number },
): { side: number; align: number; reveal: number } {
  const box = stripBoxSize(cells, more)
  const width = Math.max(box.width, Math.round(rect.width ?? 0))
  const height = box.height
  const overflowRight = rect.left + width - (viewport.width - EDGE)
  const align = overflowRight > 0 ? -Math.min(Math.round(overflowRight), Math.max(0, Math.round(rect.left - EDGE))) : 0
  return { side: GAP, align, reveal: Math.max(0, Math.ceil(rect.bottom + GAP + height + EDGE - viewport.height)) }
}

/** 목록 끝 빈 자리 높이 — 카드가 화면 아래 끝에 닿아 있어도 상자를 다 보이려고 올려야 하는 높이(틈 + 상자 + 화면 끝 여백, 칸 수와 상관없다). */
export const HISTORY_BOX_ROOM = GAP + stripBoxSize(1, false).height + EDGE

/** 목록 끝 빈 자리(검토 rev-director 3) — 목록을 끝까지 내렸거나 짧아 스크롤이 없으면 마지막 줄 카드의 상자를 올려 보일 곳이 없어
 *  화면 아래로 잘렸다. 카드 목록(Storyboard 보드 · Director 스토리보드 보기 · Artist)의 스크롤 내용 맨 끝에 둔다. */
export function HistoryBoxRoom() {
  return <div aria-hidden data-testid="history-box-room" className="shrink-0" style={{ height: HISTORY_BOX_ROOM }} />
}

/** 화면을 올려 달라는 알림 — 스크롤 칸이 아닌 화면(Director 노드 캔버스)이 받아 그만큼 옮기고 preventDefault 한다. */
export const REVEAL_EVENT = 'version-history-reveal'

/** 화면을 올린 뒤 상자를 열어 두는 시간 — 마우스는 그대로인데 카드가 올라가 브라우저가 "카드를 떠났다"고 알려도 이 동안은 닫지 않는다.
 *  지나면 마우스가 카드에도 상자에도 없을 때만 닫는다. */
export const REVEAL_HOLD_MS = 500

/** 화면을 올린 뒤 상자를 닫을지 — 열어 두는 동안은 닫지 않는다(브라우저가 알리는 "카드를 떠났다"는 화면이 옮겨서 생긴 것). */
export function closeWhileRevealing(now: number, holdUntil: number): boolean {
  return now >= holdUntil
}

/** 카드를 담은 요소 사슬 — DOM 요소면 되고, 시험은 흉내 낸 칸을 준다. */
export interface RevealBox {
  parentElement: RevealBox | null
  scrollHeight?: number
  clientHeight?: number
  scrollTop?: number
  scrollBy?: (options: ScrollToOptions) => void
}

/** 상자가 화면 아래로 px 만큼 모자라면: 먼저 카드가 알림(REVEAL_EVENT)을 올려 보내고, 받은 화면이 없으면 카드를 담은 스크롤 칸을
 *  가까운 것부터 더 내릴 수 있는 만큼 내린다(모자란 만큼까지). 카드가 화면 위로 함께 올라가 상자가 카드 아래 그대로 보인다.
 *  한 번에 옮긴다 — 부드럽게 옮기면 마우스가 카드를 벗어난 뒤 상자에 닿기 전에 상자가 닫혔다(12/01 브라우저 확인). */
export function revealBelow(
  trigger: RevealBox & { dispatchEvent: (event: Event) => boolean },
  px: number,
  styleOf: (element: RevealBox) => { overflowY: string } = (element) => getComputedStyle(element as unknown as Element),
): void {
  if (px <= 0) return
  const handled = !trigger.dispatchEvent(new CustomEvent(REVEAL_EVENT, { bubbles: true, cancelable: true, detail: { px } }))
  if (handled) return
  let left = px
  for (let box = trigger.parentElement; box && left > 0; box = box.parentElement) {
    if (!box.scrollBy || !/(auto|scroll|overlay)/.test(styleOf(box).overflowY)) continue
    const room = (box.scrollHeight ?? 0) - (box.clientHeight ?? 0) - (box.scrollTop ?? 0)
    if (room <= 0) continue
    const by = Math.min(left, Math.floor(room))
    box.scrollBy({ top: by, behavior: 'instant' })
    left -= by
  }
}

/** 상자 안 칸들(지금 칸 + 지난 칸 + 넘치는 수). 마우스 올림 판 안에 들고, 시험은 이것만 그려 본다. */
export function VersionStrip({ cards, more, onOpen, onMore }: {
  cards: readonly VersionStripCard[]
  more: number
  onOpen: (id: string) => void
  /** 지난 판 없이 상세 열기 — 지금 칸 · +N 이 부른다. */
  onMore: () => void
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
 *  지난 판이 없으면 감싸기만 하고 뜨지 않는다(판이 생겨도 카드를 다시 그리지 않게 늘 감싼다). 누르면(끌기 · 고르기) 닫는다.
 *  카드 안 단추에 초점이 가도 열지 않는다(마우스로만 — 키보드는 상세가 같은 일을 한다). */
export function VersionHistoryHover({ cards, more, onOpen, onMore, children }: {
  cards: readonly VersionStripCard[]
  more: number
  onOpen: (id: string) => void
  onMore: () => void
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [place, setPlace] = useState({ side: GAP, align: 0 })
  const triggerRef = useRef<HTMLElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const holdUntilRef = useRef(0)
  const has = cards.length > 0
  const changeOpen = (next: boolean) => {
    // 화면을 올리는 동안 온 닫기는 받지 않는다(마우스는 그대로인데 카드가 올라가 "떠났다"가 온다) — 끝나고 아래에서 다시 본다.
    if (!next && !closeWhileRevealing(Date.now(), holdUntilRef.current)) return
    // 열 때 카드 자리를 재어 상자 자리를 정하고, 화면 아래 끝이라 모자라면 그만큼 화면을 올린다(stripPlace · revealBelow).
    const trigger = triggerRef.current
    if (next && trigger) {
      const at = stripPlace(trigger.getBoundingClientRect(), cards.length, more > 0, { width: window.innerWidth, height: window.innerHeight })
      setPlace({ side: at.side, align: at.align })
      if (at.reveal > 0) {
        holdUntilRef.current = Date.now() + REVEAL_HOLD_MS
        revealBelow(trigger, at.reveal)
        // 화면이 다 옮긴 뒤: 마우스가 카드에도 상자에도 없으면 닫는다(있으면 다음 "떠났다"에서 평소처럼 닫힌다).
        window.setTimeout(() => {
          holdUntilRef.current = 0
          if (!trigger.matches(':hover') && !contentRef.current?.matches(':hover')) setOpen(false)
        }, REVEAL_HOLD_MS + 20)
      }
    }
    setOpen(next)
  }
  return (
    <HoverCard open={has && open} onOpenChange={changeOpen} openDelay={250} closeDelay={120}>
      <HoverCardTrigger
        asChild
        onPointerDown={() => setOpen(false)}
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
        // 칸 크기는 그림 비율 · 카드 폭과 상관없다. 상자 폭은 칸 폭과 카드 폭 중 큰 쪽(카드 밑을 다 덮는다 — 화면을 올린 뒤 카드 아래에 놓인 마우스가
        //   상자 위에 있게). 자리는 stripPlace — 늘 카드 아래, 화면에서 부딪혀도 뒤집지 않는다.
        //   화면을 올린 뒤(스크롤 · 캔버스 이동) 카드를 따라가게 매 장면 자리를 다시 잰다. 상세를 열면 닫는다.
        //   카드와 상자 사이 틈(6)은 보이지 않는 다리로 메운다 — 화면이 올라가 마우스가 그 틈에 놓여도 상자가 닫히지 않게.
        //   상자 안을 누르는 것이 카드(고르기 · 끌기)로 번지지 않게 막는다 — 상자는 body 로 나가 있어도 React 에서는 카드 아래다.
        <HoverCardContent
          ref={contentRef}
          side="bottom"
          align="start"
          sideOffset={place.side}
          alignOffset={place.align}
          avoidCollisions={false}
          updatePositionStrategy="always"
          className="relative w-auto max-w-none min-w-(--radix-hover-card-trigger-width) p-2 before:absolute before:inset-x-0 before:-top-2 before:h-2 before:content-['']"
          onClick={stop}
          onPointerDown={stop}
          onDoubleClick={stop}
          data-testid="version-history-hover"
        >
          <VersionStrip
            cards={cards}
            more={more}
            onOpen={(id) => { setOpen(false); onOpen(id) }}
            onMore={() => { setOpen(false); onMore() }}
          />
        </HoverCardContent>
      ) : null}
    </HoverCard>
  )
}

/** 실사 이미지 판(Director · Storyboard 가 같은 판 기록)의 작은 칸 — 이름 v{n}, 올린 그림 · 멈춘 뒤 끝난 그림은 덧말. currentId = 지금 판. */
export function imageVersionCards(versions: readonly PastImageVersion[], t: ReturnType<typeof useT>, currentId?: string | null): VersionStripCard[] {
  return versions.map((version) => ({
    id: version.id,
    label: `v${version.n}`,
    thumbUrl: version.thumbUrl,
    note: version.upload ? t('Uploaded image') : version.stopped ? t('Finished after it was stopped') : null,
    ...(currentId != null && version.id === currentId ? { current: true } : {}),
  }))
}
