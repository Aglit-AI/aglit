import { create } from 'zustand';
import type { AglitWebsiteBranding } from '@/components/aglit/aglitWorkspaceModel';

export interface RemoteResolvedContext {
  authenticatedEmail?: string;
  workspaceId?: string;
  deviceId?: string;
  resolvedAgentId?: string;
  resolvedAgentName?: string;
  resolvedAgentShortDescription?: string;
  resolvedAgentExamplePhrases?: string[];
  slug?: string;
  displayName?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  documentIconUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  websiteBranding?: AglitWebsiteBranding;
}

interface RemoteResolvedContextState {
  activeContext: RemoteResolvedContext | null;
  applyContext: (payload: unknown) => RemoteResolvedContext | null;
  clearContext: () => void;
}

const readTrimmedString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const readTrimmedStringArray = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const normalized = value
    .filter((entry): entry is string => typeof entry === 'string')
    .map(entry => entry.trim())
    .filter(Boolean);
  return normalized.length > 0 ? normalized : undefined;
};

const normalizeRemoteResolvedContext = (payload: unknown): RemoteResolvedContext | null => {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const aglitAccess =
    record.aglitAccess && typeof record.aglitAccess === 'object'
      ? (record.aglitAccess as Record<string, unknown>)
      : null;

  const workspaceId =
    readTrimmedString(record.workspaceId) ?? readTrimmedString(aglitAccess?.workspaceId);
  const resolvedAgentId =
    readTrimmedString(record.resolvedAgentId) ??
    readTrimmedString(record.primaryAssistantAgentId) ??
    readTrimmedString(aglitAccess?.primaryAssistantAgentId);

  const context: RemoteResolvedContext = {
    authenticatedEmail:
      readTrimmedString(record.authenticatedEmail)?.toLowerCase() ?? undefined,
    workspaceId,
    deviceId: readTrimmedString(record.deviceId),
    resolvedAgentId,
    resolvedAgentName:
      readTrimmedString(record.resolvedAgentName) ??
      readTrimmedString(record.primaryAssistantName) ??
      readTrimmedString(aglitAccess?.primaryAssistantName),
    resolvedAgentShortDescription:
      readTrimmedString(record.resolvedAgentShortDescription) ??
      readTrimmedString(record.primaryAssistantShortDescription) ??
      readTrimmedString(aglitAccess?.primaryAssistantShortDescription),
    resolvedAgentExamplePhrases:
      readTrimmedStringArray(record.resolvedAgentExamplePhrases) ??
      readTrimmedStringArray(record.primaryAssistantExamplePhrases) ??
      readTrimmedStringArray(aglitAccess?.primaryAssistantExamplePhrases),
    slug: readTrimmedString(record.slug) ?? readTrimmedString(aglitAccess?.slug),
    displayName:
      readTrimmedString(record.displayName) ?? readTrimmedString(aglitAccess?.displayName),
    companyName:
      readTrimmedString(record.companyName) ?? readTrimmedString(aglitAccess?.companyName),
    organizationName:
      readTrimmedString(record.organizationName) ??
      readTrimmedString(aglitAccess?.organizationName),
    teamName: readTrimmedString(record.teamName) ?? readTrimmedString(aglitAccess?.teamName),
    companyLogoUrl:
      readTrimmedString(record.companyLogoUrl) ?? readTrimmedString(aglitAccess?.companyLogoUrl),
    documentIconUrl:
      readTrimmedString(record.documentIconUrl) ??
      readTrimmedString(aglitAccess?.documentIconUrl),
    remoteAccessAllowedEmailPatterns:
      (Array.isArray(record.remoteAccessAllowedEmailPatterns)
        ? (record.remoteAccessAllowedEmailPatterns as string[])
        : undefined) ??
      (Array.isArray(aglitAccess?.remoteAccessAllowedEmailPatterns)
        ? (aglitAccess.remoteAccessAllowedEmailPatterns as string[])
        : undefined),
    websiteBranding:
      (record.websiteBranding as AglitWebsiteBranding | undefined) ??
      (aglitAccess?.websiteBranding as AglitWebsiteBranding | undefined),
  };

  if (!context.workspaceId && !context.resolvedAgentId && !context.authenticatedEmail) {
    return null;
  }
  return context;
};

const getContextSignature = (context: RemoteResolvedContext | null): string => {
  if (!context) {
    return 'null';
  }
  return JSON.stringify(context);
};

const areContextsEqual = (
  current: RemoteResolvedContext | null,
  next: RemoteResolvedContext | null
): boolean => getContextSignature(current) === getContextSignature(next);

export const useRemoteResolvedContextStore = create<RemoteResolvedContextState>(set => ({
  activeContext: null,
  applyContext: payload => {
    const normalized = normalizeRemoteResolvedContext(payload);
    if (typeof window !== 'undefined') {
      (window as any).__AGLIT_REMOTE_CONTEXT__ = normalized;
    }
    set(current =>
      areContextsEqual(current.activeContext, normalized)
        ? current
        : { activeContext: normalized }
    );
    return normalized;
  },
  clearContext: () => {
    if (typeof window !== 'undefined') {
      delete (window as any).__AGLIT_REMOTE_CONTEXT__;
    }
    set(current => (current.activeContext === null ? current : { activeContext: null }));
  },
}));

export const applyRemoteResolvedContextPayload = (
  payload: unknown
): RemoteResolvedContext | null => {
  return useRemoteResolvedContextStore.getState().applyContext(payload);
};
