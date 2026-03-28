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
  ExternalLink,
  FileDiff,
  FolderTree,
  Globe,
  History as HistoryIcon,
  Loader2,
  Monitor,
  RefreshCw,
  Terminal,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';

import { typedApi } from '../../api/desktop-api';
import { AnchoredDialog, anchoredDialogTopSectionClassName } from '../../components/AnchoredDialog';
import { Dialog } from '../../components/Dialog';
import { DocsButton } from '../../components/DocsButton';
import { SplitDiffPreview } from '../../components/chat/live-stream/SplitDiffPreview';
import { DetailView, SearchList, SearchListLayout } from '../../components/layouts';
import type { ActionConfig, BaseListItem, TabConfig } from '../../components/layouts';
import { p1_workspacesTools } from '../../generated/tool-client';
import { agentKeys } from '../../hooks/useAgents';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { useTypedTranslation } from '../../i18n';
import { useAgentStore } from '../../stores/agentStore';
import { usePageStore } from '../../stores/pageStore';
import { useProfileNavigationStore } from '../../stores/profileNavigationStore';
import {
  type WorkspaceSourceMode,
  useSelectedWorkspaceStore,
} from '../../stores/selectedWorkspaceStore';
import { ApiKeyGenerator } from '../agent/components/shared/ApiKeyGenerator';

type UpdatePreference = 'manual' | 'latest';
type PublishScopeType = 'company' | 'organization' | 'team';
type WorkspaceSubdomainRegistrationResponse = {
  success: boolean;
  error?: string;
  url?: string;
  workspace?: {
    subdomain: string;
    workspaceId: string;
    hash: string;
  };
};

type WorkspaceSubdomainDeleteResponse = {
  success: boolean;
  error?: string;
  workspace?: {
    subdomain: string;
    workspaceId: string;
    hash: string;
  };
};

