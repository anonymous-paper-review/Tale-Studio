'use client'

// Storyboard 샷 고치기 팝업(프로토타입 S2, 2026-10-20 오너 "HTML 확인해서 팝업 수정") — 카드를 누르면 열린다.
//   두 묶음: 시작 고치기(스토리 · 대사 · 샷 타입 — 적용하면 저장한 내용으로 그 샷의 러프를 새로 그린다) /
//   연출 고치기(왼쪽 연출 그림에 화살표 그리기 · 길이 · [연출만 다시 만들기]).
//   앵글 · 조명은 러프가 아직 따르지 않아(무대 설계 값을 쓴다) 2차 — 보이기만 하고 바뀌지 않는 칸은 두지 않는다(검토 지적).
//   약속 I(2026-09-04): 시작 · 연출 · 끝 세 장은 따로 다시 만들 수 있어 왼쪽 아래에 그대로 둔다(프로토타입은 끝을 뺐다 — 오너 결정 대기).
//   저장할 곳이 아직 없는 카메라 무브먼트 · 방향 · 액션 · 샷별 모습, 새 러프 비교(S3c)는 2차. 등장인물은 보기만(바꾸려면 모습 표까지 함께 — 2차).
//   Director 그리드는 예전 연출 편집 팝업을 그대로 쓴다(ShotDetailDialog 기본).
//   v3(2026-11-03 오너 "v3로 적용"): 테두리 대신 면 색 · 둥근 그림 칸 · 묶음 고르기는 선택 카드(OptionCard) · [시작 | 연출]은 눌린 칸 탭. 동작 · 글은 그대로.
//   W5(오너 2026-11-26 "화면 막는 창 대신 카드에 기다림"): [적용 · 러프 다시 그리기] · [연출만 다시 만들기]는 저장하고 그리기를 맡긴 뒤 창을 닫는다 —
//   그리는 동안은 그 카드에만 기다림이 보이고 화면 · 채팅 · 레일은 잠그지 않는다. 그리는 중인 카드는 다시 그리는 단추가 꺼진다(대사만 저장은 된다).
//   readOnly(오너 2026-12-02 "storyboard 넘어오면 writer에서 수정 못 하게 막아줘. (producer가 잠긴 것처럼)"): Storyboard 가 열린 프로젝트의 콘티는
//   보기만 되는 창 — 세 장 · 이야기 · 인물 · 배경 · 대사 · 샷 타입 · 길이를 보이고, 고치는 칸 · 다시 그리기 · [적용]이 없다(단추는 [닫기] 하나).
import { useState } from 'react'
import { ArrowRight, Minus, Plus, RefreshCw, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { OptionCard } from '@/components/controls/choice-chip'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { ThumbImage } from '@/components/thumb-image'
import { withCacheBust } from '@/components/rough-frame-cycle'
import { DirectingArrowEditor } from '@/features/writer/directing-arrow-editor'
import { EndRedrawAsk, UnsavedArrowsConfirm, applyDirectionTab, directionApplyEnabled, useUnsavedArrowsGuard } from '@/features/writer/unsaved-arrows-confirm'
import { RoughFramesStill } from '@/features/writer/rough-frames-still'
import { SHOT_TYPES, SHOT_TYPE_DESCRIPTIONS } from '@/features/writer/shot-type-info'
import { CAMERA_ANGLES, angleOfCamera, applyStartEdit, nextApplyStep, redrawBlockedWhileDrawing, redrawDirectionOnly, sceneShotLabel, startApplyKind, startChanges, type ApplyKind, type RoughFrame } from '@/lib/writer/shot-edit'
import { useBoardUiStore } from '@/features/writer/board-ui-store'
import { invalidateShots } from '@/lib/shots-cache'
import { flushShotSave, useWriterStore } from '@/stores/writer-store'
import { useProjectStore } from '@/stores/project-store'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'
import type { DialogueLine, RoughStoryboardImage, Shot, ShotType } from '@/types'
import { useLocaleStore } from '@/stores/locale-store'
import { directingEditHeaders } from '@/lib/writer/directing-edit-url'

interface Draft {
  actionDescription: string
  dialogueLines: DialogueLine[]
  shotType: ShotType
  durationSeconds: number
}

function draftOf(shot: Shot): Draft {
  return {
    actionDescription: shot.actionDescription,
    dialogueLines: shot.dialogueLines.map((line) => ({ ...line })),
    shotType: shot.shotType,
    durationSeconds: shot.durationSeconds,
  }
}

export function StoryboardShotDialog({ shotId, panel, onOpenChange, drawing = false, readOnly = false }: {
  shotId: string | null
  panel: RoughStoryboardImage | null
  onOpenChange: (open: boolean) => void
  /** 그 샷을 지금 그리는 중(보드가 안다) — 다시 그리는 단추를 끈다(W5). */
  drawing?: boolean
  /** Storyboard 가 열린 프로젝트의 콘티(contiLockedAt) — 보기만 되는 창으로 연다(오너 2026-12-02). */
  readOnly?: boolean
}) {
  const t = useT()
  // 창 머리의 샷 이름은 화면 언어("씬 2 · 샷 8" · "Scene 2 · Shot 8", 오너 2026-11-14 답 7).
  const locale = useLocaleStore((s) => s.locale)
  const shot = useWriterStore((s) => s.shots.find((x) => x.shotId === shotId))
  const shots = useWriterStore((s) => s.shots)
  const sceneManifest = useWriterStore((s) => s.sceneManifest)
  const loadProject = useWriterStore((s) => s.loadProject)
  const updateShot = useWriterStore((s) => s.updateShot)
  const projectId = useProjectStore((s) => s.projectId)
  const [tab, setTab] = useState<'start' | 'direction'>('start')
  // 고치는 중인 값 — 팝업을 열 때마다 저장된 샷에서 새로 시작한다(닫으면 버린다 · 채팅이 바꾼 값을 되돌리지 않게, 검토 지적).
  const [draft, setDraft] = useState<{ shotId: string | null; value: Draft | null }>({ shotId: null, value: null })
  // 고친 내용을 저장하는 동안만 단추를 막는다 — 그리기는 맡기고 창을 닫는다(W5).
  const [saving, setSaving] = useState(false)
  // [적용] 뒤 남은 일(nextApplyStep) — 'redraw' = 저장은 됐고 그리기만 다시, 'resave' = 저장부터 다시.
  const [retryStep, setRetryStep] = useState<'redraw' | 'resave' | null>(null)
  // 저장이 실패한 [적용]이 하려던 일 — 다시 저장할 때 화면에는 이미 고친 값이 있어 무엇을 고쳤는지 다시 셀 수 없다.
  const [resaveKind, setResaveKind] = useState<ApplyKind>('redraw')
  const [applying, setApplying] = useState(false)
  const close = () => { if (!saving) onOpenChange(false) }
  // 연출 탭에 저장하지 않은 화살표가 있으면 [적용]이 켜지고, 닫기 전에 묻는다(2026-11-14 오너 고장 · 리드 ①②).
  const guard = useUnsavedArrowsGuard(close)

  if (!shotId && draft.shotId) {
    setDraft({ shotId: null, value: null })
    setRetryStep(null)
  }
  if (!shot || !projectId) return null
  if (draft.shotId !== shot.shotId) {
    setDraft({ shotId: shot.shotId, value: draftOf(shot) })
    setTab('start')
    setRetryStep(null)
  }
  const value = draft.shotId === shot.shotId && draft.value ? draft.value : draftOf(shot)
  const patch = (next: Partial<Draft>) => setDraft({ shotId: shot.shotId, value: { ...value, ...next } })

  const label = sceneShotLabel(sceneManifest, shots, shot.shotId, locale) ?? ''
  const scene = sceneManifest?.scenes.find((item) => item.sceneId === shot.sceneId)
  const location = sceneManifest?.locations.find((item) => item.locationId === scene?.location)
  const castNames = shot.characters.map((id) => sceneManifest?.characters.find((c) => c.characterId === id)?.name ?? id)
  const completed = panel?.status === 'completed' && !!panel.frames
  const frames = completed ? panel!.frames! : null
  const changes = startChanges(shot, value)
  const startDirty = Object.keys(changes).length > 0
  // [적용]이 할 일 — 그림에 보이는 칸을 고쳤거나 앞선 [적용]의 그리기가 남았으면 저장하고 다시 그린다. 대사만이면 저장만(리드 결정 D2).
  const applyKind: ApplyKind = completed && (retryStep === 'redraw' || (retryStep === 'resave' && resaveKind === 'redraw')) ? 'redraw' : startApplyKind(changes, completed)
  // 러프가 있는데 저장만 하는 [적용](대사만 고침) — 단추와 안내가 그렇다고 말한다.
  const saveOnly = completed && applyKind === 'save' && (startDirty || retryStep === 'resave')
  const durationDirty = value.durationSeconds !== shot.durationSeconds
  const angleLabel = t(CAMERA_ANGLES.find((item) => item.value === angleOfCamera(shot.camera))?.label ?? 'Eye level')

  const refresh = async () => {
    await invalidateShots(projectId)
    await loadProject()
  }
  const regenerate = async (frame: RoughFrame): Promise<boolean> => {
    try {
      const res = await fetch('/api/writer/rough-directing-edit', {
        method: 'POST',
        headers: directingEditHeaders(locale),
        body: JSON.stringify({ action: 'regenerate-frame', projectId, shotId: shot.shotId, frame }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        toast.error(body?.error ?? t('Regeneration failed'))
        return false
      }
      return true
    } catch {
      toast.error(t('Regeneration failed'))
      return false
    }
  }
  const applyStart = async () => {
    // 저장이 실패했던 고침은 화면에 이미 고친 값이 있어 바뀐 것이 없어 보여도 다시 저장한다(저장은 그 샷의 지금 값을 통째로 쓴다).
    if (startDirty || retryStep === 'resave') updateShot(shot.shotId, changes)
    setResaveKind(applyKind)
    if (applyKind === 'save') {
      // 아직 러프가 없는 샷(보드가 빠진 러프를 그릴 때 고친 내용으로 그린다)이나 대사만 고친 샷(러프는 대사를 그리지 않는다) — 저장만 한다.
      try {
        await flushShotSave(shot.shotId)
        setRetryStep(null)
        onOpenChange(false)
      } catch {
        setRetryStep('resave')
        toast.error(t('Could not save the changes. Please try again.'))
      }
      return
    }
    // 저장하고 그리기를 보드에 맡긴 뒤 창을 닫는다(W5) — 보드가 채팅 [러프 다시 그리기]와 같은 길로 그 샷만 다시 그리고,
    //   그림이 있는 카드라 보드를 잠그지 않고 그 카드에 기다림을 보인다. 다 그리면 카드가 바뀌고, 실패하면 카드에 [다시 시도]가 남는다.
    setSaving(true)
    let saved = false
    let handedOff = false
    try {
      handedOff = await applyStartEdit({
        save: async () => {
          await flushShotSave(shot.shotId)
          saved = true
        },
        redrawShot: async () => {
          useBoardUiStore.getState().requestRoughRedraw(projectId, [shot.shotId])
          return true
        },
      })
    } catch {
      toast.error(t('Could not save the changes. Please try again.'))
    } finally {
      setSaving(false)
    }
    const next = nextApplyStep({ saved, handedOff })
    setRetryStep(next === 'close' ? null : next)
    if (next === 'close') {
      toast.success(t('Redrawing the rough of this shot. The card updates when it is done.'))
      onOpenChange(false)
    }
  }
  const redrawDirection = async () => {
    if (durationDirty) updateShot(shot.shotId, { durationSeconds: value.durationSeconds })
    const shotId = shot.shotId
    // 창을 닫고 그 카드에 기다림을 보인다(W5) — 연출 그림은 몇십 초 걸리는 한 번의 요청이라 끝날 때까지(실패해도) 카드에 표시를 남긴다.
    useBoardUiStore.getState().markCardDrawing(projectId, shotId)
    onOpenChange(false)
    let ok = false
    try {
      ok = await redrawDirectionOnly({
        save: () => flushShotSave(shotId),
        regenerate: (frame) => regenerate(frame),
      })
    } catch {
      toast.error(t('Could not save the changes. Please try again.'))
    } finally {
      // 새 그림을 다시 읽은 뒤에 표시를 지운다 — 지우자마자 옛 그림이 잠깐 보이지 않게.
      await refresh().catch(() => undefined)
      useBoardUiStore.getState().clearCardDrawing(projectId, shotId)
    }
    if (ok) toast.success(t('Redrew the directing frame. The other two are unchanged.'))
  }
  const saveDuration = async () => {
    updateShot(shot.shotId, { durationSeconds: value.durationSeconds })
    try {
      await flushShotSave(shot.shotId)
      onOpenChange(false)
    } catch {
      toast.error(t('Could not save the changes. Please try again.'))
    }
  }

  // 탭 바꾸기 — 연출 탭에 저장하지 않은 화살표가 있으면 닫기와 같은 물음을 거친다(편집기가 사라지며 그린 것이 없어진다, 리드 2026-11-14).
  const requestTab = (key: 'start' | 'direction') => guard.requestSwitch(tab, key, () => setTab(key))

  // 연출 탭 [적용] — 그린 화살표부터 저장하고, 길이를 바꿨으면 길이를 저장한 뒤 닫는다(리드 ①).
  const applyDirection = async () => {
    setApplying(true)
    try {
      await applyDirectionTab({ arrowsDirty: guard.dirty, durationDirty }, { saveArrows: guard.saveArrows, saveDuration, close })
    } finally {
      setApplying(false)
    }
  }

  // 큰 그림 — 장 전체가 보이게(자르지 않음, w-live 찾은 것 3). 창 왼쪽 칸은 높이가 정해진 세로 줄이라 overflow-hidden 상자가 줄어들며
  //   세로(9:16) 장의 위쪽 띠만 남았다(잠기기 전 고치는 창도 같은 상자 — 전부터 있던 것). 상자는 줄어들지 않고(shrink-0),
  //   그림 칸은 폭을 채우되 높이를 넘지 않고, 그림은 그 칸 안에 비율 그대로 들어간다(object-contain — 세로 장은 높이에 맞춰 가운데,
  //   가로 장은 폭에 맞춘다). 썸네일이 작아도 폭까지 키운다(w-auto 면 가로 장이 썸네일 크기로 작아졌다).
  const bigFrame = (url: string | null | undefined, caption: string) => (
    <div className="relative flex shrink-0 justify-center overflow-hidden rounded-[14px] bg-art-placeholder">
      {url && panel ? (
        <ThumbImage src={withCacheBust(url, panel.generatedAt)} alt={caption} className="block h-auto max-h-[46vh] w-full object-contain" />
      ) : (
        <div className="flex aspect-video w-full items-center justify-center text-caption text-muted-foreground">{t('Not sketched yet')}</div>
      )}
      <span className="pointer-events-none absolute bottom-2 right-2 rounded-[6px] bg-black/45 px-1.5 py-px text-micro font-semibold text-foreground">{caption}</span>
    </div>
  )

  // 보기만 되는 창(오너 2026-12-02 — Storyboard 가 열린 프로젝트의 콘티). 고치는 창과 같은 두 칸 모양에 글만 놓는다.
  if (readOnly) {
    const speakerOf = (id: string | null) => (id ? sceneManifest?.characters.find((c) => c.characterId === id)?.name ?? id : t('Narration'))
    const viewNote = t('The rough storyboard is confirmed, so you can view this shot but not change it.')
    return (
      <Dialog open={!!shotId} onOpenChange={(open) => { if (!open) onOpenChange(false) }}>
        <DialogContent frame="work" className="flex max-h-[92vh] flex-col gap-0 p-0 sm:max-w-[1080px]" data-testid="shot-view">
          <DialogHeader className="shrink-0 border-b border-border-subtle px-6 py-4">
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription>{viewNote}</DialogDescription>
          </DialogHeader>
          <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] md:overflow-hidden">
            <div className="flex min-w-0 flex-col gap-3 p-6 md:overflow-y-auto">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-num text-label font-semibold text-foreground">{label}</span>
                <span className="font-num text-meta text-subtle-foreground">{t('{seconds}s', { seconds: shot.durationSeconds })} · {shot.shotType} · {angleLabel}</span>
              </div>
              {bigFrame(frames?.start, t('Start'))}
              {completed && panel ? (
                <RoughFramesStill key={`still-${shot.shotId}-${panel.generatedAt}`} projectId={projectId} shotId={shot.shotId} panel={panel} onRegenerated={() => {}} readOnly />
              ) : null}
            </div>
            <div className="flex min-w-0 flex-col gap-5 border-t border-border-subtle p-6 md:overflow-y-auto md:border-l md:border-t-0">
              <Field title={t('Story (action)')}>
                <p className="whitespace-pre-wrap text-body text-foreground">{shot.actionDescription}</p>
              </Field>
              <Field title={t('Characters')}>
                {castNames.length ? (
                  <div className="flex flex-wrap gap-1.5">{castNames.map((name) => <span key={name} className="rounded-full bg-card px-3 py-1 text-caption text-foreground">{name}</span>)}</div>
                ) : <p className="text-caption text-muted-foreground">{t('No one appears in this shot')}</p>}
              </Field>
              <Field title={t('Background')}>
                <span className="self-start rounded-full bg-card px-3 py-1 text-caption text-foreground">{location?.name ?? scene?.location ?? t('None')}</span>
              </Field>
              <Field title={t('Dialogue')}>
                {shot.dialogueLines.length ? (
                  <ul className="flex flex-col gap-1.5">
                    {shot.dialogueLines.map((line, index) => (
                      <li key={index} className="text-label">
                        <span className="mr-1.5 font-semibold text-foreground">{speakerOf(line.characterId ?? null)}</span>
                        <span className="text-muted-foreground">&ldquo;{line.text}&rdquo;</span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-caption text-muted-foreground">{t('No dialogue')}</p>}
              </Field>
              <Field title={t('Shot type (camera focus)')}>
                <p className="text-label text-foreground">{shot.shotType} <span className="text-muted-foreground">· {t(SHOT_TYPE_DESCRIPTIONS[shot.shotType] ?? shot.shotType)}</span></p>
              </Field>
              <Field title={t('Length')}>
                <p className="font-num text-label tabular-nums text-foreground">{t('{seconds}s', { seconds: shot.durationSeconds })}</p>
              </Field>
            </div>
          </div>
          <DialogFooter className="shrink-0 border-t border-border-subtle px-6 py-3">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('Close')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  const groupCard = (key: 'start' | 'direction', title: string, sub: string) => (
    <OptionCard
      title={title}
      description={sub}
      selected={tab === key}
      onClick={() => requestTab(key)}
      className="flex-1"
      data-testid={`shot-edit-group-${key}`}
    />
  )

  return (
    <>
      <Dialog open={!!shotId} onOpenChange={(open) => { if (!open) guard.requestClose() }}>
        <DialogContent frame="work" className="flex max-h-[92vh] flex-col gap-0 p-0 sm:max-w-[1080px]" showCloseButton={!saving} data-testid="shot-edit">
          <DialogHeader className="shrink-0 border-b border-border-subtle px-6 py-4">
            <DialogTitle>{t('{label} · edit', { label })}</DialogTitle>
            <DialogDescription>{t('Edit in two groups. Changing the story or shot type redraws the rough of this shot, and changing only the dialogue just saves it. Editing the directing frame changes only that frame.')}</DialogDescription>
          </DialogHeader>
          <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] md:overflow-hidden">
            <div className="flex min-w-0 flex-col gap-3 p-6 md:overflow-y-auto">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-num text-label font-semibold text-foreground">{label}</span>
                <span className="font-num text-meta text-subtle-foreground">{t('{seconds}s', { seconds: value.durationSeconds })} · {value.shotType} · {angleLabel}</span>
                <span className="ml-auto inline-flex gap-0.5 rounded-lg bg-card p-[3px]">
                  {(['start', 'direction'] as const).map((key) => (
                    <button key={key} type="button" onClick={() => requestTab(key)} aria-pressed={tab === key} className={cn('rounded-[9px] px-3 py-1 text-label transition-colors', tab === key ? 'bg-accent font-semibold text-foreground' : 'font-medium text-subtle-foreground hover:text-foreground')}>
                      {t(key === 'start' ? 'Start' : 'Directing')}
                    </button>
                  ))}
                </span>
              </div>
              {tab === 'direction' && completed && panel ? (
                <DirectingArrowEditor
                  key={shot.shotId}
                  projectId={projectId}
                  shotId={shot.shotId}
                  panel={panel}
                  onSaved={() => void loadProject()}
                  ref={guard.editorRef}
                  onDirtyChange={guard.setDirty}
                  // 가운데 장 화살표를 저장하면 끝 장도 이 화살표대로 다시 그릴지 묻고, [끝 장 다시 그리기]도 같은 물음으로(D10 · W3 2026-11-26).
                  onArrowsSaved={() => guard.askEnd({ projectId, shotId: shot.shotId, onRedrawn: () => loadProject() })}
                  onRedrawEnd={() => guard.askEnd({ projectId, shotId: shot.shotId, onRedrawn: () => loadProject() })}
                />
              ) : (
                bigFrame(tab === 'start' ? frames?.start : frames?.direction, t(tab === 'start' ? 'Start' : 'Directing'))
              )}
              {completed && panel ? (
                <RoughFramesStill
                  key={`still-${shot.shotId}-${panel.generatedAt}`}
                  projectId={projectId}
                  shotId={shot.shotId}
                  panel={panel}
                  onRegenerated={() => void loadProject()}
                  confirmRedraw={guard.requestRedraw}
                />
              ) : null}
              <p className="text-caption text-muted-foreground">{shot.actionDescription}</p>
            </div>

            <div className="flex min-w-0 flex-col gap-5 border-t border-border-subtle p-6 md:overflow-y-auto md:border-l md:border-t-0">
              <div className="flex items-stretch gap-2">
                {groupCard('start', t('Edit the start'), t('Story · dialogue · shot type'))}
                <span className="self-center text-caption text-subtle-foreground">{t('→ follows')}</span>
                {groupCard('direction', t('Edit the directing'), t('Arrows · length'))}
              </div>

              {tab === 'start' ? (
                <>
                  <Field title={t('Story (action)')}>
                    <Textarea value={value.actionDescription} onChange={(e) => patch({ actionDescription: e.target.value })} rows={3} placeholder={t('What happens in this shot')} data-testid="shot-edit-story" />
                  </Field>
                  <Field title={t('Characters')} hint={t('From the Artist list')}>
                    {castNames.length ? (
                      <div className="flex flex-wrap gap-1.5">{castNames.map((name) => <span key={name} className="rounded-full bg-card px-3 py-1 text-caption text-foreground">{name}</span>)}</div>
                    ) : <p className="text-caption text-muted-foreground">{t('No one appears in this shot')}</p>}
                  </Field>
                  <Field title={t('Background')}>
                    <span className="self-start rounded-full bg-card px-3 py-1 text-caption text-foreground">{location?.name ?? scene?.location ?? t('None')}</span>
                  </Field>
                  <Field title={t('Dialogue')} hint={t('Dialogue you write stays as written')}>
                    <div className="flex flex-col gap-2">
                      {value.dialogueLines.map((line, index) => (
                        <div key={index} className="flex items-center gap-2">
                          <Select value={line.characterId ?? '__narration'} onValueChange={(next) => patch({ dialogueLines: value.dialogueLines.map((item, i) => (i === index ? { ...item, characterId: next === '__narration' ? null : next } : item)) })}>
                            <SelectTrigger className="h-8 w-28 shrink-0 text-xs"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__narration">{t('Narration')}</SelectItem>
                              {shot.characters.map((id, i) => <SelectItem key={id} value={id}>{castNames[i]}</SelectItem>)}
                            </SelectContent>
                          </Select>
                          <Input value={line.text} onChange={(e) => patch({ dialogueLines: value.dialogueLines.map((item, i) => (i === index ? { ...item, text: e.target.value } : item)) })} className="h-8 text-sm" />
                          <Button size="icon" variant="ghost" className="size-8 shrink-0" aria-label={t('Delete')} onClick={() => patch({ dialogueLines: value.dialogueLines.filter((_, i) => i !== index) })}>
                            <X className="size-3.5" />
                          </Button>
                        </div>
                      ))}
                      <Button size="sm" variant="secondary" className="self-start rounded-full px-3.5" onClick={() => patch({ dialogueLines: [...value.dialogueLines, { characterId: shot.characters[0] ?? null, text: '', emotion: '', delivery: '', durationHint: 0 }] })}>
                        <Plus className="size-3.5" />{t('Dialogue')}
                      </Button>
                    </div>
                  </Field>
                  <Field title={t('Shot type (camera focus)')}>
                    <Select value={value.shotType} onValueChange={(next) => patch({ shotType: next as ShotType })}>
                      <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {SHOT_TYPES.map((type) => <SelectItem key={type} value={type}>{type} <span className="text-muted-foreground">· {t(SHOT_TYPE_DESCRIPTIONS[type] ?? type)}</span></SelectItem>)}
                      </SelectContent>
                    </Select>
                  </Field>
                  <p className="text-caption text-muted-foreground">{!completed ? t('This shot has no rough yet. It is drawn with your changes.') : saveOnly ? t('Dialogue does not show in the rough, so applying only saves it. The rough stays as it is.') : t('Applying saves the changes and redraws the rough of this shot (start · directing · end).')}</p>
                </>
              ) : (
                <>
                  <Field title={t('Length')}>
                    <div className="flex items-center gap-2">
                      <Button size="icon" variant="secondary" className="size-8 rounded-full" aria-label={t('Shorter')} disabled={value.durationSeconds <= 1} onClick={() => patch({ durationSeconds: Math.max(1, value.durationSeconds - 1) })}><Minus className="size-3.5" /></Button>
                      <span className="w-14 text-center font-num text-label tabular-nums">{t('{seconds}s', { seconds: value.durationSeconds })}</span>
                      <Button size="icon" variant="secondary" className="size-8 rounded-full" aria-label={t('Longer')} disabled={value.durationSeconds >= 30} onClick={() => patch({ durationSeconds: Math.min(30, value.durationSeconds + 1) })}><Plus className="size-3.5" /></Button>
                    </div>
                  </Field>
                  <p className="text-caption text-muted-foreground">{completed ? t('Draw or erase arrows on the directing frame on the left, then save. The card updates right away.') : t('This shot has no rough yet.')}</p>
                  {completed ? (
                    <Button variant="secondary" className="self-start rounded-full" disabled={saving || drawing} onClick={() => guard.requestRedraw('direction', () => void redrawDirection())} data-testid="shot-edit-redraw-direction">
                      <RefreshCw className="size-4" />{t('Remake only the directing frame')}
                    </Button>
                  ) : null}
                </>
              )}
              {drawing ? (
                // 그리는 중인 카드(W5) — 다시 그리는 단추가 왜 꺼졌는지 알린다. 대사만 고친 [적용]은 된다.
                <p className="rounded-xl bg-card px-3.5 py-2.5 text-caption text-foreground" role="status" data-testid="shot-edit-drawing">{t('This shot is being drawn. You can redraw it once it is done.')}</p>
              ) : null}
              <p className="rounded-xl bg-card px-3.5 py-2.5 text-caption text-muted-foreground">{t('✦ You can also just say it: tell the agent "close-up on this shot" and it changes it for you.')}</p>
            </div>
          </div>
          <DialogFooter className="shrink-0 border-t border-border-subtle px-6 py-3">
            <Button variant="ghost" onClick={guard.requestClose} disabled={saving || applying}>{t('Cancel')}</Button>
            {tab === 'start' ? (
              <Button onClick={() => void applyStart()} disabled={saving || (!startDirty && !retryStep) || redrawBlockedWhileDrawing(drawing, applyKind)} data-testid="shot-edit-apply-start">
                {retryStep === 'redraw' && !startDirty ? t('Redraw') : completed && !saveOnly ? t('Apply · redraw the rough') : t('Apply')}<ArrowRight className="size-4" />
              </Button>
            ) : (
              <Button
                onClick={() => void applyDirection()}
                disabled={saving || applying || !directionApplyEnabled({ arrowsDirty: guard.dirty, durationDirty })}
                data-testid="shot-edit-apply-direction"
              >
                {t('Apply')}<ArrowRight className="size-4" />
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <UnsavedArrowsConfirm {...guard.confirm} />
      <EndRedrawAsk {...guard.endAsk} />
    </>
  )
}

function Field({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="flex flex-wrap items-baseline gap-x-2 text-label font-semibold text-foreground">
        {title}
        {hint ? <span className="text-caption font-normal text-subtle-foreground">{hint}</span> : null}
      </h3>
      {children}
    </section>
  )
}
