import { create } from 'zustand';
import type {
  AglitWebsiteBranding,
  AglitWorkspaceRuntimeConfig,
} from '@/components/aglit/aglitWorkspaceModel';
import { useSelectedWorkspaceStore } from './selectedWorkspaceStore';

const STORAGE_KEY = 'aglit-active-access';

export interface ActiveWorkspaceAccess {
  workspaceId: string;
  slug: string;
  displayName?: string;
  taskIdPrefix?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  documentIconUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  websiteBranding?: AglitWebsiteBranding;
  runtimeConfig?: AglitWorkspaceRuntimeConfig;
  primaryAssistantEmployeeId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  apiKeyId?: string;
  apiKeyName?: string;
  bootstrapResources?: unknown;
  activatedAt: number;
}

type WorkspaceAccessPayloadLike = Partial<{
  workspaceId: string;
  slug: string;
  displayName: string;
  taskIdPrefix: string;
  companyId: string;
  organizationId: string;
  teamId: string;
  companyName: string;
  organizationName: string;
  teamName: string;
  companyLogoUrl: string;
  documentIconUrl: string;
  remoteAccessAllowedEmailPatterns: string[];
  websiteBranding: AglitWebsiteBranding;
  runtimeConfig: AglitWorkspaceRuntimeConfig;
  primaryAssistantEmployeeId: string;
  primaryAssistantName: string;
  primaryAssistantShortDescription: string;
  primaryAssistantExamplePhrases: string[];
  apiKeyId: string;
  apiKeyName: string;
  bootstrapResources: unknown;
}>;

interface WorkspaceAccessState {
  activeAccess: ActiveWorkspaceAccess | null;
  setActiveAccess: (
    access: Omit<ActiveWorkspaceAccess, 'activatedAt'> & { activatedAt?: number }
  ) => void;
  clearActiveAccess: () => void;
}

const sanitizePersistedAccess = (access: ActiveWorkspaceAccess): ActiveWorkspaceAccess => {
  const { bootstrapResources: _bootstrapResources, ...rest } = access;
  return rest;
};

const normalizeWorkspaceAccess = (access: unknown): ActiveWorkspaceAccess | null => {
  if (!access || typeof access !== 'object') {
    return null;
  }
  const parsed = access as ActiveWorkspaceAccess;
  if (typeof parsed.workspaceId !== 'string' || parsed.workspaceId.trim().length === 0) {
    return null;
  }
  if (typeof parsed.slug !== 'string' || parsed.slug.trim().length === 0) {
    return null;
  }
  return sanitizePersistedAccess(parsed);
};

const readInitialAccess = (): ActiveWorkspaceAccess | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    const sanitized = normalizeWorkspaceAccess(parsed);
    if (!sanitized) {
      return null;
    }
    if (JSON.stringify(sanitized) !== JSON.stringify(parsed)) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
    }
    return sanitized;
  } catch {
    return null;
  }
};

const persistAccess = (access: ActiveWorkspaceAccess | null) => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    if (!access) {
      window.localStorage.removeItem(STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitizePersistedAccess(access)));
  } catch {
    // Ignore storage failures.
  }
};

const accessPayloadSignature = (access: ActiveWorkspaceAccess | null): string => {
  if (!access) {
    return 'null';
  }
  const { activatedAt: _activatedAt, ...rest } = access;
  return JSON.stringify(rest);
};

export const getPersistedWorkspaceAccess = (
  workspaceId?: string | null
): ActiveWorkspaceAccess | null => {
  const activeAccess = readInitialAccess();
  if (!activeAccess) {
    return null;
  }
  const normalizedWorkspaceId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  if (!normalizedWorkspaceId) {
    return activeAccess;
  }
  return activeAccess.workspaceId === normalizedWorkspaceId ? activeAccess : null;
};

export const applyWorkspaceAccessPayload = (value: unknown): ActiveWorkspaceAccess | null => {
  if (!value || typeof value !== 'object') {
    useWorkspaceAccessStore.getState().clearActiveAccess();
    return null;
  }
  const payload = value as WorkspaceAccessPayloadLike;
  const workspaceId = typeof payload.workspaceId === 'string' ? payload.workspaceId.trim() : '';
  const slug = typeof payload.slug === 'string' ? payload.slug.trim() : '';
  if (!workspaceId || !slug) {
    useWorkspaceAccessStore.getState().clearActiveAccess();
    return null;
  }
  const currentAccess = useWorkspaceAccessStore.getState().activeAccess;
  const preservedRuntimeConfig =
    currentAccess?.workspaceId === workspaceId ? currentAccess.runtimeConfig : undefined;
  const normalized: ActiveWorkspaceAccess = {
    workspaceId,
    slug,
    displayName: payload.displayName,
    taskIdPrefix: payload.taskIdPrefix,
    companyId: payload.companyId,
    organizationId: payload.organizationId,
    teamId: payload.teamId,
    companyName: payload.companyName,
    organizationName: payload.organizationName,
    teamName: payload.teamName,
    companyLogoUrl: payload.companyLogoUrl,
    documentIconUrl: payload.documentIconUrl,
    remoteAccessAllowedEmailPatterns: payload.remoteAccessAllowedEmailPatterns,
    websiteBranding: payload.websiteBranding,
    runtimeConfig: payload.runtimeConfig ?? preservedRuntimeConfig,
    primaryAssistantEmployeeId: payload.primaryAssistantEmployeeId,
    primaryAssistantName: payload.primaryAssistantName,
    primaryAssistantShortDescription: payload.primaryAssistantShortDescription,
    primaryAssistantExamplePhrases: payload.primaryAssistantExamplePhrases,
    apiKeyId: payload.apiKeyId,
    apiKeyName: payload.apiKeyName,
    bootstrapResources: payload.bootstrapResources,
    activatedAt: Date.now(),
  };
  if (accessPayloadSignature(currentAccess) === accessPayloadSignature(normalized)) {
    return currentAccess;
  }
  useWorkspaceAccessStore.getState().setActiveAccess(normalized);
  useSelectedWorkspaceStore.getState().setSelectedWorkspaceId(workspaceId, {
    selectionMode: 'manual',
  });
  return normalized;
};

export const useWorkspaceAccessStore = create<WorkspaceAccessState>(set => ({
  activeAccess: readInitialAccess(),
  setActiveAccess: access =>
    set(current => {
      const normalized: ActiveWorkspaceAccess = {
        ...access,
        activatedAt: access.activatedAt ?? Date.now(),
      };
      if (accessPayloadSignature(current.activeAccess) === accessPayloadSignature(normalized)) {
        return current;
      }
      persistAccess(normalized);
      return { activeAccess: normalized };
    }),
  clearActiveAccess: () =>
    set(() => {
      persistAccess(null);
      return { activeAccess: null };
    }),
}));