type TrackedReference = {
  id: string;
  slug: string;
  displayName?: string;
  packageName?: string;
  repositoryUrl?: string;
  sourceType: 'local_path' | 'zip_url' | 'package';
  sourcePath?: string;
  sourceReference?: string;
  packageRoot?: string;
  defaultsRoot?: string;
  clonePath?: string;
  origin?: 'local' | 'server';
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
  workspaceId: string;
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
  workspaceId: string;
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

type ReferenceDiffResponse = {
  success: boolean;
  hasDiff: boolean;
  diffText?: string;
  clonePath?: string;
  comparedAt?: string;
};

type CompanyMembershipRow = {
  id: string;
  scopeType: 'company' | 'organization' | 'team';
  scopeId: string;
  companyId: string;
  organizationId?: string;
  teamId?: string;
  role: 'company_admin' | 'organization_admin' | 'team_admin' | 'member';
  roleLabel: string;
  updatedAt: string;
};

type CompanyOverviewResponse = {
  success?: boolean;
  roles?: CompanyMembershipRow[];
};

type PublishEligibilityResponse = {
  success: boolean;
  eligible: boolean;
  companyDomain?: string | null;
  companyId?: string | null;
  companyName?: string | null;
  userEmail?: string | null;
  error?: string;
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
  canManageDevLive: boolean;
  selectedSourceMode: WorkspaceSourceMode;
  onSelectedSourceModeChange: (mode: WorkspaceSourceMode) => void;
  refreshMessage: string | null;
  copySourcePointer: (pointer: string) => Promise<void>;
  downloadZipSource: (workspaceId: string) => void;
  onCloneRepository: (workspaceId: string) => Promise<void>;
  cloningReferenceId: string | null;
  diffState: {
    hasDiff: boolean;
    diffText: string;
    loading: boolean;
    error?: string | null;
  };
  onOpenDiff: () => void;
  onCreateDemo: (workspaceId: string, demoFor?: string) => Promise<void>;
  onGenerateApiKey: (
    workspaceId: string,
    apiKeyName: string
  ) => Promise<{
    id: string;
    name: string;
    key: string;
    createdAt: string;
    lastUsed?: string;
  }>;
  onDeleteDemoLink: (workspaceId: string, apiKeyId: string) => Promise<void>;
  apiKeysBusyReferenceId: string | null;
  buildDemoLinkForApiKey: (workspaceId: string, apiKey: string) => string;
  apiKeys: ReferenceApiKeySummary[];
  apiKeysLoading: boolean;
  apiKeysError?: string | null;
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
  canManageDevLive,
  selectedSourceMode,
  onSelectedSourceModeChange,
  refreshMessage,
  copySourcePointer,
  downloadZipSource,
  onCloneRepository,
  cloningReferenceId,
  diffState,
  onOpenDiff,
  onCreateDemo,
  onGenerateApiKey,
  onDeleteDemoLink,
  apiKeysBusyReferenceId,
  buildDemoLinkForApiKey,
  apiKeys,
  apiKeysLoading,
  apiKeysError,
}: DetailsTabProps) {
  const { t } = useTypedTranslation();
  const [demoFor, setDemoFor] = useState('');
  const [copiedDemoLinkId, setCopiedDemoLinkId] = useState<string | null>(null);
  const [deletingDemoLinkId, setDeletingDemoLinkId] = useState<string | null>(null);
  const [isDiffDialogOpen, setIsDiffDialogOpen] = useState(false);
  const reference = item.reference;
  if (!reference) {
    return null;
  }

  const hasMappedClone =
    typeof reference.clonePath === 'string' && reference.clonePath.trim().length > 0;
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
    });
    return acc;
  }, []);
  const repositoryUrl = reference.repositoryUrl?.trim() || '';
  const isCloningRepository = cloningReferenceId === reference.id;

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
          <div>Package: {reference.packageName || `@aglit-ai/${reference.slug}`}</div>
          <div>Source Type: {sourceTypeLabel}</div>
          <div className="space-y-1">
            <div>Repository</div>
            <div className="rounded-md border border-slate-700 bg-slate-950 px-2 py-2 font-mono text-[11px] text-slate-200 break-all">
              {repositoryUrl || 'Not configured'}
            </div>
            <div className="text-[11px] text-slate-500">
              If you do not have access, request it from your team, org, or company admin.
            </div>
          </div>
          {hasMappedClone ? (
            <div className="space-y-1">
              <div>Cloned Repo Path</div>
              <div className="rounded-md border border-slate-700 bg-slate-950 px-2 py-2 font-mono text-[11px] text-slate-200 break-all">
                {reference.clonePath}
              </div>
            </div>
          ) : null}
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

          {repositoryUrl ? (
            <>
              <button
                type="button"
                onClick={() => {
                  void copySourcePointer(repositoryUrl);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-600/60 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-500/80 hover:bg-slate-900"
              >
                <Copy size={12} />
                Copy Repo URL
              </button>
              <button
                type="button"
                onClick={() => {
                  void onCloneRepository(reference.id);
                }}
                disabled={isCloningRepository}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/20 px-3 py-1.5 text-xs font-medium text-emerald-100 transition-colors hover:bg-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-70"
              >
                {isCloningRepository ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download size={12} />
                )}
                Clone
              </button>
              <a
                href={repositoryUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-600/60 bg-slate-900/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-500/80 hover:bg-slate-900"
              >
                <ExternalLink size={12} />
                Open Repo
              </a>
            </>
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

        {canManageDevLive && hasMappedClone ? (
          <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-slate-700/70 bg-slate-950/60 p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Environment
            </div>
            <select
              value={selectedSourceMode}
              onChange={event =>
                onSelectedSourceModeChange(event.target.value as WorkspaceSourceMode)
              }
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-sky-500/60 focus:outline-none"
            >
              <option value="live">Live</option>
              <option value="dev">Dev</option>
            </select>
            {diffState.hasDiff ? (
              <button
                type="button"
                onClick={() => {
                  setIsDiffDialogOpen(true);
                  onOpenDiff();
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-amber-100 transition-colors hover:bg-amber-500/30"
              >
                <FileDiff size={12} />
                View Diff
              </button>
            ) : diffState.loading ? (
              <div className="inline-flex items-center gap-2 text-xs text-slate-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Comparing live and dev...
              </div>
            ) : (
              <div className="text-xs text-slate-500">Live and dev are in sync.</div>
            )}
          </div>
        ) : null}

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
        <div className="text-xs font-semibold uppercase tracking-wide text-slate-300">
          Remote Access
        </div>
        <p className="mt-1 text-xs text-slate-400">
          Generate scoped API keys for this Aglit and create a shareable remote-access link.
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
            Create Remote Access Link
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
            Active Remote Access Links
          </div>
          {apiKeysLoading ? (
            <div className="mt-2 inline-flex items-center gap-2 text-xs text-slate-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Loading remote-access links...
            </div>
          ) : apiKeysError ? (
            <div className="mt-2 text-xs text-rose-300">
              Failed to load remote-access links: {apiKeysError}
            </div>
          ) : activeDemoLinks.length === 0 ? (
            <div className="mt-2 text-xs text-slate-500">
              No remote-access links yet. Create one to generate access.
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
                      {link.url}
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

      <div className="relative">
        <AnchoredDialog
          isOpen={isDiffDialogOpen}
          onClose={() => setIsDiffDialogOpen(false)}
          title="Live vs Dev Diff"
          description={
            diffState.error ||
            'Changes between the published live snapshot and the local dev clone.'
          }
          widthClassName="w-[min(56rem,calc(100vw-2rem))]"
          bodyClassName={`${anchoredDialogTopSectionClassName} px-3 py-3`}
          footer={
            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={() => setIsDiffDialogOpen(false)}
                className="rounded-full border border-slate-600/80 bg-slate-900/70 px-4 py-2 text-[11px] font-medium text-slate-100 transition hover:border-slate-400 hover:text-white"
              >
                Close
              </button>
            </div>
          }
        >
          {diffState.loading ? (
            <div className="inline-flex items-center gap-2 text-sm text-slate-300">
              <Loader2 className="h-4 w-4 animate-spin" />
              Comparing live and dev...
            </div>
          ) : diffState.error ? (
            <div className="text-sm text-rose-300">{diffState.error}</div>
          ) : (
            <SplitDiffPreview diffText={diffState.diffText} />
          )}
        </AnchoredDialog>
      </div>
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

const buildReferenceHierarchyLabel = (reference: TrackedReference): string => {
  const parts = [
    reference.companyName || reference.companyId,
    reference.organizationName || reference.organizationId,
    reference.teamName || reference.teamId,
  ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0);

  if (parts.length > 0) {
    return parts.join(' > ');
  }

  return reference.displayName?.trim() || reference.packageName?.trim() || reference.slug;
};

const getReferenceLabel = (reference: TrackedReference): string => {
  const hierarchyLabel = buildReferenceHierarchyLabel(reference);
  if (hierarchyLabel.trim().length > 0) {
    return hierarchyLabel;
  }
  return reference.packageName?.trim() || reference.slug;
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

const buildReferenceScopeKey = (reference: TrackedReference): string =>
  [
    reference.slug || '',
    reference.companyId || reference.companyName || '',
    reference.organizationId || reference.organizationName || '',
    reference.teamId || reference.teamName || '',
  ]
    .join('|')
    .toLowerCase();

const getReferenceSourceModeScore = (
  reference: TrackedReference,
  sourceMode: WorkspaceSourceMode
): number => {
  if (sourceMode === 'dev') {
    return (
      Number(Boolean(reference.clonePath?.trim())) * 8 +
      Number(reference.origin === 'local') * 4 +
      Number(reference.sourceType === 'local_path') * 2 +
      Number(reference.scopeType === 'team')
    );
  }

  return (
    Number(reference.origin === 'server') * 8 +
    Number(reference.sourceType === 'package' || reference.sourceType === 'zip_url') * 4 +
    Number(reference.scopeType === 'team') * 2 +
    Number(reference.scopeType === 'organization')
  );
};

const dedupeReferencesByScope = (
  references: TrackedReference[],
  sourceMode: WorkspaceSourceMode
): TrackedReference[] => {
  const byKey = new Map<string, TrackedReference>();
  for (const reference of references) {
    const key = buildReferenceScopeKey(reference);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, reference);
      continue;
    }
    const existingModeScore = getReferenceSourceModeScore(existing, sourceMode);
    const candidateModeScore = getReferenceSourceModeScore(reference, sourceMode);
    if (candidateModeScore !== existingModeScore) {
      if (candidateModeScore > existingModeScore) {
        byKey.set(key, reference);
      }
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

const hasManagedScope = (reference: TrackedReference): boolean =>
  Boolean(
    reference.companyName ||
    reference.companyId ||
    reference.organizationName ||
    reference.organizationId ||
    reference.teamName ||
    reference.teamId ||
    (reference.scopeType && reference.scopeId)
  );

const parseReferenceDisplayRecency = (reference: TrackedReference): number =>
  Date.parse(reference.lastSyncedAt || reference.lastCheckedAt || '') || 0;

const sortReferencesForDisplay = (references: TrackedReference[]): TrackedReference[] =>
  [...references].sort((left, right) => {
    const scopeRankDiff = Number(hasManagedScope(right)) - Number(hasManagedScope(left));
    if (scopeRankDiff !== 0) {
      return scopeRankDiff;
    }

    const recencyDiff = parseReferenceDisplayRecency(right) - parseReferenceDisplayRecency(left);
    if (recencyDiff !== 0) {
      return recencyDiff;
    }

    return getReferenceLabel(left).localeCompare(getReferenceLabel(right));
  });

const resolveReferenceIconSrc = (reference: TrackedReference): string | null => {
  const rawLogo =
    typeof reference.companyLogoUrl === 'string' ? reference.companyLogoUrl.trim() : '';
  if (!rawLogo) {
    return null;
  }
  const cacheKey = (
    reference.lastCheckedAt ||
    reference.lastSyncedAt ||
    reference.contentHash ||
    ''
  ).trim();
  const suffix = cacheKey ? `?v=${encodeURIComponent(cacheKey)}` : '';
  return `/system/package-resources/references/${encodeURIComponent(reference.id)}/icon${suffix}`;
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
    const sensitiveParamNames = ['apiKey'] as const;
    for (const paramName of sensitiveParamNames) {
      const existing = parsed.searchParams.get(paramName);
      if (existing && existing.trim().length > 0) {
        parsed.searchParams.set(paramName, maskQuerySecret(existing.trim()));
      }
    }
    return parsed.toString();
  } catch {
    return trimmed.replace(
      /([?&]apiKey=)([^&]+)/i,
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

const isLikelyLocalPathInput = (value: string): boolean =>
  value.startsWith('/') ||
  value.startsWith('~/') ||
  /^[a-zA-Z]:[\\/]/.test(value) ||
  value.startsWith('\\\\');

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

const getWorkspaceSubdomainApiBase = (): string => {
  if (typeof window !== 'undefined') {
    const { protocol, hostname } = window.location;
    if (hostname === 'localhost' || hostname === '127.0.0.1') {
      return `${protocol}//localhost:8787/api`;
    }
  }
  return 'https://app.aglit.ai/api';
};

const getWorkspaceSubdomainAccessToken = (): string | null => {
  if (typeof document === 'undefined') {
    return null;
  }
  const userDataCookie = document.cookie
    .split(';')
    .map(cookie => cookie.trim())
    .find(cookie => cookie.startsWith('user_data='));
  if (!userDataCookie) {
    return null;
  }
  try {
    const rawValue = userDataCookie.slice('user_data='.length);
    const parsed = JSON.parse(decodeURIComponent(rawValue)) as { access_token?: unknown };
    return typeof parsed.access_token === 'string' && parsed.access_token.trim().length > 0
      ? parsed.access_token.trim()
      : null;
  } catch {
    return null;
  }
};

export function WorkspacePage() {
  const { t } = useTypedTranslation();
  const { user } = useAuth();
  const normalizedUserEmail =
    typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
  const userCompanyDomain = useMemo(
    () => getEmailDomain(normalizedUserEmail),
    [normalizedUserEmail]
  );
  const isAglitEmployee = normalizedUserEmail.endsWith('@aglit.ai');
  const queryClient = useQueryClient();
  const toast = useToast();
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const requestTaskNavigation = usePageStore(state => state.requestTaskNavigation);
  const setToolPageToolId = usePageStore(state => state.setToolPageToolId);
  const pendingAglitNavigation = usePageStore(state => state.pendingAglitNavigation);
  const consumeAglitNavigation = usePageStore(state => state.consumeAglitNavigation);
  const requestProfileNavigation = useProfileNavigationStore(state => state.requestNavigation);
  const selectedSourceMode = useSelectedWorkspaceStore(state => state.sourceMode);
  const setSelectedSourceMode = useSelectedWorkspaceStore(state => state.setSourceMode);

  const [rawReferences, setRawReferences] = useState<TrackedReference[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [activeTabId, setActiveTabId] = useState<string>('details');
  const [highlightedResourceId, setHighlightedResourceId] = useState<string | null>(null);

  const [packagePath, setPackagePath] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [showDocsDialog, setShowDocsDialog] = useState(false);
  const [importSourceInput, setImportSourceInput] = useState('');
  const [importScopeCompanyId, setImportScopeCompanyId] = useState('');
  const [showPublishDialog, setShowPublishDialog] = useState(false);
  const [publishReferenceId, setPublishReferenceId] = useState<string | null>(null);
  const [publishCompanyId, setPublishCompanyId] = useState('');
  const [publishOrganizationId, setPublishOrganizationId] = useState('');
  const [publishTeamId, setPublishTeamId] = useState('');
  const [publishScopeType, setPublishScopeType] = useState<PublishScopeType>('company');
  const [publishScopeId, setPublishScopeId] = useState('');
  const [publishSourceInput, setPublishSourceInput] = useState('');
  const [publishingReferenceId, setPublishingReferenceId] = useState<string | null>(null);
  const [showWorkspaceSubdomainDialog, setShowWorkspaceSubdomainDialog] = useState(false);
  const [workspaceSubdomainReferenceId, setWorkspaceSubdomainReferenceId] = useState<string | null>(
    null
  );
  const [workspaceSubdomainInput, setWorkspaceSubdomainInput] = useState('');
  const [workspaceSubdomainUrl, setWorkspaceSubdomainUrl] = useState<string | null>(null);
  const [isSavingWorkspaceSubdomain, setIsSavingWorkspaceSubdomain] = useState(false);
  const [isDeletingWorkspaceSubdomain, setIsDeletingWorkspaceSubdomain] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState<string | null>(null);
  const [isRefreshingState, setIsRefreshingState] = useState(false);
  const [publishEligibility, setPublishEligibility] = useState<PublishEligibilityResponse | null>(
    null
  );
  const [publishEligibilityLoading, setPublishEligibilityLoading] = useState(false);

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
  const [cloningReferenceId, setCloningReferenceId] = useState<string | null>(null);
  const [companyRolesByCompanyId, setCompanyRolesByCompanyId] = useState<
    Record<string, CompanyMembershipRow[]>
  >({});
  const [diffByReferenceId, setDiffByReferenceId] = useState<
    Record<
      string,
      {
        hasDiff: boolean;
        diffText: string;
        loading: boolean;
        error?: string | null;
      }
    >
  >({});

  const demoAccountHash = useMemo(() => {
    const accountSeed =
      (typeof user?.userId === 'string' && user.userId.trim()) ||
      (typeof user?.id === 'string' && user.id.trim()) ||
      (typeof user?.email === 'string' && user.email.trim().toLowerCase()) ||
      '';
    return buildDemoAccountHash(accountSeed);
  }, [user?.email, user?.id, user?.userId]);

  const isProductionBuild = Boolean(
    typeof import.meta !== 'undefined' && (import.meta as any).env?.PROD
  );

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
      if (demoAccountHash) {
        return `https://${demoAccountHash}.aglit.ai`;
      }
      return 'https://demo.aglit.ai';
    }

    if (
      typeof configuredRemoteAccessRuntimeOrigin === 'string' &&
      configuredRemoteAccessRuntimeOrigin.trim().length > 0
    ) {
      return configuredRemoteAccessRuntimeOrigin.trim();
    }

    if (isLocalhostOrigin && runtimeUrl) {
      // Canonicalize local demo links to localhost (not 127.0.0.1) for consistency and CSP parity.
      return `${runtimeUrl.protocol}//localhost:${configuredRemoteAccessPort}`;
    }

    if (runtimeOrigin && !runtimeOrigin.startsWith('file://')) {
      return runtimeOrigin;
    }

    return 'https://app.aglit.ai';
  }, [demoAccountHash, isProductionBuild]);

  const buildDemoUrlForReference = useCallback(
    (workspaceId: string, options?: { apiKey?: string; demoFor?: string }) => {
      const params = new URLSearchParams();
      if (!isProductionBuild && demoAccountHash) {
        params.set('hash', demoAccountHash);
      }
      if (options?.apiKey?.trim()) {
        params.set('apiKey', options.apiKey.trim());
      }
      if (options?.demoFor?.trim()) {
        params.set('for', options.demoFor.trim());
      }
      const query = params.toString();
      return `${demoOrigin.replace(/\/$/, '')}/workspaces/${encodeURIComponent(workspaceId)}${query ? `?${query}` : ''}`;
    },
    [demoAccountHash, demoOrigin, isProductionBuild]
  );

  const openWorkspaceSubdomainDialog = useCallback((reference: TrackedReference) => {
    setWorkspaceSubdomainReferenceId(reference.id);
    setWorkspaceSubdomainInput(reference.slug || '');
    setWorkspaceSubdomainUrl(null);
    setShowWorkspaceSubdomainDialog(true);
  }, []);

  const submitWorkspaceSubdomainRegistration = useCallback(async () => {
    if (!isAglitEmployee) {
      toast.error('Workspace subdomains are restricted to @aglit.ai users.');
      return;
    }
    if (!workspaceSubdomainReferenceId) {
      toast.error('Select a workspace first.');
      return;
    }
    if (!demoAccountHash) {
      toast.error('Workspace hash is not available for this account.');
      return;
    }

    const normalizedSubdomain = workspaceSubdomainInput.trim().toLowerCase();
    if (!normalizedSubdomain) {
      toast.error('Subdomain is required.');
      return;
    }

    const accessToken = getWorkspaceSubdomainAccessToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }

    setIsSavingWorkspaceSubdomain(true);
    try {
      const response = await fetch(
        `${getWorkspaceSubdomainApiBase()}/subdomains/register-workspace`,
        {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({
            workspaceId: workspaceSubdomainReferenceId,
            hash: demoAccountHash,
            subdomain: normalizedSubdomain,
          }),
        }
      );

      const payload =
        ((await response.json().catch(() => ({}))) as WorkspaceSubdomainRegistrationResponse) ?? {};
      if (!response.ok || !payload.success || !payload.url) {
        throw new Error(payload.error || 'Failed to register workspace subdomain.');
      }

      setWorkspaceSubdomainUrl(payload.url);
      toast.success(`Registered ${payload.url}`);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Failed to register workspace subdomain.'
      );
    } finally {
      setIsSavingWorkspaceSubdomain(false);
    }
  }, [
    demoAccountHash,
    isAglitEmployee,
    toast,
    workspaceSubdomainInput,
    workspaceSubdomainReferenceId,
  ]);

  const deleteWorkspaceSubdomainRegistration = useCallback(async () => {
    if (!isAglitEmployee) {
      toast.error('Workspace subdomains are restricted to @aglit.ai users.');
      return;
    }
    if (!workspaceSubdomainReferenceId) {
      toast.error('Select a workspace first.');
      return;
    }

    const accessToken = getWorkspaceSubdomainAccessToken();
    const headers: Record<string, string> = {};
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }

    setIsDeletingWorkspaceSubdomain(true);
    try {
      const response = await fetch(
        `${getWorkspaceSubdomainApiBase()}/subdomains/unregister-workspace/${encodeURIComponent(workspaceSubdomainReferenceId)}`,
        {
          method: 'DELETE',
          credentials: 'include',
          headers,
        }
      );

      const payload =
        ((await response.json().catch(() => ({}))) as WorkspaceSubdomainDeleteResponse) ?? {};
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || 'Failed to delete workspace subdomain.');
      }

      setWorkspaceSubdomainUrl(null);
      toast.success('Deleted workspace URL.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to delete workspace subdomain.');
    } finally {
      setIsDeletingWorkspaceSubdomain(false);
    }
  }, [isAglitEmployee, toast, workspaceSubdomainReferenceId]);

  const executeWorkspaceTool = useCallback(
    async <TData extends Record<string, unknown>>(
      args: Record<string, unknown>,
      reason: string
    ): Promise<TData> => {
      const result = await p1_workspacesTools.workspaces(args as any, reason, {
        userHidden: true,
        hiddenFromConversation: true,
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Workspace tool call failed.');
      }
      const payload = result.data as unknown as Record<string, unknown>;
      if (payload.success === false) {
        const error =
          typeof payload.error === 'string' ? payload.error : 'Workspace tool call failed.';
        throw new Error(error);
      }
      return payload as TData;
    },
    []
  );

  const loadReferences = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const response = await executeWorkspaceTool<ReferencesListResponse>(
        {
          action: 'list_references',
        },
        'UI: List Aglit references'
      );

      if (!response?.success) {
        throw new Error(t('aglitsPage.errors.loadReferencesFailed'));
      }

      setRawReferences(Array.isArray(response.references) ? response.references : []);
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
  }, [executeWorkspaceTool, toast, t]);

  const loadReferenceResources = useCallback(
    async (workspaceId: string) => {
      setResourceLoadingReferenceId(workspaceId);
      setResourceLoadErrorByReference(prev => ({
        ...prev,
        [workspaceId]: null,
      }));

      try {
        const response = await executeWorkspaceTool<ReferenceResourcesResponse>(
          {
            action: 'get_resources',
            workspaceId,
          },
          `UI: Load Aglit reference resources ${workspaceId}`
        );

        if (!response?.success) {
          throw new Error(t('aglitsPage.errors.loadResourcesFailed'));
        }

        setResourcesByReference(prev => ({
          ...prev,
          [workspaceId]: normalizeResources(response.resources),
        }));
      } catch (loadResourceError) {
        const message =
          loadResourceError instanceof Error
            ? loadResourceError.message
            : t('aglitsPage.errors.loadResourcesFailed');
        setResourceLoadErrorByReference(prev => ({
          ...prev,
          [workspaceId]: message,
        }));
      } finally {
        setResourceLoadingReferenceId(null);
      }
    },
    [executeWorkspaceTool, t]
  );

  const loadReferenceHistory = useCallback(
    async (workspaceId: string) => {
      setHistoryLoadingReferenceId(workspaceId);
      setHistoryLoadErrorByReference(prev => ({
        ...prev,
        [workspaceId]: null,
      }));

      try {
        const response = await executeWorkspaceTool<ReferenceHistoryResponse>(
          {
            action: 'get_history',
            workspaceId,
          },
          `UI: Load Aglit reference history ${workspaceId}`
        );

        if (!response?.success) {
          throw new Error('Failed to load reference history.');
        }

        const historyEntries = Array.isArray(response.history) ? response.history : [];
        setHistoryByReference(prev => ({
          ...prev,
          [workspaceId]: historyEntries,
        }));
      } catch (loadHistoryError) {
        const message =
          loadHistoryError instanceof Error
            ? loadHistoryError.message
            : 'Failed to load reference history.';
        setHistoryLoadErrorByReference(prev => ({
          ...prev,
          [workspaceId]: message,
        }));
      } finally {
        setHistoryLoadingReferenceId(null);
      }
    },
    [executeWorkspaceTool]
  );

  const loadReferenceApiKeys = useCallback(
    async (workspaceId: string) => {
      setApiKeysLoadingReferenceId(workspaceId);
      setApiKeysLoadErrorByReference(prev => ({
        ...prev,
        [workspaceId]: null,
      }));

      try {
        const response = await executeWorkspaceTool<{
          success: boolean;
          error?: string;
          apiKeys?: ReferenceApiKeySummary[];
        }>(
          {
            action: 'list_api_keys',
            workspaceId,
          },
          `UI: List Aglit API keys ${workspaceId}`
        );

        if (!response?.success) {
          throw new Error(response?.error || 'Failed to load API keys');
        }

        setApiKeysByReference(prev => ({
          ...prev,
          [workspaceId]: Array.isArray(response.apiKeys) ? response.apiKeys : [],
        }));
      } catch (loadKeysError) {
        const message =
          loadKeysError instanceof Error ? loadKeysError.message : 'Failed to load API keys';
        setApiKeysLoadErrorByReference(prev => ({
          ...prev,
          [workspaceId]: message,
        }));
      } finally {
        setApiKeysLoadingReferenceId(current => (current === workspaceId ? null : current));
      }
    },
    [executeWorkspaceTool]
  );

  const loadCompanyRoles = useCallback(
    async (companyId: string) => {
      const normalizedCompanyId = companyId.trim().toLowerCase();
      if (!normalizedCompanyId || companyRolesByCompanyId[normalizedCompanyId]) {
        return;
      }

      try {
        const query = new URLSearchParams({
          companyId: normalizedCompanyId,
          limit: '1',
        });
        const response = await typedApi.call<CompanyOverviewResponse>({
          method: 'GET',
          path: `/oauth/company/overview?${query.toString()}`,
        });
        setCompanyRolesByCompanyId(prev => ({
          ...prev,
          [normalizedCompanyId]: Array.isArray(response?.roles) ? response.roles : [],
        }));
      } catch {
        setCompanyRolesByCompanyId(prev => ({
          ...prev,
          [normalizedCompanyId]: [],
        }));
      }
    },
    [companyRolesByCompanyId]
  );

  const loadPublishEligibility = useCallback(async () => {
    setPublishEligibilityLoading(true);
    try {
      const response = await executeWorkspaceTool<PublishEligibilityResponse>(
        {
          action: 'get_publish_eligibility',
        },
        'UI: Load workspace publish eligibility'
      );
      setPublishEligibility(response);
    } catch (error) {
      setPublishEligibility({
        success: false,
        eligible: false,
        error:
          error instanceof Error
            ? error.message
            : 'Failed to verify workspace publish eligibility.',
      });
    } finally {
      setPublishEligibilityLoading(false);
    }
  }, [executeWorkspaceTool]);

  const loadReferenceDiff = useCallback(
    async (workspaceId: string) => {
      const normalizedReferenceId = workspaceId.trim();
      if (!normalizedReferenceId) {
        return;
      }

      setDiffByReferenceId(prev => ({
        ...prev,
        [normalizedReferenceId]: {
          hasDiff: prev[normalizedReferenceId]?.hasDiff || false,
          diffText: prev[normalizedReferenceId]?.diffText || '',
          loading: true,
          error: null,
        },
      }));

      try {
        const response = await executeWorkspaceTool<ReferenceDiffResponse>(
          {
            action: 'get_diff',
            workspaceId: normalizedReferenceId,
          },
          `UI: Get Aglit diff ${normalizedReferenceId}`
        );

        setDiffByReferenceId(prev => ({
          ...prev,
          [normalizedReferenceId]: {
            hasDiff: Boolean(response?.hasDiff),
            diffText: typeof response?.diffText === 'string' ? response.diffText : '',
            loading: false,
            error: null,
          },
        }));
      } catch (error) {
        setDiffByReferenceId(prev => ({
          ...prev,
          [normalizedReferenceId]: {
            hasDiff: false,
            diffText: '',
            loading: false,
            error: error instanceof Error ? error.message : 'Failed to load diff.',
          },
        }));
      }
    },
    [executeWorkspaceTool]
  );

  const cloneRepository = useCallback(
    async (workspaceId: string) => {
      const normalizedReferenceId = workspaceId.trim();
      if (!normalizedReferenceId || cloningReferenceId) {
        return;
      }

      setCloningReferenceId(normalizedReferenceId);
      try {
        const response = await executeWorkspaceTool<{
          success: boolean;
          error?: string;
          clonePath?: string;
          cloneProtocol?: 'ssh' | 'https' | 'existing';
        }>(
          {
            action: 'clone_repo',
            workspaceId: normalizedReferenceId,
          },
          `UI: Clone Aglit repository ${normalizedReferenceId}`
        );

        if (!response?.success) {
          throw new Error(response?.error || 'Failed to clone repository.');
        }

        await loadReferences();
        await loadReferenceDiff(normalizedReferenceId);
        toast.success(
          response.cloneProtocol === 'existing'
            ? 'Mapped existing local repository.'
            : `Repository cloned via ${response.cloneProtocol || 'git'}.`
        );
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Failed to clone repository.');
      } finally {
        setCloningReferenceId(current => (current === normalizedReferenceId ? null : current));
      }
    },
    [cloningReferenceId, executeWorkspaceTool, loadReferenceDiff, loadReferences, toast]
  );

  const refreshState = useCallback(async () => {
    if (isRefreshingState) {
      return;
    }
    setIsRefreshingState(true);
    setRefreshMessage(null);

    try {
      await executeWorkspaceTool<{ success?: boolean }>(
        {
          action: 'refresh_references',
          all: true,
          applyUpdates: true,
        },
        'UI: Refresh Aglit references'
      );
      await loadReferences();
      const workspaceId = typeof selectedItemId === 'string' ? selectedItemId.trim() : '';
      const hasReference =
        workspaceId.length > 0 && rawReferences.some(entry => entry.id === workspaceId);
      if (hasReference) {
        await loadReferenceResources(workspaceId);
        if (activeTabId === 'history') {
          await loadReferenceHistory(workspaceId);
        }
        if (activeTabId === 'details') {
          await loadReferenceApiKeys(workspaceId);
        }
      }
      toast.success('Workspaces refreshed.');
    } catch (refreshError) {
      const message =
        refreshError instanceof Error ? refreshError.message : 'Failed to refresh Workspaces.';
      toast.error(message);
    } finally {
      setIsRefreshingState(false);
    }
  }, [
    activeTabId,
    isRefreshingState,
    loadReferenceApiKeys,
    loadReferenceHistory,
    loadReferenceResources,
    loadReferences,
    rawReferences,
    selectedItemId,
    executeWorkspaceTool,
    toast,
  ]);

  const createDemo = useCallback(
    async (workspaceId: string, demoFor?: string) => {
      setApiKeysBusyReferenceId(workspaceId);
      try {
        const normalizedDemoFor = (demoFor || '').trim();
        const response = await executeWorkspaceTool<{
          success: boolean;
          error?: string;
          apiKey?: {
            id: string;
            name: string;
            key: string;
            createdAt: string;
            lastUsed?: string;
          };
        }>(
          {
            action: 'create_api_key',
            workspaceId,
            name: `Demo Key${normalizedDemoFor ? ` for ${normalizedDemoFor}` : ''} ${new Date().toISOString().replace(/[:.]/g, '-')}`,
          },
          `UI: Create Aglit demo API key ${workspaceId}`
        );

        if (!response?.success || !response.apiKey?.key) {
          throw new Error(response?.error || t('aglitsPage.errors.createApiKeyFailed'));
        }

        const demoUrl = buildDemoUrlForReference(workspaceId, {
          apiKey: response.apiKey.key,
          demoFor: normalizedDemoFor || undefined,
        });
        const clipboardPayload = demoUrl;
        if (navigator?.clipboard?.writeText) {
          await navigator.clipboard.writeText(clipboardPayload);
        }
        await loadReferenceApiKeys(workspaceId);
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
    [buildDemoUrlForReference, executeWorkspaceTool, loadReferenceApiKeys, t, toast]
  );

  const deleteDemoLink = useCallback(
    async (workspaceId: string, apiKeyId: string) => {
      const normalizedReferenceId = workspaceId.trim();
      const normalizedApiKeyId = apiKeyId.trim();
      if (!normalizedReferenceId || !normalizedApiKeyId) {
        return;
      }

      try {
        const response = await executeWorkspaceTool<{
          success: boolean;
          error?: string;
        }>(
          {
            action: 'delete_api_key',
            workspaceId: normalizedReferenceId,
            keyId: normalizedApiKeyId,
          },
          `UI: Delete Aglit demo API key ${normalizedReferenceId}`
        );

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
    [executeWorkspaceTool, loadReferenceApiKeys, toast]
  );

  const generateReferenceApiKey = useCallback(
    async (
      workspaceId: string,
      apiKeyName: string
    ): Promise<{
      id: string;
      name: string;
      key: string;
      createdAt: string;
      lastUsed?: string;
    }> => {
      const response = await executeWorkspaceTool<{
        success: boolean;
        error?: string;
        apiKey?: {
          id: string;
          name: string;
          key: string;
          createdAt: string;
          lastUsed?: string;
        };
      }>(
        {
          action: 'create_api_key',
          workspaceId,
          name: apiKeyName,
        },
        `UI: Create Aglit API key ${workspaceId}`
      );

      if (!response?.success || !response.apiKey?.key) {
        throw new Error(response?.error || t('aglitsPage.errors.createApiKeyFailed'));
      }

      await loadReferenceApiKeys(workspaceId);

      return {
        id: response.apiKey.id,
        name: response.apiKey.name,
        key: response.apiKey.key,
        createdAt: response.apiKey.createdAt,
        lastUsed: response.apiKey.lastUsed,
      };
    },
    [executeWorkspaceTool, loadReferenceApiKeys, t]
  );

  const importPackage = useCallback(
    async (
      overridePath?: string,
      options?: { sourceType?: 'zip_url' | 'package'; scopeCompanyId?: string }
    ): Promise<boolean> => {
      const normalizedPath = normalizeImportInput(overridePath || packagePath);
      if (!normalizedPath) {
        toast.error(t('aglitsPage.errors.importPathRequired'));
        return false;
      }

      setIsImporting(true);
      setRefreshMessage(null);

      try {
        const response = options?.sourceType
          ? await executeWorkspaceTool<{
              success: boolean;
              error?: string;
              reference?: TrackedReference;
            }>(
              {
                action: 'register_reference',
                sourceType: options.sourceType,
                source: normalizedPath,
                scopeType: 'company',
                scopeId: options.scopeCompanyId,
                companyId: options.scopeCompanyId,
                updatePreference: 'latest',
              },
              'UI: Register Aglit package reference'
            )
          : await executeWorkspaceTool<ImportPackageResponse>(
              {
                action: 'import_local',
                packagePath: normalizedPath,
                updatePreference: 'latest',
              },
              'UI: Import local Aglit package'
            );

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
        return true;
      } catch (importError) {
        const message =
          importError instanceof Error
            ? importError.message
            : t('aglitsPage.errors.registerPointerFailed');
        toast.error(message);
        setError(message);
        return false;
      } finally {
        setIsImporting(false);
      }
    },
    [
      executeWorkspaceTool,
      loadReferenceResources,
      loadReferences,
      packagePath,
      queryClient,
      t,
      toast,
    ]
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

  const references = useMemo(
    () => sortReferencesForDisplay(dedupeReferencesByScope(rawReferences, selectedSourceMode)),
    [rawReferences, selectedSourceMode]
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

  useEffect(() => {
    if (!selectedItemId) {
      return;
    }
    if (references.some(reference => reference.id === selectedItemId)) {
      return;
    }

    const previousReference = rawReferences.find(reference => reference.id === selectedItemId);
    if (!previousReference) {
      return;
    }

    const scopeKey = buildReferenceScopeKey(previousReference);
    const replacement = references.find(
      reference => buildReferenceScopeKey(reference) === scopeKey
    );
    if (replacement && replacement.id !== selectedItemId) {
      setSelectedItemId(replacement.id);
    }
  }, [rawReferences, references, selectedItemId]);

  const selectedResources = useMemo(() => {
    const workspaceId = selectedItem?.reference?.id;
    if (!workspaceId) {
      return EMPTY_RESOURCES;
    }
    return resourcesByReference[workspaceId] || EMPTY_RESOURCES;
  }, [resourcesByReference, selectedItem?.reference?.id]);

  const selectedResourceError = useMemo(() => {
    const workspaceId = selectedItem?.reference?.id;
    if (!workspaceId) {
      return null;
    }
    return resourceLoadErrorByReference[workspaceId] || null;
  }, [resourceLoadErrorByReference, selectedItem?.reference?.id]);

  const selectedHistory = useMemo(() => {
    const workspaceId = selectedItem?.reference?.id;
    if (!workspaceId) {
      return [];
    }
    return historyByReference[workspaceId] || [];
  }, [historyByReference, selectedItem?.reference?.id]);

  const selectedHistoryError = useMemo(() => {
    const workspaceId = selectedItem?.reference?.id;
    if (!workspaceId) {
      return null;
    }
    return historyLoadErrorByReference[workspaceId] || null;
  }, [historyLoadErrorByReference, selectedItem?.reference?.id]);

  const selectedApiKeys = useMemo(() => {
    const workspaceId = selectedItem?.reference?.id;
    if (!workspaceId) {
      return [];
    }
    return apiKeysByReference[workspaceId] || [];
  }, [apiKeysByReference, selectedItem?.reference?.id]);

  const selectedApiKeysError = useMemo(() => {
    const workspaceId = selectedItem?.reference?.id;
    if (!workspaceId) {
      return null;
    }
    return apiKeysLoadErrorByReference[workspaceId] || null;
  }, [apiKeysLoadErrorByReference, selectedItem?.reference?.id]);

  const selectedReference = selectedItem?.reference ?? null;
  const selectedCompanyRoles = useMemo(() => {
    const companyId = selectedReference?.companyId?.trim().toLowerCase() || '';
    if (!companyId) {
      return [];
    }
    return companyRolesByCompanyId[companyId] || [];
  }, [companyRolesByCompanyId, selectedReference?.companyId]);

  const canManageDevLive = useMemo(() => {
    if (isAglitEmployee) {
      return true;
    }
    if (!selectedReference) {
      return false;
    }

    const normalizedCompanyId = selectedReference.companyId?.trim().toLowerCase() || '';
    const normalizedOrganizationId = selectedReference.organizationId?.trim().toLowerCase() || '';
    const normalizedTeamId = selectedReference.teamId?.trim().toLowerCase() || '';

    return selectedCompanyRoles.some(role => {
      const roleCompanyId = role.companyId?.trim().toLowerCase() || '';
      const roleOrganizationId = role.organizationId?.trim().toLowerCase() || '';
      const roleTeamId = role.teamId?.trim().toLowerCase() || '';

      if (role.role === 'company_admin') {
        return normalizedCompanyId.length > 0 && roleCompanyId === normalizedCompanyId;
      }
      if (role.role === 'organization_admin') {
        return (
          normalizedOrganizationId.length > 0 &&
          roleOrganizationId === normalizedOrganizationId &&
          (!normalizedCompanyId || !roleCompanyId || roleCompanyId === normalizedCompanyId)
        );
      }
      if (role.role === 'team_admin') {
        return (
          normalizedTeamId.length > 0 &&
          roleTeamId === normalizedTeamId &&
          (!normalizedCompanyId || !roleCompanyId || roleCompanyId === normalizedCompanyId)
        );
      }
      return false;
    });
  }, [isAglitEmployee, selectedCompanyRoles, selectedReference]);
  const canPublishWorkspaces = publishEligibility?.eligible === true;

  const selectedDiffState = useMemo(
    () =>
      (selectedReference ? diffByReferenceId[selectedReference.id] : undefined) || {
        hasDiff: false,
        diffText: '',
        loading: false,
        error: null,
      },
    [diffByReferenceId, selectedReference]
  );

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

  const downloadZipSource = useCallback(
    (workspaceId: string) => {
      void (async () => {
        try {
          const response = await executeWorkspaceTool<{ success: boolean; sourceZipUrl?: string }>(
            {
              action: 'get_source_zip_url',
              workspaceId,
            },
            `UI: Get Aglit source ZIP URL ${workspaceId}`
          );
          const href = typeof response.sourceZipUrl === 'string' ? response.sourceZipUrl : '';
          if (!href) {
            throw new Error('Source ZIP URL is unavailable.');
          }

          const anchor = document.createElement('a');
          anchor.href = href;
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
          anchor.click();
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Failed to download source ZIP.';
          toast.error(message);
        }
      })();
    },
    [executeWorkspaceTool, toast]
  );

  const detailTabs = useMemo<TabConfig[]>(() => {
    return [
      {
        id: 'details',
        label: 'Details',
        icon: <FolderTree className="h-4 w-4" />,
        component: DetailsTab,
        additionalProps: {
          canManageDevLive,
          selectedSourceMode,
          onSelectedSourceModeChange: setSelectedSourceMode,
          refreshMessage,
          copySourcePointer,
          downloadZipSource,
          onCloneRepository: cloneRepository,
          cloningReferenceId,
          diffState: selectedDiffState,
          onOpenDiff: () => {
            if (selectedItem?.reference?.id) {
              void loadReferenceDiff(selectedItem.reference.id);
            }
          },
          onCreateDemo: createDemo,
          onGenerateApiKey: generateReferenceApiKey,
          onDeleteDemoLink: deleteDemoLink,
          apiKeysBusyReferenceId,
          buildDemoLinkForApiKey: (workspaceId: string, apiKey: string) =>
            buildDemoUrlForReference(workspaceId, { apiKey }),
          apiKeys: selectedApiKeys,
          apiKeysLoading:
            !!selectedItem?.reference?.id &&
            apiKeysLoadingReferenceId === selectedItem.reference.id,
          apiKeysError: selectedApiKeysError,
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
    buildDemoUrlForReference,
    canManageDevLive,
    cloneRepository,
    cloningReferenceId,
    downloadZipSource,
    generateReferenceApiKey,
    historyLoadingReferenceId,
    highlightedResourceId,
    apiKeysBusyReferenceId,
    apiKeysLoadingReferenceId,
    openResource,
    loadReferenceDiff,
    refreshMessage,
    resourceLoadingReferenceId,
    selectedApiKeys,
    selectedApiKeysError,
    selectedDiffState,
    selectedHistory,
    selectedHistoryError,
    selectedItem?.reference?.id,
    selectedResourceError,
    selectedResources,
    selectedSourceMode,
    setSelectedSourceMode,
  ]);

  useEffect(() => {
    void loadReferences();
  }, [loadReferences]);

  useEffect(() => {
    void loadPublishEligibility();
  }, [loadPublishEligibility]);

  useEffect(() => {
    if (packagePath.trim().length > 0) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const response = await executeWorkspaceTool<{
          success: boolean;
          available?: boolean;
          packageRoot?: string;
        }>(
          {
            action: 'status',
          },
          'UI: Load Aglit package status'
        );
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
  }, [executeWorkspaceTool, packagePath]);

  useEffect(() => {
    const workspaceId = selectedItem?.reference?.id;
    if (!workspaceId) {
      return;
    }

    if (!resourcesByReference[workspaceId] && resourceLoadingReferenceId !== workspaceId) {
      void loadReferenceResources(workspaceId);
    }
  }, [
    loadReferenceResources,
    resourceLoadingReferenceId,
    resourcesByReference,
    selectedItem?.reference?.id,
  ]);

  useEffect(() => {
    const workspaceId = selectedItem?.reference?.id;
    if (!workspaceId || activeTabId !== 'history') {
      return;
    }

    if (!historyByReference[workspaceId] && historyLoadingReferenceId !== workspaceId) {
      void loadReferenceHistory(workspaceId);
    }
  }, [
    activeTabId,
    historyByReference,
    historyLoadingReferenceId,
    loadReferenceHistory,
    selectedItem?.reference?.id,
  ]);

  useEffect(() => {
    const workspaceId = selectedItem?.reference?.id;
    if (!workspaceId || activeTabId !== 'details') {
      return;
    }

    if (
      !apiKeysByReference[workspaceId] &&
      !apiKeysLoadErrorByReference[workspaceId] &&
      apiKeysLoadingReferenceId !== workspaceId
    ) {
      void loadReferenceApiKeys(workspaceId);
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
    const companyId = selectedReference?.companyId?.trim().toLowerCase() || '';
    if (!companyId) {
      return;
    }
    if (companyRolesByCompanyId[companyId]) {
      return;
    }
    void loadCompanyRoles(companyId);
  }, [companyRolesByCompanyId, loadCompanyRoles, selectedReference?.companyId]);

  useEffect(() => {
    const workspaceId = selectedReference?.id?.trim() || '';
    const hasClonePath =
      typeof selectedReference?.clonePath === 'string' &&
      selectedReference.clonePath.trim().length > 0;
    if (!workspaceId || !hasClonePath) {
      return;
    }
    if (diffByReferenceId[workspaceId]) {
      return;
    }
    void loadReferenceDiff(workspaceId);
  }, [diffByReferenceId, loadReferenceDiff, selectedReference?.clonePath, selectedReference?.id]);

  useEffect(() => {
    if (!pendingAglitNavigation) {
      return;
    }

    const workspaceId = pendingAglitNavigation.workspaceId?.trim();
    const resourceId = pendingAglitNavigation.resourceId?.trim();
    const resourceType = pendingAglitNavigation.resourceType;

    if (workspaceId) {
      setSelectedItemId(workspaceId);
      void loadReferenceResources(workspaceId);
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

  const openPublishDialog = useCallback(
    (reference: TrackedReference) => {
      if (!canPublishWorkspaces) {
        toast.error('Publishing workspaces is restricted to allow-listed company emails.');
        return;
      }

      const normalizedReferenceId = reference.id.trim();
      if (!normalizedReferenceId) {
        toast.error('Missing reference ID.');
        return;
      }

      const defaultCompanyId = (reference.companyId || userCompanyDomain || '')
        .trim()
        .toLowerCase();
      const defaultOrganizationId = (reference.organizationId || '').trim();
      const defaultTeamId = (reference.teamId || '').trim();
      const defaultScopeType: PublishScopeType = defaultTeamId
        ? 'team'
        : defaultOrganizationId
          ? 'organization'
          : 'company';
      const defaultScopeId =
        defaultScopeType === 'team'
          ? defaultTeamId
          : defaultScopeType === 'organization'
            ? defaultOrganizationId
            : defaultCompanyId;

      let defaultSource = (
        reference.sourceReference ||
        reference.sourcePath ||
        reference.packageRoot ||
        ''
      ).trim();
      if (!defaultSource) {
        defaultSource = `package:@aglit-ai/${reference.slug || 'aglit-workspace'}`;
      } else if (reference.sourceType === 'package' && !defaultSource.startsWith('package:')) {
        defaultSource = `package:${defaultSource}`;
      }

      setPublishReferenceId(normalizedReferenceId);
      setPublishCompanyId(defaultCompanyId);
      setPublishOrganizationId(defaultOrganizationId);
      setPublishTeamId(defaultTeamId);
      setPublishScopeType(defaultScopeType);
      setPublishScopeId(defaultScopeId);
      setPublishSourceInput(defaultSource);
      setShowPublishDialog(true);
    },
    [canPublishWorkspaces, toast, userCompanyDomain]
  );

  const submitPublishFromDialog = useCallback(async () => {
    if (!publishReferenceId || publishingReferenceId) {
      return;
    }

    const reference = references.find(entry => entry.id === publishReferenceId);
    if (!reference) {
      toast.error('Selected reference no longer exists.');
      return;
    }

    const companyId = publishCompanyId.trim().toLowerCase();
    if (!companyId) {
      toast.error('Company ID is required.');
      return;
    }

    const organizationId = publishOrganizationId.trim();
    const teamId = publishTeamId.trim();
    const scopeId = publishScopeId.trim();
    if (!scopeId) {
      toast.error('Scope ID is required.');
      return;
    }

    const normalizedSource = normalizeImportInput(publishSourceInput);
    if (!normalizedSource) {
      toast.error('A publish source is required.');
      return;
    }

    let publishSourceType: 'package' | 'zip_url' | 'local_path';
    let publishSource = normalizedSource;
    if (isPackageSourceInput(normalizedSource)) {
      publishSourceType = 'package';
    } else if (/^https:\/\//i.test(normalizedSource)) {
      publishSourceType = 'zip_url';
    } else if (isLikelyLocalPathInput(normalizedSource)) {
      publishSourceType = 'local_path';
    } else {
      toast.error(
        'Publish source must be an absolute package path, package:..., or https:// ZIP URL.'
      );
      return;
    }

    if (publishSourceType === 'package' && !publishSource.startsWith('package:')) {
      publishSource = `package:${publishSource}`;
    }

    setPublishingReferenceId(publishReferenceId);
    try {
      const response = await executeWorkspaceTool<{
        success: boolean;
        error?: string;
        reference?: TrackedReference;
      }>(
        {
          action: 'publish',
          workspaceId: publishReferenceId,
          scopeType: publishScopeType,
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
        },
        `UI: Publish Aglit reference ${publishReferenceId}`
      );

      if (!response?.success || !response.reference) {
        throw new Error(response?.error || 'Failed to publish package pointer.');
      }

      await loadReferences();
      setSelectedItemId(response.reference.id);
      setShowPublishDialog(false);
      toast.success(`Published to ${publishScopeType}:${scopeId}`);
    } catch (publishError) {
      const message =
        publishError instanceof Error ? publishError.message : 'Failed to publish package pointer.';
      toast.error(message);
    } finally {
      setPublishingReferenceId(current => (current === publishReferenceId ? null : current));
    }
  }, [
    executeWorkspaceTool,
    loadReferences,
    publishCompanyId,
    publishOrganizationId,
    publishReferenceId,
    publishScopeId,
    publishScopeType,
    publishSourceInput,
    publishTeamId,
    publishingReferenceId,
    references,
    toast,
  ]);

  const promptImportPackage = useCallback(() => {
    if (isImporting) {
      return;
    }
    const suggestedPath = packagePath.trim();
    const defaultScopeCompanyId = userCompanyDomain || selectedItem?.reference?.companyId || '';
    setImportSourceInput(
      suggestedPath.length > 0 ? suggestedPath : t('aglitsPage.create.pathPlaceholder')
    );
    setImportScopeCompanyId(defaultScopeCompanyId.trim().toLowerCase());
    setShowImportDialog(true);
  }, [isImporting, packagePath, selectedItem?.reference?.companyId, t, userCompanyDomain]);

  const submitImportFromDialog = useCallback(async () => {
    if (isImporting) {
      return;
    }

    const normalizedInput = normalizeImportInput(importSourceInput);
    if (!normalizedInput) {
      toast.error(t('aglitsPage.errors.importPathRequired'));
      return;
    }

    const needsCompanyScope =
      isZipSourceInput(normalizedInput) || isPackageSourceInput(normalizedInput);
    if (needsCompanyScope) {
      const scopeCompanyId = importScopeCompanyId.trim().toLowerCase();
      if (!scopeCompanyId) {
        toast.error('Company scope ID is required for package/zip pointers.');
        return;
      }
      const didImport = await importPackage(normalizedInput, {
        sourceType: isZipSourceInput(normalizedInput) ? 'zip_url' : 'package',
        scopeCompanyId,
      });
      if (didImport) {
        setShowImportDialog(false);
      }
      return;
    }

    const didImport = await importPackage(normalizedInput);
    if (didImport) {
      setShowImportDialog(false);
    }
  }, [importPackage, importScopeCompanyId, importSourceInput, isImporting, t, toast]);

  const selectedReferenceId = selectedItem?.reference?.id ?? null;
  const publishReferenceRecord = useMemo(
    () => references.find(reference => reference.id === publishReferenceId) || null,
    [publishReferenceId, references]
  );
  const isCreatingDemo = !!selectedReferenceId && apiKeysBusyReferenceId === selectedReferenceId;
  const isPublishingSelectedReference =
    !!selectedReferenceId && publishingReferenceId === selectedReferenceId;
  const disableCreateDemo = !selectedReferenceId || !!apiKeysBusyReferenceId;
  const disablePublish = !selectedReferenceId || !!publishingReferenceId;
  const detailActions = useMemo<ActionConfig[]>(() => {
    const actions: ActionConfig[] = [
      {
        id: 'create-demo',
        label: 'Remote Access',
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
        id: 'workspace-subdomain',
        label: 'Workspace URL',
        icon: <Globe className="h-4 w-4" />,
        variant: 'secondary',
        disabled: !selectedItem?.reference,
        onClick: () => {
          if (!selectedItem?.reference) {
            return;
          }
          openWorkspaceSubdomainDialog(selectedItem.reference);
        },
      });
    }

    if (canPublishWorkspaces) {
      actions.push({
        id: 'publish-reference',
        label: 'Build & Publish',
        icon: <Upload className="h-4 w-4" />,
        variant: 'secondary',
        loading: isPublishingSelectedReference,
        disabled: disablePublish || publishEligibilityLoading,
        onClick: () => {
          if (!selectedItem?.reference || disablePublish || publishEligibilityLoading) {
            return;
          }
          openPublishDialog(selectedItem.reference);
        },
      });
    }

    return actions;
  }, [
    canPublishWorkspaces,
    createDemo,
    disableCreateDemo,
    disablePublish,
    isAglitEmployee,
    isCreatingDemo,
    isPublishingSelectedReference,
    openWorkspaceSubdomainDialog,
    openPublishDialog,
    publishEligibilityLoading,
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
          titleAction={
            <div className="flex items-center gap-2">
              <DocsButton onClick={() => setShowDocsDialog(true)} />
              <button
                type="button"
                onClick={() => void refreshState()}
                disabled={isLoading || isRefreshingState}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700/60 bg-slate-900/70 px-2 py-1 text-xs font-medium text-slate-300 transition hover:border-slate-500/70 hover:bg-slate-800/80 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
                title="Refresh Workspaces"
                aria-label="Refresh Workspaces"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isLoading || isRefreshingState ? 'animate-spin' : ''}`}
                />
                Refresh
              </button>
            </div>
          }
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
          subtitle={
            selectedItem?.reference?.packageName
              ? `${selectedItem.reference.packageName} • ${selectedItem.managedByLabel}`
              : selectedItem?.managedByLabel
          }
          activeTabId={activeTabId}
          onActiveTabChange={setActiveTabId}
          emptyStateTitle={t('aglitsPage.empty.selectTitle')}
          emptyStateDescription={t('aglitsPage.empty.selectDescription')}
          onBack={() => setSelectedItemId(null)}
        />
      </SearchListLayout>

      <Dialog
        isOpen={showWorkspaceSubdomainDialog}
        onClose={() => {
          if (!isSavingWorkspaceSubdomain && !isDeletingWorkspaceSubdomain) {
            setShowWorkspaceSubdomainDialog(false);
          }
        }}
        title={`Workspace URL for ${references.find(reference => reference.id === workspaceSubdomainReferenceId)?.packageName || references.find(reference => reference.id === workspaceSubdomainReferenceId)?.slug || 'Workspace'}`}
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-neutral-200/80 bg-neutral-50 px-3 py-2 text-xs text-neutral-600 dark:border-slate-700/60 dark:bg-slate-900/70 dark:text-slate-300">
            Create a stable workspace host like{' '}
            <span className="font-semibold text-neutral-900 dark:text-slate-100">
              openai.aglit.ai
            </span>
            .
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Subdomain
            </label>
            <input
              type="text"
              value={workspaceSubdomainInput}
              onChange={event => setWorkspaceSubdomainInput(event.target.value)}
              placeholder="openai"
              disabled={isSavingWorkspaceSubdomain || isDeletingWorkspaceSubdomain}
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none disabled:opacity-60 dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
            />
            <div className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
              Preview: https://{workspaceSubdomainInput.trim().toLowerCase() || 'subdomain'}
              .aglit.ai
            </div>
          </div>

          {workspaceSubdomainUrl ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300">
              Registered: {workspaceSubdomainUrl}
            </div>
          ) : null}

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setShowWorkspaceSubdomainDialog(false)}
              disabled={isSavingWorkspaceSubdomain || isDeletingWorkspaceSubdomain}
              className="rounded-xl border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-600 transition-colors duration-200 hover:bg-neutral-100 disabled:opacity-60 dark:border-slate-600 dark:text-neutral-200 dark:hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void deleteWorkspaceSubdomainRegistration()}
              disabled={isSavingWorkspaceSubdomain || isDeletingWorkspaceSubdomain}
              className="inline-flex items-center gap-2 rounded-xl border border-rose-300 px-4 py-2 text-sm font-medium text-rose-600 transition-colors duration-200 hover:bg-rose-50 disabled:opacity-60 dark:border-rose-900/60 dark:text-rose-300 dark:hover:bg-rose-950/30"
            >
              <Trash2 className="h-4 w-4" />
              {isDeletingWorkspaceSubdomain ? 'Deleting...' : 'Delete Workspace URL'}
            </button>
            <button
              type="button"
              onClick={() => void submitWorkspaceSubdomainRegistration()}
              disabled={isSavingWorkspaceSubdomain || isDeletingWorkspaceSubdomain}
              className="rounded-xl bg-sky-600 px-4 py-2 text-sm font-medium text-white transition-colors duration-200 hover:bg-sky-500 disabled:opacity-60"
            >
              {isSavingWorkspaceSubdomain ? 'Saving...' : 'Register Workspace URL'}
            </button>
          </div>
        </div>
      </Dialog>

      <Dialog
        isOpen={showPublishDialog}
        onClose={() => {
          if (!publishingReferenceId) {
            setShowPublishDialog(false);
          }
        }}
        title={`Build & Publish ${publishReferenceRecord?.packageName || publishReferenceRecord?.slug || 'Reference'}`}
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Company ID
            </label>
            <input
              type="text"
              value={publishCompanyId}
              onChange={event => setPublishCompanyId(event.target.value)}
              placeholder="company domain (e.g. meridian.ai)"
              disabled={!!publishingReferenceId}
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none disabled:opacity-60 dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                Organization ID
              </label>
              <input
                type="text"
                value={publishOrganizationId}
                onChange={event => setPublishOrganizationId(event.target.value)}
                placeholder="optional"
                disabled={!!publishingReferenceId}
                className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none disabled:opacity-60 dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                Team ID
              </label>
              <input
                type="text"
                value={publishTeamId}
                onChange={event => setPublishTeamId(event.target.value)}
                placeholder="optional"
                disabled={!!publishingReferenceId}
                className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none disabled:opacity-60 dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                Scope Type
              </label>
              <select
                value={publishScopeType}
                onChange={event => setPublishScopeType(event.target.value as PublishScopeType)}
                disabled={!!publishingReferenceId}
                className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none disabled:opacity-60 dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
              >
                <option value="company">company</option>
                <option value="organization">organization</option>
                <option value="team">team</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                Scope ID
              </label>
              <input
                type="text"
                value={publishScopeId}
                onChange={event => setPublishScopeId(event.target.value)}
                placeholder="required"
                disabled={!!publishingReferenceId}
                className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none disabled:opacity-60 dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Publish Source
            </label>
            <input
              type="text"
              value={publishSourceInput}
              onChange={event => setPublishSourceInput(event.target.value)}
              placeholder="/absolute/path/to/package, package:@scope/name, or https://...zip"
              disabled={!!publishingReferenceId}
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none disabled:opacity-60 dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
            />
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setShowPublishDialog(false)}
              disabled={!!publishingReferenceId}
              className="rounded-xl border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-600 transition-colors duration-200 hover:bg-neutral-100 disabled:opacity-60 dark:border-slate-600 dark:text-neutral-200 dark:hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void submitPublishFromDialog()}
              disabled={!!publishingReferenceId}
              className="rounded-xl bg-sky-600 px-4 py-2 text-sm font-medium text-white transition-colors duration-200 hover:bg-sky-500 disabled:opacity-60"
            >
              {publishingReferenceId ? 'Building & Publishing...' : 'Build & Publish'}
            </button>
          </div>
        </div>
      </Dialog>

      <Dialog
        isOpen={showImportDialog}
        onClose={() => {
          if (!isImporting) {
            setShowImportDialog(false);
          }
        }}
        title="Import Package"
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Source
            </label>
            <input
              type="text"
              value={importSourceInput}
              onChange={event => setImportSourceInput(event.target.value)}
              placeholder="local path, package:@scope/name, or https://...zip"
              disabled={isImporting}
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none disabled:opacity-60 dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
            />
          </div>

          {(isZipSourceInput(normalizeImportInput(importSourceInput)) ||
            isPackageSourceInput(normalizeImportInput(importSourceInput))) && (
            <div>
              <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                Company Scope ID
              </label>
              <input
                type="text"
                value={importScopeCompanyId}
                onChange={event => setImportScopeCompanyId(event.target.value)}
                placeholder="example.com"
                disabled={isImporting}
                className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none disabled:opacity-60 dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
              />
              <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                Required for `package:` and `https://...zip` imports.
              </p>
            </div>
          )}

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setShowImportDialog(false)}
              disabled={isImporting}
              className="rounded-xl border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-600 transition-colors duration-200 hover:bg-neutral-100 disabled:opacity-60 dark:border-slate-600 dark:text-neutral-200 dark:hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void submitImportFromDialog()}
              disabled={isImporting}
              className="rounded-xl bg-sky-600 px-4 py-2 text-sm font-medium text-white transition-colors duration-200 hover:bg-sky-500 disabled:opacity-60"
            >
              {isImporting ? 'Importing...' : 'Import'}
            </button>
          </div>
        </div>
      </Dialog>

      <Dialog
        isOpen={showDocsDialog}
        onClose={() => setShowDocsDialog(false)}
        title="Workspaces Docs"
        maxWidth="lg"
      >
        <div className="space-y-4 text-sm leading-relaxed text-slate-200">
          <section className="space-y-2">
            <h3 className="text-base font-semibold text-white">How this page works</h3>
            <p>
              Each Aglit maps to a managed package and a GitHub repository. The displayed name is
              the hierarchy for that package: company, then organization, then team.
            </p>
          </section>

          <section className="space-y-2">
            <h3 className="text-base font-semibold text-white">Live vs Dev</h3>
            <p>
              If the repository is cloned locally, Aglit employees and company, org, or team admins
              can switch the workspace between the published live version and the mapped dev clone.
            </p>
            <p>
              When the local clone differs from the published snapshot, the page surfaces a diff you
              can inspect in the anchored dialog.
            </p>
          </section>

          <section className="space-y-2">
            <h3 className="text-base font-semibold text-white">Repository access</h3>
            <p>
              Use the repository URL and Clone button to map an Aglit to a local checkout. Cloning
              tries SSH first, then falls back to HTTPS if SSH is unavailable.
            </p>
            <p>
              If you do not have repository access, request it from your team, org, or company
              admin.
            </p>
          </section>

          <section className="space-y-2">
            <h3 className="text-base font-semibold text-white">Publishing and remote access</h3>
            <p>
              Build &amp; Publish builds the mapped Aglit package before publishing the latest
              snapshot. Remote Access creates scoped links and API keys for sharing the Aglit
              externally.
            </p>
          </section>
        </div>
      </Dialog>
    </div>
  );
}
