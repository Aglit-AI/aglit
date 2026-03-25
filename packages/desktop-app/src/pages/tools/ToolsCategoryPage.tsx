import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import { useTypedTranslation } from '@/i18n';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { AgentExamplePhrase, RootAgentContextId } from '@aglit-ai/types';
import { normalizeExamplePhrase } from '@aglit-ai/types';
import type { components } from '@aglit-ai/types/generated/desktop-api-types';
import {
  BarChart3,
  Code,
  Copy,
  FileText,
  Earth as Globe,
  History,
  Monitor,
  Play,
  Plus,
  Shield,
  SlidersHorizontal,
  Terminal as TerminalIcon,
  Trash2,
} from 'lucide-react';

import { DetailSectionCard } from '../../components/DetailSectionCard';
import { DocsButton } from '../../components/DocsButton';
import { GradientButton } from '../../components/GradientButton';
import { ListCard } from '../../components/ListCard';
import { isScopeBadgeLabel, makeScopeBadge } from '../../components/ScopeBadge';
import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  FooterAction,
  SearchList,
  SearchListLayout,
  TabConfig,
} from '../../components/layouts';
import { p1_profileTools } from '../../generated/tool-client';
import { useAgents } from '../../hooks/useAgents';
import { useToast } from '../../hooks/useToast';
import { executeTool } from '../../hooks/useToolsAPI';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { usePageStore } from '../../stores/pageStore';
import { useProfileNavigationStore } from '../../stores/profileNavigationStore';
import { useSessionNavigationStore } from '../../stores/sessionNavigationStore';
import { useWorkspaceAccessStore } from '../../stores/workspaceAccessStore';
import { createBuildAction } from '../../utils/buildAction';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '../../utils/rootAgentContext';
import { requireTouchId, shouldRequireTouchId } from '../../utils/touchId';
import { ToolProvidersModal } from './ToolProvidersModal';
import { ToolTestModal } from './ToolTestModal';
import { CustomToolDocumentationDialog } from './components/CustomToolDocumentationDialog';
import {
  ToolDocumentationDialog,
  ToolDocumentationSection,
} from './components/ToolDocumentationDialog';
import { ToolMetricsDialog } from './components/ToolMetricsDialog';
import { ImplementationTab } from './tabs/ImplementationTab';
import { InputParametersTab } from './tabs/InputParametersTab';
import { OutputStructureTab } from './tabs/OutputStructureTab';
import { VersionsTab } from './tabs/VersionsTab';
import { CustomToolApiModel, ToolBuilderService } from './tool-builder-service';
import { CustomToolType, ToolFormErrors, ToolFormState, ToolListItem, ToolMetaInfo } from './types';

type ToolFilter = string;
type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

// Page categories for routing
type ToolsPageCategory = 'all' | 'builtin' | 'custom' | 'mcp';

// Tool type tags for Built In tools (Browser, App, Terminal)
const TOOL_TYPE_TAGS = ['Browser', 'App', 'Terminal'] as const;
type ToolTypeTag = (typeof TOOL_TYPE_TAGS)[number];

const getDocumentationSection = (cat: ToolsPageCategory): ToolDocumentationSection =>
  cat === 'mcp' ? 'mcp-tools' : 'shell-tools';

// Filter tags shown on the Built In page
const BUILTIN_TOOL_TYPE_FILTERS = new Set<ToolFilter>(['Browser', 'App', 'Terminal']);

const TOOL_SESSION_STORAGE_KEY = 'aglit-tool-session-ids';

const TOOL_BUILDER_CONTEXT_IDS_BY_CATEGORY: Record<
  'builtin' | 'custom' | 'mcp',
  RootAgentContextId
> = {
  builtin: ROOT_AGENT_CONTEXT_IDS.toolBuilder,
  custom: ROOT_AGENT_CONTEXT_IDS.toolBuilder,
  mcp: ROOT_AGENT_CONTEXT_IDS.toolBuilder,
};

const generateSessionId = () => {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return `session-${globalThis.crypto.randomUUID()}`;
  }
  const random = Math.random().toString(36).slice(2, 10);
  return `session-${Date.now()}-${random}`;
};

