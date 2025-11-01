import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import * as profileIds from '@aglit-ai/types/src/defaults/profile-ids';
import {
  Code,
  Copy,
  FileText,
  History,
  MessageSquare,
  Play,
  Shield,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';

import { DetailSectionCard } from '../../components/DetailSectionCard';
import { Dialog } from '../../components/Dialog';
import { GradientButton } from '../../components/GradientButton';
import { Step, Stepper } from '../../components/Stepper';
import type { SessionScreenCard } from '../../components/ToolActivityPanel';
import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  FooterAction,
  ListSidebar,
  TabConfig,
  TwoPaneLayout,
} from '../../components/layouts';
import { SessionLiveStreamPreview } from '../../components/session-viewer/live-stream/SessionLiveStreamPreview';
import { SessionDialog } from '../../components/session-viewer/session-dialog/SessionDialog';
import { mapLiveStreamEntryToScreenCard } from '../../components/session-viewer/session-dialog/streamUtils';
import api from '../../hooks/api';
import { useToast } from '../../hooks/useToast';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { TOOL_INTERFACE_REFERENCE } from '../../prompts/toolInterfaceReference';
import { usePageStore } from '../../stores/pageStore';
import { useProfileNavigationStore } from '../../stores/profileNavigationStore';
import { useSessionNavigationStore } from '../../stores/sessionNavigationStore';
import { useSessionStreamingStore } from '../../stores/sessionStreamingStore';
import { createBuildAction } from '../../utils/buildAction';
import { fetchProviderSettings } from '../../utils/providerSettings';
import { ToolFeedback } from './ToolFeedback';
import { ToolProvidersModal } from './ToolProvidersModal';
import { ToolTestModal } from './ToolTestModal';
import {
  type CapturedAction,
  InteractiveCaptureWorkspace,
} from './components/BrowserCaptureWorkspace';
import { ImplementationTab } from './tabs/ImplementationTab';
import { InputParametersTab } from './tabs/InputParametersTab';
import { OutputStructureTab } from './tabs/OutputStructureTab';
import { VersionsTab } from './tabs/VersionsTab';
import { CustomToolType, ToolFormErrors, ToolFormState, ToolListItem, ToolMetaInfo } from './types';
import {
  CustomToolApiModel,
  createDraftTool,
  extractTestPayload,
  mapBuiltinTool,
  mapCustomTool,
  sortTools,
  toolToFormState,
  validateFormState,
} from './utils';

type ToolFilter = string;
type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export type ToolsPageCategory = 'all' | 'browser' | 'shell' | 'app' | 'mcps';

const TOOL_SECTION_ORDER = ['Browser', 'Shell', 'App', 'MCPs'] as const;
type ToolSidebarCategory = (typeof TOOL_SECTION_ORDER)[number];

const TOOL_CATEGORY_FILTERS = new Set<ToolFilter>(['Browser', 'Shell', 'App', 'MCPs']);

const ACTIVE_CATEGORY_TO_FILTER: Record<ToolsPageCategory, ToolFilter> = {
  all: 'all',
  browser: 'all',
  shell: 'all',
  app: 'all',
  mcps: 'all',
};

const PAGE_CATEGORY_LABEL: Record<Exclude<ToolsPageCategory, 'all'>, ToolSidebarCategory> = {
  browser: 'Browser',
  shell: 'Shell',
  app: 'App',
  mcps: 'MCPs',
};

const TOOL_SESSION_STORAGE_KEY = 'aglit-tool-session-ids';

const BUILDER_AGENT_INFO_BY_CATEGORY: Record<
  'browser' | 'shell' | 'app' | 'mcps',
  { agentId: string; agentName: string }
> = {
  browser: { agentId: 'browser-tool-builder', agentName: 'Browser Tool Builder' },
  shell: { agentId: 'shell-script-tool-builder', agentName: 'Shell Tool Builder' },
  app: { agentId: 'app-tool-builder', agentName: 'App Tool Builder' },
  mcps: { agentId: 'mcp-tool-builder', agentName: 'MCP Tool Builder' },
};

const BUILDER_AGENT_NAME_BY_ID = Object.values(BUILDER_AGENT_INFO_BY_CATEGORY).reduce<
  Record<string, string>
>((acc, info) => {
  acc[info.agentId] = info.agentName;
  return acc;
}, {});

const generateSessionId = () => {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `session-${globalThis.crypto.randomUUID()}`;
  }
  const random = Math.random().toString(36).slice(2, 10);
  return `session-${Date.now()}-${random}`;
};

const PAGE_COPY: Record<
  ToolsPageCategory,
  {
    title: string;
    description: string;
  }
