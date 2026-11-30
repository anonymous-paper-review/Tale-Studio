'use client'

import { Loader2, Plus } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useLookCreateForm } from '@/features/artist/use-look-create-form'
import { useArtistStore } from '@/stores/artist-store'
import type { NarrativeTime } from '@/types/asset'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'

const TIMES: NarrativeTime[] = ['past', 'present', 'future']
export const NARRATIVE_TIME_LABELS: Record<NarrativeTime, string> = {
  past: 'Past',
  present: 'Present',
  future: 'Future',
}

/**
 * "+ 모습 추가"(약속 C2, 2026-09-04) — 이름·시점(과거/현재/미래)·외형을 적고 저장하면 새 탭이 생기고,
 *   오너 결정(C4)대로 이미지가 바로 만들어진다(기본 모습 얼굴을 참조). 기본 모습 이미지가 없으면 서버가 거부한다.
 *   오너 2026-12-01: 창은 모습이 저장되는 대로 닫히고 그림은 뒤에서 그린다 — 카드가 새 모습 칸으로 옮겨 그리는 중을 보인다.
 *   창의 글 · 진행 · 안내는 그 창을 연 카드의 것이다(다른 카드로 열거나 닫으면 버린다, use-look-create-form).
 */
export function AppearanceCreateDialog({
  charId,
  onClose,
}: {
  charId: string | null
  onClose: () => void
}) {
  const t = useT()
  const char = useArtistStore((s) => s.characterAssets.find((c) => c.characterId === charId))
  const createAppearance = useArtistStore((s) => s.createAppearance)
  const open = !!charId && !!char
  const { form, canSave, edit, submit } = useLookCreateForm({
    target: open ? charId : null,
    onClose,
    failureLabel: t('Character image'),
    // 화면 단추('ui')의 모습 만들기는 모습이 저장되면 돌아온다 — 그림은 스토어가 뒤에서 그린다.
    save: async ({ label, time, text: appearance }) => {
      if (!char) throw new Error('Character not found')
      return createAppearance(char.characterId, label.trim(), appearance.trim(), time, { generate: true, actor: 'ui' })
    },
  })
  const sameTimeExists = !!char?.appearances.some((a) => a.narrativeTime === form.time)

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('Add an appearance for {name}', { name: char?.name ?? '' })}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="mb-1.5 block text-xs text-muted-foreground">{t('Appearance name')}</label>
            <Input value={form.label} onChange={(e) => edit({ label: e.target.value })} placeholder={t('E.g. Younger days, Injured')} />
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
                {t('An appearance for this time already exists. Writer picks the default one automatically.')}
              </p>
            )}
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-muted-foreground">{t('Appearance (what changes from the default look)')}</label>
            <Textarea value={form.text} onChange={(e) => edit({ text: e.target.value })} rows={4} placeholder={t('E.g. gray hair, a scar across the left eye, worn leather coat')} />
          </div>
          <p className="text-[10px] text-muted-foreground">
            {t('Saving creates the tab and generates its image right away, using the default appearance as the face reference.')}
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
