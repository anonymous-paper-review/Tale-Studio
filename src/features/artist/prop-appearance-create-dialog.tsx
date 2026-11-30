'use client'

import { Loader2, Plus } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useArtistStore } from '@/stores/artist-store'
import { NARRATIVE_TIME_LABELS } from '@/features/artist/appearance-create-dialog'
import { useLookCreateForm } from '@/features/artist/use-look-create-form'
import type { NarrativeTime } from '@/types/asset'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'

const TIMES: NarrativeTime[] = ['past', 'present', 'future']

/**
 * 소품 "+ 모습 추가"(m1126 A3, 오너 2026-11-26 "소품 모습 추가 버튼 만들기") — 배경의 location-appearance-create-dialog 와 같은 창.
 *   저장하면 모습 칸이 생기고, 기본 그림을 같은 물건의 참고로 그 모습 그림을 바로 그린다(그림은 무료 — Take 없음).
 *   오너 2026-12-01: 창은 모습이 저장되는 대로 닫히고 그림은 뒤에서 그린다. 창의 내용은 그 창을 연 카드의 것이다.
 */
export function PropAppearanceCreateDialog({ propId, onClose }: { propId: string | null; onClose: () => void }) {
  const t = useT()
  const prop = useArtistStore((s) => s.propAssets.find((p) => p.propId === propId))
  const createPropAppearance = useArtistStore((s) => s.createPropAppearance)
  const open = !!propId && !!prop
  const { form, canSave, edit, submit } = useLookCreateForm({
    target: open ? propId : null,
    onClose,
    failureLabel: t('Prop image'),
    // 화면 단추('ui')의 모습 만들기는 모습이 저장되면 돌아온다 — 그림은 스토어가 뒤에서 그린다.
    save: async ({ label, time, text: description }) => {
      if (!prop) throw new Error('Prop not found')
      return createPropAppearance(prop.propId, label.trim(), description.trim(), time, { generate: true, actor: 'ui' })
    },
  })
  const sameTimeExists = !!prop?.appearances?.some((a) => a.narrativeTime === form.time)

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="prop-appearance-create">
        <DialogHeader>
          <DialogTitle>{t('Add an appearance for {name}', { name: prop?.name ?? '' })}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="mb-1.5 block text-xs text-muted-foreground">{t('Appearance name')}</label>
            <Input value={form.label} onChange={(e) => edit({ label: e.target.value })} placeholder={t('E.g. Broken, Rusty, Opened')} />
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-muted-foreground">{t('When in the story')}</label>
            <div className="grid grid-cols-3 gap-2">
              {TIMES.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => edit({ time: key })}
                  className={cn(
                    'rounded-md border px-3 py-1.5 text-xs transition-colors',
                    form.time === key ? 'border-primary bg-primary/10' : 'border-border hover:bg-accent',
                  )}
                >
                  {t(NARRATIVE_TIME_LABELS[key])}
                </button>
              ))}
            </div>
            {sameTimeExists && (
              <p className="mt-1 text-[10px] text-muted-foreground">
                {t('An appearance for this time already exists. Scenes of this time use the first one that has an image.')}
              </p>
            )}
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-muted-foreground">{t('Prop description (what changes from the default)')}</label>
            <Textarea value={form.text} onChange={(e) => edit({ text: e.target.value })} rows={4} placeholder={t('E.g. the same sword, but snapped in half and rusted')} />
          </div>
          <p className="text-[10px] text-muted-foreground">
            {t('Saving creates the tab and draws its image right away, using the default prop image as the reference.')}
          </p>
          {form.error && <p role="alert" className="text-xs text-destructive">{form.error}</p>}
          <Button className="w-full" disabled={!canSave} aria-busy={form.saving} onClick={submit}>
            {form.saving ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
            {t('Add appearance and generate image')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
