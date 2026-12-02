'use client'

// Director [+ 샷] · 빈 캔버스 우클릭 [샷 추가]가 묻는 이야기 한 칸(오너 2026-12-02 Writer 잠금 · 리드 결정) — Storyboard 가 열리면 콘티가 잠겨 이야기를 적을 곳이 없다.
//   적은 이야기로 채팅과 같은 길(lib/director/add-scene-shot)로 그 씬 맨 끝에 샷을 더한다. 크기 · 인물은 묻지 않는다(혼자 정한 것 — 크기는 비워 두면 앱이 정하고,
//   인물은 그 씬 인물을 물려받는다). Director 두 보기(노드 · 스토리보드)에 하나씩 붙지만 한 번에 하나만 보인다.
//   약속: tests/director/scene-popup-add-shot.test.ts · tests/director/pane-add-shot.test.ts
import { useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useT } from '@/lib/i18n'
import { submitDirectorShotStory, useCloseDirectorShotStoryOnLeave, useDirectorShotStoryStore } from '@/lib/director/add-scene-shot'
import { boardNodeNames } from '@/features/director/node-label'
import { useDirectorCanvasStore } from '@/stores/director-store'
import { useLocaleStore } from '@/stores/locale-store'
import { useWriterStore } from '@/stores/writer-store'
import { isSceneData } from '@/types/director'

export function AddShotStoryDialog() {
  // Director 화면이 내려가면 창을 닫는다(검토 rev-w-chat 낮음 4).
  useCloseDirectorShotStoryOnLeave()
  const sceneNodeId = useDirectorShotStoryStore((s) => s.sceneNodeId)
  if (!sceneNodeId) return null
  // 씬마다 새 칸 — 앞 창에서 적다 만 글이 다른 씬 창에 남지 않게.
  return <AddShotStoryForm key={sceneNodeId} sceneNodeId={sceneNodeId} />
}

function AddShotStoryForm({ sceneNodeId }: { sceneNodeId: string }) {
  const t = useT()
  const locale = useLocaleStore((s) => s.locale)
  const close = useDirectorShotStoryStore((s) => s.close)
  const [story, setStory] = useState('')
  const [saving, setSaving] = useState(false)
  const writerSceneId = useDirectorCanvasStore((s) => {
    const node = s.nodes.find((candidate) => candidate.id === sceneNodeId)
    return node && isSceneData(node.data) ? node.data.writerSceneId ?? null : null
  })
  const manifest = useWriterStore((s) => s.sceneManifest)
  const shots = useWriterStore((s) => s.shots)
  const sceneLabel = writerSceneId ? boardNodeNames(manifest, shots, locale).scenes.get(writerSceneId)?.label ?? null : null

  const submit = async () => {
    if (!story.trim() || saving) return
    setSaving(true)
    try {
      await submitDirectorShotStory(story, locale)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) close() }}>
      <DialogContent className="sm:max-w-[440px]" data-testid="director-add-shot-story">
        <DialogHeader>
          <DialogTitle>{t('Add shot')}</DialogTitle>
          {sceneLabel ? <DialogDescription>{t('It goes at the end of {scene}.', { scene: sceneLabel })}</DialogDescription> : null}
        </DialogHeader>
        <label className="flex flex-col gap-2">
          <span className="text-label font-semibold text-foreground">{t('What happens in this shot?')}</span>
          <Textarea
            value={story}
            onChange={(event) => setStory(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                void submit()
              }
            }}
            rows={3}
            autoFocus
            disabled={saving}
            placeholder={t('E.g. She takes out her phone and looks at the screen.')}
          />
        </label>
        <DialogFooter>
          <Button variant="secondary" size="sm" onClick={close} disabled={saving}>
            {t('Cancel')}
          </Button>
          <Button size="sm" onClick={() => void submit()} disabled={!story.trim() || saving}>
            {t('Add shot')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