const formatProviderLabel = (providerId: string) => {
  const normalized = providerId.split(':').pop() ?? providerId;
  return normalized
    .split(/[-_:]/)
    .filter(Boolean)
    .map(segment => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(' ');
};

const SHELL_TEMPLATE = '#!/bin/bash\n\n';

type ExtendedToolListItem = ToolListItem &
  Omit<BaseListItem, 'id' | 'name' | 'description'> & {
    createdAt: string;
    isActive?: boolean;
    isCustom?: boolean;
    isDefault?: boolean;
    shortDescription?: string;
    tags?: Array<{
      id: string;
      name: string;
      color?: string;
    }>;
  };

interface McpServerListItem extends BaseListItem {
  providerId: string;
  toolCount: number;
  tools: ExtendedToolListItem[];
}

interface ShellProfileSummary {
  id: string;
  name: string;
  description?: string;
  categories?: string[];
}

const normalizeDisplayName = (value?: string | null) => {
  const trimmed = value?.toString().trim();
  return trimmed && trimmed.length > 0 ? trimmed : 'Untitled Tool';
};

const deriveToolName = (providerId: string | undefined, displayName: string) => {
  const providerSegment = (providerId ?? 'custom').trim();
  return `${providerSegment}:${displayName}`;
};

const normalizeTagLabel = (label: string, fallbackIndex: number) => {
  const trimmed = label.trim();
  if (!trimmed) {
    return {
      id: `tag-${fallbackIndex}`,
      name: label,
    };
  }

  const slug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');

  return {
    id: slug ? `tag-${slug}` : `tag-${fallbackIndex}`,
    name: trimmed,
  };
};

const resolveToolStoragePath = (meta: ToolMetaInfo | null, toolId: string): string => {
  const metadata = meta?.metadata;
  if (metadata && typeof metadata === 'object') {
    const storagePath = (metadata as Record<string, unknown>).storagePath;
    if (typeof storagePath === 'string' && storagePath.trim()) {
      return storagePath.trim();
    }
  }
  return toolId;
};

const getManagedToolReferenceId = (
  tool: Pick<ToolListItem, 'metadata'> | Pick<ExtendedToolListItem, 'metadata'>
): string | null => {
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  if (!metadata) {
    return null;
  }
  const managedSource =
    metadata.managedSource && typeof metadata.managedSource === 'object'
      ? (metadata.managedSource as Record<string, unknown>)
      : null;
  if (!managedSource) {
    return null;
  }
  const workspaceId =
    typeof managedSource.workspaceId === 'string' ? managedSource.workspaceId.trim() : '';
  return workspaceId || null;
};

const stripImportedPrefix = (name: string | undefined): string => {
  const normalized = (name || '').trim();
  if (!normalized) {
    return '';
  }
  return normalized.replace(/^\[imported\]\s*/i, '').trim();
};

const hasImportedPrefix = (value: string | undefined): boolean =>
  /^\[imported\]\s*/i.test((value || '').trim());

const resolveManagedToolBadges = (tool: ToolListItem): string[] => {
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  const managedSource =
    metadata?.managedSource && typeof metadata.managedSource === 'object'
      ? (metadata.managedSource as Record<string, unknown>)
      : null;

  const sourceUrl =
    (typeof metadata?.sourceUrl === 'string' && metadata.sourceUrl.trim()) || undefined;

  const fromQueryParam = (key: string): string | undefined => {
    if (!sourceUrl) {
      return undefined;
    }
    try {
      const value = new URL(sourceUrl).searchParams.get(key)?.trim();
      return value || undefined;
    } catch {
      const queryIndex = sourceUrl.indexOf('?');
      if (queryIndex < 0) {
        return undefined;
      }
      const value = new URLSearchParams(sourceUrl.slice(queryIndex + 1)).get(key)?.trim();
      return value || undefined;
    }
  };

  const company =
    (typeof managedSource?.companyName === 'string' && managedSource.companyName.trim()) ||
    (typeof managedSource?.companyId === 'string' && managedSource.companyId.trim()) ||
    fromQueryParam('companyName') ||
    fromQueryParam('companyId');
  const org =
    (typeof managedSource?.organizationName === 'string' &&
      managedSource.organizationName.trim()) ||
    (typeof managedSource?.organizationId === 'string' && managedSource.organizationId.trim()) ||
    fromQueryParam('organizationName') ||
    fromQueryParam('organizationId');
  const team =
    (typeof managedSource?.teamName === 'string' && managedSource.teamName.trim()) ||
    (typeof managedSource?.teamId === 'string' && managedSource.teamId.trim()) ||
    fromQueryParam('teamName') ||
    fromQueryParam('teamId');

  const badges: string[] = [];
  if (company) {
    badges.push(makeScopeBadge('company', company));
  }
  if (org) {
    badges.push(makeScopeBadge('org', org));
  }
  if (team) {
    badges.push(makeScopeBadge('team', team));
  }
  return badges.filter(Boolean);
};

// Maps category strings to tool type tags (Browser, App, Terminal)
const TOOL_TYPE_TAG_MAP: Record<string, ToolTypeTag> = {
  browser: 'Browser',
  browsers: 'Browser',
  shell: 'Terminal',
  terminal: 'Terminal',
  app: 'App',
  desktop: 'App',
};

const FIRST_PARTY_BROWSER_PROVIDERS = new Set(['browser']);
const FIRST_PARTY_SHELL_PROVIDERS = new Set(['terminal']);
const FIRST_PARTY_APP_PROVIDERS = new Set(['desktop', 'apple', 'mobile']);
const SYSTEM_FIRST_PARTY_PROVIDERS = new Set([
  'agentbuilder',
  'browserbuilder',
  'containerbuilder',
  'chatbuilder',
  'system',
  'asset',
  'appbuilder',
]);

const INTERNAL_PROVIDER_NAMES = new Set([
  'system',
  'asset',
  'chatbuilder',
  'agentbuilder',
  'browserbuilder',
  'containerbuilder',
]);

const normalizeToToolTypeTag = (value?: string | null): ToolTypeTag => {
  const key = (value ?? '').toLowerCase();
  return TOOL_TYPE_TAG_MAP[key] ?? 'App';
};

const getFirstPartyProviderKey = (tool: ToolListItem): string | null => {
  const metadataProvider = (
    (tool.metadata?.firstPartyProvider ??
      tool.metadata?.providerKey ??
      tool.metadata?.originalProvider) as string | undefined
  )
    ?.toString()
    .toLowerCase();
  if (metadataProvider) {
    return metadataProvider;
  }

  const idSegments = (tool.id || '').toLowerCase().split('_');
  if (idSegments.length >= 3 && idSegments[0] === 'p1') {
    return idSegments[1];
  }

  const nameSegments = (tool.name || '').toLowerCase().split('_');
  if (nameSegments.length >= 3 && nameSegments[0] === 'p1') {
    return nameSegments[1];
  }

  return null;
};

const isSystemTool = (tool: ToolListItem): boolean => {
  const providerType = (tool.providerType ?? '').toLowerCase();
  const providerName = (tool.providerName ?? '').toLowerCase();

  if (providerType === 'p1' && INTERNAL_PROVIDER_NAMES.has(providerName)) {
    return true;
  }

  const providerKey = getFirstPartyProviderKey(tool);
  if (providerType === 'p1' && providerKey && SYSTEM_FIRST_PARTY_PROVIDERS.has(providerKey)) {
    return true;
  }

  const idLower = (tool.id || '').toLowerCase();
  if (
    idLower.includes('builder') ||
    idLower.includes('create_agent') ||
    idLower.includes('create_tool')
  ) {
    return true;
  }

  const categories = Array.isArray(tool.categories)
    ? tool.categories.map(category => category.toLowerCase())
    : [];
  if (categories.includes('system')) {
    return true;
  }

  return false;
};

// Tool type icons with colors matching the web app
const TOOL_TYPE_ICONS: Record<ToolTypeTag, React.ReactNode> = {
  Browser: <Globe className="h-4 w-4 text-blue-400" />,
  Terminal: <TerminalIcon className="h-4 w-4 text-green-400" />,
  App: <Monitor className="h-4 w-4 text-purple-400" />,
};

/**
 * Get the icon for a tool based on its type/provider
 */
const getToolTypeIcon = (tool: ToolListItem): React.ReactNode => {
  const providerKey = getFirstPartyProviderKey(tool);
  if (providerKey) {
    const tag = normalizeToToolTypeTag(providerKey);
    return TOOL_TYPE_ICONS[tag];
  }
  // Fallback based on categories
  const categories = tool.categories ?? [];
  for (const cat of categories) {
    const normalized = (cat ?? '').toLowerCase();
    if (normalized.includes('browser')) return TOOL_TYPE_ICONS.Browser;
    if (normalized.includes('terminal') || normalized.includes('shell'))
      return TOOL_TYPE_ICONS.Terminal;
    if (normalized.includes('app') || normalized.includes('desktop')) return TOOL_TYPE_ICONS.App;
  }
  return TOOL_TYPE_ICONS.App; // Default
};

// Returns a default category string for creating new tools
const resolveDefaultCategoryForPage = (pageCategory: ToolsPageCategory): string => {
  switch (pageCategory) {
    case 'builtin':
      return 'Browser';
    case 'custom':
      return 'Desktop';
    case 'mcp':
      return 'MCP';
    default:
      return 'Desktop';
  }
};

const createExtendedTool = (
  tool: ToolListItem,
  overrides: Partial<Omit<ExtendedToolListItem, 'id'>> = {},
  fallbackCreatedAt = new Date().toISOString()
): ExtendedToolListItem => {
  const providerId = overrides.providerId ?? tool.providerId ?? 'custom';
  const displayName = normalizeDisplayName(
    stripImportedPrefix(overrides.displayName ?? tool.displayName ?? tool.name)
  );
  const createdAt = overrides.createdAt ?? (tool as any).createdAt ?? fallbackCreatedAt;
  const description = overrides.description ?? tool.description;
  const managedBadges = resolveManagedToolBadges(tool);

  const rawTags = overrides.tags ?? (overrides as any).tags ?? (tool as any).tags ?? undefined;
  const normalizedTags =
    Array.isArray(rawTags) && rawTags.length > 0
      ? rawTags
          .map((tag, index) => {
            if (typeof tag === 'string') {
              return normalizeTagLabel(tag, index);
            }
            if (!tag?.name) {
              return null;
            }
            return {
              id: tag.id || normalizeTagLabel(tag.name, index).id,
              name: tag.name,
              color: tag.color,
            };
          })
          .filter((tag): tag is { id: string; name: string; color?: string } => Boolean(tag))
      : (overrides.categories ?? tool.categories ?? [])
          .filter((category): category is string => Boolean(category && category.trim()))
          .map((category, index) => normalizeTagLabel(category, index));

  const tagsWithFallback =
    normalizedTags.length > 0
      ? normalizedTags
      : (() => {
          const labels: string[] = [];
          if (tool.type) {
            const prettyType = tool.type.charAt(0).toUpperCase() + tool.type.slice(1);
            labels.push(prettyType);
          }
          if (labels.length === 0 && providerId) {
            const providerLabel = providerId.includes(':')
              ? (providerId.split(':').pop() ?? providerId)
              : providerId;
            labels.push(providerLabel);
          }
          return labels.map((label, index) => normalizeTagLabel(label, index));
        })();
  const managedTags = managedBadges.map((badge, index) => normalizeTagLabel(badge, index));
  const tagsWithManaged = [
    ...managedTags,
    ...tagsWithFallback.filter(
      tag => !managedTags.some(managedTag => managedTag.name === tag.name)
    ),
  ];

  const merged: ExtendedToolListItem = {
    ...tool,
    ...overrides,
    id: tool.id,
    providerId,
    providerType: overrides.providerType ?? tool.providerType ?? 'unknown',
    providerName: overrides.providerName ?? tool.providerName ?? 'unknown',
    displayName,
    name: displayName,
    description,
    createdAt,
    tags: tagsWithManaged,
    icon: overrides.icon ?? getToolTypeIcon(tool),
  } as ExtendedToolListItem;

  return merged;
};

type DetailsFormData = {
  name: string;
  shortDescription: string;
  description: string;
  category: string;
  desktopAppleBundleId: string;
};

type ToolFieldChangeHandler = <K extends keyof ToolFormState>(
  field: K,
  value: ToolFormState[K]
) => void;

const prettyJson = (value: unknown) => {
  try {
    return JSON.stringify(value, null, 2);
  } catch (error) {
    console.error('Failed to stringify tool enhancement payload', error, value);
    return String(value);
  }
};

const parseJsonMaybe = (value?: string) => {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
};

const buildDefaultToolName = () => {
  const now = new Date();
  const date = now.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
  const time = now.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `New Tool ${date} ${time}`;
};

interface ToolEnhancementPromptArgs {
  tool: ExtendedToolListItem;
  details: DetailsFormData;
  formState: ToolFormState | null;
  meta: ToolMetaInfo | null;
  userQuery?: string;
}

const buildToolSnapshot = ({ tool, details, formState, meta }: ToolEnhancementPromptArgs) => {
  const inputSchemaCandidate = formState?.inputSchemaText
    ? parseJsonMaybe(formState.inputSchemaText)
    : null;
  const outputSchemaCandidate = formState?.outputSchemaText
    ? parseJsonMaybe(formState.outputSchemaText)
    : null;
  const testCasesCandidate = formState?.testCasesText
    ? parseJsonMaybe(formState.testCasesText)
    : null;

  const snapshot = {
    toolId: tool.id,
    isCustom: tool.isCustom ?? false,
    original: {
      name: tool.displayName || tool.name,
      shortDescription: tool.shortDescription,
      description: tool.description,
      category: tool.categories?.[0],
      providerId: tool.providerId,
      type: tool.type,
      body: tool.body,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
      testCases: tool.testCases,
      metadata: tool.metadata,
    },
    currentDraft: {
      name: details.name,
      shortDescription: details.shortDescription,
      description: details.description,
      category: details.category,
      type: formState?.type ?? tool.type,
      language: formState?.language,
      setup: formState?.setup,
      codeFilePath: formState?.codeFilePath || meta?.codeFilePath || tool.codeFilePath,
      maxTimeout: formState?.maxTimeout,
      inputSchema: inputSchemaCandidate ?? tool.inputSchema ?? null,
      outputSchema: outputSchemaCandidate ?? tool.outputSchema ?? null,
      testCases: testCasesCandidate ?? tool.testCases ?? null,
    },
    meta: meta?.metadata,
    timestamps: {
      createdAt: meta?.createdAt || tool.createdAt,
      updatedAt: meta?.updatedAt,
    },
  };
  const storagePath = snapshot.meta?.storagePath || (snapshot.meta as any)?.storagePath || null;
  const entryPointCandidate =
    snapshot.meta?.entryPoint ||
    (snapshot.currentDraft.codeFilePath ? snapshot.currentDraft.codeFilePath : null);

  const implementationPaths: string[] = [];
  if (storagePath) {
    const basePath = `~/.aglit-ai/tools/${storagePath}`;
    if (entryPointCandidate) {
      implementationPaths.push(`${basePath}/${entryPointCandidate}`);
    }
    implementationPaths.push(`${basePath}/metadata.json`);
  }

  return { snapshot, implementationPaths };
};

interface DetailsTabContentProps {
  item: ExtendedToolListItem;
  detailsFormData: DetailsFormData;
  onDetailsChange: React.Dispatch<React.SetStateAction<DetailsFormData>>;
  formState?: ToolFormState | null;
  onFormChange?: ToolFieldChangeHandler;
}

const DetailsTabContent = ({
  item,
  detailsFormData,
  onDetailsChange,
  formState,
  onFormChange,
}: DetailsTabContentProps) => {
  const { t } = useTypedTranslation();
  const syncFieldChange = useCallback(
    (field: keyof DetailsFormData, value: string) => {
      onDetailsChange(prev => ({ ...prev, [field]: value }));

      if (!onFormChange || !formState || !item.isCustom) return;

      if (field === 'name' || field === 'description' || field === 'category') {
        onFormChange(field as keyof ToolFormState, value as ToolFormState[keyof ToolFormState]);
      }
    },
    [onDetailsChange, onFormChange, formState, item.isCustom]
  );

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title={t('toolManagement.toolOverview')}
        description={t('toolManagement.detailForm.overviewDescription')}
      >
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
              {t('toolManagement.detailForm.fields.toolName')}{' '}
              <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
              value={detailsFormData.name}
              onChange={e => syncFieldChange('name', e.target.value)}
              disabled={item.isDefault}
              placeholder={t('toolManagement.detailForm.placeholders.toolName')}
              required
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
              {t('toolManagement.detailForm.fields.shortDescription')}
            </label>
            <input
              type="text"
              className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
              value={detailsFormData.shortDescription}
              onChange={e => syncFieldChange('shortDescription', e.target.value)}
              disabled={item.isDefault}
              placeholder={t('toolManagement.briefSummary')}
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
              {t('toolManagement.detailForm.fields.category')}{' '}
              <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
              value={detailsFormData.category}
              onChange={e => syncFieldChange('category', e.target.value)}
              disabled={item.isDefault}
              placeholder={t('toolManagement.detailForm.placeholders.category')}
              required
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-slate-400">
              {t('toolManagement.detailForm.fields.desktopApp')}
            </label>
            <input
              type="text"
              className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
              value={detailsFormData.desktopAppleBundleId}
              onChange={e => syncFieldChange('desktopAppleBundleId', e.target.value)}
              disabled={item.isDefault}
              placeholder={t('toolManagement.detailForm.placeholders.desktopApp')}
            />
            <p className="mt-1 text-xs text-slate-400">
              {t('toolManagement.detailForm.desktopAppHint')}
            </p>
          </div>
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title={t('toolManagement.description')}
        description={t('toolManagement.detailForm.descriptionHelp')}
      >
        <textarea
          className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-3 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:bg-slate-900/40 disabled:text-slate-500 disabled:opacity-60 disabled:cursor-not-allowed"
          value={detailsFormData.description}
          onChange={e => syncFieldChange('description', e.target.value)}
          disabled={item.isDefault}
          rows={6}
          placeholder={t('toolManagement.detailForm.placeholders.description')}
          required
        />
      </DetailSectionCard>
    </div>
  );
};

interface SchemaTabContentProps {
  item: ExtendedToolListItem;
  formState: ToolFormState | null;
  onFormChange: ToolFieldChangeHandler;
}

const InputTabContent = React.memo(({ item, formState, onFormChange }: SchemaTabContentProps) => (
  <InputParametersTab tool={item} formState={formState} onFormChange={onFormChange} />
));
InputTabContent.displayName = 'InputTabContent';

const OutputTabContent = React.memo(({ item, formState, onFormChange }: SchemaTabContentProps) => (
  <OutputStructureTab tool={item} formState={formState} onFormChange={onFormChange} />
));
OutputTabContent.displayName = 'OutputTabContent';

interface SecurityTabContentProps {
  selectedTool: ExtendedToolListItem;
  formState: ToolFormState | null;
  onFormChange: ToolFieldChangeHandler;
  onOpenBrowserProfiles: () => void;
  onOpenTerminalProfiles: () => void;
}

