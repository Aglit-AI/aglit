import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

/* eslint-disable max-lines */

import { useQueryClient } from '@tanstack/react-query';
import {
  Blocks,
  BookOpen,
  Bot,
  ChartColumn,
  Copy,
  Download,
  FolderTree,
  Globe,
  History as HistoryIcon,
  Loader2,
  Monitor,
  Terminal,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';

import { typedApi } from '../../api/desktop-api';
import { DetailView, SearchList, SearchListLayout } from '../../components/layouts';
import type { ActionConfig, BaseListItem, TabConfig } from '../../components/layouts';
import { agentKeys } from '../../hooks/useAgents';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { useTypedTranslation } from '../../i18n';
import { useAgentStore } from '../../stores/agentStore';
import { usePageStore } from '../../stores/pageStore';
import { useProfileNavigationStore } from '../../stores/profileNavigationStore';
import { ApiKeyGenerator } from '../agent/components/shared/ApiKeyGenerator';
import {
  type ReferenceAgentOverrideSummary,
  ReferenceAgentOverridesSection,
} from './components/ReferenceAgentOverridesSection';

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
    skills?: number;
    widgets?: number;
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

type AglitResource = {
  id: string;
  originalId: string;
  name: string;
  description?: string;
  icon?: string;
  readOnly: true;
};

type ReferenceResources = {
  agents: AglitResource[];
  tasks: AglitResource[];
  customTools: AglitResource[];
  skills: AglitResource[];
  widgets: AglitResource[];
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
  source?: 'local' | 'server_audit' | 'git';
  actorEmail?: string;
  actorUserId?: string;
  commitHash?: string;
  commitShortHash?: string;
};

type ReferenceHistoryResponse = {
  success: boolean;
  referenceId: string;
  history?: ReferenceHistoryEntry[];
  sources?: {
    local?: number;
    serverAudit?: number;
    git?: number;
  };
};

type ReferenceApiKeySummary = {
  id: string;
  name: string;
  createdAt: string;
  lastUsed?: string;
  keyPreview: string;
  key?: string;
};

type AglitsListItem = BaseListItem & {
  reference?: TrackedReference;
  managedByLabel: string;
};

type ResourceKind =
  | 'agent'
  | 'task'
  | 'skill'
  | 'widget'
  | 'custom_tool'
  | 'browser_profile'
  | 'container_profile'
  | 'desktop_app_profile';

type ResourceRowsProps = {
  resources: AglitResource[];
  kind: ResourceKind;
  highlightedResourceId: string | null;
  onOpen: (kind: ResourceKind, resourceId: string) => void;
};

type DetailsTabProps = {
  item: AglitsListItem;
  refreshMessage: string | null;
  copySourcePointer: (pointer: string) => Promise<void>;
  downloadZipSource: (referenceId: string) => void;
  onCreateDemo: (referenceId: string, demoFor?: string) => Promise<void>;
  onGenerateApiKey: (
    referenceId: string,
    apiKeyName: string
  ) => Promise<{
    id: string;
    name: string;
    key: string;
    createdAt: string;
    lastUsed?: string;
  }>;
  onDeleteDemoLink: (referenceId: string, apiKeyId: string) => Promise<void>;
  apiKeysBusyReferenceId: string | null;
  buildDemoLinkForApiKey: (referenceId: string, apiKey: string) => string;
  apiKeys: ReferenceApiKeySummary[];
  apiKeysLoading: boolean;
  apiKeysError?: string | null;
  agentOverrides: ReferenceAgentOverrideSummary[];
  agentOverridesLoading: boolean;
  agentOverridesError?: string | null;
  agentOverrideBusy: boolean;
  availableAgentIds: string[];
  onSaveAgentOverride: (
    referenceId: string,
    agentId: string,
    systemPromptAppend: string
  ) => Promise<void>;
  onDeleteAgentOverride: (referenceId: string, agentId: string) => Promise<void>;
};

type ResourcesTabProps = {
  resources: ReferenceResources;
  loading: boolean;
  error?: string | null;
  highlightedResourceId: string | null;
  onOpen: (kind: ResourceKind, resourceId: string) => void;
};

type HistoryTabProps = {
  history: ReferenceHistoryEntry[];
  loading: boolean;
  error?: string | null;
};

const EMPTY_RESOURCES: ReferenceResources = {
  agents: [],
  tasks: [],
  customTools: [],
  skills: [],
  widgets: [],
  browserProfiles: [],
  containerProfiles: [],
  desktopAppProfiles: [],
};

function ResourceRows({ resources, kind, highlightedResourceId, onOpen }: ResourceRowsProps) {
  const { t } = useTypedTranslation();
  return (
    <div className="space-y-2">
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
                <div className="flex items-center gap-2">
                  {resource.icon ? (
                    <img
                      src={resource.icon}
                      alt={resource.name}
                      className="h-4 w-4 rounded border border-slate-700/70 bg-slate-950 object-cover"
                    />
                  ) : null}
                  <div className="truncate text-sm font-semibold text-slate-100">
                    {resource.name}
                  </div>
                </div>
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
                {t('common.action.open')}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ResourcesTab({
  resources,
  loading,
  error,
  highlightedResourceId,
  onOpen,
}: ResourcesTabProps) {
  const { t } = useTypedTranslation();
  if (loading) {
    return (
      <div className="py-8 text-sm text-slate-300">
        <div className="inline-flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t('aglitsPage.resources.loading')}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="py-8 text-sm text-rose-300">
        {t('aglitsPage.resources.loadFailed', { error })}
      </div>
    );
  }

  const allSections: Array<{
    id: string;
    label: string;
    kind: ResourceKind;
    icon: ReactNode;
    resources: AglitResource[];
  }> = [
    {
      id: 'agents',
      label: t('aglitsPage.tabs.agents'),
      kind: 'agent',
      icon: <Bot className="h-4 w-4" />,
      resources: resources.agents,
    },
    {
      id: 'tasks',
      label: t('aglitsPage.tabs.tasks'),
      kind: 'task',
      icon: <Blocks className="h-4 w-4" />,
      resources: resources.tasks,
    },
    {
      id: 'tools',
      label: t('aglitsPage.tabs.tools'),
      kind: 'custom_tool',
      icon: <Wrench className="h-4 w-4" />,
      resources: resources.customTools,
    },
    {
      id: 'skills',
      label: t('common.nav.skills'),
      kind: 'skill',
      icon: <BookOpen className="h-4 w-4" />,
      resources: resources.skills,
    },
    {
      id: 'widgets',
      label: 'Widgets',
      kind: 'widget',
      icon: <ChartColumn className="h-4 w-4" />,
      resources: resources.widgets,
    },
    {
      id: 'browser',
      label: t('aglitsPage.tabs.browser'),
      kind: 'browser_profile',
      icon: <Globe className="h-4 w-4" />,
      resources: resources.browserProfiles,
    },
    {
      id: 'containers',
      label: t('aglitsPage.tabs.containers'),
      kind: 'container_profile',
      icon: <Terminal className="h-4 w-4" />,
      resources: resources.containerProfiles,
    },
    {
      id: 'apps',
      label: t('aglitsPage.tabs.apps'),
      kind: 'desktop_app_profile',
      icon: <Monitor className="h-4 w-4" />,
      resources: resources.desktopAppProfiles,
    },
  ];
  const sections = allSections.filter(section => section.resources.length > 0);

  if (sections.length === 0) {
    return <div className="py-8 text-sm text-slate-400">{t('aglitsPage.resources.empty')}</div>;
  }

  return (
    <div className="py-4 space-y-5">
      {sections.map(section => (
        <section key={section.id} className="space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-300">
            {section.icon}
            <span>
              {section.label} ({section.resources.length})
            </span>
          </div>
          <ResourceRows
            resources={section.resources}
            kind={section.kind}
            highlightedResourceId={highlightedResourceId}
            onOpen={onOpen}
          />
        </section>
      ))}
    </div>
  );
}

function HistoryTab({ history, loading, error }: HistoryTabProps) {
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

  if (history.length === 0) {
    return (
      <div className="py-8 text-sm text-slate-400">
        No history entries yet for this aglit reference.
      </div>
    );
  }

  const sortedEntries = [...history].sort((a, b) => {
    const left = Number.isFinite(Date.parse(a.timestamp)) ? Date.parse(a.timestamp) : 0;
    const right = Number.isFinite(Date.parse(b.timestamp)) ? Date.parse(b.timestamp) : 0;
    return right - left;
  });

  return (
    <div className="py-4 space-y-3">
      {sortedEntries.map(entry => {
        const sourceLabel =
          entry.source === 'git'
            ? 'Git Log'
            : entry.source === 'server_audit'
              ? 'Server Audit'
              : 'Local History';
        return (
          <article
            key={entry.id}
            className="rounded-xl border border-slate-700/70 bg-slate-900/40 p-3"
          >
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
              <span className="rounded border border-slate-600/70 px-1.5 py-0.5 uppercase tracking-wide">
                {sourceLabel}
              </span>
              <span>{new Date(entry.timestamp).toLocaleString()}</span>
              <span className="rounded border border-slate-700/80 bg-slate-950 px-1.5 py-0.5">
                {entry.action}
              </span>
              {entry.commitShortHash ? (
                <span className="font-mono text-slate-300">{entry.commitShortHash}</span>
              ) : null}
            </div>

            <div className="mt-2 text-sm font-medium text-slate-100">{entry.summary}</div>

            <div className="mt-2 text-xs text-slate-300">
              <div>
                Actor: {entry.actorEmail || entry.actor || 'unknown'}
                {entry.actorUserId ? ` (${entry.actorUserId})` : ''}
              </div>
              {entry.changedFields?.length ? (
                <div className="mt-1 text-slate-400">Fields: {entry.changedFields.join(', ')}</div>
              ) : null}
            </div>
          </article>
        );
      })}
    </div>
  );
}

function DetailsTab({
  item,
  refreshMessage,
  copySourcePointer,
  downloadZipSource,
  onCreateDemo,
  onGenerateApiKey,
  onDeleteDemoLink,
  apiKeysBusyReferenceId,
  buildDemoLinkForApiKey,
  apiKeys,
  apiKeysLoading,
  apiKeysError,
  agentOverrides,
  agentOverridesLoading,
  agentOverridesError,
  agentOverrideBusy,
  availableAgentIds,
  onSaveAgentOverride,
  onDeleteAgentOverride,
}: DetailsTabProps) {
  const { t } = useTypedTranslation();
  const [demoFor, setDemoFor] = useState('');
  const [copiedDemoLinkId, setCopiedDemoLinkId] = useState<string | null>(null);
  const [deletingDemoLinkId, setDeletingDemoLinkId] = useState<string | null>(null);
  const reference = item.reference;
  if (!reference) {
    return null;
  }

  const isZipSource = reference.sourceType === 'zip_url';
  const sourcePointer =
    (isZipSource ? reference.sourceReference : reference.sourcePath) ||
    reference.sourceReference ||
    reference.sourcePath ||
    '';
  const sourceTypeLabel = isZipSource
    ? 'ZIP URL'
    : reference.sourceType === 'package'
      ? 'Package'
      : 'Code Path';
  const copyLabel = isZipSource
    ? 'Copy ZIP URL'
    : reference.sourceType === 'package'
      ? 'Copy Package ID'
      : 'Copy Code Path';
  const creatingDemo = apiKeysBusyReferenceId === reference.id;
  const activeDemoLinks = apiKeys.reduce<
    Array<{
      id: string;
      name: string;
      createdAt: string;
      lastUsed?: string;
      url: string;
      displayUrl: string;
    }>
  >((acc, entry) => {
    const apiKey = typeof entry.key === 'string' ? entry.key.trim() : '';
    if (!apiKey) {
      return acc;
    }
    const url = buildDemoLinkForApiKey(reference.id, apiKey);
    acc.push({
      id: entry.id,
      name: entry.name,
      createdAt: entry.createdAt,
      lastUsed: entry.lastUsed,
      url,
      displayUrl: redactApiKeyFromDemoUrl(url),
    });
    return acc;
  }, []);

  return (
    <div className="py-4">
      <div className="rounded-xl border border-slate-700/70 bg-slate-900/60 p-4">
        <div className="space-y-3 text-xs text-slate-300">
          <div>
            {t('aglitsPage.management.managedBy')}:{' '}
            {item.managedByLabel.replace(/^Managed by /, '')}
          </div>
          <div>
            {t('aglitsPage.management.version')}: {reference.version || t('aglitsPage.common.na')}
          </div>
          <div>Source Type: {sourceTypeLabel}</div>
          <div className="space-y-1">
            <div>Pointer</div>
            <div className="rounded-md border border-slate-700 bg-slate-950 px-2 py-2 font-mono text-[11px] text-slate-200 break-all">
              {sourcePointer || t('aglitsPage.common.na')}
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {sourcePointer ? (
            <button
              type="button"
              onClick={() => {
                void copySourcePointer(sourcePointer);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-600/60 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-500/80 hover:bg-slate-900"
            >
              <Copy size={12} />
              {copyLabel}
            </button>
          ) : null}

          {isZipSource && sourcePointer ? (
            <button
              type="button"
              onClick={() => {
                downloadZipSource(reference.id);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-100 transition-colors hover:bg-sky-500/30"
            >
              <Download size={12} />
              Download ZIP
            </button>
          ) : null}
        </div>

        {isZipSource ? (
          <div className="mt-2 text-[11px] text-slate-400">
            ZIP downloads require signed-in email authorization.
          </div>
        ) : null}

        {refreshMessage ? (
          <div className="mt-3 rounded-xl border border-slate-600/50 bg-slate-950/60 p-3 text-xs text-slate-300">
            {refreshMessage}
          </div>
        ) : null}
      </div>

      <div className="mt-4 rounded-xl border border-slate-700/70 bg-slate-900/60 p-4">
        <div className="text-xs font-semibold uppercase tracking-wide text-slate-300">Security</div>
        <p className="mt-1 text-xs text-slate-400">
          Generate scoped API keys for this aglit and create a shareable demo link.
        </p>

        <div className="mt-3 flex flex-col gap-2">
          <input
            type="text"
            value={demoFor}
            onChange={event => setDemoFor(event.target.value)}
            placeholder="Who is this demo for? (optional)"
            className="w-full max-w-md rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500/60 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => {
              void onCreateDemo(reference.id, demoFor.trim());
            }}
            disabled={creatingDemo}
            className="inline-flex w-fit items-center gap-2 rounded-lg border border-sky-500/40 bg-sky-500/20 px-3 py-1.5 text-xs font-medium text-sky-100 transition-colors hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-70"
          >
            {creatingDemo ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Globe size={12} />}
            Create Demo Link
          </button>
        </div>

        <div className="mt-3 rounded-lg border border-slate-700/70 bg-slate-950/60 p-3">
          <ApiKeyGenerator
            variant="inline"
            onGenerateApiKey={apiKeyName => onGenerateApiKey(reference.id, apiKeyName)}
            className="w-full"
          />
        </div>

        <div className="mt-3 rounded-lg border border-slate-700/70 bg-slate-950/60 p-3">
          <div className="text-[11px] uppercase tracking-wide text-slate-400">
            Active Demo Links
          </div>
          {apiKeysLoading ? (
            <div className="mt-2 inline-flex items-center gap-2 text-xs text-slate-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Loading demo links...
            </div>
          ) : apiKeysError ? (
            <div className="mt-2 text-xs text-rose-300">
              Failed to load demo links: {apiKeysError}
            </div>
          ) : activeDemoLinks.length === 0 ? (
            <div className="mt-2 text-xs text-slate-500">
              No demo links yet. Create a demo link to generate one.
            </div>
          ) : (
            <div className="mt-2 space-y-2">
              {activeDemoLinks.map(link => (
                <div
                  key={link.id}
                  className="rounded border border-slate-700 bg-slate-900/70 px-2 py-2 text-xs"
                >
                  <div className="font-medium text-slate-100">{link.name}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <code className="min-w-0 flex-1 break-all rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-200">
                      {link.displayUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(link.url).then(() => {
                          setCopiedDemoLinkId(link.id);
                          setTimeout(
                            () =>
                              setCopiedDemoLinkId(current =>
                                current === link.id ? null : current
                              ),
                            2000
                          );
                        });
                      }}
                      className="inline-flex items-center gap-1 rounded border border-slate-600/70 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:border-slate-500"
                    >
                      <Copy size={12} />
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void (async () => {
                          setDeletingDemoLinkId(link.id);
                          try {
                            await onDeleteDemoLink(reference.id, link.id);
                          } finally {
                            setDeletingDemoLinkId(current =>
                              current === link.id ? null : current
                            );
                          }
                        })();
                      }}
                      disabled={deletingDemoLinkId === link.id}
                      className="inline-flex items-center gap-1 rounded border border-rose-600/60 bg-rose-900/25 px-2 py-1 text-[11px] text-rose-200 hover:border-rose-500/70 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {deletingDemoLinkId === link.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Trash2 size={12} />
                      )}
                      Delete
                    </button>
                  </div>
                  {copiedDemoLinkId === link.id ? (
                    <div className="mt-1 text-[11px] text-emerald-300">
                      {t('common.publish.copied')}
                    </div>
                  ) : null}
                  <div className="mt-1 text-[11px] text-slate-500">
                    Created {new Date(link.createdAt).toLocaleString()}
                    {link.lastUsed
                      ? ` • Last used ${new Date(link.lastUsed).toLocaleString()}`
                      : ''}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <ReferenceAgentOverridesSection
        referenceId={reference.id}
        overrides={agentOverrides}
        loading={agentOverridesLoading}
        error={agentOverridesError}
        busy={agentOverrideBusy}
        availableAgentIds={availableAgentIds}
        onSave={onSaveAgentOverride}
        onDelete={onDeleteAgentOverride}
      />
    </div>
  );
}

const buildScopeLabel = (reference: TrackedReference): string => {
  const scopeParts: string[] = [];
  if (reference.companyName || reference.companyId) {
    scopeParts.push(reference.companyName || reference.companyId || '');
  }
  if (reference.organizationName || reference.organizationId) {
    scopeParts.push(reference.organizationName || reference.organizationId || '');
  }
  if (reference.teamName || reference.teamId) {
    scopeParts.push(reference.teamName || reference.teamId || '');
  }
  if (scopeParts.length === 0 && reference.scopeType && reference.scopeId) {
    scopeParts.push(reference.scopeId);
  }

  if (scopeParts.length === 0) {
    return 'Managed by package';
  }

  return `Managed by ${scopeParts.join(', ')}`;
};

const getReferenceLabel = (reference: TrackedReference): string => {
  const displayName = (reference.displayName || '').trim();
  if (displayName.toLowerCase() === 'aglit internal package') {
    return 'Aglit';
  }
  if (!displayName && reference.slug.trim().toLowerCase() === 'aglit-aglit') {
    return 'Aglit';
  }
  return displayName || reference.companyName || reference.slug;
};

const normalizeResources = (resources?: Partial<ReferenceResources>): ReferenceResources => {
  return {
    agents: Array.isArray(resources?.agents) ? resources.agents : [],
    tasks: Array.isArray(resources?.tasks) ? resources.tasks : [],
    customTools: Array.isArray(resources?.customTools) ? resources.customTools : [],
    skills: Array.isArray(resources?.skills) ? resources.skills : [],
    widgets: Array.isArray(resources?.widgets) ? resources.widgets : [],
    browserProfiles: Array.isArray(resources?.browserProfiles) ? resources.browserProfiles : [],
    containerProfiles: Array.isArray(resources?.containerProfiles)
      ? resources.containerProfiles
      : [],
    desktopAppProfiles: Array.isArray(resources?.desktopAppProfiles)
      ? resources.desktopAppProfiles
      : [],
  };
};

const dedupeReferencesByScope = (references: TrackedReference[]): TrackedReference[] => {
  const byKey = new Map<string, TrackedReference>();
  for (const reference of references) {
    const key = [
      reference.slug || '',
      reference.companyId || reference.companyName || '',
      reference.organizationId || reference.organizationName || '',
      reference.teamId || reference.teamName || '',
    ]
      .join('|')
      .toLowerCase();
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, reference);
      continue;
    }
    const existingScore = new Date(existing.lastSyncedAt || 0).getTime();
    const candidateScore = new Date(reference.lastSyncedAt || 0).getTime();
    const shouldReplace =
      Boolean(existing.lastError) && !reference.lastError
        ? true
        : !existing.lastError && Boolean(reference.lastError)
          ? false
          : candidateScore >= existingScore;
    if (shouldReplace) {
      byKey.set(key, reference);
    }
  }
  return Array.from(byKey.values());
};

const resolveReferenceIconSrc = (reference: TrackedReference): string | null => {
  const rawLogo =
    typeof reference.companyLogoUrl === 'string' ? reference.companyLogoUrl.trim() : '';
  if (!rawLogo) {
    return null;
  }
  return `/system/package-resources/references/${encodeURIComponent(reference.id)}/icon`;
};

const DEMO_ACCOUNT_HASH_LENGTH = 12;

const buildDemoAccountHash = (seed: string): string => {
  const normalized = seed.trim().toLowerCase();
  if (!normalized) {
    return '';
  }

  let primary = 0x811c9dc5;
  let secondary = 0x9e3779b9;

  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);

    primary ^= code;
    primary = Math.imul(primary, 0x01000193);

    secondary ^= code + i;
    secondary = Math.imul(secondary, 0x85ebca6b);
  }

  const primaryPart = (primary >>> 0).toString(36).padStart(7, '0');
  const secondaryPart = (secondary >>> 0).toString(36).padStart(7, '0');
  return `u${primaryPart}${secondaryPart}`.slice(0, 1 + DEMO_ACCOUNT_HASH_LENGTH);
};

const maskQuerySecret = (value: string): string => {
  if (!value.trim()) {
    return '[redacted]';
  }
  return '[redacted]';
};

const redactApiKeyFromDemoUrl = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) {
    return '';
  }

  try {
    const parsed = new URL(trimmed);
    const sensitiveParamNames = ['apiKey', 'api_key'] as const;
    for (const paramName of sensitiveParamNames) {
      const existing = parsed.searchParams.get(paramName);
      if (existing && existing.trim().length > 0) {
        parsed.searchParams.set(paramName, maskQuerySecret(existing.trim()));
      }
    }
    return parsed.toString();
  } catch {
    return trimmed
      .replace(
        /([?&]apiKey=)([^&]+)/i,
        (_match, prefix, secret) => `${prefix}${maskQuerySecret(String(secret))}`
      )
      .replace(
        /([?&]api_key=)([^&]+)/i,
        (_match, prefix, secret) => `${prefix}${maskQuerySecret(String(secret))}`
      );
  }
};

