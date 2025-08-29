import { create } from 'zustand';
import { persist } from 'zustand/middleware';

type EmailProvider = 'gmail' | 'outlook' | null;

interface ActionPreferencesState {
  preferredEmailProvider: EmailProvider;
  setPreferredEmailProvider: (provider: EmailProvider) => void;
}

export const useActionPreferencesStore = create<ActionPreferencesState>()(
  persist(
    (set) => ({
      preferredEmailProvider: null,
      setPreferredEmailProvider: (provider: EmailProvider) => set({ preferredEmailProvider: provider })
    }),
    {
      name: 'action-preferences',
    }
  )
);