const SecurityTabContent = React.memo(
  ({
    selectedTool,
    formState,
    onFormChange,
    onOpenBrowserProfiles: _onOpenBrowserProfiles,
    onOpenTerminalProfiles,
  }: SecurityTabContentProps) => {
    const { t } = useTypedTranslation();
    const [terminalProfiles, setTerminalProfiles] = useState<ShellProfileSummary[]>([]);
    const [terminalLoading, setTerminalLoading] = useState(false);
    const [terminalError, setTerminalError] = useState<string | null>(null);

    useEffect(() => {
      if (!formState) {
        setTerminalProfiles([]);
        setTerminalError(null);
        setTerminalLoading(false);
        return;
      }

      let cancelled = false;
      setTerminalLoading(true);
      setTerminalError(null);

      void (async () => {
        try {
          const result = await p1_profileTools.profile(
            { profile: 'terminal', action: 'list' as const },
            'UI: List terminal profiles for tool security'
          );

          if (cancelled) return;

          const listData = result.data as
            | {
                profiles?: Array<{
                  id: string;
                  name: string;
                  description?: string;
                  settings?: { metadata?: { categories?: string[] } };
                }>;
              }
            | undefined;
          if (!result.success || !listData?.profiles) {
            throw new Error(result.error || 'Failed to list terminal profiles');
          }

          const profiles = listData.profiles.map(profile => ({
            id: profile.id,
            name: profile.name,
            description: profile.description ?? '',
            categories: (profile.settings?.metadata?.categories as string[]) ?? [],
          }));

          profiles.sort((a, b) => a.name.localeCompare(b.name));
          setTerminalProfiles(profiles);
        } catch (error) {
          if (!cancelled) {
            console.error('Failed to load container profiles:', error);
            setTerminalError(t('toolManagement.securityTab.loadContainerProfilesFailed'));
            setTerminalProfiles([]);
          }
        } finally {
          if (!cancelled) {
            setTerminalLoading(false);
          }
        }
      })();

      return () => {
        cancelled = true;
      };
    }, [formState, selectedTool.id, t]);

    if (!formState) {
      return (
        <div className="space-y-4 py-6 text-sm text-slate-400">
          {t('toolManagement.securityTab.unavailableForNonCustom')}
        </div>
      );
    }

    // All custom tools are shell scripts - only show terminal/container profile selector
    return (
      <div className="space-y-6 py-6">
        <DetailSectionCard
          title={t('toolManagement.containerProfile')}
          description={t('toolManagement.securityTab.containerProfileDescription')}
        >
          <div className="space-y-3">
            {terminalError ? (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
                {terminalError}
              </div>
            ) : null}

            {terminalLoading ? (
              <div className="text-sm text-slate-400">
                {t('toolManagement.loadingContainerProfiles')}
              </div>
            ) : terminalProfiles.length > 0 ? (
              <select
                className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
                value={formState.terminalProfileId}
                onChange={event => onFormChange('terminalProfileId', event.target.value)}
              >
                <option value="">{t('toolManagement.securityTab.useAgentDefault')}</option>
                {terminalProfiles.map(profile => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name}
                  </option>
                ))}
              </select>
            ) : (
              <div className="rounded-xl border border-slate-800 bg-slate-900/40 px-4 py-3 text-sm text-slate-400">
                {t('toolManagement.securityTab.noContainerProfiles')}{' '}
                {t('toolManagement.securityTab.noContainerProfilesHint')}
              </div>
            )}

            <div>
              <GradientButton variant="secondary" size="sm" onClick={onOpenTerminalProfiles}>
                {t('toolManagement.securityTab.manageContainerProfiles')}
              </GradientButton>
            </div>
          </div>
        </DetailSectionCard>
      </div>
    );
  }
);
SecurityTabContent.displayName = 'SecurityTabContent';

const VersionsTabContent = React.memo(({ item }: { item: ExtendedToolListItem }) => (
  <VersionsTab tool={item} />
));
VersionsTabContent.displayName = 'VersionsTabContent';

// Default filter is always 'all' - type-based filtering is done dynamically
const mapCategoryToFilter = (_category: ToolsPageCategory): ToolFilter => 'all';

/**
 * Determines which page category a tool belongs to:
 * - 'mcp': Third-party MCP integrations
 * - 'custom': User-created script-based tools (local provider)
 * - 'builtin': Pre-built first-party tools (p1 provider)
 */
const getToolPageCategory = (tool: ToolListItem): Exclude<ToolsPageCategory, 'all'> => {
  const providerType = (tool.providerType ?? '').toLowerCase();
  const providerId = (tool.providerId ?? '').toLowerCase();
  const toolId = (tool.id ?? '').toLowerCase();

  const categories = new Set(
    Array.isArray(tool.categories)
      ? tool.categories
          .map(category => (category ? String(category) : ''))
          .filter(Boolean)
          .map(category => category.toLowerCase())
      : []
  );

  // MCP tools (third-party integrations)
  if (
    providerType === 'p3' ||
    providerId.startsWith('mcp-3p:') ||
    providerId.startsWith('mcp:') ||
    providerId.includes('mcp-provider') ||
    toolId.startsWith('p3_') ||
    toolId.includes('mcp__') ||
    categories.has('mcp') ||
    categories.has('mcps')
  ) {
    return 'mcp';
  }

  // Custom tools (user-created, local provider)
  if (tool.isCustom || providerType === 'local') {
    return 'custom';
  }

  // Built-in tools (first-party)
  return 'builtin';
};

/**
 * Determines the type tag for a built-in tool (Browser, App, or Terminal).
 * This is used for filtering and display within the Built In tools page.
 */
const getToolTypeTag = (tool: ToolListItem): ToolTypeTag => {
  const providerType = (tool.providerType ?? '').toLowerCase();
  const providerName = (tool.providerName ?? '').toLowerCase();
  const providerId = (tool.providerId ?? '').toLowerCase();
  const toolId = (tool.id ?? '').toLowerCase();
  const type = (tool.type ?? '').toLowerCase();
  const providerKey = getFirstPartyProviderKey(tool) ?? providerName;

  const categories = new Set(
    Array.isArray(tool.categories)
      ? tool.categories
          .map(category => (category ? String(category) : ''))
          .filter(Boolean)
          .map(category => category.toLowerCase())
      : []
  );

  // Check local provider categories
  if (providerType === 'local') {
    if (providerName === 'browser' || categories.has('browser')) {
      return 'Browser';
    }
    if (
      providerName === 'shell' ||
      providerName === 'terminal' ||
      categories.has('shell') ||
      categories.has('terminal')
    ) {
      return 'Terminal';
    }
    if (
      providerName === 'app' ||
      providerName === 'desktop' ||
      categories.has('app') ||
      categories.has('desktop')
    ) {
      return 'App';
    }
  }

  // Check first-party provider mappings
  if (providerType === 'p1') {
    if (providerKey && FIRST_PARTY_BROWSER_PROVIDERS.has(providerKey)) {
      return 'Browser';
    }
    if (providerKey && FIRST_PARTY_SHELL_PROVIDERS.has(providerKey)) {
      return 'Terminal';
    }
    if (
      providerKey &&
      (FIRST_PARTY_APP_PROVIDERS.has(providerKey) || SYSTEM_FIRST_PARTY_PROVIDERS.has(providerKey))
    ) {
      return 'App';
    }
  }

  // Category-based detection
  if (categories.has('browser')) {
    return 'Browser';
  }

  if (categories.has('shell') || categories.has('terminal')) {
    return 'Terminal';
  }

  if (categories.has('app') || categories.has('desktop')) {
    return 'App';
  }

  // ID/type-based detection
  if (type === 'browser' || providerId.includes('browser') || toolId.includes('browser')) {
    return 'Browser';
  }

  if (
    providerId.includes('terminal') ||
    providerId.includes('shell') ||
    toolId.includes('terminal') ||
    toolId.includes('shell')
  ) {
    return 'Terminal';
  }

  if (
    providerId.includes('desktop') ||
    providerId.includes('app') ||
    toolId.includes('desktop') ||
    toolId.includes('app')
  ) {
    return 'App';
  }

  // Default fallback based on tool categories
  if (tool.categories && tool.categories.length > 0) {
    return normalizeToToolTypeTag(tool.categories[0]);
  }

  return 'App';
};

/**
 * Extract available operations from a tool's inputSchema.
 * Returns the action enum values if available, otherwise an empty array.
 */
const getToolOperations = (tool: ToolListItem): string[] => {
  const inputSchema = tool.inputSchema;
  if (!inputSchema || typeof inputSchema !== 'object') {
    return [];
  }

  const actionProperty = inputSchema.properties?.action;
  if (!actionProperty || !Array.isArray(actionProperty.enum)) {
    return [];
  }

  return actionProperty.enum.filter((op: unknown): op is string => typeof op === 'string');
};

/**
 * Format an operation name for display (e.g., "execute_javascript" -> "Execute JavaScript")
 */
const formatOperationName = (op: string): string => {
  return op
    .split('_')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
};

// All custom tools are shell scripts
const mapFormTypeToStorageType = (_type: CustomToolType): 'script' => {
  return 'script';
};

const buildSavePayload = (
  form: ToolFormState,
  inputSchema: any,
  outputSchema: any,
  testCases: any[] | undefined,
  maxTimeout: number | undefined,
  existingId: string | null | undefined,
  providerId: string | undefined,
  displayNameOverride?: string
): components['schemas']['CreateToolRequest'] => {
  const formType: CustomToolType = form.type;
  const storageType = mapFormTypeToStorageType(formType);
  const provider = providerId ?? 'custom';
  const displayName = normalizeDisplayName(displayNameOverride ?? form.name);

  const baseTool: any = {
    id: existingId || undefined,
    name: displayName,
    displayName,
    description: form.description.trim(),
    categories: [form.category.trim() || 'Desktop'],
    inputSchema,
    outputSchema,
    type: storageType,
    providerId: provider,
  };

  // All custom tools are shell scripts (main.sh)
  baseTool.body = {
    kind: 'code' as const,
    filePath: form.codeFilePath.trim(),
    language: form.language.trim() || 'bash',
    documentation: form.setup.trim(),
    maxTimeout,
  };

  if (form.terminalProfileId.trim()) {
    baseTool.security = { terminalProfileId: form.terminalProfileId.trim() };
  }

  return {
    tool: baseTool,
    testCases: testCases || [],
  };
};

interface ToolsCategoryPageProps {
  category: ToolsPageCategory;
}

