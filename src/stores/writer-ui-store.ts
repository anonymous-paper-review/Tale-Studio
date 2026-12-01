import { create } from 'zustand'
import { persist } from 'zustand/middleware'

// Writer UI 상태 — 탭 선택만 영속화한다.

// 마스터 시트 탭('sheet')은 2026-10-20 오너 지시로 없앴다 — 마스터 시트는 [내보내기] 메뉴에서 받는다(lib/export/master-sheet).
// V2 프리뷰 탭('v2', #v2-tab 2026-08-17)은 2026-12-01 V2 엔진과 함께 없앴다(오너 결정 1).
//   탭 순서는 lib/writer/tab-order.ts.
export type WriterTab = 'storyboard' | 'dialogue'

interface WriterUiState {
  activeTab: WriterTab
  setActiveTab: (tab: WriterTab) => void
}

export function normalizeWriterTab(value: unknown): WriterTab {
  // 'dialogue'는 #dialogue-v4(2026-07-23)에서 활성화 — "준비 중" 시절 가드에 남아있으면
  //   setActiveTab이 대사탭 클릭을 조용히 무시한다(탭 전환 불가 실사고).
  // Producer로 옮겨진 트리트먼트의 이전 선택값('script') · 없어진 마스터 시트('sheet') · 없어진 V2 탭('v2')도 기본 화면으로 복구한다.
  return value === 'storyboard' || value === 'dialogue'
    ? value
    : 'storyboard'
}

export const useWriterUiStore = create<WriterUiState>()(
  persist(
    (set) => ({
      activeTab: 'storyboard',
      setActiveTab: (tab) => {
        const next = normalizeWriterTab(tab)
        if (tab !== next) return
        set({ activeTab: next })
      },
    }),
    {
      name: 'tale-writer-ui',
      partialize: (state) => ({ activeTab: state.activeTab }),
      merge: (persisted, current) => {
        const persistedState =
          persisted && typeof persisted === 'object'
            ? (persisted as Partial<WriterUiState>)
            : {}
        return {
          ...current,
          activeTab: normalizeWriterTab(persistedState.activeTab),
        }
      },
    },
  ),
)
