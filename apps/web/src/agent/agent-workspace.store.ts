import { create } from 'zustand'

export type AgentUiState = 'OFFLINE' | 'AVAILABLE' | 'PAUSE'
type AgentWorkspaceState = {
  selectedLeadId: string | null
  state: AgentUiState
  pauseReason: string
  selectLead: (leadId: string | null) => void
  setState: (state: AgentUiState, reason?: string) => void
}

export const useAgentWorkspaceStore = create<AgentWorkspaceState>((set) => ({
  selectedLeadId: null,
  state: 'OFFLINE',
  pauseReason: '',
  selectLead: (selectedLeadId) => set({ selectedLeadId }),
  setState: (state, reason = '') => set({ state, pauseReason: reason }),
}))