const normalizeImportInput = (value: string): string => {
  let normalized = value.trim();
  if (
    (normalized.startsWith('"') && normalized.endsWith('"')) ||
    (normalized.startsWith("'") && normalized.endsWith("'"))
  ) {
    normalized = normalized.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(normalized)) {
    try {
      const parsed = new URL(normalized);
      normalized = decodeURIComponent(parsed.pathname || '').trim();
    } catch {
      // Keep original string if URL parsing fails.
    }
  }
  return normalized;
};

const isZipSourceInput = (value: string): boolean => /^https:\/\//i.test(value);

const isPackageSourceInput = (value: string): boolean =>
  value.startsWith('package:') && value.trim().length > 'package:'.length;

const getEmailDomain = (email: string | undefined): string => {
  if (!email) {
    return '';
  }
  const normalized = email.trim().toLowerCase();
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex <= 0 || atIndex >= normalized.length - 1) {
    return '';
  }
  return normalized.slice(atIndex + 1);
};

export function AglitsPage() {
  const { t } = useTypedTranslation();
  const { user } = useAuth();
  const normalizedUserEmail =
    typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
  const userCompanyDomain = useMemo(() => getEmailDomain(normalizedUserEmail), [normalizedUserEmail]);
  const isAglitEmployee = normalizedUserEmail.endsWith('@aglit.ai');
  const queryClient = useQueryClient();
  const toast = useToast();
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const requestTaskNavigation = usePageStore(state => state.requestTaskNavigation);
  const setToolPageToolId = usePageStore(state => state.setToolPageToolId);
  const pendingAglitNavigation = usePageStore(state => state.pendingAglitNavigation);
  const consumeAglitNavigation = usePageStore(state => state.consumeAglitNavigation);
  const requestProfileNavigation = useProfileNavigationStore(state => state.requestNavigation);

  const [references, setReferences] = useState<TrackedReference[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [activeTabId, setActiveTabId] = useState<string>('details');
  const [highlightedResourceId, setHighlightedResourceId] = useState<string | null>(null);

  const [packagePath, setPackagePath] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [publishingReferenceId, setPublishingReferenceId] = useState<string | null>(null);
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

  const [apiKeysBusyReferenceId, setApiKeysBusyReferenceId] = useState<string | null>(null);
  const [apiKeysByReference, setApiKeysByReference] = useState<
    Record<string, ReferenceApiKeySummary[]>
  >({});
  const [apiKeysLoadErrorByReference, setApiKeysLoadErrorByReference] = useState<
    Record<string, string | null>
  >({});
  const [apiKeysLoadingReferenceId, setApiKeysLoadingReferenceId] = useState<string | null>(null);
  const [agentOverridesByReference, setAgentOverridesByReference] = useState<
    Record<string, ReferenceAgentOverrideSummary[]>
  >({});
  const [agentOverridesLoadErrorByReference, setAgentOverridesLoadErrorByReference] = useState<
    Record<string, string | null>
  >({});
  const [agentOverridesLoadingReferenceId, setAgentOverridesLoadingReferenceId] = useState<
    string | null
  >(null);
  const [agentOverrideBusyReferenceKey, setAgentOverrideBusyReferenceKey] = useState<string | null>(
    null
  );

  const demoAccountHash = useMemo(() => {
    const accountSeed =
      (typeof user?.userId === 'string' && user.userId.trim()) ||
      (typeof user?.id === 'string' && user.id.trim()) ||
      (typeof user?.email === 'string' && user.email.trim().toLowerCase()) ||
      '';
    return buildDemoAccountHash(accountSeed);
  }, [user?.email, user?.id, user?.userId]);

  const demoOrigin = useMemo(() => {
    const runtimeOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://app.aglit.ai';
    let runtimeUrl: URL | null = null;
    try {
      runtimeUrl = new URL(runtimeOrigin);
    } catch {
      runtimeUrl = null;
    }

    const isProductionBuild = Boolean(
      typeof import.meta !== 'undefined' && (import.meta as any).env?.PROD
    );
    const configuredRemoteAccessRuntimeOrigin =
      (import.meta as any).env?.VITE_REMOTE_ACCESS_RUNTIME_ORIGIN || '';
    const configuredRemoteAccessPort = String(
      (import.meta as any).env?.VITE_REMOTE_ACCESS_SERVER_PORT || '49218'
    );
    const isLocalhostOrigin =
      runtimeUrl?.hostname === 'localhost' ||
      runtimeUrl?.hostname === '127.0.0.1' ||
      runtimeUrl?.hostname === '::1';

    if (isProductionBuild) {
      return demoAccountHash ? `https://${demoAccountHash}.demo.aglit.ai` : 'https://demo.aglit.ai';
    }

    if (
      typeof configuredRemoteAccessRuntimeOrigin === 'string' &&
      configuredRemoteAccessRuntimeOrigin.trim().length > 0
    ) {
      return configuredRemoteAccessRuntimeOrigin.trim();
    }

    if (isLocalhostOrigin && runtimeUrl) {
      return `${runtimeUrl.protocol}//${runtimeUrl.hostname}:${configuredRemoteAccessPort}`;
    }

    if (runtimeOrigin && !runtimeOrigin.startsWith('file://')) {
      return runtimeOrigin;
    }

    return 'https://app.aglit.ai';
  }, [demoAccountHash]);

  const buildDemoUrlForReference = useCallback(
    (referenceId: string, options?: { apiKey?: string; demoFor?: string }) => {
      const params = new URLSearchParams();
      params.set('aglitReferenceId', referenceId);
      if (options?.apiKey?.trim()) {
        params.set('apiKey', options.apiKey.trim());
      }
      if (options?.demoFor?.trim()) {
        params.set('for', options.demoFor.trim());
      }
      return `${demoOrigin.replace(/\/$/, '')}/remote-access/public?${params.toString()}`;
    },
    [demoOrigin]
  );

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

      setReferences(
        dedupeReferencesByScope(Array.isArray(response.references) ? response.references : [])
      );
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

  const loadReferenceResources = useCallback(
    async (referenceId: string) => {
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
          throw new Error(t('aglitsPage.errors.loadResourcesFailed'));
        }

        setResourcesByReference(prev => ({
          ...prev,
          [referenceId]: normalizeResources(response.resources),
        }));
      } catch (loadResourceError) {
        const message =
          loadResourceError instanceof Error
            ? loadResourceError.message
            : t('aglitsPage.errors.loadResourcesFailed');
        setResourceLoadErrorByReference(prev => ({
          ...prev,
          [referenceId]: message,
        }));
      } finally {
        setResourceLoadingReferenceId(null);
      }
    },
    [t]
  );

  const loadReferenceHistory = useCallback(async (referenceId: string) => {
    setHistoryLoadingReferenceId(referenceId);
    setHistoryLoadErrorByReference(prev => ({
      ...prev,
      [referenceId]: null,
    }));

    try {
      const response = await typedApi.call<ReferenceHistoryResponse>({
        method: 'GET',
        path: `/system/package-resources/references/${encodeURIComponent(referenceId)}/history`,
      });

      if (!response?.success) {
        throw new Error('Failed to load reference history.');
      }

      const historyEntries = Array.isArray(response.history) ? response.history : [];
      setHistoryByReference(prev => ({
        ...prev,
        [referenceId]: historyEntries,
      }));
    } catch (loadHistoryError) {
      const message =
        loadHistoryError instanceof Error
          ? loadHistoryError.message
          : 'Failed to load reference history.';
      setHistoryLoadErrorByReference(prev => ({
        ...prev,
        [referenceId]: message,
      }));
    } finally {
      setHistoryLoadingReferenceId(null);
    }
  }, []);

  const loadReferenceApiKeys = useCallback(async (referenceId: string) => {
    setApiKeysLoadingReferenceId(referenceId);
    setApiKeysLoadErrorByReference(prev => ({
      ...prev,
      [referenceId]: null,
    }));

    try {
      const response = await typedApi.call<{
        success: boolean;
        error?: string;
        apiKeys?: ReferenceApiKeySummary[];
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
    } catch (loadKeysError) {
      const message =
        loadKeysError instanceof Error ? loadKeysError.message : 'Failed to load API keys';
      setApiKeysLoadErrorByReference(prev => ({
        ...prev,
        [referenceId]: message,
      }));
    } finally {
      setApiKeysLoadingReferenceId(current => (current === referenceId ? null : current));
    }
  }, []);

  const loadReferenceAgentOverrides = useCallback(async (referenceId: string) => {
    setAgentOverridesLoadingReferenceId(referenceId);
    setAgentOverridesLoadErrorByReference(prev => ({
      ...prev,
      [referenceId]: null,
    }));

    try {
      const response = await typedApi.call<{
        success: boolean;
        error?: string;
        overrides?: ReferenceAgentOverrideSummary[];
      }>({
        method: 'GET',
        path: `/system/package-resources/references/${encodeURIComponent(referenceId)}/agent-overrides`,
      });

      if (!response?.success) {
        throw new Error(response?.error || 'Failed to load agent overrides');
      }

      setAgentOverridesByReference(prev => ({
        ...prev,
        [referenceId]: Array.isArray(response.overrides) ? response.overrides : [],
      }));
    } catch (loadOverridesError) {
      const message =
        loadOverridesError instanceof Error
          ? loadOverridesError.message
          : 'Failed to load agent overrides';
      setAgentOverridesLoadErrorByReference(prev => ({
        ...prev,
        [referenceId]: message,
      }));
    } finally {
      setAgentOverridesLoadingReferenceId(current => (current === referenceId ? null : current));
    }
  }, []);

  const createDemo = useCallback(
    async (referenceId: string, demoFor?: string) => {
      setApiKeysBusyReferenceId(referenceId);
      try {
        const normalizedDemoFor = (demoFor || '').trim();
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
            name: `Demo Key${normalizedDemoFor ? ` for ${normalizedDemoFor}` : ''} ${new Date().toISOString().replace(/[:.]/g, '-')}`,
          },
        });

        if (!response?.success || !response.apiKey?.key) {
          throw new Error(response?.error || t('aglitsPage.errors.createApiKeyFailed'));
        }

        const demoUrl = buildDemoUrlForReference(referenceId, {
          apiKey: response.apiKey.key,
          demoFor: normalizedDemoFor || undefined,
        });
        const clipboardPayload = demoUrl;
        if (navigator?.clipboard?.writeText) {
          await navigator.clipboard.writeText(clipboardPayload);
        }
        await loadReferenceApiKeys(referenceId);
        setRefreshMessage(
          t('aglitsPage.messages.demoCreated', { url: redactApiKeyFromDemoUrl(demoUrl) })
        );
        toast.success(t('aglitsPage.toasts.demoCreated'));
      } catch (error) {
        const message =
          error instanceof Error ? error.message : t('aglitsPage.errors.createApiKeyFailed');
        toast.error(message);
      } finally {
        setApiKeysBusyReferenceId(null);
      }
    },
    [buildDemoUrlForReference, loadReferenceApiKeys, t, toast]
  );

  const deleteDemoLink = useCallback(
    async (referenceId: string, apiKeyId: string) => {
      const normalizedReferenceId = referenceId.trim();
      const normalizedApiKeyId = apiKeyId.trim();
      if (!normalizedReferenceId || !normalizedApiKeyId) {
        return;
      }

      try {
        const response = await typedApi.call<{
          success: boolean;
          error?: string;
        }>({
          method: 'DELETE',
          path: `/system/package-resources/references/${encodeURIComponent(normalizedReferenceId)}/api-keys/${encodeURIComponent(normalizedApiKeyId)}`,
        });

        if (!response?.success) {
          throw new Error(response?.error || 'Failed to delete demo link');
        }

        await loadReferenceApiKeys(normalizedReferenceId);
        toast.success('Demo link deleted.');
      } catch (deleteError) {
        const message =
          deleteError instanceof Error ? deleteError.message : 'Failed to delete demo link';
        toast.error(message);
      }
    },
    [loadReferenceApiKeys, toast]
  );

  const generateReferenceApiKey = useCallback(
    async (
      referenceId: string,
      apiKeyName: string
    ): Promise<{
      id: string;
      name: string;
      key: string;
      createdAt: string;
      lastUsed?: string;
    }> => {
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
          name: apiKeyName,
        },
      });

      if (!response?.success || !response.apiKey?.key) {
        throw new Error(response?.error || t('aglitsPage.errors.createApiKeyFailed'));
      }

      await loadReferenceApiKeys(referenceId);

      return {
        id: response.apiKey.id,
        name: response.apiKey.name,
        key: response.apiKey.key,
        createdAt: response.apiKey.createdAt,
        lastUsed: response.apiKey.lastUsed,
      };
    },
    [loadReferenceApiKeys, t]
  );

  const saveReferenceAgentOverride = useCallback(
    async (referenceId: string, agentId: string, systemPromptAppend: string) => {
      const normalizedReferenceId = referenceId.trim();
      const normalizedAgentId = agentId.trim();
      const normalizedPrompt = systemPromptAppend.trim();
      if (!normalizedReferenceId || !normalizedAgentId || !normalizedPrompt) {
        return;
      }

      const busyKey = `${normalizedReferenceId}:${normalizedAgentId}`;
      setAgentOverrideBusyReferenceKey(busyKey);
      try {
        const response = await typedApi.call<{
          success: boolean;
          error?: string;
          overrides?: ReferenceAgentOverrideSummary[];
        }>({
          method: 'PUT',
          path: `/system/package-resources/references/${encodeURIComponent(normalizedReferenceId)}/agent-overrides/${encodeURIComponent(normalizedAgentId)}`,
          body: {
            systemPromptAppend: normalizedPrompt,
          },
        });

        if (!response?.success) {
          throw new Error(response?.error || 'Failed to save agent override');
        }

        setAgentOverridesByReference(prev => ({
          ...prev,
          [normalizedReferenceId]: Array.isArray(response.overrides) ? response.overrides : [],
        }));
        setAgentOverridesLoadErrorByReference(prev => ({
          ...prev,
          [normalizedReferenceId]: null,
        }));
        toast.success('Agent override saved.');
      } catch (saveOverrideError) {
        const message =
          saveOverrideError instanceof Error
            ? saveOverrideError.message
            : 'Failed to save agent override';
        toast.error(message);
      } finally {
        setAgentOverrideBusyReferenceKey(current => (current === busyKey ? null : current));
      }
    },
    [toast]
  );

  const deleteReferenceAgentOverride = useCallback(
    async (referenceId: string, agentId: string) => {
      const normalizedReferenceId = referenceId.trim();
      const normalizedAgentId = agentId.trim();
      if (!normalizedReferenceId || !normalizedAgentId) {
        return;
      }

      const busyKey = `${normalizedReferenceId}:${normalizedAgentId}`;
      setAgentOverrideBusyReferenceKey(busyKey);
      try {
        const response = await typedApi.call<{
          success: boolean;
          error?: string;
          overrides?: ReferenceAgentOverrideSummary[];
        }>({
          method: 'DELETE',
          path: `/system/package-resources/references/${encodeURIComponent(normalizedReferenceId)}/agent-overrides/${encodeURIComponent(normalizedAgentId)}`,
        });

        if (!response?.success) {
          throw new Error(response?.error || 'Failed to delete agent override');
        }

        setAgentOverridesByReference(prev => ({
          ...prev,
          [normalizedReferenceId]: Array.isArray(response.overrides) ? response.overrides : [],
        }));
        setAgentOverridesLoadErrorByReference(prev => ({
          ...prev,
          [normalizedReferenceId]: null,
        }));
        toast.success('Agent override removed.');
      } catch (deleteOverrideError) {
        const message =
          deleteOverrideError instanceof Error
            ? deleteOverrideError.message
            : 'Failed to delete agent override';
        toast.error(message);
      } finally {
        setAgentOverrideBusyReferenceKey(current => (current === busyKey ? null : current));
      }
    },
    [toast]
  );

  const importPackage = useCallback(
    async (
      overridePath?: string,
      options?: { sourceType?: 'zip_url' | 'package'; scopeCompanyId?: string }
    ) => {
      const normalizedPath = normalizeImportInput(overridePath || packagePath);
      if (!normalizedPath) {
        toast.error(t('aglitsPage.errors.importPathRequired'));
        return;
      }

      setIsImporting(true);
      setRefreshMessage(null);

      try {
        const response = options?.sourceType
          ? await typedApi.call<{
              success: boolean;
              error?: string;
              reference?: TrackedReference;
            }>({
              method: 'POST',
              path: '/system/package-resources/references',
              body: {
                sourceType: options.sourceType,
                source: normalizedPath,
                scopeType: 'company',
                scopeId: options.scopeCompanyId,
                companyId: options.scopeCompanyId,
                updatePreference: 'latest',
              },
            })
          : await typedApi.call<ImportPackageResponse>({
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

        if (!options?.sourceType) {
          setPackagePath(normalizedPath);
        }
        await loadReferences();
        await loadReferenceResources(response.reference.id);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: agentKeys.lists() }),
          queryClient.invalidateQueries({ queryKey: ['tasks'] }),
        ]);

        setSelectedItemId(response.reference.id);
        setActiveTabId('resources');
        toast.success(
          t('aglitsPage.toasts.packageImported', {
            name: response.reference.displayName || response.reference.slug,
          })
        );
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
    [loadReferenceResources, loadReferences, packagePath, queryClient, t, toast]
  );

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

      if (kind === 'skill') {
        setCurrentView('skills');
        return;
      }

      if (kind === 'widget') {
        setCurrentView('home');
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
      const packageSource =
        reference.sourceReference ||
        reference.sourcePath ||
        (reference.sourceType === 'zip_url' ? 'Remote package zip' : 'Package source');
      const iconSrc = resolveReferenceIconSrc(reference);
      const iconNode = iconSrc ? (
        <img
          src={iconSrc}
          alt={getReferenceLabel(reference)}
          className="h-5 w-5 rounded border border-slate-700/70 bg-slate-950 object-cover"
        />
      ) : (
        <FolderTree className="h-4 w-4 text-cyan-300" />
      );
      return {
        id: reference.id,
        name: getReferenceLabel(reference),
        description: `${managedByLabel}. Source: ${packageSource}.`,
        createdAt: reference.lastSyncedAt,
        isActive: !reference.lastError,
        icon: iconNode,
        reference,
        managedByLabel,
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

  const selectedHistory = useMemo(() => {
    const referenceId = selectedItem?.reference?.id;
    if (!referenceId) {
      return [];
    }
    return historyByReference[referenceId] || [];
  }, [historyByReference, selectedItem?.reference?.id]);

  const selectedHistoryError = useMemo(() => {
    const referenceId = selectedItem?.reference?.id;
    if (!referenceId) {
      return null;
    }
    return historyLoadErrorByReference[referenceId] || null;
  }, [historyLoadErrorByReference, selectedItem?.reference?.id]);

  const selectedApiKeys = useMemo(() => {
    const referenceId = selectedItem?.reference?.id;
    if (!referenceId) {
      return [];
    }
    return apiKeysByReference[referenceId] || [];
  }, [apiKeysByReference, selectedItem?.reference?.id]);

  const selectedAgentOverrides = useMemo(() => {
    const referenceId = selectedItem?.reference?.id;
    if (!referenceId) {
      return [];
    }
    return agentOverridesByReference[referenceId] || [];
  }, [agentOverridesByReference, selectedItem?.reference?.id]);

  const selectedApiKeysError = useMemo(() => {
    const referenceId = selectedItem?.reference?.id;
    if (!referenceId) {
      return null;
    }
    return apiKeysLoadErrorByReference[referenceId] || null;
  }, [apiKeysLoadErrorByReference, selectedItem?.reference?.id]);

  const selectedAgentOverridesError = useMemo(() => {
    const referenceId = selectedItem?.reference?.id;
    if (!referenceId) {
      return null;
    }
    return agentOverridesLoadErrorByReference[referenceId] || null;
  }, [agentOverridesLoadErrorByReference, selectedItem?.reference?.id]);

  const selectedOverrideAgentIds = useMemo(() => {
    const ids = new Set<string>(['root-agent']);
    for (const resource of selectedResources.agents) {
      if (resource.id?.trim()) {
        ids.add(resource.id.trim());
      }
      if (resource.originalId?.trim()) {
        ids.add(resource.originalId.trim());
      }
    }
    return Array.from(ids).sort((left, right) => left.localeCompare(right));
  }, [selectedResources.agents]);

  const selectedOverrideBusy = useMemo(() => {
    const referenceId = selectedItem?.reference?.id;
    if (!referenceId || !agentOverrideBusyReferenceKey) {
      return false;
    }
    return agentOverrideBusyReferenceKey.startsWith(`${referenceId}:`);
  }, [agentOverrideBusyReferenceKey, selectedItem?.reference?.id]);

  const copySourcePointer = useCallback(
    async (pointer: string) => {
      const trimmed = pointer.trim();
      if (!trimmed) {
        return;
      }
      try {
        if (navigator?.clipboard?.writeText) {
          await navigator.clipboard.writeText(trimmed);
        }
        toast.success(t('common.publish.copied'));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to copy source pointer.';
        toast.error(message);
      }
    },
    [t, toast]
  );

  const downloadZipSource = useCallback((referenceId: string) => {
    const path = `/system/package-resources/references/${encodeURIComponent(referenceId)}/source-zip`;
    const origin =
      typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
    const href = `${origin}${path}`;
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.click();
  }, []);

  const detailTabs = useMemo<TabConfig[]>(() => {
    return [
      {
        id: 'details',
        label: 'Details',
        icon: <FolderTree className="h-4 w-4" />,
        component: DetailsTab,
        additionalProps: {
          refreshMessage,
          copySourcePointer,
          downloadZipSource,
          onCreateDemo: createDemo,
          onGenerateApiKey: generateReferenceApiKey,
          onDeleteDemoLink: deleteDemoLink,
          apiKeysBusyReferenceId,
          buildDemoLinkForApiKey: (referenceId: string, apiKey: string) =>
            buildDemoUrlForReference(referenceId, { apiKey }),
          apiKeys: selectedApiKeys,
          apiKeysLoading:
            !!selectedItem?.reference?.id &&
            apiKeysLoadingReferenceId === selectedItem.reference.id,
          apiKeysError: selectedApiKeysError,
          agentOverrides: selectedAgentOverrides,
          agentOverridesLoading:
            !!selectedItem?.reference?.id &&
            agentOverridesLoadingReferenceId === selectedItem.reference.id,
          agentOverridesError: selectedAgentOverridesError,
          agentOverrideBusy: selectedOverrideBusy,
          availableAgentIds: selectedOverrideAgentIds,
          onSaveAgentOverride: saveReferenceAgentOverride,
          onDeleteAgentOverride: deleteReferenceAgentOverride,
        },
      },
      {
        id: 'resources',
        label: 'Resources',
        icon: <Blocks className="h-4 w-4" />,
        component: ResourcesTab,
        additionalProps: {
          resources: selectedResources,
          loading:
            !!selectedItem?.reference?.id &&
            resourceLoadingReferenceId === selectedItem.reference.id,
          error: selectedResourceError,
          highlightedResourceId,
          onOpen: openResource,
        },
      },
      {
        id: 'history',
        label: 'History',
        icon: <HistoryIcon className="h-4 w-4" />,
        component: HistoryTab,
        additionalProps: {
          history: selectedHistory,
          loading:
            !!selectedItem?.reference?.id &&
            historyLoadingReferenceId === selectedItem.reference.id,
          error: selectedHistoryError,
        },
      },
    ];
  }, [
    copySourcePointer,
    createDemo,
    deleteDemoLink,
    deleteReferenceAgentOverride,
    buildDemoUrlForReference,
    downloadZipSource,
    generateReferenceApiKey,
    saveReferenceAgentOverride,
    historyLoadingReferenceId,
    highlightedResourceId,
    agentOverridesLoadingReferenceId,
    apiKeysBusyReferenceId,
    apiKeysLoadingReferenceId,
    openResource,
    refreshMessage,
    resourceLoadingReferenceId,
    selectedApiKeys,
    selectedApiKeysError,
    selectedAgentOverrides,
    selectedAgentOverridesError,
    selectedOverrideAgentIds,
    selectedOverrideBusy,
    selectedHistory,
    selectedHistoryError,
    selectedItem?.reference?.id,
    selectedResourceError,
    selectedResources,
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
  }, [
    loadReferenceResources,
    resourceLoadingReferenceId,
    resourcesByReference,
    selectedItem?.reference?.id,
  ]);

  useEffect(() => {
    const referenceId = selectedItem?.reference?.id;
    if (!referenceId || activeTabId !== 'history') {
      return;
    }

    if (!historyByReference[referenceId] && historyLoadingReferenceId !== referenceId) {
      void loadReferenceHistory(referenceId);
    }
  }, [
    activeTabId,
    historyByReference,
    historyLoadingReferenceId,
    loadReferenceHistory,
    selectedItem?.reference?.id,
  ]);

  useEffect(() => {
    const referenceId = selectedItem?.reference?.id;
    if (!referenceId || activeTabId !== 'details') {
      return;
    }

    if (
      !apiKeysByReference[referenceId] &&
      !apiKeysLoadErrorByReference[referenceId] &&
      apiKeysLoadingReferenceId !== referenceId
    ) {
      void loadReferenceApiKeys(referenceId);
    }
  }, [
    activeTabId,
    apiKeysByReference,
    apiKeysLoadErrorByReference,
    apiKeysLoadingReferenceId,
    loadReferenceApiKeys,
    selectedItem?.reference?.id,
  ]);

  useEffect(() => {
    const referenceId = selectedItem?.reference?.id;
    if (!referenceId || activeTabId !== 'details') {
      return;
    }

    if (
      !agentOverridesByReference[referenceId] &&
      !agentOverridesLoadErrorByReference[referenceId] &&
      agentOverridesLoadingReferenceId !== referenceId
    ) {
      void loadReferenceAgentOverrides(referenceId);
    }
  }, [
    activeTabId,
    agentOverridesByReference,
    agentOverridesLoadErrorByReference,
    agentOverridesLoadingReferenceId,
    loadReferenceAgentOverrides,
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
      setActiveTabId('resources');
    }

    if (resourceId) {
      setHighlightedResourceId(resourceId);
    }

    if (resourceType) {
      setActiveTabId('resources');
    }

    consumeAglitNavigation();
  }, [consumeAglitNavigation, loadReferenceResources, pendingAglitNavigation]);

  const publishReference = useCallback(
    async (reference: TrackedReference) => {
      if (!isAglitEmployee) {
        toast.error('Publishing is restricted to @aglit.ai users.');
        return;
      }

      const normalizedReferenceId = reference.id.trim();
      if (!normalizedReferenceId) {
        toast.error('Missing reference ID.');
        return;
      }

      const defaultCompanyId = reference.companyId || userCompanyDomain;
      const companyIdPrompt = window.prompt('Company ID (required)', defaultCompanyId || '');
      if (companyIdPrompt === null) {
        return;
      }
      const companyId = companyIdPrompt.trim().toLowerCase();
      if (!companyId) {
        toast.error('Company ID is required.');
        return;
      }

      const organizationIdPrompt = window.prompt(
        'Organization ID (optional)',
        reference.organizationId || ''
      );
      if (organizationIdPrompt === null) {
        return;
      }
      const organizationId = organizationIdPrompt.trim();

      const teamIdPrompt = window.prompt('Team ID (optional)', reference.teamId || '');
      if (teamIdPrompt === null) {
        return;
      }
      const teamId = teamIdPrompt.trim();

      const defaultScopeType = teamId ? 'team' : organizationId ? 'organization' : 'company';
      const scopeTypePrompt = window.prompt(
        'Scope type (company, organization, team)',
        defaultScopeType
      );
      if (scopeTypePrompt === null) {
        return;
      }
      const scopeType = scopeTypePrompt.trim().toLowerCase();
      if (scopeType !== 'company' && scopeType !== 'organization' && scopeType !== 'team') {
        toast.error('Scope type must be one of: company, organization, team.');
        return;
      }

      const defaultScopeId =
        scopeType === 'team' ? teamId : scopeType === 'organization' ? organizationId : companyId;
      const scopeIdPrompt = window.prompt(`Scope ID for ${scopeType} (required)`, defaultScopeId);
      if (scopeIdPrompt === null) {
        return;
      }
      const scopeId = scopeIdPrompt.trim();
      if (!scopeId) {
        toast.error('Scope ID is required.');
        return;
      }

      let publishSourceType: 'package' | 'zip_url' | 'local_path' = reference.sourceType;
      let publishSource = (reference.sourceReference || reference.sourcePath || '').trim();
      if (!publishSource || publishSourceType === 'local_path') {
        const sourcePrompt = window.prompt(
          'Publish source (required): package:@scope/name or https://...zip',
          publishSource || `package:@aglit-ai/${reference.slug || 'aglit-aglit'}`
        );
        if (sourcePrompt === null) {
          return;
        }
        const normalizedSource = normalizeImportInput(sourcePrompt);
        if (!normalizedSource) {
          toast.error('A publish source is required.');
          return;
        }
        if (isPackageSourceInput(normalizedSource)) {
          publishSourceType = 'package';
          publishSource = normalizedSource;
        } else if (/^https:\/\//i.test(normalizedSource)) {
          publishSourceType = 'zip_url';
          publishSource = normalizedSource;
        } else {
          toast.error('Publish source must be package:... or an https:// ZIP URL.');
          return;
        }
      } else if (publishSourceType === 'zip_url' && !/^https:\/\//i.test(publishSource)) {
        toast.error('ZIP source must use https://');
        return;
      } else if (publishSourceType === 'package' && !publishSource.startsWith('package:')) {
        publishSource = `package:${publishSource}`;
      }

      setPublishingReferenceId(normalizedReferenceId);
      try {
        const callPublish = async (allowlistEmail?: string) =>
          typedApi.call<{
            success: boolean;
            error?: string;
            reference?: TrackedReference;
          }>({
            method: 'POST',
            path: `/system/package-resources/references/${encodeURIComponent(normalizedReferenceId)}/publish`,
            body: {
              scopeType,
              scopeId,
              companyId,
              sourceType: publishSourceType,
              source: publishSource,
              ...(organizationId ? { organizationId } : {}),
              ...(teamId ? { teamId } : {}),
              ...(reference.companyName ? { companyName: reference.companyName } : {}),
              ...(reference.organizationName ? { organizationName: reference.organizationName } : {}),
              ...(reference.teamName ? { teamName: reference.teamName } : {}),
              ...(reference.companyLogoUrl ? { companyLogoUrl: reference.companyLogoUrl } : {}),
              ...(allowlistEmail ? { allowlistEmail } : {}),
            },
          });

        let response = await callPublish();
        if (!response?.success || !response.reference) {
          const initialMessage = response?.error || 'Failed to publish package pointer.';
          if (/not allow-listed/i.test(initialMessage)) {
            const allowlistEmailPrompt = window.prompt(
              `Company ${companyId} is not allow-listed. Enter a company email to allow-list this domain:`,
              `admin@${companyId}`
            );
            if (allowlistEmailPrompt === null) {
              throw new Error(initialMessage);
            }
            const allowlistEmail = allowlistEmailPrompt.trim();
            if (!allowlistEmail) {
              throw new Error(initialMessage);
            }
            response = await callPublish(allowlistEmail);
          }
        }

        if (!response?.success || !response.reference) {
          throw new Error(response?.error || 'Failed to publish package pointer.');
        }

        await loadReferences();
        setSelectedItemId(response.reference.id);
        toast.success(`Published to ${scopeType}:${scopeId}`);
      } catch (publishError) {
        const message =
          publishError instanceof Error ? publishError.message : 'Failed to publish package pointer.';
        toast.error(message);
      } finally {
        setPublishingReferenceId(current => (current === normalizedReferenceId ? null : current));
      }
    },
    [isAglitEmployee, loadReferences, toast, userCompanyDomain]
  );

  const promptImportPackage = useCallback(() => {
    if (isImporting) {
      return;
    }
    const suggestedPath = packagePath.trim();
    const importPath = window.prompt(
      'Import package source: local path, package:@scope/name, or https://...zip',
      suggestedPath.length > 0 ? suggestedPath : t('aglitsPage.create.pathPlaceholder')
    );
    if (importPath === null) {
      return;
    }
    const normalizedInput = normalizeImportInput(importPath);
    if (!normalizedInput) {
      toast.error(t('aglitsPage.errors.importPathRequired'));
      return;
    }

    if (isZipSourceInput(normalizedInput) || isPackageSourceInput(normalizedInput)) {
      const defaultScopeCompanyId = userCompanyDomain || selectedItem?.reference?.companyId || '';
      const scopeCompanyIdPrompt = window.prompt(
        'Company scope ID for this pointer (required)',
        defaultScopeCompanyId
      );
      if (scopeCompanyIdPrompt === null) {
        return;
      }
      const scopeCompanyId = scopeCompanyIdPrompt.trim().toLowerCase();
      if (!scopeCompanyId) {
        toast.error('Company scope ID is required for package/zip pointers.');
        return;
      }
      void importPackage(normalizedInput, {
        sourceType: isZipSourceInput(normalizedInput) ? 'zip_url' : 'package',
        scopeCompanyId,
      });
      return;
    }

    void importPackage(normalizedInput);
  }, [importPackage, isImporting, packagePath, selectedItem?.reference?.companyId, t, toast, userCompanyDomain]);

  const selectedReferenceId = selectedItem?.reference?.id ?? null;
  const isCreatingDemo = !!selectedReferenceId && apiKeysBusyReferenceId === selectedReferenceId;
  const isPublishingSelectedReference =
    !!selectedReferenceId && publishingReferenceId === selectedReferenceId;
  const disableCreateDemo = !selectedReferenceId || !!apiKeysBusyReferenceId;
  const disablePublish = !selectedReferenceId || !!publishingReferenceId;
  const detailActions = useMemo<ActionConfig[]>(() => {
    const actions: ActionConfig[] = [
      {
        id: 'create-demo',
        label: t('aglitsPage.actions.createDemo'),
        icon: <Globe className="h-4 w-4" />,
        variant: 'primary',
        loading: isCreatingDemo,
        disabled: disableCreateDemo,
        onClick: () => {
          if (!selectedReferenceId || disableCreateDemo) {
            return;
          }
          void createDemo(selectedReferenceId);
        },
      },
    ];

    if (isAglitEmployee) {
      actions.push({
        id: 'publish-reference',
        label: 'Publish',
        icon: <Upload className="h-4 w-4" />,
        variant: 'secondary',
        loading: isPublishingSelectedReference,
        disabled: disablePublish,
        onClick: () => {
          if (!selectedItem?.reference || disablePublish) {
            return;
          }
          void publishReference(selectedItem.reference);
        },
      });
    }

    return actions;
  }, [
    createDemo,
    disableCreateDemo,
    disablePublish,
    isAglitEmployee,
    isCreatingDemo,
    isPublishingSelectedReference,
    publishReference,
    selectedItem?.reference,
    selectedReferenceId,
    t,
  ]);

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
          onCreateAction={promptImportPackage}
          createButtonText={
            isImporting ? t('aglitsPage.create.tracking') : t('aglitsPage.actions.trackPointer')
          }
          emptyStateTitle={t('aglitsPage.empty.noTrackedTitle')}
          emptyStateDescription={t('aglitsPage.empty.noTrackedDescription')}
          noResultsTitle={t('aglitsPage.empty.noResultsTitle')}
          noResultsDescription={t('aglitsPage.empty.noResultsDescription')}
        />

        <DetailView<AglitsListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={detailActions}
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
