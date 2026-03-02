import { useCallback, useEffect, useMemo, useState } from 'react';

/* eslint-disable max-lines */

import { useQueryClient } from '@tanstack/react-query';
import {
  Blocks,
  Bot,
  FolderTree,
  Globe,
  KeyRound,
  Loader2,
  Monitor,
  RefreshCw,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react';

import { typedApi } from '../../api/desktop-api';
import { DetailView, SearchList, SearchListLayout } from '../../components/layouts';
import type { BaseListItem, TabConfig } from '../../components/layouts';
import { agentKeys } from '../../hooks/useAgents';
import { useToast } from '../../hooks/useToast';
import { useTypedTranslation } from '../../i18n';
import { useAgentStore } from '../../stores/agentStore';
import { useAglitAccessStore } from '../../stores/aglitAccessStore';
import { usePageStore } from '../../stores/pageStore';
import { useProfileNavigationStore } from '../../stores/profileNavigationStore';

type UpdatePreference = 'manual' | 'latest';

type TrackedReference = {
  id: string;
  slug: string;
  displayName?: string;
  sourceType: 'local_path' | 'zip_url' | 'package';
  sourcePath?: string;
  sourceReference?: string;
  packageRoot?: string;
  defaultsRoot?: string;
  origin?: 'local' | 'server';
  importPrefix: string;
  version?: string;
  source?: 'manifest' | 'defaults';
  updatePreference: UpdatePreference;
  enabled: boolean;
  lastCheckedAt: string;
  lastSyncedAt: string;
  lastModifiedAt?: string;
  contentHash: string;
  counts: {
    agents: number;
    tasks: number;
    browserProfiles: number;
    terminalProfiles: number;
    desktopAppProfiles: number;
    customTools: number;
  };
  lastError?: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
};

type ReferencesListResponse = {
  success: boolean;
  references: TrackedReference[];
};

type ImportPackageResponse = {
  success: boolean;
  reference: TrackedReference;
  changed: boolean;
  mode: 'pointer';
};

type RefreshResult = {
  referenceId: string;
  slug: string;
  changed: boolean;
  applied: boolean;
  latestVersion?: string;
  latestHash?: string;
  lastModifiedAt?: string;
  counts: TrackedReference['counts'];
  error?: string;
};

type RefreshResponse = {
  success: boolean;
  result?: RefreshResult;
  results?: RefreshResult[];
};

type ReferenceApiKey = {
  id: string;
  name: string;
  createdAt: string;
  lastUsed?: string;
  keyPreview: string;
};

type AglitResource = {
  id: string;
  originalId: string;
  name: string;
  description?: string;
  readOnly: true;
};

type ReferenceResources = {
  agents: AglitResource[];
  tasks: AglitResource[];
  customTools: AglitResource[];
  browserProfiles: AglitResource[];
  containerProfiles: AglitResource[];
  desktopAppProfiles: AglitResource[];
};

type ReferenceResourcesResponse = {
  success: boolean;
  referenceId: string;
  resources?: Partial<ReferenceResources>;
  warning?: string;
};

type ReferenceHistoryEntry = {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  summary: string;
  changedFields: string[];
};

type AglitsListItem = BaseListItem & {
  reference?: TrackedReference;
  managedByLabel: string;
  packageSummary: string;
  badges: string[];
};

type ResourceKind =
  | 'agent'
  | 'task'
  | 'custom_tool'
  | 'browser_profile'
  | 'container_profile'
  | 'desktop_app_profile';

type ResourceTabProps = {
  resources: AglitResource[];
  kind: ResourceKind;
  loading: boolean;
  error?: string | null;
  highlightedResourceId: string | null;
  onOpen: (kind: ResourceKind, resourceId: string) => void;
};

type ManagementTabProps = {
  item: AglitsListItem;
  refreshReference: (referenceId: string, applyUpdates: boolean) => Promise<void>;
  removeReference: (referenceId: string) => Promise<void>;
  workingReferenceId: string | null;
  refreshMessage: string | null;
  apiKeys: ReferenceApiKey[];
  apiKeysBusyReferenceId: string | null;
  draftApiKeyName: string;
  setDraftApiKeyName: (name: string) => void;
  generatedApiKeyValue: string | null;
  loadApiKeys: (referenceId: string) => Promise<void>;
  createApiKey: (referenceId: string, name?: string) => Promise<void>;
  deleteApiKey: (referenceId: string, keyId: string) => Promise<void>;
  activeReferenceId: string | null;
  activateReference: (reference: TrackedReference) => void;
  deactivateReference: () => void;
};

type HistoryTabProps = {
  entries: ReferenceHistoryEntry[];
  loading: boolean;
  error?: string | null;
};

const EMPTY_RESOURCES: ReferenceResources = {
  agents: [],
  tasks: [],
  customTools: [],
  browserProfiles: [],
  containerProfiles: [],
  desktopAppProfiles: [],
};

const RESOURCE_KIND_LABELS: Record<ResourceKind, string> = {
  agent: 'Agent',
  task: 'Task',
  custom_tool: 'Tool',
  browser_profile: 'Browser profile',
  container_profile: 'Container profile',
  desktop_app_profile: 'Desktop app profile',
};

function ResourceTab({
  resources,
  kind,
  loading,
  error,
  highlightedResourceId,
  onOpen,
}: ResourceTabProps) {
  if (loading) {
    return (
      <div className="py-8 text-sm text-slate-300">
        <div className="inline-flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading resources...
        </div>
      </div>
    );
  }

  if (error) {
    return <div className="py-8 text-sm text-rose-300">Failed to load resources: {error}</div>;
  }

  if (resources.length === 0) {
    return (
      <div className="py-8 text-sm text-slate-400">
        No {RESOURCE_KIND_LABELS[kind]}s in this Aglit.
      </div>
    );
  }

  return (
    <div className="py-4 space-y-2">
      {resources.map(resource => {
        const isHighlighted = highlightedResourceId === resource.id;
        return (
          <div
            key={resource.id}
            className={`rounded-xl border p-3 transition-colors ${
              isHighlighted
                ? 'border-sky-400/60 bg-slate-900/80'
                : 'border-slate-700/70 bg-slate-900/40 hover:border-slate-600/80'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-slate-100">{resource.name}</div>
                {resource.description ? (
                  <div className="mt-1 line-clamp-2 text-xs text-slate-400">
                    {resource.description}
                  </div>
                ) : null}
                <div className="mt-1 text-[11px] text-slate-500">
                  <span className="font-mono">{resource.id}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onOpen(kind, resource.id)}
                className="inline-flex items-center rounded-md border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-xs font-medium text-sky-100 hover:bg-sky-500/25"
              >
                Open
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function HistoryTab({ entries, loading, error }: HistoryTabProps) {
  if (loading) {
    return (
      <div className="py-8 text-sm text-slate-300">
        <div className="inline-flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading history...
        </div>
      </div>
    );
  }

  if (error) {
    return <div className="py-8 text-sm text-rose-300">Failed to load history: {error}</div>;
  }

  if (entries.length === 0) {
    return <div className="py-8 text-sm text-slate-400">No change history yet.</div>;
  }

  return (
    <div className="py-4 space-y-2">
      {entries.map(entry => (
        <div
          key={entry.id}
          className="rounded-lg border border-slate-800/80 bg-slate-950/70 px-3 py-2 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-100">{entry.summary || entry.action}</span>
            <span className="text-[11px] text-slate-500">
              {new Date(entry.timestamp).toLocaleString()}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-slate-400">By {entry.actor}</div>
          {Array.isArray(entry.changedFields) && entry.changedFields.length > 0 ? (
            <div className="mt-1 flex flex-wrap gap-1">
              {entry.changedFields.map(field => (
                <span
                  key={`${entry.id}:${field}`}
                  className="rounded-md border border-slate-700/70 bg-slate-900/80 px-1.5 py-0.5 text-[10px] text-slate-300"
                >
                  {field}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function ManagementTab({
  item,
  refreshReference,
  removeReference,
  workingReferenceId,
  refreshMessage,
  apiKeys,
  apiKeysBusyReferenceId,
  draftApiKeyName,
  setDraftApiKeyName,
  generatedApiKeyValue,
  loadApiKeys,
  createApiKey,
  deleteApiKey,
  activeReferenceId,
  activateReference,
  deactivateReference,
}: ManagementTabProps) {
  const reference = item.reference;
  if (!reference) {
    return null;
  }

  const isWorking = workingReferenceId === reference.id;
  const isApiKeyBusy = apiKeysBusyReferenceId === reference.id;
  const isActiveReference = activeReferenceId === reference.id;

  return (
    <div className="py-4">
      <div className="rounded-xl border border-slate-700/70 bg-slate-900/60 p-4">
        <div className="space-y-1 text-xs text-slate-300">
          <div>Managed by: {item.managedByLabel.replace(/^Managed by /, '')}</div>
          <div>Package path: {reference.sourcePath}</div>
          <div>Version: {reference.version || 'n/a'}</div>
          <div>Last synced: {new Date(reference.lastSyncedAt).toLocaleString()}</div>
          <div>Last checked: {new Date(reference.lastCheckedAt).toLocaleString()}</div>
          {reference.lastError ? (
            <div className="text-rose-300">Error: {reference.lastError}</div>
          ) : null}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void refreshReference(reference.id, false);
            }}
            disabled={isWorking}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-600/60 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-500/80 hover:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-70"
          >
            {isWorking ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            Check latest
          </button>

          <button
            type="button"
            onClick={() => {
              void refreshReference(reference.id, true);
            }}
            disabled={isWorking}
            className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/20 px-3 py-1.5 text-xs font-medium text-cyan-100 transition-colors hover:bg-cyan-500/30 disabled:cursor-not-allowed disabled:opacity-70"
          >
            {isWorking ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            Apply latest
          </button>

          <button
            type="button"
            onClick={() => {
              void removeReference(reference.id);
            }}
            disabled={isWorking}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-100 transition-colors hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-70"
          >
            <Trash2 size={12} />
            Remove
          </button>

          {isActiveReference ? (
            <button
              type="button"
              onClick={deactivateReference}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-100 hover:bg-amber-500/25"
            >
              Exit scoped mode
            </button>
          ) : (
            <button
              type="button"
              onClick={() => activateReference(reference)}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-100 hover:bg-emerald-500/25"
            >
              Use this Aglit
            </button>
          )}
        </div>

        {refreshMessage ? (
          <div className="mt-3 rounded-xl border border-slate-600/50 bg-slate-950/60 p-3 text-xs text-slate-300">
            {refreshMessage}
          </div>
        ) : null}

        <div className="mt-5 rounded-xl border border-slate-700/70 bg-slate-950/50 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-300">
              Aglit API keys
            </div>
            <button
              type="button"
              onClick={() => {
                void loadApiKeys(reference.id);
              }}
              disabled={isApiKeyBusy}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:border-slate-600 disabled:opacity-60"
            >
              {isApiKeyBusy ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              Refresh
            </button>
          </div>

          <div className="mb-3 flex flex-wrap items-center gap-2">
            <input
              value={draftApiKeyName}
              onChange={event => setDraftApiKeyName(event.target.value)}
              placeholder="Key name"
              className="min-w-[180px] flex-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-200"
            />
            <button
              type="button"
              onClick={() => {
                void createApiKey(reference.id, draftApiKeyName);
              }}
              disabled={isApiKeyBusy}
              className="inline-flex items-center gap-1 rounded-md border border-cyan-500/40 bg-cyan-500/20 px-2.5 py-1.5 text-xs text-cyan-100 hover:bg-cyan-500/30 disabled:opacity-60"
            >
              <KeyRound size={12} />
              Create key
            </button>
          </div>

          {generatedApiKeyValue ? (
            <div className="mb-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-2 text-[11px] text-emerald-100">
              New key (shown once):
              <div className="mt-1 break-all font-mono text-[11px] text-emerald-50">
                {generatedApiKeyValue}
              </div>
            </div>
          ) : null}

          {apiKeys.length === 0 ? (
            <div className="text-xs text-slate-400">No keys yet for this Aglit.</div>
          ) : (
            <div className="space-y-1.5">
              {apiKeys.map(key => (
                <div
                  key={key.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-slate-700/70 bg-slate-900/70 px-2.5 py-1.5"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-slate-100">{key.name}</div>
                    <div className="text-[11px] text-slate-400">
                      {key.keyPreview} • created {new Date(key.createdAt).toLocaleString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void deleteApiKey(reference.id, key.id);
                    }}
                    disabled={isApiKeyBusy}
                    className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-100 hover:bg-rose-500/20 disabled:opacity-60"
                  >
                    Delete
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const buildScopeLabel = (reference: TrackedReference): string => {
  const scopeParts: string[] = [];
  if (reference.companyName || reference.companyId) {
    scopeParts.push(`Company ${reference.companyName || reference.companyId}`);
  }
  if (reference.organizationName || reference.organizationId) {
    scopeParts.push(`Org ${reference.organizationName || reference.organizationId}`);
  }
  if (reference.teamName || reference.teamId) {
    scopeParts.push(`Team ${reference.teamName || reference.teamId}`);
  }
  if (scopeParts.length === 0 && reference.scopeType && reference.scopeId) {
    const prefix =
      reference.scopeType === 'company'
        ? 'Company'
        : reference.scopeType === 'organization'
          ? 'Org'
          : 'Team';
    scopeParts.push(`${prefix} ${reference.scopeId}`);
  }

  if (scopeParts.length === 0) {
    return 'Managed by package';
  }

  return `Managed by ${scopeParts.join(', ')}`;
};

const getReferenceLabel = (reference: TrackedReference): string => {
  return reference.displayName || reference.companyName || reference.slug;
};

const normalizeResources = (resources?: Partial<ReferenceResources>): ReferenceResources => {
  return {
    agents: Array.isArray(resources?.agents) ? resources.agents : [],
    tasks: Array.isArray(resources?.tasks) ? resources.tasks : [],
    customTools: Array.isArray(resources?.customTools) ? resources.customTools : [],
    browserProfiles: Array.isArray(resources?.browserProfiles) ? resources.browserProfiles : [],
    containerProfiles: Array.isArray(resources?.containerProfiles)
      ? resources.containerProfiles
      : [],
    desktopAppProfiles: Array.isArray(resources?.desktopAppProfiles)
      ? resources.desktopAppProfiles
      : [],
  };
};

export function AglitsPage() {
  const { t } = useTypedTranslation();
  const queryClient = useQueryClient();
  const toast = useToast();
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const requestTaskNavigation = usePageStore(state => state.requestTaskNavigation);
  const setToolPageToolId = usePageStore(state => state.setToolPageToolId);
  const pendingAglitNavigation = usePageStore(state => state.pendingAglitNavigation);
  const consumeAglitNavigation = usePageStore(state => state.consumeAglitNavigation);
  const requestProfileNavigation = useProfileNavigationStore(state => state.requestNavigation);

  const activeAccess = useAglitAccessStore(state => state.activeAccess);
  const setActiveAccess = useAglitAccessStore(state => state.setActiveAccess);
  const clearActiveAccess = useAglitAccessStore(state => state.clearActiveAccess);

  const [references, setReferences] = useState<TrackedReference[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [activeTabId, setActiveTabId] = useState<string>('manage');
  const [highlightedResourceId, setHighlightedResourceId] = useState<string | null>(null);

  const [packagePath, setPackagePath] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [workingReferenceId, setWorkingReferenceId] = useState<string | null>(null);
  const [refreshMessage, setRefreshMessage] = useState<string | null>(null);

  const [resourcesByReference, setResourcesByReference] = useState<
    Record<string, ReferenceResources>
  >({});
  const [resourceLoadErrorByReference, setResourceLoadErrorByReference] = useState<
    Record<string, string | null>
  >({});
  const [resourceLoadingReferenceId, setResourceLoadingReferenceId] = useState<string | null>(null);
  const [historyByReference, setHistoryByReference] = useState<
    Record<string, ReferenceHistoryEntry[]>
  >({});
  const [historyLoadErrorByReference, setHistoryLoadErrorByReference] = useState<
    Record<string, string | null>
  >({});
  const [historyLoadingReferenceId, setHistoryLoadingReferenceId] = useState<string | null>(null);

  const [apiKeysByReference, setApiKeysByReference] = useState<Record<string, ReferenceApiKey[]>>(
    {}
  );
  const [apiKeysBusyReferenceId, setApiKeysBusyReferenceId] = useState<string | null>(null);
  const [draftApiKeyName, setDraftApiKeyName] = useState('');
  const [generatedApiKeyValueByReference, setGeneratedApiKeyValueByReference] = useState<
    Record<string, string | null>
  >({});

  const loadReferences = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const response = await typedApi.call<ReferencesListResponse>({
        method: 'GET',
        path: '/system/package-resources/references',
      });

      if (!response?.success) {
        throw new Error(t('aglitsPage.errors.loadReferencesFailed'));
      }

      setReferences(Array.isArray(response.references) ? response.references : []);
    } catch (loadError) {
      const message =
        loadError instanceof Error
          ? loadError.message
          : t('aglitsPage.errors.loadReferencesFailed');
      setError(message);
      toast.error(message);
    } finally {
      setIsLoading(false);
    }
  }, [toast, t]);

  const loadReferenceResources = useCallback(async (referenceId: string) => {
    setResourceLoadingReferenceId(referenceId);
    setResourceLoadErrorByReference(prev => ({
      ...prev,
      [referenceId]: null,
    }));

    try {
      const response = await typedApi.call<ReferenceResourcesResponse>({
        method: 'GET',
        path: `/system/package-resources/references/${encodeURIComponent(referenceId)}/resources`,
      });

      if (!response?.success) {
        throw new Error('Failed to load Aglit resources');
      }

      setResourcesByReference(prev => ({
        ...prev,
        [referenceId]: normalizeResources(response.resources),
      }));
    } catch (loadResourceError) {
      const message =
        loadResourceError instanceof Error
          ? loadResourceError.message
          : 'Failed to load Aglit resources';
      setResourceLoadErrorByReference(prev => ({
        ...prev,
        [referenceId]: message,
      }));
    } finally {
      setResourceLoadingReferenceId(null);
    }
  }, []);

  const loadReferenceHistory = useCallback(async (referenceId: string) => {
    setHistoryLoadingReferenceId(referenceId);
    setHistoryLoadErrorByReference(prev => ({
      ...prev,
      [referenceId]: null,
    }));

    try {
      const response = await typedApi.call<{
        success: boolean;
        history?: ReferenceHistoryEntry[];
        error?: string;
      }>({
        method: 'GET',
        path: `/system/package-resources/references/${encodeURIComponent(referenceId)}/history`,
      });

      if (!response?.success) {
        throw new Error(response?.error || 'Failed to load Aglit history');
      }

      setHistoryByReference(prev => ({
        ...prev,
        [referenceId]: Array.isArray(response.history) ? response.history : [],
      }));
    } catch (historyError) {
      const message =
        historyError instanceof Error ? historyError.message : 'Failed to load Aglit history';
      setHistoryLoadErrorByReference(prev => ({
        ...prev,
        [referenceId]: message,
      }));
    } finally {
      setHistoryLoadingReferenceId(null);
    }
  }, []);

  const loadApiKeys = useCallback(
    async (referenceId: string) => {
      setApiKeysBusyReferenceId(referenceId);
      try {
        const response = await typedApi.call<{
          success: boolean;
          apiKeys?: ReferenceApiKey[];
          error?: string;
        }>({
          method: 'GET',
          path: `/system/package-resources/references/${encodeURIComponent(referenceId)}/api-keys`,
        });

        if (!response?.success) {
          throw new Error(response?.error || 'Failed to load API keys');
        }

        setApiKeysByReference(prev => ({
          ...prev,
          [referenceId]: Array.isArray(response.apiKeys) ? response.apiKeys : [],
        }));
      } catch (apiKeyError) {
        const message =
          apiKeyError instanceof Error ? apiKeyError.message : 'Failed to load API keys';
        toast.error(message);
      } finally {
        setApiKeysBusyReferenceId(null);
      }
    },
    [toast]
  );

  const createApiKey = useCallback(
    async (referenceId: string, name?: string) => {
      setApiKeysBusyReferenceId(referenceId);
      try {
        const response = await typedApi.call<{
          success: boolean;
          error?: string;
          apiKey?: {
            id: string;
            name: string;
            key: string;
            createdAt: string;
            lastUsed?: string;
          };
        }>({
          method: 'POST',
          path: `/system/package-resources/references/${encodeURIComponent(referenceId)}/api-keys`,
          body: {
            name: typeof name === 'string' && name.trim().length > 0 ? name.trim() : undefined,
          },
        });

        if (!response?.success || !response.apiKey) {
          throw new Error(response?.error || 'Failed to create API key');
        }

        setGeneratedApiKeyValueByReference(prev => ({
          ...prev,
          [referenceId]: response.apiKey?.key || null,
        }));
        setDraftApiKeyName('');
        await loadApiKeys(referenceId);
        toast.success('Aglit API key created.');
      } catch (createError) {
        const message =
          createError instanceof Error ? createError.message : 'Failed to create API key';
        toast.error(message);
      } finally {
        setApiKeysBusyReferenceId(null);
      }
    },
    [loadApiKeys, toast]
  );

  const deleteApiKey = useCallback(
    async (referenceId: string, keyId: string) => {
      setApiKeysBusyReferenceId(referenceId);
      try {
        const response = await typedApi.call<{ success: boolean; error?: string }>({
          method: 'DELETE',
          path: `/system/package-resources/references/${encodeURIComponent(referenceId)}/api-keys/${encodeURIComponent(keyId)}`,
        });

        if (!response?.success) {
          throw new Error(response?.error || 'Failed to delete API key');
        }

        await loadApiKeys(referenceId);
        toast.success('Aglit API key deleted.');
      } catch (deleteError) {
        const message =
          deleteError instanceof Error ? deleteError.message : 'Failed to delete API key';
        toast.error(message);
      } finally {
        setApiKeysBusyReferenceId(null);
      }
    },
    [loadApiKeys, toast]
  );

  const importPackage = useCallback(
    async (overridePath?: string) => {
      const normalizedPath = (overridePath || packagePath).trim();
      if (!normalizedPath) {
        toast.error('Enter a local package path to import.');
        return;
      }

      setIsImporting(true);
      setRefreshMessage(null);

      try {
        const response = await typedApi.call<ImportPackageResponse>({
          method: 'POST',
          path: '/system/package-resources/import',
          body: {
            packagePath: normalizedPath,
            updatePreference: 'latest',
          },
        });

        if (!response?.success || !response.reference) {
          throw new Error(t('aglitsPage.errors.registerPointerFailed'));
        }

        await loadReferences();
        await loadReferenceResources(response.reference.id);
        await loadReferenceHistory(response.reference.id);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: agentKeys.lists() }),
          queryClient.invalidateQueries({ queryKey: ['tasks'] }),
        ]);

        setSelectedItemId(response.reference.id);
        setActiveTabId('agents');
        toast.success(`Imported ${response.reference.displayName || response.reference.slug}.`);
      } catch (importError) {
        const message =
          importError instanceof Error
            ? importError.message
            : t('aglitsPage.errors.registerPointerFailed');
        toast.error(message);
        setError(message);
      } finally {
        setIsImporting(false);
      }
    },
    [
      loadReferenceHistory,
      loadReferenceResources,
      loadReferences,
      packagePath,
      queryClient,
      t,
      toast,
    ]
  );

  const refreshReference = useCallback(
    async (referenceId: string, applyUpdates: boolean) => {
      setWorkingReferenceId(referenceId);
      setRefreshMessage(null);

      try {
        const response = await typedApi.call<RefreshResponse>({
          method: 'POST',
          path: '/system/package-resources/references/refresh',
          body: {
            referenceId,
            applyUpdates,
          },
        });

        if (!response?.success || !response.result) {
          throw new Error(t('aglitsPage.errors.refreshReferenceFailed'));
        }

        await loadReferences();
        await loadReferenceResources(referenceId);
        await loadReferenceHistory(referenceId);

        const result = response.result;
        const statusText = result.changed
          ? result.applied
            ? t('aglitsPage.status.newVersionApplied')
            : t('aglitsPage.status.newVersionAvailable')
          : t('aglitsPage.status.alreadyLatest');
        const summaryMessage = t('aglitsPage.messages.refreshResult', {
          status: statusText,
          version: result.latestVersion || t('aglitsPage.common.na'),
          hash: (result.latestHash || '').slice(0, 16),
        });
        setRefreshMessage(summaryMessage);
        toast.success(summaryMessage);
      } catch (refreshError) {
        const message =
          refreshError instanceof Error
            ? refreshError.message
            : t('aglitsPage.errors.refreshReferenceFailed');
        toast.error(message);
      } finally {
        setWorkingReferenceId(null);
      }
    },
    [loadReferenceHistory, loadReferenceResources, loadReferences, toast, t]
  );

  const removeReference = useCallback(
    async (referenceId: string) => {
      setWorkingReferenceId(referenceId);
      setRefreshMessage(null);

      try {
        const response = await typedApi.call<{ success: boolean; error?: string }>({
          method: 'DELETE',
          path: `/system/package-resources/references/${encodeURIComponent(referenceId)}`,
        });

        if (!response?.success) {
          throw new Error(response?.error || t('aglitsPage.errors.removeReferenceFailed'));
        }

        await loadReferences();
        setSelectedItemId(null);
        setHighlightedResourceId(null);
        toast.success('Removed Aglit package.');
      } catch (removeError) {
        const message =
          removeError instanceof Error
            ? removeError.message
            : t('aglitsPage.errors.removeReferenceFailed');
        toast.error(message);
      } finally {
        setWorkingReferenceId(null);
      }
    },
    [loadReferences, toast, t]
  );

  const activateReference = useCallback(
    (reference: TrackedReference) => {
      setActiveAccess({
        referenceId: reference.id,
        slug: reference.slug,
        displayName: reference.displayName,
        companyId: reference.companyId,
        organizationId: reference.organizationId,
        teamId: reference.teamId,
        companyName: reference.companyName,
        organizationName: reference.organizationName,
        teamName: reference.teamName,
        companyLogoUrl: reference.companyLogoUrl,
      });
      toast.success(`Scoped workspace enabled for ${getReferenceLabel(reference)}.`);
    },
    [setActiveAccess, toast]
  );

  const deactivateReference = useCallback(() => {
    clearActiveAccess();
    toast.success('Scoped workspace disabled.');
  }, [clearActiveAccess, toast]);

  const openResource = useCallback(
    (kind: ResourceKind, resourceId: string) => {
      setHighlightedResourceId(resourceId);

      if (kind === 'agent') {
        useAgentStore.getState().setCurrentAgent(resourceId);
        setCurrentView('agents');
        return;
      }

      if (kind === 'task') {
        requestTaskNavigation(resourceId);
        setCurrentView('tasks');
        return;
      }

      if (kind === 'custom_tool') {
        setToolPageToolId(resourceId);
        setCurrentView('tools-custom');
        return;
      }

      if (kind === 'browser_profile') {
        requestProfileNavigation({
          type: 'browser',
          profileId: resourceId,
          createdAt: Date.now(),
        });
        setCurrentView('browser');
        return;
      }

      if (kind === 'container_profile') {
        requestProfileNavigation({
          type: 'container',
          profileId: resourceId,
          createdAt: Date.now(),
        });
        setCurrentView('container');
        return;
      }

      requestProfileNavigation({
        type: 'desktop',
        profileId: resourceId,
        createdAt: Date.now(),
      });
      setCurrentView('apps');
    },
    [requestProfileNavigation, requestTaskNavigation, setCurrentView, setToolPageToolId]
  );

  const listItems = useMemo<AglitsListItem[]>(() => {
    return references.map(reference => {
      const managedByLabel = buildScopeLabel(reference);
      const packageSummary =
        'Aglits are managed bundles of agents, tasks, tools, and profiles. They can be managed by company, org, team, or imported as a package.';
      const packageSource =
        reference.sourceReference ||
        reference.sourcePath ||
        (reference.sourceType === 'zip_url' ? 'Remote package zip' : 'Package source');
      const iconNode = reference.companyLogoUrl ? (
        <img
          src={reference.companyLogoUrl}
          alt={getReferenceLabel(reference)}
          className="h-5 w-5 rounded border border-slate-700/70 bg-slate-950 object-cover"
        />
      ) : (
        <FolderTree className="h-4 w-4 text-cyan-300" />
      );
      return {
        id: reference.id,
        name: getReferenceLabel(reference),
        description: `${managedByLabel}. Source: ${packageSource}. ${packageSummary}`,
        createdAt: reference.lastSyncedAt,
        isActive: !reference.lastError,
        icon: iconNode,
        reference,
        managedByLabel,
        packageSummary,
        badges: [
          managedByLabel,
          `agents:${reference.counts.agents}`,
          `tasks:${reference.counts.tasks}`,
          `tools:${reference.counts.customTools}`,
          `browser:${reference.counts.browserProfiles}`,
          `containers:${reference.counts.terminalProfiles}`,
          `apps:${reference.counts.desktopAppProfiles}`,
        ],
      };
    });
  }, [references]);

  const filteredItems = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    if (!normalizedQuery) {
      return listItems;
    }

    return listItems.filter(item => {
      const searchableText = [
        item.name,
        item.description,
        item.reference?.sourcePath,
        item.reference?.sourceReference,
        item.managedByLabel,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return searchableText.includes(normalizedQuery);
    });
  }, [listItems, searchQuery]);

  const selectedItem = useMemo(
    () => filteredItems.find(item => item.id === selectedItemId) ?? null,
    [filteredItems, selectedItemId]
  );

  const selectedResources = useMemo(() => {
    const referenceId = selectedItem?.reference?.id;
    if (!referenceId) {
      return EMPTY_RESOURCES;
    }
    return resourcesByReference[referenceId] || EMPTY_RESOURCES;
  }, [resourcesByReference, selectedItem?.reference?.id]);

  const selectedResourceError = useMemo(() => {
    const referenceId = selectedItem?.reference?.id;
    if (!referenceId) {
      return null;
    }
    return resourceLoadErrorByReference[referenceId] || null;
  }, [resourceLoadErrorByReference, selectedItem?.reference?.id]);

  const selectedReferenceApiKeys = useMemo(() => {
    if (!selectedItem?.reference?.id) {
      return [] as ReferenceApiKey[];
    }
    return apiKeysByReference[selectedItem.reference.id] || [];
  }, [apiKeysByReference, selectedItem?.reference?.id]);

  const selectedGeneratedApiKeyValue = useMemo(() => {
    if (!selectedItem?.reference?.id) {
      return null;
    }
    return generatedApiKeyValueByReference[selectedItem.reference.id] || null;
  }, [generatedApiKeyValueByReference, selectedItem?.reference?.id]);

  const selectedHistoryEntries = useMemo(() => {
    if (!selectedItem?.reference?.id) {
      return [] as ReferenceHistoryEntry[];
    }
    return historyByReference[selectedItem.reference.id] || [];
  }, [historyByReference, selectedItem?.reference?.id]);

  const selectedHistoryError = useMemo(() => {
    if (!selectedItem?.reference?.id) {
      return null;
    }
    return historyLoadErrorByReference[selectedItem.reference.id] || null;
  }, [historyLoadErrorByReference, selectedItem?.reference?.id]);

  const availableTabIds = useMemo(() => {
    const tabs: string[] = [];
    if (selectedResources.agents.length > 0) tabs.push('agents');
    if (selectedResources.tasks.length > 0) tabs.push('tasks');
    if (selectedResources.customTools.length > 0) tabs.push('tools');
    if (selectedResources.browserProfiles.length > 0) tabs.push('browser');
    if (selectedResources.containerProfiles.length > 0) tabs.push('containers');
    if (selectedResources.desktopAppProfiles.length > 0) tabs.push('apps');
    tabs.push('history');
    tabs.push('manage');
    return tabs;
  }, [selectedResources]);

  const detailTabs = useMemo<TabConfig[]>(() => {
    const tabs: TabConfig[] = [];

    if (selectedResources.agents.length > 0) {
      tabs.push({
        id: 'agents',
        label: `Agents (${selectedResources.agents.length})`,
        icon: <Bot className="h-4 w-4" />,
        component: ResourceTab,
        additionalProps: {
          resources: selectedResources.agents,
          kind: 'agent' as const,
          loading:
            !!selectedItem?.reference?.id &&
            resourceLoadingReferenceId === selectedItem.reference.id,
          error: selectedResourceError,
          highlightedResourceId,
          onOpen: openResource,
        },
      });
    }

    if (selectedResources.tasks.length > 0) {
      tabs.push({
        id: 'tasks',
        label: `Tasks (${selectedResources.tasks.length})`,
        icon: <Blocks className="h-4 w-4" />,
        component: ResourceTab,
        additionalProps: {
          resources: selectedResources.tasks,
          kind: 'task' as const,
          loading:
            !!selectedItem?.reference?.id &&
            resourceLoadingReferenceId === selectedItem.reference.id,
          error: selectedResourceError,
          highlightedResourceId,
          onOpen: openResource,
        },
      });
    }

    if (selectedResources.customTools.length > 0) {
      tabs.push({
        id: 'tools',
        label: `Tools (${selectedResources.customTools.length})`,
        icon: <Wrench className="h-4 w-4" />,
        component: ResourceTab,
        additionalProps: {
          resources: selectedResources.customTools,
          kind: 'custom_tool' as const,
          loading:
            !!selectedItem?.reference?.id &&
            resourceLoadingReferenceId === selectedItem.reference.id,
          error: selectedResourceError,
          highlightedResourceId,
          onOpen: openResource,
        },
      });
    }

    if (selectedResources.browserProfiles.length > 0) {
      tabs.push({
        id: 'browser',
        label: `Browser (${selectedResources.browserProfiles.length})`,
        icon: <Globe className="h-4 w-4" />,
        component: ResourceTab,
        additionalProps: {
          resources: selectedResources.browserProfiles,
          kind: 'browser_profile' as const,
          loading:
            !!selectedItem?.reference?.id &&
            resourceLoadingReferenceId === selectedItem.reference.id,
          error: selectedResourceError,
          highlightedResourceId,
          onOpen: openResource,
        },
      });
    }

    if (selectedResources.containerProfiles.length > 0) {
      tabs.push({
        id: 'containers',
        label: `Containers (${selectedResources.containerProfiles.length})`,
        icon: <Terminal className="h-4 w-4" />,
        component: ResourceTab,
        additionalProps: {
          resources: selectedResources.containerProfiles,
          kind: 'container_profile' as const,
          loading:
            !!selectedItem?.reference?.id &&
            resourceLoadingReferenceId === selectedItem.reference.id,
          error: selectedResourceError,
          highlightedResourceId,
          onOpen: openResource,
        },
      });
    }

    if (selectedResources.desktopAppProfiles.length > 0) {
      tabs.push({
        id: 'apps',
        label: `Apps (${selectedResources.desktopAppProfiles.length})`,
        icon: <Monitor className="h-4 w-4" />,
        component: ResourceTab,
        additionalProps: {
          resources: selectedResources.desktopAppProfiles,
          kind: 'desktop_app_profile' as const,
          loading:
            !!selectedItem?.reference?.id &&
            resourceLoadingReferenceId === selectedItem.reference.id,
          error: selectedResourceError,
          highlightedResourceId,
          onOpen: openResource,
        },
      });
    }

    tabs.push({
      id: 'history',
      label: `History (${selectedHistoryEntries.length})`,
      icon: <RefreshCw className="h-4 w-4" />,
      component: HistoryTab,
      additionalProps: {
        entries: selectedHistoryEntries,
        loading:
          !!selectedItem?.reference?.id && historyLoadingReferenceId === selectedItem.reference.id,
        error: selectedHistoryError,
      },
    });

    tabs.push({
      id: 'manage',
      label: 'Manage',
      icon: <FolderTree className="h-4 w-4" />,
      component: ManagementTab,
      additionalProps: {
        refreshReference,
        removeReference,
        workingReferenceId,
        refreshMessage,
        apiKeys: selectedReferenceApiKeys,
        apiKeysBusyReferenceId,
        draftApiKeyName,
        setDraftApiKeyName,
        generatedApiKeyValue: selectedGeneratedApiKeyValue,
        loadApiKeys,
        createApiKey,
        deleteApiKey,
        activeReferenceId: activeAccess?.referenceId ?? null,
        activateReference,
        deactivateReference,
      },
    });

    return tabs;
  }, [
    activeAccess?.referenceId,
    activateReference,
    apiKeysBusyReferenceId,
    createApiKey,
    deactivateReference,
    deleteApiKey,
    draftApiKeyName,
    highlightedResourceId,
    historyLoadingReferenceId,
    loadApiKeys,
    openResource,
    refreshMessage,
    refreshReference,
    removeReference,
    resourceLoadingReferenceId,
    selectedGeneratedApiKeyValue,
    selectedHistoryEntries,
    selectedHistoryError,
    selectedItem?.reference?.id,
    selectedReferenceApiKeys,
    selectedResourceError,
    selectedResources,
    workingReferenceId,
  ]);

  useEffect(() => {
    void loadReferences();
  }, [loadReferences]);

  useEffect(() => {
    if (packagePath.trim().length > 0) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const response = await typedApi.call<{
          success: boolean;
          available?: boolean;
          packageRoot?: string;
        }>({
          method: 'GET',
          path: '/system/package-resources/status',
        });
        if (cancelled) {
          return;
        }
        const packageRoot =
          typeof response?.packageRoot === 'string' && response.packageRoot.trim().length > 0
            ? response.packageRoot.trim()
            : '';
        if (response?.success && response.available && packageRoot) {
          setPackagePath(packageRoot);
        }
      } catch {
        // Keep current package path unchanged.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [packagePath]);

  useEffect(() => {
    const referenceId = selectedItem?.reference?.id;
    if (!referenceId) {
      return;
    }

    if (!resourcesByReference[referenceId] && resourceLoadingReferenceId !== referenceId) {
      void loadReferenceResources(referenceId);
    }

    if (!apiKeysByReference[referenceId]) {
      void loadApiKeys(referenceId);
    }

    if (!historyByReference[referenceId] && historyLoadingReferenceId !== referenceId) {
      void loadReferenceHistory(referenceId);
    }
  }, [
    apiKeysByReference,
    historyByReference,
    historyLoadingReferenceId,
    loadApiKeys,
    loadReferenceHistory,
    loadReferenceResources,
    resourceLoadingReferenceId,
    resourcesByReference,
    selectedItem?.reference?.id,
  ]);

  useEffect(() => {
    if (!pendingAglitNavigation) {
      return;
    }

    const referenceId = pendingAglitNavigation.referenceId?.trim();
    const resourceId = pendingAglitNavigation.resourceId?.trim();
    const resourceType = pendingAglitNavigation.resourceType;

    if (referenceId) {
      setSelectedItemId(referenceId);
      void loadReferenceResources(referenceId);
      void loadReferenceHistory(referenceId);
    }

    if (resourceId) {
      setHighlightedResourceId(resourceId);
    }

    if (resourceType === 'agent') {
      setActiveTabId('agents');
    } else if (resourceType === 'task') {
      setActiveTabId('tasks');
    } else if (resourceType === 'custom_tool') {
      setActiveTabId('tools');
    }

    consumeAglitNavigation();
  }, [
    consumeAglitNavigation,
    loadReferenceHistory,
    loadReferenceResources,
    pendingAglitNavigation,
  ]);

  useEffect(() => {
    if (availableTabIds.includes(activeTabId)) {
      return;
    }
    setActiveTabId(availableTabIds[0] || 'manage');
  }, [activeTabId, availableTabIds]);

  return (
    <div className="h-full">
      <SearchListLayout selectedId={selectedItemId} onBack={() => setSelectedItemId(null)}>
        <SearchList<AglitsListItem>
          items={filteredItems}
          selectedId={selectedItemId}
          onSelect={setSelectedItemId}
          loading={isLoading}
          error={error}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder={t('aglitsPage.search.placeholder')}
          pageTitle={t('aglitsPage.pageTitle')}
          pageDescription={t('aglitsPage.pageDescription')}
          onCreateAction={() => {
            if (isImporting) {
              return;
            }
            const suggestedPath = packagePath.trim();
            const importPath = window.prompt(
              'Import package path',
              suggestedPath.length > 0 ? suggestedPath : ''
            );
            if (importPath === null) {
              return;
            }
            void importPackage(importPath);
          }}
          createButtonText={isImporting ? 'Importing…' : 'Import package'}
          renderItem={(item, isSelected, onClick) => {
            const reference = item.reference;
            const isRefreshing = !!reference && workingReferenceId === reference.id;
            return (
              <div
                className={`flex h-full flex-col rounded-xl border p-4 ${
                  isSelected
                    ? 'border-cyan-400/50 bg-slate-950/90'
                    : 'border-sky-400/25 bg-slate-950/70 hover:border-sky-400/45 hover:bg-slate-950/85'
                }`}
              >
                <button
                  type="button"
                  onClick={onClick}
                  className="text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 rounded-md"
                >
                  <div className="mb-2 flex items-center gap-2">
                    {item.icon && <span className="text-slate-50">{item.icon}</span>}
                    <span className="line-clamp-1 text-sm font-semibold text-slate-50">
                      {item.name}
                    </span>
                  </div>
                  <p className="line-clamp-3 text-xs leading-relaxed text-slate-400">
                    {item.description}
                  </p>
                </button>
                <div className="mt-4 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onClick}
                    className="inline-flex items-center rounded-lg border border-slate-700/80 bg-slate-900/70 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-slate-600/80 hover:bg-slate-900"
                  >
                    {t('common.action.open')}
                  </button>
                  <button
                    type="button"
                    onClick={event => {
                      event.stopPropagation();
                      if (!reference || isRefreshing) {
                        return;
                      }
                      void refreshReference(reference.id, true);
                    }}
                    disabled={!reference || isRefreshing}
                    className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/25 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isRefreshing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    Sync
                  </button>
                </div>
              </div>
            );
          }}
          emptyStateTitle={t('aglitsPage.empty.noTrackedTitle')}
          emptyStateDescription={t('aglitsPage.empty.noTrackedDescription')}
          noResultsTitle={t('aglitsPage.empty.noResultsTitle')}
          noResultsDescription={t('aglitsPage.empty.noResultsDescription')}
        />

        <DetailView<AglitsListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={[]}
          title={selectedItem?.name}
          subtitle={selectedItem?.managedByLabel}
          activeTabId={activeTabId}
          onActiveTabChange={setActiveTabId}
          emptyStateTitle={t('aglitsPage.empty.selectTitle')}
          emptyStateDescription={t('aglitsPage.empty.selectDescription')}
          onBack={() => setSelectedItemId(null)}
        />
      </SearchListLayout>
    </div>
  );
}
