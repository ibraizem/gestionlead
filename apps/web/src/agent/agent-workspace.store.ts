import { create } from 'zustand'

export type AgentUiState = 'OFFLINE' | 'AVAILABLE' | 'PAUSE'
export type ThemeMode = 'light' | 'dark'

type AgentWorkspaceState = {
  selectedLeadId: string | null
  state: AgentUiState
  pauseReason: string
  theme: ThemeMode
  selectLead: (leadId: string | null) => void
  setState: (state: AgentUiState, reason?: string) => void
  toggleTheme: () => void
}

export const useAgentWorkspaceStore = create<AgentWorkspaceState>((set) => ({
  selectedLeadId: null,
  state: 'OFFLINE',
  pauseReason: '',
  theme: 'light',
  selectLead: (selectedLeadId) => set({ selectedLeadId }),
  setState: (state, reason = '') => set({ state, pauseReason: reason }),
  toggleTheme: () =>
    set((current) => ({ theme: current.theme === 'light' ? 'dark' : 'light' })),
}))
