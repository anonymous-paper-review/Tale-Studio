'use client'

// Storyboard 보드의 [+ 샷 추가](오너 2026-12-02 "storyboard에서도 샷 추가 가능하게" · 리드 — Storyboard 가 열리면 콘티가 잠겨, Storyboard 에서 샷을 더하는 곳이 채팅뿐이었다).
//   콘티와 같은 창(add-item-dialog — 어디에 · 스토리 · 크기 · 연출)과 같은 저장(writer-store addShot)을 쓴다. [+ 씬 추가]는 두지 않는다(오너는 샷만).
//   자리는 보드 머리 탭 옆 하나(혼자 정한 것 — 어디에 넣을지는 창 왼쪽에서 고른다). 잠긴 Writer 에는 이야기를 나중에 적을 곳이 없어 스토리를 적어야 더한다(requireStory).
//   더한 샷의 콘티 그림은 Storyboard 보드가 이어 그린다(use-rough-fill — 저장이 끝나면 다시 맡는다). 공유 보기에서는 저장이 되지 않아 두지 않는다.
//   약속: tests/writer/storyboard-add-shot.test.ts · tests/writer/storyboard-add-shot-board.test.ts
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AddItemDialog } from '@/features/writer/add-item-dialog'
import { isDemoSession } from '@/lib/demo/context'
import { useT } from '@/lib/i18n'

export function StoryboardAddShot() {
  const t = useT()
  const [open, setOpen] = useState(false)
  if (isDemoSession()) return null
  return (
    <>
      <Button size="sm" variant="secondary" className="rounded-full px-3.5" onClick={() => setOpen(true)} data-testid="storyboard-add-shot">
        <Plus className="size-3.5" />
        {t('Add shot')}
      </Button>
      {open ? (
        <AddItemDialog
          open
          mode="shot"
          contextSceneId={null}
          requireStory
          onOpenChange={(next) => {
            if (!next) setOpen(false)
          }}
        />
      ) : null}
    </>
  )
}