> = {
  all: {
    title: 'Tools',
    description:
      'Browse and test available tools for agents including browser automation and custom code',
  },
  browser: {
    title: 'Browser Tools',
    description:
      'Drive browser automation flows, inspect captures, and validate Playwright-powered helpers.',
  },
  shell: {
    title: 'Shell Tools',
    description:
      'Run and monitor CLI automation with built-in shell profiles, snapshots, and logging.',
  },
  app: {
    title: 'App Tools',
    description: 'Configure native app automations, Apple defaults, and multi-step workflows.',
  },
  mcps: {
    title: 'MCP Servers',
    description:
      'Manage third-party MCP providers, review available tools, and trigger integration tests.',
  },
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
const DEFAULT_BROWSER_WORKFLOW = JSON.stringify({ version: 1, actions: [] }, null, 2);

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

type CreationStep = 'profile' | 'capture' | 'build' | 'details' | 'method' | 'record';
type CreationMethod = 'learn' | 'infer';

interface CreationCaptureSession {
  sessionId: string;
  agentId: string;
}

interface BrowserProfileSummary {
  id: string;
  name: string;
  description?: string;
  categories?: string[];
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

const CATEGORY_NORMALIZATION_MAP: Record<string, ToolSidebarCategory> = {
  browser: 'Browser',
  browsers: 'Browser',
  shell: 'Shell',
  terminal: 'Shell',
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

const normalizeCategoryLabel = (value?: string | null): ToolSidebarCategory => {
  const key = (value ?? '').toLowerCase();
  return CATEGORY_NORMALIZATION_MAP[key] ?? 'App';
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
  if (idSegments.length >= 3 && idSegments[0] === '1p') {
    return idSegments[1];
  }

  const nameSegments = (tool.name || '').toLowerCase().split('_');
  if (nameSegments.length >= 3 && nameSegments[0] === '1p') {
    return nameSegments[1];
  }

  return null;
};

const isSystemTool = (tool: ToolListItem): boolean => {
  const providerType = (tool.providerType ?? '').toLowerCase();
  const providerName = (tool.providerName ?? '').toLowerCase();

  if (providerType === '1p' && INTERNAL_PROVIDER_NAMES.has(providerName)) {
    return true;
  }

  const providerKey = getFirstPartyProviderKey(tool);
  if (providerType === '1p' && providerKey && SYSTEM_FIRST_PARTY_PROVIDERS.has(providerKey)) {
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

const resolveDefaultCategoryForPage = (pageCategory: ToolsPageCategory): ToolSidebarCategory => {
  switch (pageCategory) {
    case 'browser':
      return 'Browser';
    case 'shell':
      return 'Shell';
    case 'app':
      return 'App';
    default:
      return 'App';
  }
};

const createExtendedTool = (
  tool: ToolListItem,
  overrides: Partial<Omit<ExtendedToolListItem, 'id'>> = {},
  fallbackCreatedAt = new Date().toISOString()
): ExtendedToolListItem => {
  const providerId = overrides.providerId ?? tool.providerId ?? 'custom';
  const displayName = normalizeDisplayName(overrides.displayName ?? tool.displayName ?? tool.name);
  const createdAt = overrides.createdAt ?? (tool as any).createdAt ?? fallbackCreatedAt;
  const description = overrides.description ?? tool.description;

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
    tags: tagsWithFallback,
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

type SessionProvider = 'claude' | 'codex';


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
  } catch (error) {
    console.warn(
      'Unable to parse JSON string for tool enhancement prompt, returning raw text.',
      error
    );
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

const buildToolEnhancementPrompt = ({
  tool,
  details,
  formState,
  meta,
  userQuery,
}: ToolEnhancementPromptArgs) => {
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
      browserStartUrl: formState?.browserStartUrl,
      browserWorkflow: formState?.browserWorkflow,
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

  const parts = [
    'You are the Tool Builder. Help me improve the existing tool below.',
    'Review the current implementation details, schemas, and metadata, then recommend concrete enhancements. Ask clarifying questions if any requirements are missing.',
    'Tool interface reference (source of truth for tool builder inputs):',
    TOOL_INTERFACE_REFERENCE,
    'Current tool configuration snapshot:',
    prettyJson(snapshot),
    'Focus on strengthening reliability, completeness, and developer experience. Make the tool changes with update_tool if the user agrees to it.',
  ];

  if (userQuery) {
    const userRequestSection = [
      '',
      '',
      '---',
      "### User's Request",
      implementationPaths.length
        ? ['Implementation paths:', ...implementationPaths.map(pathStr => `- ${pathStr}`), ''].join(
            '\n'
          )
        : '',
      `Request: ${userQuery}`,
    ]
      .filter(Boolean)
      .join('\n');

    parts.push(userRequestSection);
  }

  return parts.join('\n\n');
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
        title="Tool Overview"
        description="Name, summarize, and categorize this tool so teammates can recognize it quickly."
      >
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Tool Name <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              className="mt-1 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 shadow-inner focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100 disabled:cursor-not-allowed disabled:opacity-50"
              value={detailsFormData.name}
              onChange={e => syncFieldChange('name', e.target.value)}
              disabled={item.isDefault}
              placeholder="e.g. Yahoo Finance API"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Short Description
            </label>
            <input
              type="text"
              className="mt-1 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 shadow-inner focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100 disabled:cursor-not-allowed disabled:opacity-50"
              value={detailsFormData.shortDescription}
              onChange={e => syncFieldChange('shortDescription', e.target.value)}
              disabled={item.isDefault}
              placeholder="Brief tool summary..."
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Category <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              className="mt-1 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 shadow-inner focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100 disabled:cursor-not-allowed disabled:opacity-50"
              value={detailsFormData.category}
              onChange={e => syncFieldChange('category', e.target.value)}
              disabled={item.isDefault}
              placeholder="e.g., Browser Automation, File Operations..."
              required
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
              Desktop App
            </label>
            <input
              type="text"
              className="mt-1 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 shadow-inner focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100 disabled:cursor-not-allowed disabled:opacity-50"
              value={detailsFormData.desktopAppleBundleId}
              onChange={e => syncFieldChange('desktopAppleBundleId', e.target.value)}
              disabled={item.isDefault}
              placeholder="e.g., Messages, Mail, Terminal..."
            />
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              Specify the macOS desktop app to stream when this tool is executed (optional)
            </p>
          </div>
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title="Description"
        description="Explain the tool's behavior and intent. This content is provided to the LLM."
      >
        <textarea
          className="mt-1 w-full rounded-xl border border-neutral-300 bg-white px-3 py-3 text-sm text-neutral-900 shadow-inner focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100 disabled:cursor-not-allowed disabled:opacity-50"
          value={detailsFormData.description}
          onChange={e => syncFieldChange('description', e.target.value)}
          disabled={item.isDefault}
          rows={6}
          placeholder="e.g. Finds latest stock price on Yahoo and returns a JSON of market index to current price"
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
    onOpenBrowserProfiles,
    onOpenTerminalProfiles,
  }: SecurityTabContentProps) => {
    const [browserProfiles, setBrowserProfiles] = useState<BrowserProfileSummary[]>([]);
    const [browserLoading, setBrowserLoading] = useState(false);
    const [browserError, setBrowserError] = useState<string | null>(null);

    const [terminalProfiles, setTerminalProfiles] = useState<ShellProfileSummary[]>([]);
    const [terminalLoading, setTerminalLoading] = useState(false);
    const [terminalError, setTerminalError] = useState<string | null>(null);

    const categoriesLower = useMemo(
      () => (selectedTool.categories || []).map(category => category.toLowerCase()),
      [selectedTool.categories]
    );

    const isBrowserTool = selectedTool.type === 'browser' || categoriesLower.includes('browser');
    const isShellTool =
      selectedTool.type !== 'browser' &&
      (categoriesLower.includes('shell') || categoriesLower.includes('terminal'));

    useEffect(() => {
      if (!formState || !isBrowserTool) {
        setBrowserProfiles([]);
        setBrowserError(null);
        setBrowserLoading(false);
        return;
      }

      let cancelled = false;
      setBrowserLoading(true);
      setBrowserError(null);

      void (async () => {
        try {
          const response = await api.call<{ profiles: BrowserProfileSummary[] }>({
            method: 'GET',
            path: '/browser-profiles',
          });

          if (cancelled) return;

          const profiles = (response.profiles || []).map(profile => ({
            id: profile.id,
            name: profile.name,
            description: profile.description,
            categories: profile.categories,
          }));

          profiles.sort((a, b) => a.name.localeCompare(b.name));
          setBrowserProfiles(profiles);
        } catch (error) {
          if (!cancelled) {
            console.error('Failed to load browser profiles:', error);
            setBrowserError('Unable to load browser profiles.');
            setBrowserProfiles([]);
          }
        } finally {
          if (!cancelled) {
            setBrowserLoading(false);
          }
        }
      })();

      return () => {
        cancelled = true;
      };
    }, [formState, isBrowserTool, selectedTool.id]);

    useEffect(() => {
      if (!formState || !isShellTool) {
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
          const response = await api.call<{ profiles: ShellProfileSummary[] }>({
            method: 'GET',
            path: '/terminals/profiles',
          });

          if (cancelled) return;

          const profiles = (response.profiles || []).map(profile => ({
            id: profile.id,
            name: profile.name,
            description: profile.description,
            categories: profile.categories,
          }));

          profiles.sort((a, b) => a.name.localeCompare(b.name));
          setTerminalProfiles(profiles);
        } catch (error) {
          if (!cancelled) {
            console.error('Failed to load container profiles:', error);
            setTerminalError('Unable to load container profiles.');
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
    }, [formState, isShellTool, selectedTool.id]);

    if (!formState) {
      return (
        <div className="space-y-4 py-6 text-sm text-neutral-400">
          Security settings are unavailable for non-custom tools.
        </div>
      );
    }

    return (
      <div className="space-y-6 py-6">
        {isBrowserTool ? (
          <DetailSectionCard
            title="Browser profile"
            description="Choose the browser security profile used whenever this tool runs."
          >
            <div className="space-y-3">
              {browserError ? (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
                  {browserError}
                </div>
              ) : null}

              {browserLoading ? (
                <div className="text-sm text-neutral-400">Loading browser profiles…</div>
              ) : browserProfiles.length > 0 ? (
                <select
                  className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-neutral-100 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
                  value={formState.browserProfileId}
                  onChange={event => onFormChange('browserProfileId', event.target.value)}
                >
                  <option value="">Use agent default</option>
                  {browserProfiles.map(profile => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-neutral-400">
                  No browser profiles available yet. Create one from the Browser workspace to
                  enforce cookies, storage, and network rules.
                </div>
              )}

              <div>
                <GradientButton variant="secondary" size="sm" onClick={onOpenBrowserProfiles}>
                  Manage browser profiles
                </GradientButton>
              </div>
            </div>
          </DetailSectionCard>
        ) : null}

        {isShellTool ? (
          <DetailSectionCard
            title="Container profile"
            description="Select the shell environment profile used for this tool's executions."
          >
            <div className="space-y-3">
              {terminalError ? (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
                  {terminalError}
                </div>
              ) : null}

              {terminalLoading ? (
                <div className="text-sm text-neutral-400">Loading container profiles…</div>
              ) : terminalProfiles.length > 0 ? (
                <select
                  className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-neutral-100 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
                  value={formState.terminalProfileId}
                  onChange={event => onFormChange('terminalProfileId', event.target.value)}
                >
                  <option value="">Use agent default</option>
                  {terminalProfiles.map(profile => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-neutral-400">
                  No container profiles available yet. Create one in the Container workspace to lock
                  down binaries, environment variables, and secrets.
                </div>
              )}

              <div>
                <GradientButton variant="secondary" size="sm" onClick={onOpenTerminalProfiles}>
                  Manage container profiles
                </GradientButton>
              </div>
            </div>
          </DetailSectionCard>
        ) : null}

        {!isBrowserTool && !isShellTool ? (
          <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-4 text-sm text-neutral-300">
            Security configuration is managed automatically for this tool type.
          </div>
        ) : null}
      </div>
    );
  }
);
SecurityTabContent.displayName = 'SecurityTabContent';

const VersionsTabContent = React.memo(({ item }: { item: ExtendedToolListItem }) => (
  <VersionsTab tool={item} />
));
VersionsTabContent.displayName = 'VersionsTabContent';

const FeedbackTabContent = React.memo(({ item }: { item: ExtendedToolListItem }) => (
  <ToolFeedback toolId={item.id} toolName={item.displayName || item.name} />
));
FeedbackTabContent.displayName = 'FeedbackTabContent';

const mapCategoryToFilter = (category: ToolsPageCategory): ToolFilter =>
  ACTIVE_CATEGORY_TO_FILTER[category] ?? 'all';

const getToolCategoryLabel = (tool: ToolListItem): ToolSidebarCategory => {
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

  if (
    providerType === '3p' ||
    providerId.startsWith('mcp-3p:') ||
    providerId.startsWith('mcp:') ||
    providerId.includes('mcp-provider') ||
    toolId.startsWith('3p_') ||
    toolId.includes('mcp__') ||
    categories.has('mcp') ||
    categories.has('mcps')
  ) {
    return 'MCPs';
  }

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
      return 'Shell';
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

  if (providerType === '1p') {
    if (providerKey && FIRST_PARTY_BROWSER_PROVIDERS.has(providerKey)) {
      return 'Browser';
    }
    if (providerKey && FIRST_PARTY_SHELL_PROVIDERS.has(providerKey)) {
      return 'Shell';
    }
    if (
      providerKey &&
      (FIRST_PARTY_APP_PROVIDERS.has(providerKey) || SYSTEM_FIRST_PARTY_PROVIDERS.has(providerKey))
    ) {
      return 'App';
    }
  }

  if (categories.has('browser')) {
    return 'Browser';
  }

  if (categories.has('shell') || categories.has('terminal')) {
    return 'Shell';
  }

  if (categories.has('app') || categories.has('desktop')) {
    return 'App';
  }

  if (type === 'browser' || providerId.includes('browser') || toolId.includes('browser')) {
    return 'Browser';
  }

  if (
    providerId.includes('terminal') ||
    providerId.includes('shell') ||
    toolId.includes('terminal') ||
    toolId.includes('shell')
  ) {
    return 'Shell';
  }

  if (
    providerId.includes('desktop') ||
    providerId.includes('app') ||
    toolId.includes('desktop') ||
    toolId.includes('app')
  ) {
    return 'App';
  }

  if (tool.isCustom && tool.categories && tool.categories.length > 0) {
    return normalizeCategoryLabel(tool.categories[0]);
  }

  return 'App';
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
) => {
  const type: CustomToolType = form.type;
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
    type,
    providerId: provider,
  };

  if (type === 'code') {
    baseTool.body = {
      kind: 'code' as const,
      filePath: form.codeFilePath.trim(),
      language: form.language.trim() || 'bash',
      documentation: form.setup.trim(),
      maxTimeout,
    };
  } else {
    baseTool.body = {
      kind: 'browser' as const,
      workflow: form.browserWorkflow.trim(),
      startUrl: form.browserStartUrl.trim() || undefined,
      documentation: form.setup.trim(),
    };
  }

  const security: Record<string, string> = {};
  if (form.browserProfileId.trim()) {
    security.browserProfileId = form.browserProfileId.trim();
  }
  if (form.terminalProfileId.trim()) {
    security.terminalProfileId = form.terminalProfileId.trim();
  }

  if (Object.keys(security).length > 0) {
    baseTool.security = security;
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
  const toast = useToast();
  const isMcpCategory = category === 'mcps';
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
  const [saveError, setSaveError] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<ToolFormErrors>({});
  const [testResult, setTestResult] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [isTestModalOpen, setIsTestModalOpen] = useState(false);
  const [isMcpSettingsOpen, setIsMcpSettingsOpen] = useState(false);
  const [showEnhanceSessionDialog, setShowEnhanceSessionDialog] = useState(false);
  const [enhanceSessionProvider, setEnhanceSessionProvider] = useState<SessionProvider>('claude');
  const [enhanceSessionModel, setEnhanceSessionModel] = useState<string | null>(null);
  const preferredProviderRef = useRef<SessionProvider>('claude');
  const preferredModelRef = useRef<string | null>(null);
  const [builderAgentId, setBuilderAgentId] = useState<string>('app-tool-builder');
  const pageCopy = PAGE_COPY[category] ?? PAGE_COPY.all;
  const activeCategory = category as ToolsPageCategory;
  const isShellCategory = activeCategory === 'shell';
  const isAppCategory = activeCategory === 'app';
  const isBrowserCategory = activeCategory === 'browser';
  const usesManualCaptureFlow = isBrowserCategory || isShellCategory || isAppCategory;
  const requiresProfileSelection = isBrowserCategory || isShellCategory;
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [enhanceSessionInitialMessage, setEnhanceSessionInitialMessage] = useState('');
  const [enhanceSessionInitialSession, setEnhanceSessionInitialSession] =
    useState<SessionConversation | null>(null);
  const [enhanceSessionAutoLaunch, setEnhanceSessionAutoLaunch] = useState(false);
  const pendingNavigation = useSessionNavigationStore(state => state.pendingRequest);
  const consumeNavigation = useSessionNavigationStore(state => state.consumeNavigation);
  const requestProfileNavigation = useProfileNavigationStore(state => state.requestNavigation);
  const setGlobalView = usePageStore(state => state.setCurrentView);
  const liveStreams = useSessionStreamingStore(state => state.liveStreams);
  const toolSessionIdsRef = useRef<Record<string, string>>({});

  const persistToolSessionIds = useCallback(() => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      window.localStorage.setItem(
        TOOL_SESSION_STORAGE_KEY,
        JSON.stringify(toolSessionIdsRef.current)
      );
    } catch (error) {
      console.warn('[ToolsPage] Failed to persist tool session ids:', error);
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
    } catch (error) {
      console.warn('[ToolsPage] Failed to load persisted tool session ids:', error);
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
    (tool?: ToolListItem | ExtendedToolListItem | null): 'browser' | 'shell' | 'app' | 'mcps' => {
      if (isBrowserCategory) return 'browser';
      if (isShellCategory) return 'shell';
      if (isAppCategory) return 'app';
      if (isMcpCategory) return 'mcps';
      if (tool) {
        const type = tool.type;
        const categories = Array.isArray(tool.categories)
          ? tool.categories.map(category => category.toLowerCase())
          : [];
        const metadata =
          tool.metadata && typeof tool.metadata === 'object'
            ? (tool.metadata as Record<string, unknown>)
            : undefined;
        const providerId = typeof tool.providerId === 'string' ? tool.providerId.toLowerCase() : '';

        if (
          type === 'browser' ||
          categories.includes('browser') ||
          categories.includes('web') ||
          (metadata && typeof metadata.browserProfileId !== 'undefined') ||
          providerId.includes('browser')
        ) {
          return 'browser';
        }

        if (
          type === 'bash' ||
          categories.includes('shell') ||
          categories.includes('terminal') ||
          categories.includes('cli') ||
          (metadata && typeof metadata.terminalProfileId !== 'undefined') ||
          providerId.includes('shell')
        ) {
          return 'shell';
        }

        if (providerId.includes('mcp') || categories.includes('mcp')) {
          return 'mcps';
        }
      }
      return 'app';
    },
    [isBrowserCategory, isShellCategory, isAppCategory, isMcpCategory]
  );

  // Memoized callbacks for SessionDialog to prevent unnecessary re-renders
  const handleEnhanceSessionClose = useCallback(() => {
    setShowEnhanceSessionDialog(false);
    setEnhanceSessionInitialSession(null);
    setEnhanceSessionAutoLaunch(false);
    setBuilderAgentId('app-tool-builder');
  }, []);

  const handleEnhanceAutoLaunchComplete = useCallback(() => {
    setEnhanceSessionAutoLaunch(false);
  }, []);
  const [implementationReloadToken, setImplementationReloadToken] = useState(0);
  const [isImplementationLoading, setIsImplementationLoading] = useState(false);
  const [implementationLoadError, setImplementationLoadError] = useState<string | null>(null);
  const lastImplementationSignatureRef = useRef<string>('');
  const lastReloadTokenRef = useRef<number>(-1);

  const [isCreationFlowOpen, setIsCreationFlowOpen] = useState(false);
  const [creationStep, setCreationStep] = useState<CreationStep>(
    usesManualCaptureFlow ? 'details' : 'profile'
  );
  const [creationBrowserProfiles, setCreationBrowserProfiles] = useState<BrowserProfileSummary[]>(
    []
  );
  const [creationTerminalProfiles, setCreationTerminalProfiles] = useState<ShellProfileSummary[]>(
    []
  );
  const [creationLoadingProfiles, setCreationLoadingProfiles] = useState(false);
  const [creationError, setCreationError] = useState<string | null>(null);
  const [creationSelectedProfileId, setCreationSelectedProfileId] = useState<string | null>(null);
  const [creationSelectedStreamId, setCreationSelectedStreamId] = useState<string | null>(null);
  const [creationSelectedStreamCard, setCreationSelectedStreamCard] =
    useState<SessionScreenCard | null>(null);
  const [creationToolDetails, setCreationToolDetails] = useState(() => ({
    name: '',
    description: '',
  }));
  const [creationMethod, setCreationMethod] = useState<CreationMethod | null>(null);
  const [captureSessionInfo, setCaptureSessionInfo] = useState<CreationCaptureSession | null>(null);
  const [captureActions, setCaptureActions] = useState<CapturedAction[]>([]);

  const loadCreationBrowserProfiles = useCallback(async () => {
    setCreationLoadingProfiles(true);
    setCreationError(null);
    try {
      const response = await api.call<{
        profiles: Array<{ id: string; name: string; description?: string; categories?: string[] }>;
      }>({
        method: 'GET',
        path: '/browser-profiles',
      });

      const summaries: BrowserProfileSummary[] = (response.profiles || []).map(profile => ({
        id: profile.id,
        name: profile.name,
        description: profile.description,
        categories: profile.categories,
      }));

      summaries.sort((a, b) => a.name.localeCompare(b.name));
      setCreationBrowserProfiles(summaries);
      const preferredId = summaries.find(
        profile => profile.id === profileIds.DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX
      )?.id;

      setCreationSelectedProfileId(prev => {
        if (prev && summaries.some(profile => profile.id === prev)) {
          return prev;
        }
        if (preferredId) {
          return preferredId;
        }
        return summaries[0]?.id ?? null;
      });
    } catch (error) {
      console.error('Failed to load browser profiles:', error);
      setCreationError('Unable to load browser profiles.');
      setCreationBrowserProfiles([]);
    } finally {
      setCreationLoadingProfiles(false);
    }
  }, []);

  const loadCreationTerminalProfiles = useCallback(async () => {
    setCreationLoadingProfiles(true);
    setCreationError(null);
    try {
      const response = await api.call<{
        profiles: Array<{ id: string; name: string; description?: string; categories?: string[] }>;
      }>({
        method: 'GET',
        path: '/terminals/profiles',
      });

      const summaries: ShellProfileSummary[] = (response.profiles || []).map(profile => ({
        id: profile.id,
        name: profile.name,
        description: profile.description,
        categories: profile.categories,
      }));

      summaries.sort((a, b) => a.name.localeCompare(b.name));
      setCreationTerminalProfiles(summaries);
      const preferredId = summaries.find(
        profile => profile.id === profileIds.DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX
      )?.id;

      setCreationSelectedProfileId(prev => {
        if (prev && summaries.some(profile => profile.id === prev)) {
          return prev;
        }
        if (preferredId) {
          return preferredId;
        }
        return summaries[0]?.id ?? null;
      });
    } catch (error) {
      console.error('Failed to load shell profiles:', error);
      setCreationError('Unable to load shell profiles.');
      setCreationTerminalProfiles([]);
    } finally {
      setCreationLoadingProfiles(false);
    }
  }, []);

  useEffect(() => {
    if (!isCreationFlowOpen) {
      return;
    }

    if (isBrowserCategory) {
      void loadCreationBrowserProfiles();
    } else if (isShellCategory) {
      void loadCreationTerminalProfiles();
    } else {
      setCreationLoadingProfiles(false);
      setCreationError(null);
    }
  }, [category, isCreationFlowOpen, loadCreationBrowserProfiles, loadCreationTerminalProfiles]);

  const openCreationFlow = useCallback(() => {
    const createFn = handleCreateToolRef.current;
    if (createFn) {
      createFn();
    }
  }, []);

  useEffect(() => {
    if (category !== 'browser') {
      return;
    }
    if (typeof window === 'undefined') {
      return;
    }

    (window as any).aglitOpenBrowserToolCreator = () => {
      openCreationFlow();
    };

    return () => {
      if ((window as any).aglitOpenBrowserToolCreator) {
        delete (window as any).aglitOpenBrowserToolCreator;
      }
    };
  }, [category, openCreationFlow]);

  useEffect(() => {
    if (category !== 'browser') {
      return;
    }
    if (typeof window === 'undefined') {
      return;
    }

    (window as any).aglitConfigureBrowserCreation = (payload: {
      profileId?: string;
      name?: string;
      description?: string;
      method?: CreationMethod;
      step?: CreationStep;
    }) => {
      if (payload.profileId) {
        setCreationSelectedProfileId(payload.profileId);
      }
      if (payload.name !== undefined || payload.description !== undefined) {
        setCreationToolDetails(prev => ({
          name: payload.name ?? prev.name,
          description: payload.description ?? prev.description,
        }));
      }
      if (payload.method) {
        setCreationMethod(payload.method);
      }
      if (payload.step) {
        setCreationStep(payload.step);
      }
    };

    return () => {
      if ((window as any).aglitConfigureBrowserCreation) {
        delete (window as any).aglitConfigureBrowserCreation;
      }
    };
  }, [
    category,
    setCreationSelectedProfileId,
    setCreationToolDetails,
    setCreationMethod,
    setCreationStep,
  ]);

  useEffect(() => {
    if (category !== 'browser' || typeof window === 'undefined') {
      return;
    }

    (window as any).aglitBrowserCreationState = {
      step: creationStep,
      method: creationMethod,
      actions: captureActions,
      session: captureSessionInfo,
    };
  }, [category, captureActions, captureSessionInfo, creationMethod, creationStep]);

  const closeCreationFlow = useCallback(() => {
    setIsCreationFlowOpen(false);
    setCreationMethod(null);
    setCaptureSessionInfo(null);
    setCaptureActions([]);
    setCreationSelectedStreamId(null);
    setCreationSelectedStreamCard(null);
    setCreationStep(isBrowserCategory ? 'details' : 'profile');
  }, [category]);
  useEffect(() => {
    if (category !== 'browser') {
      return;
    }
    if (creationMethod !== 'learn') {
      if (captureSessionInfo !== null) {
        setCaptureSessionInfo(null);
      }
      if (captureActions.length > 0) {
        setCaptureActions([]);
      }
      if (creationStep === 'record') {
        setCreationStep('method');
      }
    }
  }, [category, creationMethod, creationStep, captureSessionInfo, captureActions.length]);

  useEffect(() => {
    const mappedFilter = mapCategoryToFilter(category);
    setFilter(mappedFilter);
  }, [category]);

  // Feedback state
  const [latestFeedback, setLatestFeedback] = useState<string | null>(null);

  const requestImplementationReload = useCallback(() => {
    setImplementationReloadToken(prev => prev + 1);
  }, []);

  useEffect(() => {
    lastImplementationSignatureRef.current = '';
    lastReloadTokenRef.current = -1;
  }, [selectedToolId]);

  const fetchPreferredProvider = useCallback(async (): Promise<{
    provider: SessionProvider;
    model: string | null;
  }> => {
    try {
      const { provider, model } = await fetchProviderSettings();

      if (preferredProviderRef.current !== provider) {
        preferredProviderRef.current = provider;
        setEnhanceSessionProvider(provider);
      }

      if (preferredModelRef.current !== model) {
        preferredModelRef.current = model;
        setEnhanceSessionModel(model);
      }

      return { provider, model };
    } catch (error) {
      console.error('❌ [ToolsCategoryPage] Failed to resolve preferred provider:', error);
      return {
        provider: preferredProviderRef.current,
        model: preferredModelRef.current,
      };
    }
  }, []);

  useEffect(() => {
    void fetchPreferredProvider();
  }, [fetchPreferredProvider]);

  useEffect(() => {
    if (!pendingNavigation) {
      return;
    }

    setEnhanceSessionProvider(pendingNavigation.provider);
    preferredProviderRef.current = pendingNavigation.provider;
    setEnhanceSessionModel(preferredModelRef.current);
    setEnhanceSessionInitialSession(pendingNavigation.session);
    setEnhanceSessionInitialMessage('');
    setEnhanceSessionAutoLaunch(false);
    setShowEnhanceSessionDialog(true);
    consumeNavigation();
  }, [pendingNavigation, consumeNavigation]);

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
    const currentContent =
      formState.type === 'code' ? formState.implementationContent : formState.browserWorkflow;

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
        const response: any = await api.call({
          method: 'POST',
          path: '/system/read-tool-file',
          body: {
            toolId: selectedTool.id,
            filePath: path,
          },
        });

        if (cancelled) return;

        let content = typeof response?.content === 'string' ? response.content : '';
        if (!content.trim()) {
          content = formState.type === 'code' ? SHELL_TEMPLATE : DEFAULT_BROWSER_WORKFLOW;
        }

        if (formState.type === 'code') {
          setFormState(prev => (prev ? { ...prev, implementationContent: content } : prev));
          setInitialFormState(prev => (prev ? { ...prev, implementationContent: content } : prev));
        } else {
          setFormState(prev => (prev ? { ...prev, browserWorkflow: content } : prev));
          setInitialFormState(prev => (prev ? { ...prev, browserWorkflow: content } : prev));
        }

        lastImplementationSignatureRef.current = signature;
        lastReloadTokenRef.current = implementationReloadToken;
        setImplementationLoadError(null);
      } catch (error) {
        if (cancelled) return;
        const message =
          error instanceof Error ? error.message : 'Failed to load implementation file.';
        const isMissingFile = /404|not found/i.test(message);

        if (isMissingFile) {
          const fallback = formState.type === 'code' ? SHELL_TEMPLATE : DEFAULT_BROWSER_WORKFLOW;
          if (formState.type === 'code') {
            setFormState(prev => (prev ? { ...prev, implementationContent: fallback } : prev));
            setInitialFormState(prev =>
              prev ? { ...prev, implementationContent: fallback } : prev
            );
          } else {
            setFormState(prev => (prev ? { ...prev, browserWorkflow: fallback } : prev));
            setInitialFormState(prev => (prev ? { ...prev, browserWorkflow: fallback } : prev));
          }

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
    formState?.codeFilePath,
    formState?.type,
    formState?.implementationContent,
    formState?.browserWorkflow,
    implementationReloadToken,
    setFormState,
    setInitialFormState,
  ]);

  // Details form state (similar to AgentsPage)
  const [detailsSaveStatus, setDetailsSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [detailsFormData, setDetailsFormData] = useState<DetailsFormData>({
    name: '',
    shortDescription: '',
    description: '',
    category: '',
    desktopAppleBundleId: '',
  });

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

      const data: any = await api.call({ method: 'GET', path: '/user/tools' });

      const builtinTools: ExtendedToolListItem[] = (data.tools || []).map((tool: any) =>
        createExtendedTool(
          mapBuiltinTool(tool),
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
      const customTools: ExtendedToolListItem[] = (data.customTools || []).map(
        (entry: CustomToolApiModel) =>
          createExtendedTool(
            mapCustomTool(entry),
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

      const combined = [...customTools, ...builtinTools].sort(sortTools);

      setTools(combined);
      setLoading(false);

      // Always default to first available tool if no selection exists
      const firstValidTool = combined.find(tool => Boolean(tool.id)) || null;

      setSelectedToolId(prev => {
        // If there's a previous selection and it still exists, keep it
        if (prev && combined.some(tool => tool.id === prev)) {
          return prev;
        }
        // Otherwise, default to first available tool
        return firstValidTool?.id ?? null;
      });
    } catch (loadError) {
      console.error('Failed to load tools:', loadError);
      setLoading(false);
      setError('Failed to load tools');
      setTools([]);
    }
  }, []);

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

  const selectedTool = useMemo(
    () => tools.find(tool => tool.id === selectedToolId) || null,
    [tools, selectedToolId]
  );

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
      const { form, meta } = toolToFormState(selectedTool);
      let activeForm: ToolFormState = form;

      if (typeof window !== 'undefined') {
        const pendingSecurity = (window as any).__aglitPendingToolSecurity;
        const now = Date.now();
        const maxAgeMs = 5 * 60 * 1000;

        if (pendingSecurity && typeof pendingSecurity === 'object') {
          const timestamp =
            typeof pendingSecurity.timestamp === 'number' ? pendingSecurity.timestamp : 0;
          let mutated = false;

          if (now - timestamp < maxAgeMs) {
            const categoriesLower = (selectedTool.categories || []).map(category =>
              category.toLowerCase()
            );
            const isBrowser =
              selectedTool.type === 'browser' || categoriesLower.includes('browser');
            const isShell =
              selectedTool.type !== 'browser' &&
              (categoriesLower.includes('shell') || categoriesLower.includes('terminal'));

            if (pendingSecurity.browserProfileId && isBrowser && !form.browserProfileId) {
              activeForm = { ...form, browserProfileId: pendingSecurity.browserProfileId };
              mutated = true;
            }

            if (pendingSecurity.terminalProfileId && isShell && !form.terminalProfileId) {
              if (activeForm === form) {
                activeForm = { ...form };
              }
              activeForm.terminalProfileId = pendingSecurity.terminalProfileId;
              mutated = true;
            }

            if (mutated) {
              // Keep as unsaved change so user can persist it explicitly.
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

  // Fetch latest feedback for the current tool
  useEffect(() => {
    if (!selectedTool?.id || !selectedTool.isCustom) {
      setLatestFeedback(null);
      return;
    }

    const fetchLatestFeedback = async () => {
      try {
        const result = await api.call<{
          success: boolean;
          examplePhrase?: string;
        }>({
          method: 'POST',
          path: '/agents/agent-builder/tools/execute',
          body: {
            params: {
              name: 'get_feedback',
              arguments: {
                targetType: 'tool',
                targetId: selectedTool.id,
                includeAddressed: false,
                limit: 1,
              },
            },
          },
        });

        if (result.success && result.examplePhrase) {
          setLatestFeedback(result.examplePhrase);
        } else {
          setLatestFeedback(null);
        }
      } catch (error: any) {
        const status = error?.status ?? error?.response?.status;
        const message = typeof error?.message === 'string' ? error.message : '';
        const isExpectedMissingFeedback =
          status === 403 || status === 404 || message.includes('HTTP 404');

        if (!isExpectedMissingFeedback) {
          console.error('Failed to fetch latest feedback:', error);
        }
        setLatestFeedback(null);
      }
    };

    void fetchLatestFeedback();
  }, [selectedTool?.id, selectedTool?.displayName, selectedTool?.providerId]);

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

    for (const tool of tools) {
      if (isSystemTool(tool)) {
        continue;
      }
      const dedupeKey = tool.id ?? `${tool.providerId ?? 'unknown'}::${tool.name ?? ''}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      result.push(tool);
    }

    return result;
  }, [tools]);

  const filteredTools = useMemo(() => {
    let filtered = [...dedupedTools];

    if (category !== 'all') {
      const targetCategory = PAGE_CATEGORY_LABEL[category as Exclude<ToolsPageCategory, 'all'>];
      filtered = filtered.filter(tool => getToolCategoryLabel(tool) === targetCategory);
    }

    if (filter !== 'all') {
      if (filter === 'custom') {
        filtered = filtered.filter(tool => tool.isCustom);
      } else if (filter === 'core') {
        filtered = filtered.filter(tool => (tool.providerType ?? '').toLowerCase() === '1p');
      } else if (filter === 'apple') {
        filtered = filtered.filter(tool => {
          const providerName = (tool.providerName ?? '').toLowerCase();
          const categories = Array.isArray(tool.categories)
            ? tool.categories.map(category => category.toLowerCase())
            : [];
          return providerName === 'apple' || categories.includes('apple');
        });
      } else if (TOOL_CATEGORY_FILTERS.has(filter)) {
        filtered = filtered.filter(tool => getToolCategoryLabel(tool) === filter);
      } else {
        filtered = filtered.filter(tool => tool.categories?.includes(filter));
      }
    }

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
  }, [dedupedTools, filter, searchQuery]);

  const mcpServers = useMemo(() => {
    if (!isMcpCategory) {
      return [] as McpServerListItem[];
    }

    const servers = new Map<string, McpServerListItem>();

    filteredTools
      .filter(tool => getToolCategoryLabel(tool) === 'MCPs')
      .forEach(tool => {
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

  useEffect(() => {
    if (!isMcpCategory) {
      setSelectedServerId(null);
      return;
    }

    if (mcpServers.length === 0) {
      setSelectedServerId(null);
      return;
    }

    if (!selectedServerId || !mcpServers.some(server => server.id === selectedServerId)) {
      setSelectedServerId(mcpServers[0].id);
    }
  }, [isMcpCategory, mcpServers, selectedServerId]);

  // Group filtered tools by category
  const groupedTools = useMemo(() => {
    const groups: Record<ToolSidebarCategory, ExtendedToolListItem[]> = {
      Browser: [],
      Shell: [],
      App: [],
      MCPs: [],
    };

    filteredTools.forEach(tool => {
      const category = getToolCategoryLabel(tool);
      groups[category].push(tool);
    });

    const sortedCategories = TOOL_SECTION_ORDER.filter(category => groups[category].length > 0);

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
    if (isMcpCategory) {
      const mcpTools = dedupedTools.filter(tool => getToolCategoryLabel(tool) === 'MCPs');
      const counts: Record<string, number> = {
        all: mcpTools.length,
        core: mcpTools.filter(tool => (tool.providerType ?? '').toLowerCase() === '1p').length,
        custom: mcpTools.filter(tool => tool.isCustom).length,
      };
      return {
        categories: ['all', 'core', 'custom'],
        counts,
      };
    }

    if (category !== 'all') {
      const targetCategory = PAGE_CATEGORY_LABEL[category as Exclude<ToolsPageCategory, 'all'>];
      const inCategory = dedupedTools.filter(tool => getToolCategoryLabel(tool) === targetCategory);

      const counts: Record<string, number> = {
        all: inCategory.length,
        core: inCategory.filter(tool => (tool.providerType ?? '').toLowerCase() === '1p').length,
        custom: inCategory.filter(tool => tool.isCustom).length,
      };

      if (category === 'app') {
        counts.apple = inCategory.filter(tool => {
          const providerName = (tool.providerName ?? '').toLowerCase();
          const toolCategories = Array.isArray(tool.categories)
            ? tool.categories.map(categoryName => categoryName.toLowerCase())
            : [];
          return providerName === 'apple' || toolCategories.includes('apple');
        }).length;
        return { categories: ['all', 'core', 'apple', 'custom'], counts };
      }

      return { categories: ['all', 'core', 'custom'], counts };
    }

    const counts: Record<string, number> = {
      all: dedupedTools.length,
      Browser: 0,
      Shell: 0,
      App: 0,
      MCPs: 0,
      core: 0,
      custom: 0,
    };

    dedupedTools.forEach(tool => {
      const categoryLabel = getToolCategoryLabel(tool);
      counts[categoryLabel] = (counts[categoryLabel] ?? 0) + 1;
      if ((tool.providerType ?? '').toLowerCase() === '1p') {
        counts.core += 1;
      }
      if (tool.isCustom) {
        counts.custom += 1;
      }
    });

    counts.apple = dedupedTools.filter(tool => {
      const providerName = (tool.providerName ?? '').toLowerCase();
      const toolCategories = Array.isArray(tool.categories)
        ? tool.categories.map(categoryName => categoryName.toLowerCase())
        : [];
      return providerName === 'apple' || toolCategories.includes('apple');
    }).length;

    const categories = ['all', 'core', 'custom'];
    if (counts.apple > 0) {
      categories.push('apple');
    }

    return { categories, counts };
  }, [category, dedupedTools, isMcpCategory]);

  const creationSteps = useMemo<Step[]>(() => {
    if (isBrowserCategory || isShellCategory || isAppCategory) {
      const detailDescription = isBrowserCategory
        ? 'Name the tool, describe its purpose, and choose a browser profile'
        : isShellCategory
          ? 'Name the tool, describe its purpose, and choose a container profile'
          : 'Name the tool, describe its purpose, and outline the desktop workflow';
      const recordDescription = isBrowserCategory
        ? 'Capture the workflow by interacting with the live browser session'
        : isShellCategory
          ? 'Capture the workflow by running the commands in a live terminal session'
          : 'Capture the workflow by demonstrating the desktop app steps';
      const buildDescription = isBrowserCategory
        ? 'Send the captured context to the Browser Tool Builder'
        : isShellCategory
          ? 'Send the captured context to the Shell Tool Builder'
          : 'Send the captured context to the App Tool Builder';

      const steps: Step[] = [
        {
          key: 'details',
          label: 'Details',
          description: detailDescription,
        },
        {
          key: 'method',
          label: 'Method',
          description: 'Decide whether to learn from a live capture or a written description',
        },
      ];
      if (creationMethod === 'learn') {
        steps.push({
          key: 'record',
          label: 'Record',
          description: recordDescription,
        });
      }
      steps.push({
        key: 'build',
        label: 'Build',
        description: buildDescription,
      });
      return steps;
    }

    const profileLabel = category === 'mcps' ? 'Provider' : 'Profile';
    const profileDescription =
      category === 'mcps'
        ? 'Register an MCP provider and confirm authentication'
        : 'Choose or create a browser profile';

    return [
      { key: 'profile', label: profileLabel, description: profileDescription },
      {
        key: 'capture',
        label: 'Capture',
        description: 'Record a live session that demonstrates the workflow',
      },
      {
        key: 'build',
        label: 'Build',
        description: 'Convert the captured session into a reusable tool',
      },
    ];
  }, [category, creationMethod]);

  const creationStreamCards = useMemo(() => {
    const cards: SessionScreenCard[] = [];
    Object.values(liveStreams).forEach(sessionMap => {
      Object.values(sessionMap).forEach(entry => {
        const card = mapLiveStreamEntryToScreenCard(entry);
        if (card) {
          cards.push(card);
        }
      });
    });
    return cards.sort(
      (a, b) =>
        (b.lastUpdatedAt ?? b.timestamp.getTime()) - (a.lastUpdatedAt ?? a.timestamp.getTime())
    );
  }, [liveStreams]);

  const filteredCreationStreams = useMemo(() => {
    const desiredKind = isBrowserCategory ? 'browser' : isShellCategory ? 'terminal' : 'desktop';
    return creationStreamCards.filter(card => card.kind === desiredKind);
  }, [category, creationStreamCards]);

  const selectedCreationProfile = useMemo(() => {
    if (!creationSelectedProfileId) {
      return null;
    }
    if (isBrowserCategory) {
      return (
        creationBrowserProfiles.find(profile => profile.id === creationSelectedProfileId) ?? null
      );
    }
    if (isShellCategory) {
      return (
        creationTerminalProfiles.find(profile => profile.id === creationSelectedProfileId) ?? null
      );
    }
    return null;
  }, [category, creationBrowserProfiles, creationSelectedProfileId, creationTerminalProfiles]);

  const selectedCreationStream = useMemo(() => {
    if (!creationSelectedStreamId) {
      return creationSelectedStreamCard;
    }
    return (
      filteredCreationStreams.find(
        stream =>
          stream.streamId === creationSelectedStreamId || stream.id === creationSelectedStreamId
      ) || creationSelectedStreamCard
    );
  }, [creationSelectedStreamCard, creationSelectedStreamId, filteredCreationStreams]);

  const handleCreateToolRef = useRef<(() => void) | null>(null);

  const creationStepOrder = useMemo(
    () => creationSteps.map(step => step.key as CreationStep),
    [creationSteps]
  );
  const creationCurrentIndex = useMemo(
    () => creationStepOrder.findIndex(stepKey => stepKey === creationStep),
    [creationStep, creationStepOrder]
  );

  const goToCreationStep = useCallback((stepKey: CreationStep) => {
    setCreationStep(stepKey);
  }, []);

  const handleCreationBack = useCallback(() => {
    setCreationSelectedStreamCard(selectedCreationStream ?? null);
    if (creationCurrentIndex <= 0) {
      return;
    }
    const prevKey = creationStepOrder[creationCurrentIndex - 1];
    setCreationStep(prevKey);
  }, [creationCurrentIndex, creationStepOrder, selectedCreationStream]);

  const handleCreationNext = useCallback(() => {
    if (creationCurrentIndex >= creationStepOrder.length - 1) {
      closeCreationFlow();
      return;
    }
    const nextKey = creationStepOrder[creationCurrentIndex + 1];
    setCreationStep(nextKey);
  }, [closeCreationFlow, creationCurrentIndex, creationStepOrder]);

  useEffect(() => {
    if (!creationSelectedStreamId) {
      return;
    }
    const matching = filteredCreationStreams.find(
      stream =>
        stream.streamId === creationSelectedStreamId || stream.id === creationSelectedStreamId
    );
    if (matching) {
      setCreationSelectedStreamCard(matching);
    }
  }, [creationSelectedStreamId, filteredCreationStreams]);

  const canProceedFromProfile = useMemo(() => {
    if (isBrowserCategory || isShellCategory) {
      return Boolean(creationSelectedProfileId);
    }
    return true;
  }, [category, creationSelectedProfileId]);

  const canProceedFromCapture = useMemo(() => {
    if (filteredCreationStreams.length === 0) {
      return true;
    }
    return Boolean(selectedCreationStream);
  }, [filteredCreationStreams.length, selectedCreationStream]);

  const isOnFinalCreationStep = creationCurrentIndex === creationStepOrder.length - 1;
  const creationBuilderAgentId = useMemo(() => {
    if (isBrowserCategory) return BUILDER_AGENT_INFO_BY_CATEGORY.browser.agentId;
    if (isShellCategory) return BUILDER_AGENT_INFO_BY_CATEGORY.shell.agentId;
    if (isAppCategory) return BUILDER_AGENT_INFO_BY_CATEGORY.app.agentId;
    return BUILDER_AGENT_INFO_BY_CATEGORY.app.agentId;
  }, [isAppCategory, isBrowserCategory, isShellCategory]);

  const creationBuilderButtonLabel = useMemo(() => {
    if (isBrowserCategory) return 'Open Browser Tool Builder';
    if (isShellCategory) return 'Open Shell Tool Builder';
    if (isAppCategory) return 'Open App Tool Builder';
    return 'Open Tool Builder';
  }, [isAppCategory, isBrowserCategory, isShellCategory]);

  const buildCreationPrompt = useCallback(() => {
    if (category === 'browser') {
      const lines: string[] = [];
      lines.push(
        'You are the Browser Tool Builder. Convert the captured browser session into a reusable agent tool.'
      );
      lines.push(`Tool name: ${creationToolDetails.name.trim() || 'Untitled Browser Tool'}`);

      if (creationToolDetails.description.trim()) {
        lines.push(`Tool summary: ${creationToolDetails.description.trim()}`);
      }

      if (selectedCreationProfile) {
        lines.push(
          `Browser profile: ${selectedCreationProfile.name}${
            selectedCreationProfile.description ? ` — ${selectedCreationProfile.description}` : ''
          }`
        );
      }

      if (captureSessionInfo?.sessionId) {
        lines.push(
          `Capture session reference: ${captureSessionInfo.sessionId} (agent: ${captureSessionInfo.agentId}).`
        );
      }

      if (creationMethod === 'learn') {
        if (captureActions.length > 0) {
          lines.push('Captured user actions (in order):');
          captureActions.forEach((action, index) => {
            lines.push(`${index + 1}. ${action.content}`);
          });
        } else {
          lines.push(
            'No manual steps were captured. Infer the workflow from the summary above and confirm inputs/outputs explicitly.'
          );
        }
        lines.push('Create a reusable browser tool from the actions I just took.');
      } else {
        lines.push('I want you to create a tool that does the following:');
        lines.push(creationToolDetails.description.trim() || 'Follow the summary above.');
      }

      lines.push('Produce tool metadata, implementation code, and any validation notes.');
      return lines.join('\n\n');
    }

    const lines: string[] = [];
    const sessionNoun = isShellCategory ? 'terminal' : 'desktop';
    const toolNoun = isShellCategory ? 'shell tool' : 'app tool';

    if (isShellCategory) {
      lines.push(
        'You are the Shell Tool Builder. Turn this container session into a repeatable tool script.'
      );
    } else {
      lines.push(
        'You are the App Tool Builder. Translate this macOS or native workflow into a reusable automation tool.'
      );
    }

    lines.push(`Tool name: ${creationToolDetails.name.trim() || 'Untitled Tool'}`);

    if (creationToolDetails.description.trim()) {
      lines.push(`Tool summary: ${creationToolDetails.description.trim()}`);
    }

    if (selectedCreationProfile) {
      lines.push(
        `${isShellCategory ? 'Container profile' : 'Environment'}: ${selectedCreationProfile.name}${
          selectedCreationProfile.description ? ` — ${selectedCreationProfile.description}` : ''
        }`
      );
    } else if (isAppCategory) {
      lines.push(
        'Environment: Shared automation desktop. Note any prerequisites or pre-configured apps in the summary.'
      );
    }

    if (captureSessionInfo?.sessionId) {
      lines.push(
        `Capture session reference: ${captureSessionInfo.sessionId} (agent: ${captureSessionInfo.agentId}).`
      );
    }

    if (isAppCategory) {
      lines.push(
        'Focus on native app automation techniques. Highlight keyboard shortcuts, AppleScript helpers, and any accessibility considerations needed for this flow.'
      );
    }

    if (creationMethod === 'learn') {
      if (captureActions.length > 0) {
        lines.push('Captured user actions (in order):');
        captureActions.forEach((action, index) => {
          lines.push(`${index + 1}. ${action.content}`);
        });
      } else {
        lines.push(
          `No ${sessionNoun} interactions were captured. Infer the workflow from the summary above and call out expected inputs and outputs.`
        );
      }
      lines.push(`Create a reusable ${toolNoun} from the actions I just took.`);
    } else {
      lines.push('I want you to create a tool that does the following:');
      lines.push(creationToolDetails.description.trim() || 'Follow the summary above.');
    }

    lines.push('Produce tool metadata, implementation code, and any validation notes.');
    return lines.join('\n\n');
  }, [
    category,
    captureActions,
    captureSessionInfo,
    creationMethod,
    creationToolDetails,
    selectedCreationProfile,
  ]);
  const hasRequiredDetails = useMemo(() => {
    return (
      creationToolDetails.name.trim().length > 0 &&
      creationToolDetails.description.trim().length > 0
    );
  }, [creationToolDetails.description, creationToolDetails.name]);

  const canProceed = useMemo(() => {
    if (usesManualCaptureFlow) {
      if (creationStep === 'details') {
        const hasProfile = !requiresProfileSelection || Boolean(creationSelectedProfileId);
        return hasRequiredDetails && hasProfile;
      }
      if (creationStep === 'method') {
        return creationMethod !== null;
      }
      if (creationStep === 'record') {
        if (creationMethod === 'learn') {
          return Boolean(captureSessionInfo?.sessionId) && captureActions.length > 0;
        }
        return true;
      }
      return true;
    }

    if (creationStep === 'profile') {
      return canProceedFromProfile;
    }
    if (creationStep === 'capture') {
      return canProceedFromCapture;
    }
    return true;
  }, [
    usesManualCaptureFlow,
    creationStep,
    requiresProfileSelection,
    creationSelectedProfileId,
    hasRequiredDetails,
    creationMethod,
    captureSessionInfo,
    captureActions.length,
    canProceedFromProfile,
    canProceedFromCapture,
  ]);

  const handleOpenProfileBuilder = useCallback(() => {
    if (isBrowserCategory) {
      closeCreationFlow();
      setGlobalView('browser');
      if (creationSelectedProfileId) {
        requestProfileNavigation({
          type: 'browser',
          profileId: creationSelectedProfileId,
          createdAt: Date.now(),
        });
      }
      return;
    }
    if (isShellCategory) {
      closeCreationFlow();
      setGlobalView('container');
      if (creationSelectedProfileId) {
        requestProfileNavigation({
          type: 'container',
          profileId: creationSelectedProfileId,
          createdAt: Date.now(),
        });
      }
      return;
    }
  }, [
    isBrowserCategory,
    isShellCategory,
    closeCreationFlow,
    creationSelectedProfileId,
    requestProfileNavigation,
    setGlobalView,
  ]);

  const handleOpenCaptureSurface = useCallback(() => {
    closeCreationFlow();
    if (isBrowserCategory) {
      setGlobalView('browser');
    } else if (isShellCategory) {
      setGlobalView('container');
    } else {
      setGlobalView('tools-app');
    }
  }, [isBrowserCategory, isShellCategory, closeCreationFlow, setGlobalView]);

  const renderCreationStepContent = () => {
    if (usesManualCaptureFlow) {
      const sessionNoun = isBrowserCategory ? 'browser' : isShellCategory ? 'terminal' : 'desktop';
      const captureMode: 'browser' | 'terminal' | 'desktop' = isBrowserCategory
        ? 'browser'
        : isShellCategory
          ? 'terminal'
          : 'desktop';
      const builderNoun = isBrowserCategory
        ? 'browser tool'
        : isShellCategory
          ? 'shell tool'
          : 'app tool';
      const captureBridgeId = isBrowserCategory
        ? 'aglitProvideBrowserCaptureData'
        : isShellCategory
          ? 'aglitProvideShellCaptureData'
          : 'aglitProvideDesktopCaptureData';
      const profileLabel = isBrowserCategory
        ? 'Browser profile'
        : isShellCategory
          ? 'Container profile'
          : 'Environment';

      const renderProfileSection = () => {
        if (category === 'browser') {
          return (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-neutral-100">Browser profile</div>
                  <p className="text-xs text-neutral-400">
                    Sessions run inside this profile, carrying cookies, storage, and network rules.
                  </p>
                </div>
                <GradientButton variant="secondary" size="sm" onClick={handleOpenProfileBuilder}>
                  Manage profiles
                </GradientButton>
              </div>

              {creationError && (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
                  {creationError}
                </div>
              )}

              {creationLoadingProfiles ? (
                <div className="flex h-32 items-center justify-center text-sm text-neutral-500 dark:text-neutral-400">
                  Loading browser profiles...
                </div>
              ) : creationBrowserProfiles.length > 0 ? (
                <div className="grid gap-2">
                  {creationBrowserProfiles.map(profile => {
                    const isSelected = profile.id === creationSelectedProfileId;
                    return (
                      <button
                        type="button"
                        key={profile.id}
                        onClick={() => setCreationSelectedProfileId(profile.id)}
                        className={`rounded-xl border px-4 py-3 text-left transition-colors ${
                          isSelected
                            ? 'border-sky-400 bg-sky-500/10 text-sky-200'
                            : 'border-white/10 bg-white/5 text-neutral-200 hover:border-sky-400/60 hover:bg-sky-500/10 hover:text-sky-100'
                        }`}
                      >
                        <div className="font-semibold">{profile.name}</div>
                        {profile.description && (
                          <div className="mt-1 text-xs text-neutral-400">{profile.description}</div>
                        )}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-6 text-center text-sm text-neutral-400">
                  No browser profiles yet. Launch the profile builder to create one.
                </div>
              )}
            </div>
          );
        }

        if (isShellCategory) {
          return (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-neutral-100">Container profile</div>
                  <p className="text-xs text-neutral-400">
                    Define the runtime environment, secrets, and whitelisted binaries for this tool.
                  </p>
                </div>
                <GradientButton variant="secondary" size="sm" onClick={handleOpenProfileBuilder}>
                  Manage containers
                </GradientButton>
              </div>

              {creationError && (
                <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
                  {creationError}
                </div>
              )}

              {creationLoadingProfiles ? (
                <div className="flex h-32 items-center justify-center text-sm text-neutral-500 dark:text-neutral-400">
                  Loading container profiles...
                </div>
              ) : creationTerminalProfiles.length > 0 ? (
                <div className="grid gap-2">
                  {creationTerminalProfiles.map(profile => {
                    const isSelected = profile.id === creationSelectedProfileId;
                    return (
                      <button
                        type="button"
                        key={profile.id}
                        onClick={() => setCreationSelectedProfileId(profile.id)}
                        className={`rounded-xl border px-4 py-3 text-left transition-colors ${
                          isSelected
                            ? 'border-emerald-400 bg-emerald-500/10 text-emerald-200'
                            : 'border-white/10 bg-white/5 text-neutral-200 hover:border-emerald-400/60 hover:bg-emerald-500/10 hover:text-emerald-100'
                        }`}
                      >
                        <div className="font-semibold">{profile.name}</div>
                        {profile.description && (
                          <div className="mt-1 text-xs text-neutral-400">{profile.description}</div>
                        )}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-6 text-center text-sm text-neutral-400">
                  No container profiles yet. Launch the container workspace to create one.
                </div>
              )}
            </div>
          );
        }

        return (
          <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-4 text-sm text-neutral-300">
            Desktop tools run inside the shared automation environment. Document required app state,
            credentials, or integrations in the description above so the builder can recreate them.
          </div>
        );
      };

      if (creationStep === 'details') {
        return (
          <div className="space-y-5">
            <div className="grid gap-4 lg:grid-cols-3">
              <div className="space-y-2 lg:col-span-1">
                <label className="block text-sm font-semibold text-neutral-100">Tool name</label>
                <input
                  type="text"
                  value={creationToolDetails.name}
                  onChange={event =>
                    setCreationToolDetails(prev => ({ ...prev, name: event.target.value }))
                  }
                  placeholder="e.g. Yahoo Finance API"
                  className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
                />
                <p className="text-xs text-neutral-400">
                  Shared with the builder and shown in the custom tools catalog.
                </p>
              </div>
              <div className="space-y-2 lg:col-span-2">
                <label className="block text-sm font-semibold text-neutral-100">
                  What should this tool do?
                </label>
                <textarea
                  rows={3}
                  value={creationToolDetails.description}
                  onChange={event =>
                    setCreationToolDetails(prev => ({ ...prev, description: event.target.value }))
                  }
                  placeholder="e.g. Finds latest stock price on Yahoo and returns a JSON of market index to current price"
                  className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
                />
                <p className="text-xs text-neutral-400">
                  This description feeds the builder when you choose not to record a live session.
                </p>
              </div>
            </div>

            {renderProfileSection()}
          </div>
        );
      }

      if (creationStep === 'method') {
        const methodOptions: Array<{ id: CreationMethod; title: string; description: string }> = [
          {
            id: 'learn',
            title: 'Learn from what I do',
            description: `Record a live ${sessionNoun} session. Every interaction is captured and sent to the builder.`,
          },
          {
            id: 'infer',
            title: 'Figure it out from the description',
            description:
              'Skip the recording and let the builder derive the workflow from your written description.',
          },
        ];

        return (
          <div className="space-y-4">
            <p className="text-sm text-neutral-500 dark:text-neutral-300">
              Pick how you want to teach the workflow. You can always go back and switch methods
              before building.
            </p>

            <div className="grid gap-3 md:grid-cols-2">
              {methodOptions.map(option => {
                const isSelected = creationMethod === option.id;
                return (
                  <button
                    type="button"
                    key={option.id}
                    onClick={() => setCreationMethod(option.id)}
                    className={`h-full rounded-2xl border px-4 py-4 text-left transition-colors ${
                      isSelected
                        ? 'border-sky-400 bg-sky-500/10 text-sky-100'
                        : 'border-white/10 bg-white/5 text-neutral-200 hover:border-sky-400/60 hover:bg-sky-500/5 hover:text-sky-50'
                    }`}
                  >
                    <div className="text-sm font-semibold">{option.title}</div>
                    <p className="mt-2 text-sm text-neutral-300">{option.description}</p>
                  </button>
                );
              })}
            </div>
          </div>
        );
      }

      if (creationStep === 'record') {
        return (
          <InteractiveCaptureWorkspace
            mode={captureMode}
            isActive={creationStep === 'record'}
            toolName={creationToolDetails.name}
            toolDescription={creationToolDetails.description}
            profileName={selectedCreationProfile?.name}
            profileId={selectedCreationProfile?.id ?? null}
            agentId={creationBuilderAgentId}
            globalBridgeId={captureBridgeId}
            onSessionInfoChange={info => {
              setCaptureSessionInfo(info);
            }}
            onCapturedActionsChange={actions => {
              setCaptureActions(actions);
            }}
          />
        );
      }

      const recordedHeader = isBrowserCategory
        ? 'Recorded workflow'
        : isShellCategory
          ? 'Captured commands'
          : 'Recorded actions';

      return (
        <div className="space-y-4">
          <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-4 text-sm text-neutral-300">
            <div className="text-sm font-semibold text-neutral-100">Tool summary</div>
            <dl className="mt-3 space-y-2">
              <div>
                <dt className="text-xs uppercase tracking-wide text-neutral-400">Name</dt>
                <dd className="text-neutral-100">{creationToolDetails.name || 'Not provided'}</dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wide text-neutral-400">Description</dt>
                <dd className="text-neutral-100">
                  {creationToolDetails.description || 'Not provided'}
                </dd>
              </div>
              {selectedCreationProfile && (
                <div>
                  <dt className="text-xs uppercase tracking-wide text-neutral-400">
                    {profileLabel}
                  </dt>
                  <dd className="text-neutral-100">
                    {selectedCreationProfile.name}
                    {selectedCreationProfile.description
                      ? ` — ${selectedCreationProfile.description}`
                      : ''}
                  </dd>
                </div>
              )}
              {captureSessionInfo?.sessionId && (
                <div>
                  <dt className="text-xs uppercase tracking-wide text-neutral-400">
                    Capture session
                  </dt>
                  <dd className="font-mono text-xs text-neutral-400">
                    {captureSessionInfo.sessionId} · {captureSessionInfo.agentId}
                  </dd>
                </div>
              )}
              {creationMethod && (
                <div>
                  <dt className="text-xs uppercase tracking-wide text-neutral-400">
                    Builder approach
                  </dt>
                  <dd className="text-neutral-100">
                    {creationMethod === 'learn'
                      ? 'Learn from captured actions'
                      : 'Infer from the written description'}
                  </dd>
                </div>
              )}
            </dl>
          </div>

          {creationMethod === 'learn' ? (
            <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-4 text-sm text-neutral-300">
              <div className="text-sm font-semibold text-neutral-100">{recordedHeader}</div>
              {captureActions.length > 0 ? (
                <ol className="mt-3 space-y-2 text-neutral-100">
                  {captureActions.map((action, index) => (
                    <li
                      key={action.id}
                      className="rounded-lg border border-white/10 bg-white/5 px-3 py-2"
                    >
                      <span className="font-semibold text-neutral-300">Step {index + 1}.</span>{' '}
                      {action.content}
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="mt-2 text-neutral-400">
                  No {sessionNoun} actions recorded yet. You can go back to the Record step to
                  capture the workflow.
                </p>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-4 text-sm text-neutral-300">
              <div className="text-sm font-semibold text-neutral-100">Builder instructions</div>
              <p className="mt-2 text-neutral-300">
                The builder will rely on your written description to determine the workflow. Make
                sure it captures the primary steps and expected output structure.
              </p>
              <div className="mt-3 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-neutral-100">
                {creationToolDetails.description || 'No description provided.'}
              </div>
            </div>
          )}

          <p className="text-sm text-neutral-500 dark:text-neutral-300">
            When you&apos;re ready, launch the builder to create the reusable {builderNoun}.
          </p>
        </div>
      );
    }

    if (creationStep === 'profile') {
      if (isShellCategory) {
        return (
          <div className="space-y-4">
            <p className="text-sm text-neutral-500 dark:text-neutral-300">
              Choose a container profile to control shell environment, secrets, and whitelisted
              binaries.
            </p>
            {creationError && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
                {creationError}
              </div>
            )}
            {creationLoadingProfiles ? (
              <div className="flex h-32 items-center justify-center text-sm text-neutral-500 dark:text-neutral-400">
                Loading shell profiles...
              </div>
            ) : creationTerminalProfiles.length > 0 ? (
              <div className="grid gap-2">
                {creationTerminalProfiles.map(profile => {
                  const isSelected = profile.id === creationSelectedProfileId;
                  return (
                    <button
                      type="button"
                      key={profile.id}
                      onClick={() => setCreationSelectedProfileId(profile.id)}
                      className={`rounded-xl border px-4 py-3 text-left transition-colors ${
                        isSelected
                          ? 'border-emerald-400 bg-emerald-500/10 text-emerald-200'
                          : 'border-white/10 bg-white/5 text-neutral-200 hover:border-emerald-400/60 hover:bg-emerald-500/10 hover:text-emerald-100'
                      }`}
                    >
                      <div className="font-semibold">{profile.name}</div>
                      {profile.description && (
                        <div className="mt-1 text-xs text-neutral-400">{profile.description}</div>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-6 text-center text-sm text-neutral-400">
                No container profiles yet. Launch the container workspace to create one.
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <GradientButton variant="secondary" size="sm" onClick={handleOpenProfileBuilder}>
                Open Container Profile Builder
              </GradientButton>
            </div>
          </div>
        );
      }

      return (
        <div className="space-y-4">
          <p className="text-sm text-neutral-500 dark:text-neutral-300">
            Select the app environment to run this workflow. Environments include shared iCloud
            state, keyboard shortcuts, and integrations needed for automation.
          </p>
          <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-6 text-center text-sm text-neutral-400">
            App tool environments are managed centrally. Contact your workspace admin to request
            access.
          </div>
        </div>
      );
    }

    const captureWorkspaceNoun = isShellCategory ? 'Container' : isAppCategory ? 'App' : 'Tool';
    const captureWorkspaceButtonLabel = isShellCategory
      ? 'Container Workspace'
      : isAppCategory
        ? 'App Tools'
        : 'Tool Workspace';

    if (creationStep === 'capture') {
      return (
        <div className="space-y-4">
          <p className="text-sm text-neutral-500 dark:text-neutral-300">
            Start a live session and walk through the workflow exactly as the tool should behave.
            Once the session appears below, select it before moving to the build step.
          </p>
          {filteredCreationStreams.length === 0 ? (
            <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-6 text-center text-sm text-neutral-400">
              No active streams detected. Launch the {captureWorkspaceNoun} workspace to start
              recording.
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {filteredCreationStreams.map(stream => {
                const isSelected =
                  creationSelectedStreamId === stream.streamId ||
                  creationSelectedStreamId === stream.id;
                return (
                  <div
                    key={stream.streamId ?? stream.id}
                    className={`cursor-pointer rounded-xl border p-2 transition-colors ${
                      isSelected
                        ? 'border-sky-400 bg-sky-500/10'
                        : 'border-white/10 bg-white/5 hover:border-sky-400/60 hover:bg-sky-500/5'
                    }`}
                    onClick={() => {
                      setCreationSelectedStreamId(stream.streamId ?? stream.id);
                      setCreationSelectedStreamCard(stream);
                    }}
                  >
                    <SessionLiveStreamPreview stream={stream} appearance="compact" />
                  </div>
                );
              })}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <GradientButton variant="secondary" size="sm" onClick={handleOpenCaptureSurface}>
              Open {captureWorkspaceButtonLabel}
            </GradientButton>
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-4">
        <p className="text-sm text-neutral-500 dark:text-neutral-300">
          Send the capture to the{' '}
          {isShellCategory ? 'Shell Tool' : isAppCategory ? 'App Tool' : 'Tool'} builder. The
          assistant will review the session, extract key steps, and generate a draft tool
          implementation.
        </p>
        <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-4 text-sm text-neutral-300 space-y-2">
          {selectedCreationProfile && (
            <div>
              <span className="font-semibold text-neutral-100">Selected profile:</span>{' '}
              {selectedCreationProfile.name}
            </div>
          )}
          {selectedCreationStream && (
            <div>
              <span className="font-semibold text-neutral-100">Captured session:</span>{' '}
              {selectedCreationStream.title}
            </div>
          )}
          {category === 'app' && (
            <div className="text-xs text-neutral-400">
              Mention relevant keyboard shortcuts, Mission Control gestures, and any AppleScript or
              Shortcuts automations that should accompany the tool.
            </div>
          )}
        </div>
        <p className="text-sm text-neutral-500 dark:text-neutral-300">
          When you&apos;re ready, launch the builder to transform the session into a tool.
        </p>
      </div>
    );
  };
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
    'You have unsaved changes on the Tools page. Navigating away will discard them. Continue?'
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

  const handleCreateTool = async () => {
    // Create a new tool immediately with default values - no more drafts!
    const defaultCategory = resolveDefaultCategoryForPage(category);
    const draftType: CustomToolType = category === 'browser' ? 'browser' : 'code';
    const { form } = createDraftTool(draftType, defaultCategory);
    const defaultName = buildDefaultToolName();
    form.name = defaultName;
    form.category = defaultCategory;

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
      console.log('[handleCreateTool] Sending payload:', payload);
      const data: any = await api.call({
        method: 'POST',
        path: '/user/tools',
        body: payload,
      });
      console.log('[handleCreateTool] Received response:', data);

      const savedTool = mapCustomTool(data as CustomToolApiModel);
      console.log('[handleCreateTool] Mapped tool:', savedTool);

      const metadataSessionId =
        savedTool.metadata && typeof savedTool.metadata === 'object'
          ? ((savedTool.metadata as Record<string, any>).sessionId as string | undefined)
          : undefined;
      const sessionId = ensureToolSessionId(savedTool.id, metadataSessionId);
      savedTool.metadata = {
        ...(savedTool.metadata ?? {}),
        sessionId,
      };

      const createdTimestamp = data.createdAt || new Date().toISOString();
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

      console.log('[handleCreateTool] Adding tool to state:', extendedSavedTool);
      setTools(prev => {
        console.log('[handleCreateTool] Previous tools:', prev.length);
        const newTools = [extendedSavedTool, ...prev].sort(sortTools);
        console.log('[handleCreateTool] New tools:', newTools.length);
        return newTools;
      });
      setSelectedToolId(extendedSavedTool.id);

      const { form: savedForm, meta } = toolToFormState(savedTool);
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
      alert('Failed to create tool. Please try again.');
    }
  };

  useEffect(() => {
    handleCreateToolRef.current = () => {
      void handleCreateTool();
    };
    return () => {
      handleCreateToolRef.current = null;
    };
  }, [handleCreateTool]);

  const handleCloneTool = async () => {
    if (!selectedTool || !formState) return;

    // Clone the current form state with a new name
    const clonedForm = {
      ...formState,
      id: null, // Clear ID to create new tool
      name: `${formState.name} (Copy)`,
    };

    // Validate and get schemas
    const { inputSchema, outputSchema, testCases, maxTimeout } = validateFormState(clonedForm);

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
      const data: any = await api.call({
        method: 'POST',
        path: '/user/tools',
        body: payload,
      });

      const savedTool = mapCustomTool(data as CustomToolApiModel);
      const clonedTimestamp = data.createdAt || new Date().toISOString();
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

      setTools(prev => [extendedSavedTool, ...prev].sort(sortTools));
      setSelectedToolId(extendedSavedTool.id);

      const { form: savedForm, meta } = toolToFormState(savedTool);
      setFormState(savedForm);
      setInitialFormState(savedForm);
      setCurrentMeta(meta);
      setValidationErrors({});
      setSaveStatus('idle');
      setSaveError(null);
      setTestResult(null);
      setIsTesting(false);

      toast.success('Tool cloned successfully');
    } catch (err) {
      console.error('Failed to clone tool:', err);
      toast.error('Failed to clone tool. Please try again.');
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
      validateFormState(formState);

    if (Object.keys(errors).length > 0) {
      setValidationErrors(errors);
      setSaveStatus('error');
      setSaveError('Please correct the highlighted fields.');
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
      const path = isNewTool ? '/user/tools' : `/user/tools/${selectedTool.id}`;
      const method = isNewTool ? 'POST' : 'PUT';

      const data: any = await api.call({
        method,
        path,
        body: payload,
      });

      const targetPath =
        formState.codeFilePath?.trim() || (formState.type === 'code' ? 'main.sh' : 'main.actions');
      const fileContent =
        formState.type === 'code'
          ? (formState.implementationContent ?? SHELL_TEMPLATE)
          : formState.browserWorkflow?.trim()
            ? formState.browserWorkflow
            : DEFAULT_BROWSER_WORKFLOW;

      await api.call({
        method: 'POST',
        path: '/system/write-tool-file',
        body: {
          toolId: selectedTool.id,
          filePath: targetPath,
          content: fileContent,
          makeExecutable: formState.type === 'code',
        },
      });

      const savedTool = mapCustomTool(data as CustomToolApiModel);
      const savedTimestamp = data.createdAt || new Date().toISOString();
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
        prev.map(tool => (tool.id === selectedTool.id ? extendedSavedTool : tool)).sort(sortTools)
      );
      setSelectedToolId(extendedSavedTool.id);

      const { form, meta } = toolToFormState(savedTool);
      const updatedForm: ToolFormState = {
        ...form,
        type: formState.type,
        codeFilePath: formState.codeFilePath,
        implementationContent:
          formState.type === 'code' ? fileContent : formState.implementationContent,
        browserWorkflow: formState.type === 'browser' ? fileContent : formState.browserWorkflow,
      };

      setFormState(updatedForm);
      setInitialFormState(updatedForm);
      lastImplementationSignatureRef.current = `${extendedSavedTool.id}|${targetPath}|${formState.type}`;
      lastReloadTokenRef.current = implementationReloadToken;
      setCurrentMeta(meta);
      setValidationErrors({});
      setSaveStatus('saved');
      setSaveError(null);
      toast.success('Tool saved successfully');
    } catch (saveErr) {
      console.error('Failed to save tool:', saveErr);
      setSaveStatus('error');
      setSaveError('Failed to save tool. Please try again.');
    }
  };

  const handleDelete = async () => {
    if (!selectedTool || !selectedTool.isCustom) return;

    const confirmed = window.confirm('Delete this custom tool? This action cannot be undone.');
    if (!confirmed) return;

    try {
      // Delete the tool from backend
      await api.call({
        method: 'DELETE',
        path: `/user/tools/${selectedTool.id}`,
      });

      const remaining = tools.filter(tool => tool.id !== selectedTool.id);
      setTools(remaining);
      setSelectedToolId(remaining.length > 0 ? remaining[0].id : null);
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
      alert('Failed to delete custom tool');
    }
  };

  const handleRunTest = async () => {
    if (!formState || !selectedTool) return;

    setIsTesting(true);
    setTestResult(null);

    try {
      const payload = extractTestPayload(formState);
      // Use root agent to execute the tool instead of separate test endpoint
      // Root Agent ID: root-agent
      const data = await api.call({
        method: 'POST',
        path: '/agents/root-agent/tools/execute',
        body: {
          params: {
            name: selectedTool.id,
            arguments: payload,
          },
        },
      });
      setTestResult(JSON.stringify(data, null, 2));
      setIsTesting(false);
    } catch (testErr) {
      console.error('Tool test failed:', testErr);
      setTestResult('Failed to execute test. Check the console for details.');
      setIsTesting(false);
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
      setSaveError('Failed to save tool details. Please try again.');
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
    console.log('[handleCombinedSave] Starting save...', {
      hasDetailsChanges,
      hasChanges,
      selectedTool: selectedTool?.id,
      detailsFormData,
      formState,
    });

    // Save details if there are changes
    if (hasDetailsChanges) {
      console.log('[handleCombinedSave] Calling handleDetailsSave...');
      await handleDetailsSave();
    }

    // Save tools if there are changes
    if (hasChanges) {
      console.log('[handleCombinedSave] Calling handleSave...');
      await handleSave();
    }

    console.log('[handleCombinedSave] Save complete');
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
    console.log(
      'Executing tool:',
      invocationName,
      `(${tool.displayName || tool.name || tool.id})`,
      'with params:',
      parameters,
      'browser profile:',
      browserProfileId,
      'container profile:',
      containerProfileId
    );

    try {
      // Use root agent to execute the tool
      const body: any = {
        params: {
          name: invocationName,
          arguments: parameters,
        },
      };

      if (sessionId && sessionId.trim()) {
        body._meta = { ...(body._meta || {}), sessionId: sessionId.trim() };
        body.params.context = { ...(body.params.context || {}), sessionId: sessionId.trim() };

        // Ensure tools that expect sessionId as an argument receive it when defined in their schema
        if ((tool?.inputSchema as any)?.properties?.sessionId) {
          body.params.arguments = { ...body.params.arguments, sessionId: sessionId.trim() };
        }

        if ((tool?.inputSchema as any)?.properties?.context?.properties?.sessionId) {
          body.params.arguments = {
            ...body.params.arguments,
            context: {
              ...(body.params.arguments.context || {}),
              sessionId: sessionId.trim(),
            },
          };
        }
      }

      // Add profile information if provided
      if (browserProfileId || containerProfileId) {
        body.profiles = {};
        if (browserProfileId) body.profiles.browser = browserProfileId;
        if (containerProfileId) body.profiles.terminal = containerProfileId;
      }

      // Root Agent ID: root-agent
      const data = await api.call({
        method: 'POST',
        path: '/agents/root-agent/tools/execute',
        body,
      });

      return data;
    } catch (testErr) {
      console.error('Tool test failed:', testErr);
      throw testErr;
    }
  };

  // Filter pills configuration - dynamically generated from available categories
  const filters: FilterPill[] = categoriesAndCounts.categories.map((categoryId: string) => {
    const labelMap: Record<string, string> = {
      all: 'All',
      core: 'Core',
      custom: 'Custom',
      apple: 'Apple',
    };

    return {
      id: categoryId,
      label: labelMap[categoryId] || categoryId,
      count: (categoriesAndCounts.counts as Record<string, number>)[categoryId] || 0,
    };
  });

  const openBrowserProfileManager = useCallback(() => {
    setGlobalView('browser');
    if (formState?.browserProfileId) {
      requestProfileNavigation({
        type: 'browser',
        profileId: formState.browserProfileId,
        createdAt: Date.now(),
      });
    }
  }, [formState?.browserProfileId, requestProfileNavigation, setGlobalView]);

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

  const handleEnhanceTool = useCallback(async () => {
    if (!selectedTool) {
      toast.error('Select a tool to enhance first.');
      return;
    }

    if (selectedTool.isDefault) {
      toast.info('Default tools cannot be enhanced.');
      return;
    }

    try {
      const prompt = buildToolEnhancementPrompt({
        tool: selectedTool,
        details: detailsFormData,
        formState,
        meta: currentMeta,
      });

      const builderCategory = getBuilderCategoryForTool(selectedTool);
      const builderInfo = BUILDER_AGENT_INFO_BY_CATEGORY[builderCategory];
      const sessionId = getToolSessionId(selectedTool);
      setBuilderAgentId(builderInfo.agentId);

      void launchBuilderAgent(builderInfo.agentId, prompt, {
        sessionId,
        sessionTitle:
          selectedTool.displayName || selectedTool.name || 'Custom Tool Builder Session',
        metadata: {
          toolId: selectedTool.id,
          toolName: selectedTool.name,
          toolCategory: builderCategory,
        },
      });
    } catch (error) {
      console.error('Failed to prepare tool enhancement session:', error);
      toast.error('Unable to start builder session. Please try again.');
    }
  }, [
    currentMeta,
    detailsFormData,
    formState,
    getBuilderCategoryForTool,
    getToolSessionId,
    launchBuilderAgent,
    selectedTool,
    toast,
  ]);

  const launchBuilderAgent = useCallback(
    async (
      agentId: string,
      initialMessage: string,
      options?: {
        initialSession?: SessionConversation | null;
        sessionId?: string;
        sessionTitle?: string;
        metadata?: Record<string, any>;
        autoLaunch?: boolean;
      }
    ) => {
      const autoLaunch = options?.autoLaunch ?? false;
      const providedSession = options?.initialSession ?? null;
      const targetSessionId =
        providedSession?.id ?? options?.sessionId ?? generateSessionId();
      const sessionTitle =
        options?.sessionTitle ??
        (initialMessage.trim().slice(0, 80) || 'Tool Builder Session');
      const metadataExtras = options?.metadata ?? {};

      const buildConversation = (
        providerValue: SessionProvider,
        modelValue: string | null | undefined
      ): SessionConversation => {
        if (providedSession) {
          return providedSession;
        }
        const metadata: Record<string, any> = {
          ...metadataExtras,
          provider: providerValue,
        };
        if (modelValue) {
          metadata.model = modelValue;
        }
        return {
          id: targetSessionId,
          agentId,
          agentName: BUILDER_AGENT_NAME_BY_ID[agentId] ?? agentId,
          sessionPath: '',
          startTime: new Date(),
          lastActivity: new Date(),
          title: sessionTitle,
          messages: [],
          toolExecutions: [],
          metadata,
          liveStreamSnapshots: undefined,
        };
      };

      try {
        const { provider, model } = await fetchPreferredProvider();
        const initialSession = buildConversation(provider, model);
        setEnhanceSessionInitialSession(initialSession);
        setEnhanceSessionInitialMessage(initialMessage);
        setEnhanceSessionProvider(provider);
        setEnhanceSessionModel(model);
        setBuilderAgentId(agentId);
        setEnhanceSessionAutoLaunch(autoLaunch);
        setShowEnhanceSessionDialog(true);
      } catch (error) {
        console.error('Failed to start builder session:', error);
        const fallbackProvider = preferredProviderRef.current;
        const fallbackModel = preferredModelRef.current;
        const initialSession = buildConversation(fallbackProvider, fallbackModel);
        setEnhanceSessionInitialSession(initialSession);
        setEnhanceSessionInitialMessage(initialMessage);
        setEnhanceSessionProvider(fallbackProvider);
        setEnhanceSessionModel(fallbackModel);
        setBuilderAgentId(agentId);
        setEnhanceSessionAutoLaunch(autoLaunch);
        setShowEnhanceSessionDialog(true);
        toast.error('Unable to start builder session. Please try again.');
      }
    },
    [fetchPreferredProvider, preferredModelRef, preferredProviderRef, toast]
  );

  const handleManualCreationFromFlow = useCallback(() => {
    closeCreationFlow();
    void handleCreateTool();
  }, [closeCreationFlow, handleCreateTool]);

  const handleCreationPrimary = useCallback(() => {
    if (isOnFinalCreationStep) {
      const prompt = buildCreationPrompt();

      if (typeof window !== 'undefined') {
        if (category === 'browser' && creationSelectedProfileId) {
          (window as any).__aglitPendingToolSecurity = {
            browserProfileId: creationSelectedProfileId,
            timestamp: Date.now(),
          };
        } else if (category === 'shell' && creationSelectedProfileId) {
          (window as any).__aglitPendingToolSecurity = {
            terminalProfileId: creationSelectedProfileId,
            timestamp: Date.now(),
          };
        } else if ((window as any).__aglitPendingToolSecurity) {
          delete (window as any).__aglitPendingToolSecurity;
        }
      }

      const creationBuilderCategory: 'browser' | 'shell' | 'app' = isBrowserCategory
        ? 'browser'
        : isShellCategory
          ? 'shell'
          : 'app';
      const builderInfo = BUILDER_AGENT_INFO_BY_CATEGORY[creationBuilderCategory];
      const sessionId = generateSessionId();
      setBuilderAgentId(builderInfo.agentId);

      void launchBuilderAgent(builderInfo.agentId, prompt, {
        sessionId,
        sessionTitle:
          creationToolDetails.name.trim() || `${builderInfo.agentName} Session`,
        metadata: {
          toolCategory: creationBuilderCategory,
          requestedProfiles: {
            browserProfileId: creationBuilderCategory === 'browser' ? creationSelectedProfileId : undefined,
            terminalProfileId: creationBuilderCategory === 'shell' ? creationSelectedProfileId : undefined,
          },
        },
        autoLaunch: category === 'browser',
      });
      closeCreationFlow();
      return;
    }
    handleCreationNext();
  }, [
    buildCreationPrompt,
    category,
    closeCreationFlow,
    handleCreationNext,
    isOnFinalCreationStep,
    isBrowserCategory,
    isShellCategory,
    launchBuilderAgent,
  ]);

  useEffect(() => {
    if (category !== 'browser' || typeof window === 'undefined') {
      return;
    }

    (window as any).aglitLaunchBrowserToolBuilder = () => {
      handleCreationPrimary();
    };

    return () => {
      if ((window as any).aglitLaunchBrowserToolBuilder) {
        delete (window as any).aglitLaunchBrowserToolBuilder;
      }
    };
  }, [category, handleCreationPrimary]);

  // Actions for detail panel
  const actions: ActionConfig[] = selectedTool
    ? [
        {
          id: 'invoke',
          label: isTesting ? 'Invoking...' : 'Invoke',
          variant: 'primary',
          icon: <Play size={16} />,
          loading: isTesting,
          onClick: () => handleTestTool(selectedTool.id),
        },
        createBuildAction({
          disabled: selectedTool.isDefault,
          onClick: () => {
            void handleEnhanceTool();
          },
          examplePhrases: latestFeedback
            ? [{ phrase: 'Improve the tool with the feedback collected' }]
            : [
                { phrase: 'Make this tool faster' },
                { phrase: 'Make the tool handle these edge cases better' },
                { phrase: 'Add better error messages to this tool' },
              ],
        }),
      ]
    : [];

  // Footer actions configuration
  const isAnySaving = saveStatus === 'saving' || detailsSaveStatus === 'saving';

  const leftFooterActions: FooterAction[] = selectedTool
    ? [
        {
          id: 'revert',
          label: 'Revert',
          variant: 'secondary',
          onClick: () => {
            handleCombinedRevert();
          },
          disabled: !hasAnyUnsavedChanges || isAnySaving,
        },
        {
          id: 'delete',
          label: 'Delete',
          variant: 'danger',
          icon: <Trash2 size={16} />,
          onClick: handleDelete,
          disabled: selectedTool.isDefault || isAnySaving,
        },
      ]
    : [];

  const rightFooterActions: FooterAction[] = selectedTool
    ? [
        {
          id: 'save',
          label: 'Save Changes',
          variant: 'primary',
          onClick: () => {
            handleCombinedSave();
          },
          disabled: !hasAnyUnsavedChanges || selectedTool.isDefault,
          loading: isAnySaving,
        },
      ]
    : [];

  // Tab wrapper components (like AgentsPage)
  // Tab configuration for detail panel (like AgentsPage)
  const tabs: TabConfig[] = useMemo(() => {
    if (!selectedTool) return [];

    const categoriesLower = (selectedTool.categories || []).map(category => category.toLowerCase());
    const isBrowserTool = selectedTool.type === 'browser' || categoriesLower.includes('browser');
    const isShellTool =
      selectedTool.type !== 'browser' &&
      (categoriesLower.includes('shell') || categoriesLower.includes('terminal'));

    const baseTabs: TabConfig[] = [
      {
        id: 'details',
        label: 'Details',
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
        label: 'Implementation',
        icon: <Code size={16} />,
        component: implementationTabRenderer,
        additionalProps: {
          formState,
          onFormChange: handleFieldChange,
        },
      },
      {
        id: 'input',
        label: 'Input',
        icon: <SlidersHorizontal size={16} />,
        component: InputTabContent,
        additionalProps: {
          formState,
          onFormChange: handleFieldChange,
        },
      },
      {
        id: 'output',
        label: 'Output',
        icon: <SlidersHorizontal size={16} />,
        component: OutputTabContent,
        additionalProps: {
          formState,
          onFormChange: handleFieldChange,
        },
      },
      {
        id: 'versions',
        label: 'Versions',
        icon: <History size={16} />,
        component: VersionsTabContent,
      },
      {
        id: 'feedback',
        label: 'Feedback',
        icon: <MessageSquare size={16} />,
        component: FeedbackTabContent,
      },
    ];

    if (formState && selectedTool.isCustom && (isBrowserTool || isShellTool)) {
      baseTabs.splice(2, 0, {
        id: 'security',
        label: 'Security',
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
  ]);

  // Custom list item renderer that mirrors task card layout without icons
  const renderListItem = React.useCallback(
    (item: ExtendedToolListItem, isSelected: boolean, onClick: () => void) => {
      const displayLabel =
        isSelected && formState ? formState.name || 'Untitled Tool' : item.displayName || item.name;
      const displayDescription = isSelected && formState ? formState.description : item.description;

      const tags: Array<{ id: string; name: string; color?: string }> = [];
      if (Array.isArray(item.tags)) {
        (item.tags as Array<string | { id?: string; name?: string; color?: string }>).forEach(
          (tag, index) => {
            if (typeof tag === 'string') {
              tags.push({ id: `tag-${index}-${tag}`, name: tag });
              return;
            }
            if (tag && typeof tag === 'object') {
              tags.push({
                id: tag.id ?? `tag-${index}-${tag.name ?? 'tag'}`,
                name: tag.name ?? '',
                color: tag.color,
              });
            }
          }
        );
      }

      return (
        <div
          className={`w-full px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
            isSelected
              ? 'sidebar-selected text-white shadow-lg'
              : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
          }`}
          onClick={onClick}
        >
          <div className="flex flex-col gap-2">
            <div className={`font-medium truncate ${isSelected ? 'text-white' : ''}`}>
              {displayLabel}
            </div>
            <div
              className={`text-xs leading-relaxed line-clamp-2 ${
                isSelected ? 'text-white/80' : 'text-neutral-500 dark:text-neutral-400'
              }`}
            >
              {displayDescription || 'No description available'}
            </div>
            {tags.length > 0 && (
              <div className="flex items-center gap-1 overflow-hidden flex-nowrap">
                {tags.slice(0, 2).map(tag => (
                  <span
                    key={tag.id}
                    className={`text-xs px-2 py-0.5 rounded-full whitespace-nowrap ${
                      isSelected
                        ? 'bg-white/20 text-white'
                        : 'bg-neutral-200 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300'
                    }`}
                  >
                    {tag.name}
                  </span>
                ))}
                {tags.length > 2 && (
                  <span
                    className={`text-xs px-2 py-0.5 rounded-full whitespace-nowrap ${
                      isSelected ? 'bg-white/20 text-white' : 'bg-slate-900/50 text-slate-100'
                    }`}
                  >
                    +{tags.length - 2}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      );
    },
    [formState]
  );

  const renderMcpServerItem = React.useCallback(
    (item: McpServerListItem, isSelected: boolean, onClick: () => void) => (
      <div
        className={`px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
          isSelected
            ? 'sidebar-selected text-white shadow-lg'
            : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
        }`}
        onClick={onClick}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className={`font-medium truncate ${isSelected ? 'text-white' : ''}`}>
              {item.name}
            </div>
            <div
              className={`text-xs mt-1 truncate ${
                isSelected ? 'text-white/80' : 'text-neutral-500 dark:text-neutral-400'
              }`}
            >
              {item.description || 'Third-party MCP provider'}
            </div>
          </div>
          <span
            className={`text-xs px-2 py-0.5 rounded-full ${
              isSelected
                ? 'bg-white/20 text-white'
                : 'bg-neutral-200 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300'
            }`}
          >
            {item.toolCount} tool{item.toolCount === 1 ? '' : 's'}
          </span>
        </div>
      </div>
    ),
    []
  );

  const handleInvokeFromServer = React.useCallback((tool: ExtendedToolListItem) => {
    setSelectedToolId(tool.id);
    setIsTestModalOpen(true);
  }, []);

  const showCreateButton = true;
  const createButtonText = isMcpCategory ? 'Integrate' : 'Create';
  const createAction = isMcpCategory ? handleMcpSettings : openCreationFlow;

  const selectedServer = isMcpCategory
    ? (mcpServers.find(server => server.id === selectedServerId) ?? null)
    : null;
  const selectedServerTools = selectedServer?.tools ?? [];

  const sidebarElement = isMcpCategory ? (
    <ListSidebar
      title={pageCopy.title}
      description={pageCopy.description}
      items={mcpServers}
      selectedId={selectedServerId}
      onSelect={id => setSelectedServerId(id)}
      loading={loading}
      error={error}
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      searchPlaceholder="Search MCP servers..."
      filters={filters}
      activeFilter={filter}
      onFilterChange={filterId => setFilter(filterId as ToolFilter)}
      onCreateAction={showCreateButton ? createAction : undefined}
      createButtonText={createButtonText}
      renderItem={renderMcpServerItem}
      emptyStateTitle="No MCP providers configured"
      emptyStateDescription="Connect a provider to view its tools"
      noResultsTitle="No matching MCP providers"
      noResultsDescription="Adjust your search to find providers"
    />
  ) : (
    <ListSidebar
      title={pageCopy.title}
      description={pageCopy.description}
      sections={sidebarSections}
      selectedId={selectedToolId}
      onSelect={setSelectedToolId}
      loading={loading}
      error={error}
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      searchPlaceholder="Search tools..."
      filters={filters}
      activeFilter={filter}
      onFilterChange={filterId => setFilter(filterId as ToolFilter)}
      onCreateAction={showCreateButton ? createAction : undefined}
      createButtonText={createButtonText}
      renderItem={renderListItem}
      emptyStateTitle="No tools match your filters"
      emptyStateDescription="Adjust search or filters to find tools"
      noResultsTitle="No tools match your filters"
      noResultsDescription="Adjust search or filters to find tools"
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
              {selectedServer.toolCount} tool{selectedServer.toolCount === 1 ? '' : 's'} connected
            </p>
          </div>
          <div className="flex-1 overflow-y-auto p-6 space-y-4">
            {selectedServerTools.length === 0 ? (
              <div className="flex h-full items-center justify-center text-sm text-neutral-500 dark:text-neutral-400">
                No tools available for this provider yet.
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
                        {tool.description || 'No description provided'}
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
                        <Play size={14} /> Invoke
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
          Connect an MCP provider to view its tools.
        </div>
      )}
    </div>
  ) : (
    <DetailView
      key={selectedTool?.id}
      item={selectedTool}
      tabs={tabs}
      actions={actions}
      title={selectedTool?.displayName || selectedTool?.name || 'Details'}
      subtitle={
        selectedTool?.shortDescription ||
        selectedTool?.description ||
        'Tool information and testing'
      }
      quickActions={
        selectedTool?.isCustom
          ? [
              {
                id: 'clone',
                icon: <Copy size={14} />,
                onClick: handleCloneTool,
                title: 'Clone tool',
              },
            ]
          : []
      }
      emptyStateTitle="Select a tool to view details"
      emptyStateDescription="Choose a tool from the list to view details"
      footerLeftActions={leftFooterActions}
      footerRightActions={rightFooterActions}
      footerClassName="bg-white dark:bg-neutral-800"
    />
  );

  return (
    <div className="h-full">
      <TwoPaneLayout>
        {sidebarElement}
        {detailElement}
      </TwoPaneLayout>

      <Dialog
        isOpen={isCreationFlowOpen}
        onClose={closeCreationFlow}
        title={createButtonText}
        maxWidth="4xl"
        showCloseButton
      >
        <div className="space-y-6">
          <Stepper
            steps={creationSteps}
            currentStepKey={creationStep}
            orientation="horizontal"
            showDescriptions
            onStepClick={stepKey => {
              const key = stepKey as CreationStep;
              const targetIndex = creationStepOrder.indexOf(key);
              if (targetIndex <= creationCurrentIndex) {
                goToCreationStep(key);
              }
            }}
            className="w-full"
          />

          <div className="min-h-[260px] rounded-2xl border border-white/10 bg-white/5 p-4 dark:bg-slate-900/60">
            {renderCreationStepContent()}
          </div>

          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={handleCreationBack}
              disabled={creationCurrentIndex <= 0}
              className={`rounded-xl border px-3 py-1.5 text-sm transition-colors ${
                creationCurrentIndex <= 0
                  ? 'cursor-not-allowed border-white/10 text-neutral-600'
                  : 'border-white/20 text-neutral-200 hover:border-white/40 hover:text-white'
              }`}
            >
              Back
            </button>

            <div className="flex items-center gap-3">
              {isOnFinalCreationStep && (
                <button
                  type="button"
                  onClick={handleManualCreationFromFlow}
                  className="rounded-xl border border-white/15 px-3 py-1.5 text-sm text-neutral-200 transition-colors hover:border-white/40 hover:text-white"
                >
                  Create Custom Tool Manually
                </button>
              )}
              <GradientButton onClick={handleCreationPrimary} disabled={!canProceed}>
                {isOnFinalCreationStep ? creationBuilderButtonLabel : 'Next'}
              </GradientButton>
            </div>
          </div>
        </div>
      </Dialog>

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

      {showEnhanceSessionDialog && (
        <SessionDialog
          isOpen={showEnhanceSessionDialog}
          onClose={handleEnhanceSessionClose}
          agentId={builderAgentId}
          provider={enhanceSessionProvider}
          defaultModel={enhanceSessionModel}
          initialMessage={enhanceSessionInitialMessage}
          messagePlaceholder="help me point the electron path to my project, or give it access to the browser tools, and etc."
          initialSession={enhanceSessionInitialSession}
          autoLaunch={enhanceSessionAutoLaunch}
          onAutoLaunchComplete={handleEnhanceAutoLaunchComplete}
        />
      )}
    </div>
  );
}

export function BrowserToolsPage() {
  return <ToolsCategoryPage category="browser" />;
}

export function ShellToolsPage() {
  return <ToolsCategoryPage category="shell" />;
}

export function AppToolsPage() {
  return <ToolsCategoryPage category="app" />;
}

export function McpToolsPage() {
  return <ToolsCategoryPage category="mcps" />;
}
