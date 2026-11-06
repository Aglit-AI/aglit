import type { ToolApprovalMode } from '@aglit-ai/types';
import { AgentConfig, getToolSchema } from '@aglit-ai/types';
import { normalizeToolName } from '../tool/tool-provider-types';
import { SystemSettings } from '../system-settings-service';


export type SystemSettingsServiceLike = {
  getSettings(): Promise<SystemSettings>;
  getToolApprovalMode(): Promise<ToolApprovalMode>;
  isBiometricToolApprovalEnabled(): Promise<boolean>;
};


export const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';

export const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;

export const DEBUG_CUSTOM_TOOL_PREVIEW = process.env.AGLIT_DEBUG_CUSTOM_TOOL_PREVIEW === '1';


export const customToolPreviewDebugLog = (...args: unknown[]): void => {
  if (!DEBUG_CUSTOM_TOOL_PREVIEW) {
    return;
  }
  console.warn('[CustomToolPreviewDebug][EmployeeManagement]', ...args);
};

export const TOOL_ID_APPROVAL_PATTERN = /\b(p1_[a-z0-9_]+)\b/gi;


export const normalizeToolIdentifier = (value: string | undefined | null): string => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return '';
  }
  const lowered = trimmed.toLowerCase();
  const resolverSegments = lowered.split('__').filter(Boolean);
  const resolverCandidate =
    resolverSegments.length > 0 ? resolverSegments[resolverSegments.length - 1] : lowered;
  const direct = normalizeToolName(resolverCandidate);
  const suffix = resolverCandidate.includes(':')
    ? normalizeToolName(resolverCandidate.split(':').pop() || '')
    : '';
  return suffix || direct;
};


export const normalizeOptionalString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};


export const resolveWebsiteFaviconUrl = (website: string | null | undefined): string | null => {
  const normalizedWebsite = normalizeOptionalString(website);
  if (!normalizedWebsite) {
    return null;
  }
  const withScheme = /^[a-z]+:\/\//i.test(normalizedWebsite)
    ? normalizedWebsite
    : `https://${normalizedWebsite}`;
  try {
    const url = new URL(withScheme);
    const domain = url.hostname.trim().toLowerCase();
    if (!domain) {
      return null;
    }
    return `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(`https://${domain}`)}`;
  } catch {
    return null;
  }
};


export const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);


export const splitToolPreviewPayloadMeta = (
  value: unknown
): {
  previewPayload: Record<string, unknown> | null;
  argsPatch: Record<string, unknown> | null;
} => {
  if (!isRecord(value)) {
    return { previewPayload: null, argsPatch: null };
  }

  const previewPayload = isRecord(value.previewPayload)
    ? (value.previewPayload as Record<string, unknown>)
    : isRecord(value.preview)
      ? (value.preview as Record<string, unknown>)
      : null;
  const argsPatchEntries = Object.entries(value).filter(
    ([key]) => key !== 'previewPayload' && key !== 'preview'
  );
  if (argsPatchEntries.length === 0) {
    return { previewPayload, argsPatch: null };
  }
  return {
    previewPayload,
    argsPatch: Object.fromEntries(argsPatchEntries),
  };
};


export const replaceToolIdsInText = (value: string, fallbackLabel?: string): string => {
  if (!value) {
    return value;
  }
  return value.replace(TOOL_ID_APPROVAL_PATTERN, match => {
    const key = match.toLowerCase();
    return getToolSchema(key)?.displayName?.trim() || fallbackLabel || match;
  });
};


export const sanitizeToolReasonText = (value?: string | null, fallbackLabel?: string): string | null => {
  if (!value || typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const normalized = replaceToolIdsInText(trimmed, fallbackLabel).trim();
  return normalized.length > 0 ? normalized : null;
};


export const normalizeApprovalPrompt = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) {
    return '';
  }
  const cleaned = trimmed.replace(/[.!?…]+$/u, '').trim();
  if (!cleaned) {
    return '';
  }
  return `${cleaned}?`;
};


export const buildApprovalRequest = (params: {
  provided?: string | null;
  displayName?: string;
  toolReason?: string | null;
}): string => {
  const fallbackLabel = params.displayName?.trim() || undefined;
  const provided = sanitizeToolReasonText(params.provided, fallbackLabel);
  if (provided) {
    return normalizeApprovalPrompt(provided);
  }

  const reason = sanitizeToolReasonText(params.toolReason, fallbackLabel);
  if (reason) {
    return normalizeApprovalPrompt(reason);
  }

  return '';
};


export const canonicalizeManagedAgentLookupId = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const legacyScopedMatch = /^ws_[a-z0-9]+-(.+)$/i.exec(trimmed);
  return (legacyScopedMatch?.[1] || trimmed).trim() || null;
};


export const managedAgentMatchesLookupId = (
  entry: { id: string; agent: AgentConfig },
  requestedEmployeeId: string
): boolean => {
  const requestedCanonical = canonicalizeManagedAgentLookupId(requestedEmployeeId);
  if (!requestedCanonical) {
    return false;
  }

  const importSource = (entry.agent as any)?.importSource as Record<string, unknown> | undefined;
  const managedSource = (entry.agent as any)?.managedSource as Record<string, unknown> | undefined;
  const candidates = [
    entry.id,
    entry.agent.id,
    typeof importSource?.employeeId === 'string' ? importSource.employeeId : null,
    typeof managedSource?.resourceId === 'string' ? managedSource.resourceId : null,
  ];

  return candidates.some(
    candidate => canonicalizeManagedAgentLookupId(candidate) === requestedCanonical
  );
};