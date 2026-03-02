import { create } from 'zustand';

type ProfileNavigationType = 'browser' | 'container' | 'desktop';

interface ProfileNavigationRequest {
  type: ProfileNavigationType;
  profileId: string;
  createdAt: number;
}

interface ProfileNavigationState {
  pendingRequest: ProfileNavigationRequest | null;
  requestNavigation: (request: ProfileNavigationRequest) => void;
  consumeNavigation: () => ProfileNavigationRequest | null;
  clear: () => void;
}

export const useProfileNavigationStore = create<ProfileNavigationState>((set, get) => ({
  pendingRequest: null,
  requestNavigation: request => set({ pendingRequest: request }),
  consumeNavigation: () => {
    const current = get().pendingRequest;
    if (current) {
      set({ pendingRequest: null });
    }
    return current;
  },
  clear: () => set({ pendingRequest: null }),
}));