function ToolsCategoryPage({ category }: ToolsCategoryPageProps) {
  const { t } = useTypedTranslation();
  const toast = useToast();
  const { data: agents = [] } = useAgents();
  const isMcpCategory = category === 'mcp';
  const isBuiltinCategory = category === 'builtin';
  const isCustomCategory = category === 'custom';
  const activeWorkspaceAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const [tools, setTools] = useState<ExtendedToolListItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ToolFilter>(() => mapCategoryToFilter(category));
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedToolId, setSelectedToolId] = useState<string | null>(null);
  const [formState, setFormState] = useState<ToolFormState | null>(null);
  const [initialFormState, setInitialFormState] = useState<ToolFormState | null>(null);
  const [currentMeta, setCurrentMeta] = useState<ToolMetaInfo | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [_saveError, setSaveError] = useState<string | null>(null);
  const [_validationErrors, setValidationErrors] = useState<ToolFormErrors>({});
  const [_testResult, setTestResult] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [isTestModalOpen, setIsTestModalOpen] = useState(false);
  const [isMcpSettingsOpen, setIsMcpSettingsOpen] = useState(false);
  const [isDocumentationOpen, setIsDocumentationOpen] = useState(false);
  const [isMetricsDialogOpen, setIsMetricsDialogOpen] = useState(false);
  const [documentationSection, setDocumentationSection] = useState<ToolDocumentationSection | null>(
    null
  );
  const defaultBuilderContextId = useMemo<RootAgentContextId>(() => {
    if (category === 'builtin') {
      return ROOT_AGENT_CONTEXT_IDS.toolBuilderBrowser;
    }
    if (category === 'custom') {
      return ROOT_AGENT_CONTEXT_IDS.toolBuilderShell;
    }
    if (category === 'mcp') {
      return ROOT_AGENT_CONTEXT_IDS.toolBuilderMcp;
    }
    return ROOT_AGENT_CONTEXT_IDS.toolBuilderApp;
  }, [category]);
  const [builderContextId, setBuilderContextId] =
    useState<RootAgentContextId>(defaultBuilderContextId);
  const documentationSectionId = getDocumentationSection(category);
  useEffect(() => {
    setBuilderContextId(defaultBuilderContextId);
  }, [defaultBuilderContextId]);
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const pendingNavigation = useSessionNavigationStore(state => state.pendingRequest);
  const consumeNavigation = useSessionNavigationStore(state => state.consumeNavigation);
  const requestProfileNavigation = useProfileNavigationStore(state => state.requestNavigation);
  const setGlobalView = usePageStore(state => state.setCurrentView);
  const storeToolIdToOpen = usePageStore(state => state.toolPageToolId);
  const setStoreToolIdToOpen = usePageStore(state => state.setToolPageToolId);
  const toolSessionIdsRef = useRef<Record<string, string>>({});
  const quickCreateOverridesRef = useRef<{
    name?: string;
    description?: string;
    terminalProfileId?: string | null;
  } | null>(null);

  const persistToolSessionIds = useCallback(() => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      window.localStorage.setItem(
        TOOL_SESSION_STORAGE_KEY,
        JSON.stringify(toolSessionIdsRef.current)
      );
    } catch {
      // Ignore localStorage errors
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      const stored = window.localStorage.getItem(TOOL_SESSION_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && typeof parsed === 'object') {
          toolSessionIdsRef.current = parsed as Record<string, string>;
        }
      }
    } catch {
      // Ignore localStorage errors
    }
  }, []);

  const ensureToolSessionId = useCallback(
    (toolId: string, preferredId?: string | null): string => {
      if (!toolId) {
        return generateSessionId();
      }
      const existing = toolSessionIdsRef.current[toolId];
      const normalizedPreferred =
        typeof preferredId === 'string' && preferredId.trim().length > 0
          ? preferredId.trim()
          : undefined;
      if (normalizedPreferred && normalizedPreferred !== existing) {
        toolSessionIdsRef.current[toolId] = normalizedPreferred;
        persistToolSessionIds();
        return normalizedPreferred;
      }
      if (existing) {
        return existing;
      }
      const newId = normalizedPreferred ?? generateSessionId();
      toolSessionIdsRef.current[toolId] = newId;
      persistToolSessionIds();
      return newId;
    },
    [persistToolSessionIds]
  );

  const getToolSessionId = useCallback(
    (tool: ToolListItem | ExtendedToolListItem | null | undefined): string => {
      if (!tool?.id) {
        return generateSessionId();
      }
      const metadataSessionId =
        tool.metadata && typeof tool.metadata === 'object'
          ? ((tool.metadata as Record<string, any>).sessionId as string | undefined)
          : undefined;
      return ensureToolSessionId(tool.id, metadataSessionId);
    },
    [ensureToolSessionId]
  );

  useEffect(() => {
    tools.forEach(tool => {
      void getToolSessionId(tool);
    });
  }, [tools, getToolSessionId]);

  const getBuilderCategoryForTool = useCallback(
    (tool?: ToolListItem | ExtendedToolListItem | null): 'builtin' | 'custom' | 'mcp' => {
      if (isBuiltinCategory) return 'builtin';
      if (isCustomCategory) return 'custom';
      if (isMcpCategory) return 'mcp';
      if (tool) {
        const pageCategory = getToolPageCategory(tool);
        return pageCategory;
      }
      return 'builtin';
    },
    [isBuiltinCategory, isCustomCategory, isMcpCategory]
  );

  const [implementationReloadToken, setImplementationReloadToken] = useState(0);
  const [isImplementationLoading, setIsImplementationLoading] = useState(false);
  const [implementationLoadError, setImplementationLoadError] = useState<string | null>(null);
  const lastImplementationSignatureRef = useRef<string>('');
  const lastReloadTokenRef = useRef<number>(-1);

  useEffect(() => {
    const mappedFilter = mapCategoryToFilter(category);
    setFilter(mappedFilter);
  }, [category]);

  const requestImplementationReload = useCallback(() => {
    setImplementationReloadToken(prev => prev + 1);
  }, []);

  useEffect(() => {
    lastImplementationSignatureRef.current = '';
    lastReloadTokenRef.current = -1;
  }, [selectedToolId]);

  // Details form state (similar to AgentsPage)
  const [detailsSaveStatus, setDetailsSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [detailsFormData, setDetailsFormData] = useState<DetailsFormData>({
    name: '',
    shortDescription: '',
    description: '',
    category: '',
    desktopAppleBundleId: '',
  });

  const selectedTool = useMemo(
    () => tools.find(tool => tool.id === selectedToolId) || null,
    [tools, selectedToolId]
  );
  const isSelectedToolManaged = useMemo(
    () => (selectedTool ? resolveManagedToolBadges(selectedTool).length > 0 : false),
    [selectedTool]
  );

  const agentsUsingSelectedTool = useMemo(() => {
    if (!selectedTool) {
      return [];
    }
    const toolId = selectedTool.id;
    return agents.filter(agent => Array.isArray(agent.toolIds) && agent.toolIds.includes(toolId));
  }, [agents, selectedTool]);

  const toolSessionContext = useMemo(() => {
    if (!selectedTool) {
      return null;
    }
    try {
      const builderCategory = getBuilderCategoryForTool(selectedTool);
      const { snapshot } = buildToolSnapshot({
        tool: selectedTool,
        details: detailsFormData,
        formState,
        meta: currentMeta,
      });
      const contextPayload = {
        description:
          'Current tool configuration snapshot for the builder session. Treat this as the canonical source when suggesting updates.',
        builderCategory,
        toolId: selectedTool.id,
        toolName: selectedTool.displayName || selectedTool.name,
        snapshot,
      };
      return [
        'Session context: this is the current tool configuration the user is editing. Use it as the reference when proposing changes.',
        prettyJson(contextPayload),
      ].join('\n\n');
    } catch {
      return null;
    }
  }, [selectedTool, detailsFormData, formState, currentMeta, getBuilderCategoryForTool]);

  const openToolBuilderOverlay = useCallback(
    (
      contextPayload: ReturnType<typeof resolveRootAgentContext>,
      options?: {
        sessionId?: string | null;
        summonMessage?: string;
        skipIntroPhrase?: boolean;
      }
    ): boolean => {
      const electronAPI = (
        window as {
          electronAPI?: {
            avatarMode?: {
              enable: (
                agent: string,
                session: string | null,
                mode: 'text' | 'voice',
                data?: {
                  examplePhraseTagFilter?: string | string[];
                  sessionContext?: string | null;
                  skipMinimize?: boolean;
                  summonMessage?: string;
                  skipIntroPhrase?: boolean;
                }
              ) => Promise<{ success: boolean }>;
            };
          };
        }
      ).electronAPI;
      if (!electronAPI?.avatarMode?.enable) {
        return false;
      }
      void electronAPI.avatarMode.enable(ROOT_AGENT_ID, options?.sessionId ?? null, 'text', {
        examplePhraseTagFilter: contextPayload.examplePhraseTagFilter ?? undefined,
        sessionContext: contextPayload.sessionContext ?? null,
        skipMinimize: true,
        summonMessage: options?.summonMessage,
        skipIntroPhrase: options?.skipIntroPhrase,
      });
      return true;
    },
    []
  );

  useEffect(() => {
    if (!pendingNavigation) {
      return;
    }

    const contextPayload = resolveRootAgentContext(builderContextId, toolSessionContext);
    const opened = openToolBuilderOverlay(contextPayload, {
      sessionId: pendingNavigation.session?.id ?? null,
    });
    if (!opened) {
      toast.error(t('toolManagement.builderSessionFailed'));
    }
    consumeNavigation();
  }, [
    builderContextId,
    consumeNavigation,
    openToolBuilderOverlay,
    pendingNavigation,
    t,
    toast,
    toolSessionContext,
  ]);

  useEffect(() => {
    const target = storeToolIdToOpen;
    if (!target) {
      return;
    }
    setSelectedToolId(target);
    // Clear global request once applied to avoid re-triggering on next mount
    setStoreToolIdToOpen(null);
  }, [storeToolIdToOpen, setStoreToolIdToOpen]);

  useEffect(() => {
    if (!selectedToolId) {
      return;
    }

    const selectedTool = tools.find(tool => tool.id === selectedToolId);
    if (!selectedTool || !selectedTool.isCustom || !formState) {
      return;
    }

    const path = formState.codeFilePath?.trim();
    if (!path) {
      return;
    }

    const signature = `${selectedTool.id}|${path}|${formState.type}`;
    const currentContent = formState.implementationContent;

    if (
      signature === lastImplementationSignatureRef.current &&
      implementationReloadToken === lastReloadTokenRef.current &&
      currentContent &&
      currentContent.trim()
    ) {
      return;
    }

    let cancelled = false;
    setIsImplementationLoading(true);
    setImplementationLoadError(null);

    (async () => {
      try {
        const toolStoragePath = resolveToolStoragePath(currentMeta, selectedTool.id);
        const filePath = `~/.aglit-ai/tools/${toolStoragePath}/${path}`;
        const response = await executeTool({
          toolName: 'p1_file',
          args: {
            action: 'view',
            file_path: filePath,
          },
          x_aglit_ai_tool_reason: 'UI: Read tool implementation file',
        });

        if (cancelled) return;

        if (!response.success) {
          throw new Error(
            response.error || t('toolManagement.implementation.loadImplementationFailed')
          );
        }

        let content = typeof response.data?.content === 'string' ? response.data.content : '';
        if (!content.trim()) {
          content = SHELL_TEMPLATE;
        }

        setFormState(prev => (prev ? { ...prev, implementationContent: content } : prev));
        setInitialFormState(prev => (prev ? { ...prev, implementationContent: content } : prev));

        lastImplementationSignatureRef.current = signature;
        lastReloadTokenRef.current = implementationReloadToken;
        setImplementationLoadError(null);
      } catch (error) {
        if (cancelled) return;
        const message =
          error instanceof Error
            ? error.message
            : t('toolManagement.implementation.loadImplementationFailed');
        const isMissingFile = /404|not found/i.test(message);

        if (isMissingFile) {
          setFormState(prev => (prev ? { ...prev, implementationContent: SHELL_TEMPLATE } : prev));
          setInitialFormState(prev =>
            prev ? { ...prev, implementationContent: SHELL_TEMPLATE } : prev
          );
          lastImplementationSignatureRef.current = signature;
          lastReloadTokenRef.current = implementationReloadToken;
          setImplementationLoadError(null);
        } else {
          setImplementationLoadError(message);
        }
      } finally {
        if (!cancelled) {
          setIsImplementationLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    selectedToolId,
    tools,
    currentMeta,
    formState?.codeFilePath,
    formState?.type,
    formState?.implementationContent,
    implementationReloadToken,
    setFormState,
    setInitialFormState,
    t,
  ]);

  const implementationTabRenderer = useCallback(
    ({ item, formState, onFormChange }: SchemaTabContentProps) => (
      <ImplementationTab
        tool={item}
        formState={formState}
        onFormChange={onFormChange}
        onReload={requestImplementationReload}
        isLoading={isImplementationLoading}
        loadError={implementationLoadError}
      />
    ),
    [requestImplementationReload, isImplementationLoading, implementationLoadError]
  );

  const loadAllTools = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const result = await executeTool({
        toolName: 'p1_tool',
        args: { action: 'list' },
        x_aglit_ai_tool_reason: 'UI: List tools',
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || t('toolManagement.loadToolsFailed'));
      }

      const builtinTools: ExtendedToolListItem[] = (result.data.tools ?? []).map(tool =>
        createExtendedTool(
          ToolBuilderService.mapBuiltinTool(tool),
          {
            createdAt: tool.createdAt || new Date().toISOString(),
            isActive: false,
            isCustom: false,
            isDefault: true, // Built-in tools are default tools
            tags: [],
          },
          tool.createdAt || new Date().toISOString()
        )
      );
      const customTools: ExtendedToolListItem[] = (result.data.customTools ?? []).map(entry =>
        createExtendedTool(
          ToolBuilderService.mapCustomTool(entry as unknown as CustomToolApiModel),
          {
            createdAt: entry.createdAt || new Date().toISOString(),
            isActive: false,
            isCustom: true,
            isDefault: false, // Custom tools are not default
            tags: [],
          },
          entry.createdAt || new Date().toISOString()
        )
      );

      const combined = [...customTools, ...builtinTools].sort(ToolBuilderService.sortTools);
      const managedNames = new Set(
        combined
          .filter(tool => resolveManagedToolBadges(tool).length > 0)
          .map(tool => stripImportedPrefix(tool.displayName || tool.name).toLowerCase())
      );
      const dedupedCombined = combined.filter(tool => {
        const normalizedName = stripImportedPrefix(tool.displayName || tool.name).toLowerCase();
        const isManaged = resolveManagedToolBadges(tool).length > 0;
        const isLegacy = hasImportedPrefix(tool.displayName || tool.name) && !isManaged;
        return !(isLegacy && managedNames.has(normalizedName));
      });

      setTools(dedupedCombined);
      setLoading(false);

      // Clear selection if it no longer exists, but don't auto-select
      setSelectedToolId(prev => {
        if (prev && dedupedCombined.some(tool => tool.id === prev)) {
          return prev;
        }
        return null;
      });
    } catch (loadError) {
      console.error('Failed to load tools:', loadError);
      setLoading(false);
      setError(t('toolManagement.loadToolsFailed'));
      setTools([]);
    }
  }, [t]);

  useEffect(() => {
    void loadAllTools();
  }, [loadAllTools]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleToolsUpdated = () => {
      setTimeout(() => {
        void loadAllTools();
      }, 250);
    };

    window.addEventListener('builder:tools-updated', handleToolsUpdated);
    return () => {
      window.removeEventListener('builder:tools-updated', handleToolsUpdated);
    };
  }, [loadAllTools]);

  useEffect(() => {
    if (!selectedTool) {
      setFormState(null);
      setInitialFormState(null);
      setCurrentMeta(null);
      setValidationErrors({});
      setTestResult(null);
      setIsTesting(false);
      setDetailsFormData({
        name: '',
        shortDescription: '',
        description: '',
        category: '',
        desktopAppleBundleId: '',
      });
      setDetailsSaveStatus('idle');
      return;
    }

    // Initialize details form data
    setDetailsFormData({
      name: selectedTool.displayName || selectedTool.name || '',
      shortDescription: selectedTool.shortDescription || '',
      description: selectedTool.description || '',
      category: selectedTool.categories?.[0] || '',
      desktopAppleBundleId: selectedTool.desktopAppleBundleId || '',
    });
    setDetailsSaveStatus('idle');

    if (selectedTool.isCustom) {
      const { form, meta } = ToolBuilderService.toolToFormState(selectedTool);
      let activeForm: ToolFormState = form;

      if (typeof window !== 'undefined') {
        const pendingSecurity = (window as any).__aglitPendingToolSecurity;
        const now = Date.now();
        const maxAgeMs = 5 * 60 * 1000;

        if (pendingSecurity && typeof pendingSecurity === 'object') {
          const timestamp =
            typeof pendingSecurity.timestamp === 'number' ? pendingSecurity.timestamp : 0;
          if (now - timestamp < maxAgeMs) {
            // Apply pending terminal profile if available
            if (pendingSecurity.terminalProfileId && !form.terminalProfileId) {
              activeForm = { ...form, terminalProfileId: pendingSecurity.terminalProfileId };
            }
          }

          delete (window as any).__aglitPendingToolSecurity;
        }
      }

      setFormState(activeForm);
      setInitialFormState(form);
      setCurrentMeta(meta);
      setValidationErrors({});
      setTestResult(null);
      setIsTesting(false);
      setSaveStatus('idle');
      setSaveError(null);
    } else {
      setFormState(null);
      setInitialFormState(null);
      setCurrentMeta(null);
      setValidationErrors({});
      setTestResult(null);
      setIsTesting(false);
      setSaveStatus('idle');
      setSaveError(null);
    }
  }, [selectedTool]);

  useEffect(() => {
    if (saveStatus === 'saved') {
      const timeout = setTimeout(() => setSaveStatus('idle'), 2000);
      return () => clearTimeout(timeout);
    }
    return undefined;
  }, [saveStatus]);

  const dedupedTools = useMemo(() => {
    const seen = new Set<string>();
    const result: ExtendedToolListItem[] = [];
    const activeReferenceId = activeWorkspaceAccess?.workspaceId || null;

    for (const tool of tools) {
      if (isSystemTool(tool)) {
        continue;
      }
      if (activeReferenceId) {
        const managedReferenceId = getManagedToolReferenceId(tool);
        if (managedReferenceId !== activeReferenceId) {
          continue;
        }
      }
      const dedupeKey = tool.id ?? `${tool.providerId ?? 'unknown'}::${tool.name ?? ''}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      result.push(tool);
    }

    return result;
  }, [activeWorkspaceAccess?.workspaceId, tools]);

  const filteredTools = useMemo(() => {
    let filtered = [...dedupedTools];

    // Filter by page category (builtin, custom, mcp)
    if (category !== 'all') {
      filtered = filtered.filter(tool => getToolPageCategory(tool) === category);
    }

    // Apply sub-filters (type tags for builtin, or other filters)
    if (filter !== 'all') {
      if (BUILTIN_TOOL_TYPE_FILTERS.has(filter)) {
        // Filter by tool type tag (Browser, App, Terminal) - for builtin page
        filtered = filtered.filter(tool => getToolTypeTag(tool) === filter);
      } else {
        // Other category-based filters
        filtered = filtered.filter(tool => tool.categories?.includes(filter));
      }
    }

    // Search filter
    const query = searchQuery.trim().toLowerCase();
    if (query) {
      filtered = filtered.filter(tool => {
        const displayName = tool.displayName || tool.name;
        const haystack = [
          displayName,
          tool.description,
          tool.categories?.join(' '),
          tool.providerId,
          tool.name,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return haystack.includes(query);
      });
    }

    return filtered;
  }, [dedupedTools, category, filter, searchQuery]);

  const mcpServers = useMemo(() => {
    if (!isMcpCategory) {
      return [] as McpServerListItem[];
    }

    const servers = new Map<string, McpServerListItem>();

    // filteredTools already contains only MCP tools when isMcpCategory is true
    filteredTools.forEach(tool => {
      const providerId = tool.providerId || 'mcp:unknown';
      const serverId = providerId;
      const createdAt = tool.createdAt || new Date().toISOString();
      const existing = servers.get(serverId);

      if (!existing) {
        servers.set(serverId, {
          id: serverId,
          name: formatProviderLabel(providerId),
          description: `Provider ID: ${providerId}`,
          createdAt,
          providerId,
          toolCount: 1,
          tools: [tool],
        });
      } else {
        existing.toolCount += 1;
        existing.tools.push(tool);
        if (createdAt < existing.createdAt) {
          existing.createdAt = createdAt;
        }
      }
    });

    return Array.from(servers.values())
      .map(server => ({
        ...server,
        tools: server.tools.sort((a, b) =>
          (a.displayName || a.name).localeCompare(b.displayName || b.name)
        ),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [filteredTools, isMcpCategory]);

  // Clear server selection if it no longer exists, but don't auto-select
  useEffect(() => {
    if (!isMcpCategory) {
      setSelectedServerId(null);
      return;
    }

    if (selectedServerId && !mcpServers.some(server => server.id === selectedServerId)) {
      setSelectedServerId(null);
    }
  }, [isMcpCategory, mcpServers, selectedServerId]);

  // Group filtered tools by type tag (for Built In page) or just return flat list
  const groupedTools = useMemo(() => {
    const groups: Record<ToolTypeTag, ExtendedToolListItem[]> = {
      Browser: [],
      App: [],
      Terminal: [],
    };

    filteredTools.forEach(tool => {
      const typeTag = getToolTypeTag(tool);
      groups[typeTag].push(tool);
    });

    const sortedCategories = TOOL_TYPE_TAGS.filter(tag => groups[tag].length > 0);

    return { groups, sortedCategories };
  }, [filteredTools]);

  const sidebarSections = useMemo(() => {
    return groupedTools.sortedCategories.map(category => ({
      id: category,
      label: category,
      items: groupedTools.groups[category],
    }));
  }, [groupedTools]);

  const categoriesAndCounts = useMemo(() => {
    // Get tools for the current page category
    const pageTools =
      category === 'all'
        ? dedupedTools
        : dedupedTools.filter(tool => getToolPageCategory(tool) === category);

    if (category === 'builtin') {
      // For Built In page, show type tag filters (Browser, App, Terminal)
      const counts: Record<string, number> = {
        all: pageTools.length,
        Browser: 0,
        App: 0,
        Terminal: 0,
      };

      pageTools.forEach(tool => {
        const typeTag = getToolTypeTag(tool);
        counts[typeTag] = (counts[typeTag] ?? 0) + 1;
      });

      // Only show filters that have tools
      const filters = ['all', ...TOOL_TYPE_TAGS.filter(tag => counts[tag] > 0)];
      return { categories: filters, counts };
    }

    if (category === 'custom') {
      // For Custom page, just show all count (no sub-filters needed)
      const counts: Record<string, number> = {
        all: pageTools.length,
      };
      return { categories: ['all'], counts };
    }

    if (category === 'mcp') {
      // For MCP page, just show all count
      const counts: Record<string, number> = {
        all: pageTools.length,
      };
      return { categories: ['all'], counts };
    }

    // For 'all' category page (if used), show page category counts
    const counts: Record<string, number> = {
      all: dedupedTools.length,
      builtin: 0,
      custom: 0,
      mcp: 0,
    };

    dedupedTools.forEach(tool => {
      const pageCategory = getToolPageCategory(tool);
      counts[pageCategory] = (counts[pageCategory] ?? 0) + 1;
    });

    return { categories: ['all', 'builtin', 'custom', 'mcp'], counts };
  }, [category, dedupedTools]);

  const hasChanges = useMemo(() => {
    if (!formState || !initialFormState) return false;
    return JSON.stringify(formState) !== JSON.stringify(initialFormState);
  }, [formState, initialFormState]);

  // Check if details form has changes (similar to AgentsPage)
  const currentDetailsSnapshot = useMemo(() => {
    return JSON.stringify({
      name: detailsFormData.name || '',
      shortDescription: detailsFormData.shortDescription || '',
      description: detailsFormData.description || '',
      category: detailsFormData.category || '',
      desktopAppleBundleId: detailsFormData.desktopAppleBundleId || '',
    });
  }, [detailsFormData]);

  const savedDetailsSnapshot = useMemo(() => {
    if (!selectedTool) return null;
    return JSON.stringify({
      name: selectedTool.displayName || selectedTool.name || '',
      shortDescription: selectedTool.shortDescription || '',
      description: selectedTool.description || '',
      category: selectedTool.categories?.[0] || '',
      desktopAppleBundleId: selectedTool.desktopAppleBundleId || '',
    });
  }, [selectedTool]);

  const hasDetailsChanges = Boolean(
    savedDetailsSnapshot && currentDetailsSnapshot !== savedDetailsSnapshot
  );

  // Combined unsaved changes state
  const hasAnyUnsavedChanges = hasChanges || hasDetailsChanges || detailsSaveStatus === 'saving';

  useUnsavedChangesGuard(
    'tools-page',
    hasAnyUnsavedChanges,
    t('toolManagement.unsavedChangesPrompt')
  );

  const handleFieldChange: ToolFieldChangeHandler = useCallback(
    (field, value) => {
      setFormState(prev => (prev ? { ...prev, [field]: value } : prev));
      setValidationErrors(prevErrors => {
        if (!prevErrors[field]) return prevErrors;
        const next = { ...prevErrors };
        delete next[field];
        return next;
      });
      setSaveStatus(prevStatus => {
        if (prevStatus === 'error') {
          setSaveError(null);
          return 'idle';
        }
        return prevStatus;
      });
    },
    [setFormState, setValidationErrors, setSaveError]
  );

  const handleCreateTool = useCallback(async () => {
    // Create a new tool immediately with default values - no more drafts!
    const defaultCategory = resolveDefaultCategoryForPage(category);
    // Custom tools are always script-based ('code' type)
    const draftType: CustomToolType = 'code';
    const { form } = ToolBuilderService.createDraftTool(draftType, defaultCategory);
    const defaultName = buildDefaultToolName();
    form.name = defaultName;
    form.category = defaultCategory;

    const overrides = quickCreateOverridesRef.current;
    if (overrides) {
      if (typeof overrides.name === 'string' && overrides.name.trim().length > 0) {
        form.name = overrides.name.trim();
      }
      if (typeof overrides.description === 'string') {
        form.description = overrides.description;
      }
      if (overrides.terminalProfileId !== undefined) {
        form.terminalProfileId = overrides.terminalProfileId ?? '';
      }
      quickCreateOverridesRef.current = null;
    }

    const payload = buildSavePayload(
      form,
      { type: 'object', properties: {}, required: [] }, // Empty input schema
      { type: 'object', properties: {}, required: [] }, // Empty output schema
      [], // No test cases yet
      undefined, // No timeout yet
      null,
      'custom',
      form.name
    );

    try {
      // Immediately save to backend to get a real ID
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const createResult = await (executeTool as any)({
        toolName: 'p1_tool',
        args: { action: 'create', ...payload },
        x_aglit_ai_tool_reason: 'UI: Create tool',
      });
      const createData = createResult.data as { toolId?: string } | undefined;
      if (!createResult.success || !createData?.toolId) {
        throw new Error(createResult.error || 'Failed to create tool');
      }

      const data = await executeTool({
        toolName: 'p1_tool',
        args: { action: 'get' as const, toolId: createData.toolId },
        x_aglit_ai_tool_reason: 'UI: Load created tool',
      });
      if (!data.success || !data.data?.tool) {
        throw new Error(data.error || 'Failed to load created tool');
      }

      const savedTool = ToolBuilderService.mapCustomTool(data.data.tool as CustomToolApiModel);

      const metadataSessionId =
        savedTool.metadata && typeof savedTool.metadata === 'object'
          ? ((savedTool.metadata as Record<string, any>).sessionId as string | undefined)
          : undefined;
      const sessionId = ensureToolSessionId(savedTool.id, metadataSessionId);
      savedTool.metadata = {
        ...(savedTool.metadata ?? {}),
        sessionId,
      };

      const createdTimestamp =
        (data.data.tool as CustomToolApiModel).createdAt || new Date().toISOString();
      const extendedSavedTool = createExtendedTool(
        savedTool,
        {
          createdAt: createdTimestamp,
          isActive: false,
          isCustom: true,
          isDefault: false,
          tags: [],
          metadata: savedTool.metadata,
        },
        createdTimestamp
      );

      setTools(prev => {
        const newTools = [extendedSavedTool, ...prev].sort(ToolBuilderService.sortTools);
        return newTools;
      });
      setSelectedToolId(extendedSavedTool.id);

      const { form: savedForm, meta } = ToolBuilderService.toolToFormState(savedTool);
      setFormState(savedForm);
      setInitialFormState(savedForm);
      setCurrentMeta(meta);
      setValidationErrors({});
      setSaveStatus('idle');
      setSaveError(null);
      setTestResult(null);
      setIsTesting(false);
    } catch (err) {
      console.error('Failed to create tool:', err);
      alert(t('toolManagement.createFailed'));
    }
  }, [category]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    // Window global tool creator is only available on the custom tools page
    if (category !== 'custom') {
      if ((window as any).aglitOpenToolCreator) {
        delete (window as any).aglitOpenToolCreator;
      }
      if ((window as any).aglitConfigureToolCreation) {
        delete (window as any).aglitConfigureToolCreation;
      }
      return;
    }

    (window as any).aglitOpenToolCreator = () => {
      void handleCreateTool();
    };

    (window as any).aglitConfigureToolCreation = (payload: {
      terminalProfileId?: string | null;
      name?: string;
      description?: string;
    }) => {
      const next = quickCreateOverridesRef.current ? { ...quickCreateOverridesRef.current } : {};

      if (Object.prototype.hasOwnProperty.call(payload, 'terminalProfileId')) {
        next.terminalProfileId = payload.terminalProfileId ?? null;
      }
      if (typeof payload.name === 'string') {
        next.name = payload.name;
      }
      if (typeof payload.description === 'string') {
        next.description = payload.description;
      }

      quickCreateOverridesRef.current = next;
    };

    return () => {
      if ((window as any).aglitOpenToolCreator) {
        delete (window as any).aglitOpenToolCreator;
      }
      if ((window as any).aglitConfigureToolCreation) {
        delete (window as any).aglitConfigureToolCreation;
      }
    };
  }, [category, handleCreateTool]);

  const handleOpenDocumentation = useCallback(() => {
    if (!documentationSectionId) {
      return;
    }
    setDocumentationSection(documentationSectionId);
    setIsDocumentationOpen(true);
  }, [documentationSectionId]);

  const handleCloneTool = async () => {
    if (!selectedTool || !formState) return;

    // Clone the current form state with a new name
    const clonedForm = {
      ...formState,
      id: null, // Clear ID to create new tool
      name: `${formState.name} (Copy)`,
    };

    // Validate and get schemas
    const { inputSchema, outputSchema, testCases, maxTimeout } =
      ToolBuilderService.validateFormState(clonedForm);

    const payload = buildSavePayload(
      clonedForm,
      inputSchema,
      outputSchema,
      testCases,
      maxTimeout,
      null,
      selectedTool.providerId ?? 'custom',
      clonedForm.name
    );

    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const createResult = await (executeTool as any)({
        toolName: 'p1_tool',
        args: { action: 'create', ...payload },
        x_aglit_ai_tool_reason: 'UI: Clone tool',
      });
      const createData = createResult.data as { toolId?: string } | undefined;
      if (!createResult.success || !createData?.toolId) {
        throw new Error(createResult.error || 'Failed to clone tool');
      }

      const data = await executeTool({
        toolName: 'p1_tool',
        args: { action: 'get' as const, toolId: createData.toolId },
        x_aglit_ai_tool_reason: 'UI: Load cloned tool',
      });
      if (!data.success || !data.data?.tool) {
        throw new Error(data.error || 'Failed to load cloned tool');
      }

      const savedTool = ToolBuilderService.mapCustomTool(data.data.tool as CustomToolApiModel);
      const clonedTimestamp =
        (data.data.tool as CustomToolApiModel).createdAt || new Date().toISOString();
      const extendedSavedTool = createExtendedTool(
        savedTool,
        {
          createdAt: clonedTimestamp,
          isActive: false,
          isCustom: true,
          isDefault: false,
          tags: [],
        },
        clonedTimestamp
      );

      setTools(prev => [extendedSavedTool, ...prev].sort(ToolBuilderService.sortTools));
      setSelectedToolId(extendedSavedTool.id);

      const { form: savedForm, meta } = ToolBuilderService.toolToFormState(savedTool);
      setFormState(savedForm);
      setInitialFormState(savedForm);
      setCurrentMeta(meta);
      setValidationErrors({});
      setSaveStatus('idle');
      setSaveError(null);
      setTestResult(null);
      setIsTesting(false);

      toast.success(t('toolManagement.cloneSuccess'));
    } catch (err) {
      console.error('Failed to clone tool:', err);
      toast.error(t('toolManagement.cloneFailed'));
    }
  };

  const handleRevert = () => {
    if (!initialFormState) return;
    setFormState(initialFormState);
    setValidationErrors({});
    setSaveStatus('idle');
    setSaveError(null);
  };

  const handleSave = async () => {
    if (!formState || !selectedTool || !selectedTool.isCustom) {
      return;
    }

    const { errors, inputSchema, outputSchema, testCases, maxTimeout } =
      ToolBuilderService.validateFormState(formState);

    if (Object.keys(errors).length > 0) {
      setValidationErrors(errors);
      setSaveStatus('error');
      setSaveError(t('toolManagement.validation.correctHighlightedFields'));
      return;
    }

    // All tools have real IDs now - we update existing tools
    const isNewTool = false; // No more drafts - all tools are saved immediately on creation

    const payload = buildSavePayload(
      formState,
      inputSchema,
      outputSchema,
      testCases,
      maxTimeout,
      isNewTool ? null : selectedTool.id,
      selectedTool.providerId ?? 'custom',
      formState.name
    );

    setSaveStatus('saving');
    setSaveError(null);

    try {
      if (shouldRequireTouchId()) {
        const auth = await requireTouchId('Save tool');
        if (!auth.success) {
          throw new Error(t('toolManagement.touchIdRequiredToSave'));
        }
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const saveResult = await (isNewTool
        ? (executeTool as any)({
            toolName: 'p1_tool',
            args: { action: 'create', ...payload },
            x_aglit_ai_tool_reason: 'UI: Create tool',
          })
        : (executeTool as any)({
            toolName: 'p1_tool',
            args: { action: 'update', toolId: selectedTool.id, ...payload },
            x_aglit_ai_tool_reason: 'UI: Update tool',
          }));
      if (!saveResult.success) {
        throw new Error(saveResult.error || 'Failed to save tool');
      }

      const data = await executeTool({
        toolName: 'p1_tool',
        args: { action: 'get' as const, toolId: selectedTool.id },
        x_aglit_ai_tool_reason: 'UI: Load saved tool',
      });
      if (!data.success || !data.data?.tool) {
        throw new Error(data.error || 'Failed to load saved tool');
      }

      // All custom tools use main.sh
      const targetPath = formState.codeFilePath?.trim() || 'main.sh';
      const fileContent = formState.implementationContent ?? SHELL_TEMPLATE;

      const toolStoragePath = resolveToolStoragePath(currentMeta, selectedTool.id);
      const filePath = `~/.aglit-ai/tools/${toolStoragePath}/${targetPath}`;
      const writeResult = await executeTool({
        toolName: 'p1_file',
        args: {
          action: 'write',
          file_path: filePath,
          content: fileContent || '',
          overwrite: true,
        },
        x_aglit_ai_tool_reason: 'UI: Write tool implementation file',
      });
      if (!writeResult.success) {
        throw new Error(writeResult.error || 'Failed to write tool file');
      }

      const savedTool = ToolBuilderService.mapCustomTool(data.data.tool as CustomToolApiModel);
      const savedTimestamp =
        (data.data.tool as CustomToolApiModel).createdAt || new Date().toISOString();
      const extendedSavedTool = createExtendedTool(
        savedTool,
        {
          createdAt: savedTimestamp,
          isActive: false,
          isCustom: true,
          isDefault: false,
          tags: [],
        },
        savedTimestamp
      );

      setTools(prev =>
        prev
          .map(tool => (tool.id === selectedTool.id ? extendedSavedTool : tool))
          .sort(ToolBuilderService.sortTools)
      );
      setSelectedToolId(extendedSavedTool.id);

      const { form, meta } = ToolBuilderService.toolToFormState(savedTool);
      const updatedForm: ToolFormState = {
        ...form,
        type: formState.type,
        codeFilePath: formState.codeFilePath,
        implementationContent: fileContent,
      };

      setFormState(updatedForm);
      setInitialFormState(updatedForm);
      lastImplementationSignatureRef.current = `${extendedSavedTool.id}|${targetPath}|${formState.type}`;
      lastReloadTokenRef.current = implementationReloadToken;
      setCurrentMeta(meta);
      setValidationErrors({});
      setSaveStatus('saved');
      setSaveError(null);
      toast.success(t('toolManagement.saveSuccess'));
    } catch (saveErr) {
      console.error('Failed to save tool:', saveErr);
      setSaveStatus('error');
      setSaveError(t('toolManagement.saveFailed'));
    }
  };

  const handleDelete = async () => {
    if (!selectedTool) {
      return;
    }

    if (!selectedTool.isCustom) {
      toast.error(t('toolManagement.builtInCannotDelete'));
      return;
    }
    if (isSelectedToolManaged) {
      toast.error(t('profiles.status.cannotDeleteManaged'));
      return;
    }

    if (agentsUsingSelectedTool.length > 0) {
      const toolLabel = normalizeDisplayName(selectedTool.displayName || selectedTool.name);
      const agentNames = agentsUsingSelectedTool.map(agent => agent.name || agent.id);
      const preview = agentNames.slice(0, 5).join(', ');
      const suffix =
        agentNames.length > 5 ? t('toolManagement.andMore', { count: agentNames.length - 5 }) : '';
      alert(
        t('toolManagement.toolEnabledOnAgents', {
          toolName: toolLabel,
          count: agentNames.length,
          agents: preview + suffix,
        })
      );
      return;
    }

    const confirmed = window.confirm(t('toolManagement.deleteConfirm'));
    if (!confirmed) return;

    try {
      // Delete the tool from backend
      const deleteResult = await executeTool({
        toolName: 'p1_tool',
        args: { action: 'delete', toolId: selectedTool.id },
        x_aglit_ai_tool_reason: 'UI: Delete tool',
      });
      if (!deleteResult.success) {
        throw new Error(deleteResult.error || 'Failed to delete tool');
      }

      const remaining = tools.filter(tool => tool.id !== selectedTool.id);
      setTools(remaining);
      setSelectedToolId(null);
      setFormState(null);
      setInitialFormState(null);
      setCurrentMeta(null);
      setValidationErrors({});
      setSaveStatus('idle');
      setSaveError(null);
      setTestResult(null);
      setIsTesting(false);
    } catch (deleteErr) {
      console.error('Failed to delete tool:', deleteErr);
      alert(t('toolManagement.deleteFailed'));
    }
  };

  const handleTestTool = (toolId: string) => {
    setSelectedToolId(toolId);
    setIsTestModalOpen(true);
  };

  // Details save function keeps state in sync and lets handleSave persist data
  const handleDetailsSave = async () => {
    if (!selectedTool || !formState) return;
    setDetailsSaveStatus('saving');

    try {
      const normalizedDisplayName = detailsFormData.name.trim() || formState.name;
      const normalizedDetails = {
        name: normalizedDisplayName,
        description: detailsFormData.description.trim(),
        category: detailsFormData.category.trim() || formState.category,
        shortDescription: detailsFormData.shortDescription.trim(),
        desktopAppleBundleId: detailsFormData.desktopAppleBundleId.trim(),
      };

      const providerId = selectedTool.providerId ?? 'custom';
      const derivedName = deriveToolName(providerId, normalizedDisplayName);

      // Keep list state aligned so sidebar reflects latest values immediately
      setTools(prev =>
        prev.map(tool =>
          tool.id === selectedTool.id
            ? {
                ...tool,
                name: derivedName,
                displayName: normalizedDisplayName,
                description: normalizedDetails.description,
                shortDescription: normalizedDetails.shortDescription,
                desktopAppleBundleId: normalizedDetails.desktopAppleBundleId,
                categories: normalizedDetails.category
                  ? [normalizedDetails.category]
                  : tool.categories,
              }
            : tool
        )
      );

      // Keep form state in sync so subsequent handleSave persists these edits
      setFormState(prev =>
        prev
          ? {
              ...prev,
              name: normalizedDisplayName,
              description: normalizedDetails.description,
              category: normalizedDetails.category,
            }
          : prev
      );

      setDetailsFormData({
        name: normalizedDetails.name,
        shortDescription: normalizedDetails.shortDescription,
        description: normalizedDetails.description,
        category: normalizedDetails.category,
        desktopAppleBundleId: normalizedDetails.desktopAppleBundleId,
      });

      setDetailsSaveStatus('saved');
      setTimeout(() => setDetailsSaveStatus('idle'), 1500);
    } catch (e) {
      console.error('Failed to save details:', e);
      setDetailsSaveStatus('idle');
      setSaveError(t('toolManagement.detailForm.saveFailedRetry'));
    }
  };

  const handleDetailsRevert = () => {
    if (!selectedTool) return;
    setDetailsFormData({
      name: selectedTool.displayName || selectedTool.name || '',
      shortDescription: selectedTool.shortDescription || '',
      description: selectedTool.description || '',
      category: selectedTool.categories?.[0] || '',
      desktopAppleBundleId: selectedTool.desktopAppleBundleId || '',
    });
    setDetailsSaveStatus('idle');
  };

  const handleCombinedSave = async () => {
    // Save details if there are changes
    if (hasDetailsChanges) {
      await handleDetailsSave();
    }

    // Save tools if there are changes
    if (hasChanges) {
      await handleSave();
    }
  };

  const handleCombinedRevert = async () => {
    // Revert details if there are changes
    if (hasDetailsChanges) {
      handleDetailsRevert();
    }

    // Revert tools if there are changes
    if (hasChanges) {
      handleRevert();
    }
  };

  const handleMcpSettings = () => {
    setIsMcpSettingsOpen(true);
  };

  const handleExecuteToolFromModal = async (
    tool: any,
    parameters: Record<string, any>,
    browserProfileId?: string,
    containerProfileId?: string,
    sessionId?: string
  ) => {
    const invocationName = tool.id;

    try {
      const args = {
        ...parameters,
      };

      if (sessionId && sessionId.trim()) {
        const trimmedSessionId = sessionId.trim();

        // Ensure tools that expect sessionId as an argument receive it when defined in their schema
        if ((tool?.inputSchema as any)?.properties?.sessionId) {
          args.sessionId = trimmedSessionId;
        }

        if ((tool?.inputSchema as any)?.properties?.context?.properties?.sessionId) {
          args.context = {
            ...(args.context || {}),
            sessionId: trimmedSessionId,
          };
        }
      }

      const result = await executeTool({
        toolName: invocationName as any,
        args,
        agentId: ROOT_AGENT_ID,
        sessionId: sessionId?.trim() || undefined,
        profiles:
          browserProfileId || containerProfileId
            ? {
                ...(browserProfileId ? { browser: browserProfileId } : {}),
                ...(containerProfileId ? { terminal: containerProfileId } : {}),
              }
            : undefined,
        x_aglit_ai_tool_reason: 'UI: Execute tool from tools page',
      });

      return result.raw ?? result.data ?? result;
    } catch (testErr) {
      console.error('Tool test failed:', testErr);
      throw testErr;
    }
  };

  // Filter pills configuration - dynamically generated from available categories
  const filters: FilterPill[] = categoriesAndCounts.categories.map((categoryId: string) => {
    const labelMap: Record<string, string> = {
      all: t('common.filter.all'),
      Browser: t('toolManagement.categories.browser'),
      App: t('toolManagement.categories.app'),
      Terminal: t('toolManagement.categories.terminal'),
      builtin: t('toolManagement.categories.builtin'),
      custom: t('toolManagement.categories.custom'),
      mcp: t('toolManagement.categories.mcp'),
    };

    return {
      id: categoryId,
      label: labelMap[categoryId] || categoryId,
      count: (categoriesAndCounts.counts as Record<string, number>)[categoryId] || 0,
    };
  });

  const openBrowserProfileManager = useCallback(() => {
    setGlobalView('browser');
  }, [setGlobalView]);

  const openTerminalProfileManager = useCallback(() => {
    setGlobalView('container');
    if (formState?.terminalProfileId) {
      requestProfileNavigation({
        type: 'container',
        profileId: formState.terminalProfileId,
        createdAt: Date.now(),
      });
    }
  }, [formState?.terminalProfileId, requestProfileNavigation, setGlobalView]);

  const launchBuilderSession = useCallback(
    (contextId: RootAgentContextId, initialMessage: string, autoLaunch: boolean) => {
      const trimmedMessage = typeof initialMessage === 'string' ? initialMessage.trim() : '';
      const shouldAutoLaunch = autoLaunch && trimmedMessage.length > 0;
      const contextPayload = resolveRootAgentContext(contextId, toolSessionContext);
      setBuilderContextId(contextId);
      const starterMessage = trimmedMessage || contextPayload.defaultInitialMessage || '';
      const opened = openToolBuilderOverlay(contextPayload, {
        summonMessage: shouldAutoLaunch ? starterMessage : undefined,
        skipIntroPhrase: shouldAutoLaunch,
      });
      if (!opened) {
        toast.error(t('toolManagement.builderSessionFailed'));
      }
    },
    [openToolBuilderOverlay, toast, toolSessionContext, t]
  );

  const handleEnhanceTool = useCallback(
    (examplePhrase?: AgentExamplePhrase | string) => {
      if (!selectedTool) {
        toast.error(t('toolManagement.selectToolToEnhance'));
        return;
      }

      if (selectedTool.isDefault) {
        toast.info(t('toolManagement.defaultToolsCannotEnhance'));
        return;
      }

      try {
        const normalizedPhrase =
          typeof examplePhrase === 'string'
            ? normalizeExamplePhrase(examplePhrase)
            : normalizeExamplePhrase(examplePhrase ?? null);
        const starterMessage = normalizedPhrase?.phrase ?? '';
        const autoLaunch = starterMessage.length > 0;
        const builderCategory = getBuilderCategoryForTool(selectedTool);
        const contextId = TOOL_BUILDER_CONTEXT_IDS_BY_CATEGORY[builderCategory];

        launchBuilderSession(contextId, starterMessage, autoLaunch);
      } catch (error) {
        console.error('Failed to prepare tool enhancement session:', error);
        toast.error(t('toolManagement.builderSessionFailed'));
      }
    },
    [getBuilderCategoryForTool, launchBuilderSession, selectedTool, toast, t]
  );

  const actions: ActionConfig[] = selectedTool
    ? (() => {
        return [
          {
            id: 'invoke',
            label: isTesting ? t('common.status.invoking') : t('common.action.invoke'),
            variant: 'primary',
            icon: <Play size={16} />,
            loading: isTesting,
            onClick: () => handleTestTool(selectedTool.id),
          },
          createBuildAction({
            label: t('common.action.build'),
            disabled: selectedTool.isDefault || isSelectedToolManaged,
            onClick: () => {
              void handleEnhanceTool();
            },
          }),
        ];
      })()
    : [];

  // Footer actions configuration
  const isAnySaving = saveStatus === 'saving' || detailsSaveStatus === 'saving';

  const leftFooterActions: FooterAction[] = [];
  if (selectedTool) {
    leftFooterActions.push({
      id: 'revert',
      label: t('common.action.revert'),
      variant: 'secondary',
      onClick: () => {
        handleCombinedRevert();
      },
      disabled: !hasAnyUnsavedChanges || isAnySaving,
    });

    if (selectedTool.isCustom) {
      leftFooterActions.push({
        id: 'delete',
        label: t('common.action.delete'),
        variant: 'danger',
        icon: <Trash2 size={16} />,
        onClick: handleDelete,
        disabled: isAnySaving || isSelectedToolManaged,
        tooltip: isSelectedToolManaged ? t('profiles.status.cannotDeleteManaged') : undefined,
      });
    }
  }

  const rightFooterActions: FooterAction[] = selectedTool
    ? [
        {
          id: 'save',
          label: t('common.action.saveChanges'),
          variant: 'primary',
          onClick: () => {
            handleCombinedSave();
          },
          disabled: !hasAnyUnsavedChanges || selectedTool.isDefault || isSelectedToolManaged,
          loading: isAnySaving,
        },
      ]
    : [];

  // Tab wrapper components (like AgentsPage)
  // Tab configuration for detail panel (like AgentsPage)
  const tabs: TabConfig[] = useMemo(() => {
    if (!selectedTool) return [];

    const baseTabs: TabConfig[] = [
      {
        id: 'details',
        label: t('toolManagement.tabs.details'),
        icon: <FileText size={16} />,
        component: DetailsTabContent,
        additionalProps: {
          detailsFormData,
          onDetailsChange: setDetailsFormData,
          formState,
          onFormChange: handleFieldChange,
        },
      },
      {
        id: 'implementation',
        label: t('toolManagement.tabs.implementation'),
        icon: <Code size={16} />,
        component: implementationTabRenderer,
        additionalProps: {
          formState,
          onFormChange: handleFieldChange,
        },
      },
      {
        id: 'input',
        label: t('toolManagement.tabs.input'),
        icon: <SlidersHorizontal size={16} />,
        component: InputTabContent,
        additionalProps: {
          formState,
          onFormChange: handleFieldChange,
        },
      },
      {
        id: 'output',
        label: t('toolManagement.tabs.output'),
        icon: <SlidersHorizontal size={16} />,
        component: OutputTabContent,
        additionalProps: {
          formState,
          onFormChange: handleFieldChange,
        },
      },
      {
        id: 'versions',
        label: t('toolManagement.tabs.versions'),
        icon: <History size={16} />,
        component: VersionsTabContent,
      },
    ];

    // All custom tools are shell scripts - always show security tab for custom tools
    if (formState && selectedTool.isCustom) {
      baseTabs.splice(2, 0, {
        id: 'security',
        label: t('toolManagement.tabs.security'),
        icon: <Shield size={16} />,
        component: SecurityTabContent,
        additionalProps: {
          selectedTool,
          formState,
          onFormChange: handleFieldChange,
          onOpenBrowserProfiles: openBrowserProfileManager,
          onOpenTerminalProfiles: openTerminalProfileManager,
        },
      });
    }

    return baseTabs;
  }, [
    selectedTool,
    detailsFormData,
    setDetailsFormData,
    formState,
    handleFieldChange,
    implementationTabRenderer,
    openBrowserProfileManager,
    openTerminalProfileManager,
    t,
  ]);

  const handleInvokeFromServer = React.useCallback((tool: ExtendedToolListItem) => {
    setSelectedToolId(tool.id);
    setIsTestModalOpen(true);
  }, []);

  const createButtonText = isMcpCategory ? t('common.action.integrate') : t('common.action.create');
  const createAction = isMcpCategory
    ? handleMcpSettings
    : () => {
        void handleCreateTool();
      };
  const metricsButtonNode = (
    <button
      type="button"
      onClick={() => setIsMetricsDialogOpen(true)}
      className="inline-flex items-center gap-1 rounded-md border border-slate-600/50 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:text-slate-100 hover:bg-slate-900 hover:border-slate-500/60"
      title={t('toolManagement.viewToolMetrics')}
    >
      <BarChart3 size={14} /> {t('toolManagement.metrics.title')}
    </button>
  );
  const docsButtonNode = <DocsButton onClick={handleOpenDocumentation} />;
  const titleActionsNode = (
    <div className="flex items-center gap-2">
      {docsButtonNode}
      {metricsButtonNode}
    </div>
  );
  // No create button for builtin tools - they are first-party and cannot be created by users
  const createButtonNode = isBuiltinCategory ? null : (
    <button
      type="button"
      onClick={createAction}
      className="inline-flex items-center gap-2 rounded-lg border border-sky-400/30 bg-sky-500/20 px-4 py-2 text-sm font-semibold text-sky-100 transition hover:border-sky-400/50 hover:bg-sky-500/30 focus:outline-none focus:ring-2 focus:ring-sky-400/50"
    >
      <Plus size={16} /> {createButtonText}
    </button>
  );

  const selectedServer = isMcpCategory
    ? (mcpServers.find(server => server.id === selectedServerId) ?? null)
    : null;
  const selectedServerTools = selectedServer?.tools ?? [];

  const pageCopy = useMemo(() => {
    switch (category) {
      case 'builtin':
        return {
          title: t('builder.toolsBuiltin.title'),
          description: t('builder.toolsBuiltin.description'),
        };
      case 'custom':
        return {
          title: t('builder.toolsCustom.title'),
          description: t('builder.toolsCustom.description'),
        };
      case 'mcp':
        return {
          title: t('builder.toolsMcp.title'),
          description: t('builder.toolsMcp.description'),
        };
      default:
        return {
          title: t('builder.tools.title'),
          description: t('builder.tools.description'),
        };
    }
  }, [category, t]);

  const sidebarElement = isMcpCategory ? (
    <SearchList
      items={mcpServers}
      selectedId={selectedServerId}
      onSelect={id => setSelectedServerId(id)}
      loading={loading}
      error={error}
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      searchPlaceholder={t('toolManagement.searchMcpServers')}
      filters={filters}
      activeFilter={filter}
      onFilterChange={filterId => setFilter(filterId as ToolFilter)}
      headerPrimaryActions={createButtonNode}
      pageTitle={pageCopy.title}
      pageDescription={pageCopy.description}
      titleAction={titleActionsNode}
      emptyStateTitle={t('toolManagement.noMcpProviders')}
      emptyStateDescription={t('toolManagement.connectProviderToView')}
      noResultsTitle={t('toolManagement.noMatchingMcpProviders')}
      noResultsDescription={t('toolManagement.adjustSearchProviders')}
    />
  ) : (
    <SearchList
      sections={sidebarSections}
      selectedId={selectedToolId}
      onSelect={setSelectedToolId}
      loading={loading}
      error={error}
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      searchPlaceholder={t('toolManagement.searchTools')}
      filters={filters}
      activeFilter={filter}
      onFilterChange={filterId => setFilter(filterId as ToolFilter)}
      headerPrimaryActions={createButtonNode}
      pageTitle={pageCopy.title}
      pageDescription={pageCopy.description}
      titleAction={titleActionsNode}
      emptyStateTitle={t('toolManagement.noToolsMatchFilters')}
      emptyStateDescription={t('toolManagement.adjustSearchFilters')}
      noResultsTitle={t('toolManagement.noToolsMatchFilters')}
      noResultsDescription={t('toolManagement.adjustSearchFilters')}
      renderItem={(item, _isSelected, onClick) => {
        // Extract operations from built-in tools for badge display
        const operations = category === 'builtin' ? getToolOperations(item) : [];
        const badges = operations.slice(0, 6).map(formatOperationName);
        const rawTags = Array.isArray(item.tags) ? (item.tags as Array<any>) : [];
        const managedBadges = rawTags
          .map(tag =>
            typeof tag === 'string' ? tag : typeof tag?.name === 'string' ? tag.name : ''
          )
          .filter(isScopeBadgeLabel);
        const allBadges = [...managedBadges, ...badges];

        return (
          <ListCard
            key={item.id}
            id={item.id}
            title={item.displayName || item.name}
            description={item.description}
            icon={item.icon}
            onClick={onClick}
            actionLabel={
              managedBadges.length > 0 ? t('common.action.view') : t('common.action.configure')
            }
            isActive={item.isActive}
            badges={allBadges}
          />
        );
      }}
    />
  );

  const detailElement = isMcpCategory ? (
    <div className="h-full flex flex-col bg-white/95 dark:bg-neutral-900 border-l border-white/10 dark:border-white/5">
      {selectedServer ? (
        <>
          <div className="px-6 py-5 border-b border-white/20 dark:border-white/10">
            <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              {selectedServer.name}
            </h2>
            <p className="text-sm text-neutral-500 dark:text-neutral-400 mt-1">
              {t('toolManagement.toolsConnected', { count: selectedServer.toolCount })}
            </p>
          </div>
          <div className="flex-1 overflow-y-auto p-6 space-y-4">
            {selectedServerTools.length === 0 ? (
              <div className="flex h-full items-center justify-center text-sm text-neutral-500 dark:text-neutral-400">
                {t('toolManagement.noToolsForProvider')}
              </div>
            ) : (
              selectedServerTools.map(tool => (
                <div
                  key={tool.id}
                  className="rounded-xl border border-neutral-200/60 dark:border-neutral-700/60 bg-white dark:bg-neutral-900/60 p-4 shadow-sm"
                >
                  <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between md:gap-6">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 truncate">
                        {tool.displayName || tool.name}
                      </div>
                      <div className="text-xs text-neutral-500 dark:text-neutral-400 mt-1 line-clamp-2">
                        {tool.description || t('toolManagement.noDescription')}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
                        {tool.providerId?.split(':').pop() ?? 'MCP'}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleInvokeFromServer(tool)}
                        className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-sky-500"
                      >
                        <Play size={14} /> {t('common.action.invoke')}
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </>
      ) : (
        <div className="flex h-full items-center justify-center text-sm text-neutral-500 dark:text-neutral-400">
          {t('toolManagement.connectMcpProvider')}
        </div>
      )}
    </div>
  ) : (
    <DetailView
      key={selectedTool?.id}
      item={selectedTool}
      tabs={tabs}
      actions={actions}
      title={
        stripImportedPrefix(selectedTool?.displayName || selectedTool?.name) ||
        t('toolManagement.tabs.details')
      }
      subtitle={
        selectedTool?.shortDescription ||
        selectedTool?.description ||
        t('toolManagement.toolInfoAndTesting')
      }
      quickActions={
        selectedTool?.isCustom
          ? [
              {
                id: 'clone',
                icon: <Copy size={14} />,
                onClick: handleCloneTool,
                title: t('toolManagement.cloneTool'),
              },
            ]
          : []
      }
      emptyStateTitle={t('toolManagement.selectToolToView')}
      emptyStateDescription={t('toolManagement.chooseToolFromList')}
      footerLeftActions={leftFooterActions}
      footerRightActions={rightFooterActions}
      footerClassName="bg-slate-950/60 border-t border-slate-800"
      onBack={() => setSelectedToolId(null)}
    />
  );

  return (
    <div className="h-full">
      <SearchListLayout selectedId={selectedToolId} onBack={() => setSelectedToolId(null)}>
        {sidebarElement}
        {detailElement}
      </SearchListLayout>

      {/* Test Tool Modal */}
      <ToolTestModal
        tool={
          selectedTool
            ? {
                id: selectedTool.id,
                name: selectedTool.name,
                displayName: selectedTool.displayName,
                description: selectedTool.description || '',
                category: selectedTool.categories?.[0] || 'Desktop',
                categories: selectedTool.categories,
                providerId: selectedTool.providerId || '',
                inputSchema: selectedTool.inputSchema,
              }
            : null
        }
        isOpen={isTestModalOpen}
        onClose={() => setIsTestModalOpen(false)}
        onExecuteTool={handleExecuteToolFromModal}
      />

      {/* Tool Providers Modal */}
      <ToolProvidersModal isOpen={isMcpSettingsOpen} onClose={() => setIsMcpSettingsOpen(false)} />
      <ToolMetricsDialog
        isOpen={isMetricsDialogOpen}
        onClose={() => setIsMetricsDialogOpen(false)}
      />

      {category === 'custom' ? (
        <CustomToolDocumentationDialog
          isOpen={isDocumentationOpen}
          onClose={() => setIsDocumentationOpen(false)}
        />
      ) : (
        <ToolDocumentationDialog
          isOpen={isDocumentationOpen}
          onClose={() => setIsDocumentationOpen(false)}
          sectionId={documentationSection ?? undefined}
        />
      )}
    </div>
  );
}

export function BuiltInToolsPage() {
  return <ToolsCategoryPage category="builtin" />;
}

export function CustomToolsPage() {
  return <ToolsCategoryPage category="custom" />;
}

export function McpToolsPage() {
  return <ToolsCategoryPage category="mcp" />;
}
