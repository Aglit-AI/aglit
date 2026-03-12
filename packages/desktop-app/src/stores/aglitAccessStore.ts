import { create } from 'zustand';
import type { AglitWebsiteBranding } from '@/components/aglit/aglitWorkspaceModel';

const STORAGE_KEY = 'aglit-active-access';

export interface ActiveAglitAccess {
  referenceId: string;
  slug: string;
  displayName?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  websiteBranding?: AglitWebsiteBranding;
  apiKeyId?: string;
  apiKeyName?: string;
  activatedAt: number;
}

interface AglitAccessState {
  activeAccess: ActiveAglitAccess | null;
  setActiveAccess: (
    access: Omit<ActiveAglitAccess, 'activatedAt'> & { activatedAt?: number }
  ) => void;
  clearActiveAccess: () => void;
}

const readInitialAccess = (): ActiveAglitAccess | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as ActiveAglitAccess;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    if (typeof parsed.referenceId !== 'string' || parsed.referenceId.trim().length === 0) {
      return null;
    }
    if (typeof parsed.slug !== 'string' || parsed.slug.trim().length === 0) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

const persistAccess = (access: ActiveAglitAccess | null) => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    if (!access) {
      window.localStorage.removeItem(STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(access));
  } catch {
    // Ignore storage failures.
  }
};

export const useAglitAccessStore = create<AglitAccessState>(set => ({
  activeAccess: readInitialAccess(),
  setActiveAccess: access =>
    set(() => {
      const normalized: ActiveAglitAccess = {
        ...access,
        activatedAt: access.activatedAt ?? Date.now(),
      };
      persistAccess(normalized);
      return { activeAccess: normalized };
    }),
  clearActiveAccess: () =>
    set(() => {
      persistAccess(null);
      return { activeAccess: null };
    }),
}));
