import type { Provider, SessionConversation } from '@aglit-ai/types';
import { create } from 'zustand';

export interface SessionNavigationRequest {
  agentId: string;
  provider: Provider;
  session: SessionConversation;
  source?: 'delegation' | 'manual';
  createdAt: number;
}

interface SessionNavigationState {
  pendingRequest: SessionNavigationRequest | null;
  requestNavigation: (request: SessionNavigationRequest) => void;
  consumeNavigation: () => SessionNavigationRequest | null;
  clear: () => void;
}

export const useSessionNavigationStore = create<SessionNavigationState>((set, get) => ({
  pendingRequest: null,
  requestNavigation: request => {
    set({ pendingRequest: request });
  },
  consumeNavigation: () => {
    const current = get().pendingRequest;
    if (current) {
      set({ pendingRequest: null });
    }
    return current;
  },
  clear: () => set({ pendingRequest: null }),
}));
