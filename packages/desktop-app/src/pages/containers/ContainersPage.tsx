import { ROOT_AGENT_ID } from '@/components/session-viewer/session-dialog/types';

import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  AgentExamplePhrase,
  SessionConversation,
  Provider as SessionProvider,
} from '@aglit-ai/types';
import { TerminalSecuritySettings as ContainerSecuritySettings } from '@aglit-ai/types';
import {
  BookOpen,
  Container as ContainerIcon,
  Copy,
  History,
  Info,
  RotateCcw,
  Settings,
  Shield,
  Sparkles,
  Trash2,
} from 'lucide-react';

import { CopyableCodeSnippet } from '../../components/CopyableCodeSnippet';
import { Dialog } from '../../components/Dialog';
import { GradientButton } from '../../components/GradientButton';
import { Step, Stepper } from '../../components/Stepper';
import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  type FooterAction,
  SearchList,
  SearchListLayout,
  TabConfig,
} from '../../components/layouts';
import { SessionDialog } from '../../components/session-viewer/session-dialog/SessionDialog';
import { type TerminalSessionDescriptor } from '../../components/terminal/InteractiveTerminal';
import api from '../../hooks/api';
import { useToast } from '../../hooks/useToast';
import { useVmExecutionTarget } from '../../hooks/useVmExecutionTarget';
import { useProfileNavigationStore } from '../../stores/profileNavigationStore';
import { createBuildAction } from '../../utils/buildAction';
import { normalizeExamplePhrase } from '../../utils/examplePhraseUtils';
import { fetchProviderSettings } from '../../utils/providerSettings';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '../../utils/rootAgentContext';
import { ProfileInfoTab } from './components/tabs/ProfileInfoTab';
import { SecuritySettingsTab } from './components/tabs/SecuritySettingsTab';
import { SessionHistoryTab } from './components/tabs/SessionHistoryTab';

// Container Profile interface extending BaseListItem
interface ContainerProfile extends BaseListItem {
  isDefault?: boolean;
  categories?: string[];
  settings?: {
    securitySettings?: ContainerSecuritySettings;
    metadata?: {
      managed?: boolean;
      slug?: string;
      categories?: string[];
    };
  };
}

type ContainerCreationStep = 'details' | 'security' | 'build';

interface ContainerCreationDraft {
  name: string;
  summary: string;
  usageNotes: string;
  categories: string;
  runtime: 'podman' | 'docker';
  allowedCommands: string;
  allowedReadDirs: string;
  allowedWriteDirs: string;
  environmentNotes: string;
  additionalNotes: string;
}

interface ContainerProfileInfoTabProps {
  item: ContainerProfile;
  onUpdateProfile?: (
    profileId: string,
    details: { name: string; description: string; categories: string[] }
  ) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  resetSignal?: number;
  onSavingChange?: (saving: boolean) => void;
  saveSignal?: number;
  disabled?: boolean;
}

interface ContainerSecurityTabProps {
  item: ContainerProfile;
  onUpdateSecurity?: (profileId: string, config: ContainerSecuritySettings) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  resetSignal?: number;
  onSavingChange?: (saving: boolean) => void;
  saveSignal?: number;
  disabled?: boolean;
}

const ContainerProfileInfoTabContent = ({
  item,
  onUpdateProfile,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled,
}: ContainerProfileInfoTabProps) => (
  <ProfileInfoTab
    item={item}
    onUpdateProfile={onUpdateProfile}
    onDirtyChange={onDirtyChange}
    onSavingChange={onSavingChange}
    resetSignal={resetSignal}
    saveSignal={saveSignal}
    disabled={disabled}
  />
);

const ContainerSecuritySettingsTabContent = ({
  item,
  onUpdateSecurity,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled,
}: ContainerSecurityTabProps) => (
  <SecuritySettingsTab
    item={item}
    onUpdateSecurity={onUpdateSecurity}
    onDirtyChange={onDirtyChange}
    onSavingChange={onSavingChange}
    resetSignal={resetSignal}
    saveSignal={saveSignal}
    disabled={disabled}
  />
);

const ContainerSessionHistoryTabContent = ({ item }: { item: ContainerProfile }) => (
  <SessionHistoryTab item={item as any} />
);

const DEFAULT_ALLOWED_COMMANDS = [
  'ls',
  'cat',
  'grep',
  'find',
  'mkdir',
  'cp',
  'mv',
  'echo',
  'pwd',
  'head',
  'tail',
  'wc',
  'sort',
  'uniq',
  'touch',
  'file',
  'du',
  'df',
  'claude',
  'codex',
  'aglit',
];

const DEFAULT_SECURITY_CONFIG: ContainerSecuritySettings = {
  allowedReadDirectories: ['${workspace}', '${session}', '/tmp'],
  allowedWriteDirectories: ['${workspace}', '${session}', '/tmp'],
  allowedCommands: [...DEFAULT_ALLOWED_COMMANDS],
  containerRuntime: 'podman',
};

const getProfileRuntime = (profile: ContainerProfile | null | undefined): 'podman' | 'docker' => {
  const security = profile?.settings?.securitySettings;
  return security?.containerRuntime === 'docker' ? 'docker' : 'podman';
};

const profileRequiresContainer = (profile: ContainerProfile | null | undefined): boolean => {
  if (!profile) return false;
  const security = profile.settings?.securitySettings;
  if (!security) return false;

  if (security.executionMode === 'container') {
    return true;
  }

  const commands = Array.isArray(security.allowedCommands) ? security.allowedCommands : [];
  const readDirs = Array.isArray(security.allowedReadDirectories)
    ? security.allowedReadDirectories
    : [];
  const writeDirs = Array.isArray(security.allowedWriteDirectories)
    ? security.allowedWriteDirectories
    : [];

  const hasCommandRestrictions = commands.length > 0 && !commands.includes('*');
  const hasReadRestrictions = readDirs.length > 0 && !readDirs.includes('*');
  const hasWriteRestrictions = writeDirs.length > 0 && !writeDirs.includes('*');

  return hasCommandRestrictions || hasReadRestrictions || hasWriteRestrictions;
};

const deriveContainerCategories = (profile: ContainerProfile): string[] => {
  const explicitCategories = Array.isArray(profile.categories)
    ? profile.categories.filter(Boolean)
    : [];
  if (explicitCategories.length) {
    return explicitCategories;
  }

  const metadataCategories = Array.isArray(profile.settings?.metadata?.categories)
    ? profile.settings!.metadata!.categories.filter(Boolean)
    : [];
  if (metadataCategories.length) {
    return metadataCategories;
  }

  const tagCategories = Array.isArray(profile.tags)
    ? profile.tags.map(tag => tag.name).filter(Boolean)
    : [];

  return tagCategories;
};

const createContainerTag = (label: string, index: number) => {
  const trimmed = label.trim();
  const slug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '');

  return {
    id: slug ? `tag-${slug}` : `tag-${index}`,
    name: trimmed,
  };
};

const normalizeContainerProfile = (profile: ContainerProfile): ContainerProfile => {
  const categories = deriveContainerCategories(profile);
  const rawTags = Array.isArray(profile.tags) ? profile.tags : [];
  const normalizedTags =
    rawTags.length > 0
      ? rawTags
          .map((tag, index) => {
            if (typeof tag === 'string') {
              return createContainerTag(tag, index);
            }
            if (!tag?.name) {
              return null;
            }
            return {
              id: tag.id || createContainerTag(tag.name, index).id,
              name: tag.name,
              color: tag.color,
            };
          })
          .filter((tag): tag is { id: string; name: string; color?: string } => Boolean(tag))
      : categories.map((category, index) => createContainerTag(category, index));

  return {
    ...profile,
    categories,
    tags: normalizedTags,
  };
};

const primaryContainerCategory = (profile: ContainerProfile): string =>
  profile.categories?.[0] || 'Uncategorized';

export function ContainersPage() {
  const [profiles, setProfiles] = useState<ContainerProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [launchingProfiles, setLaunchingProfiles] = useState<Set<string>>(new Set());
  const [executionMode, setExecutionMode] = useState<'container' | 'unrestricted'>('unrestricted');
  const [profileInfoDirty, setProfileInfoDirty] = useState(false);
  const [securityDirty, setSecurityDirty] = useState(false);
  const [profileInfoSaving, setProfileInfoSaving] = useState(false);
  const [securitySaving, setSecuritySaving] = useState(false);
  const [profileSaveSignal, setProfileSaveSignal] = useState(0);
  const [securitySaveSignal, setSecuritySaveSignal] = useState(0);
  const [resetSignal, setResetSignal] = useState(0);
  const [cloneContainerLoading, setCloneContainerLoading] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [isClosingAllContainers, setIsClosingAllContainers] = useState(false);
  const [inlineTerminalSessions, setInlineTerminalSessions] = useState<
    Record<string, TerminalSessionDescriptor>
  >({});
  const [isCreationFlowOpen, setIsCreationFlowOpen] = useState(false);
  const [creationStep, setCreationStep] = useState<ContainerCreationStep>('details');
  const [creationDetails, setCreationDetails] = useState<ContainerCreationDraft>({
    name: '',
    summary: '',
    usageNotes: '',
    categories: '',
    runtime: DEFAULT_SECURITY_CONFIG.containerRuntime === 'docker' ? 'docker' : 'podman',
    allowedCommands: (DEFAULT_SECURITY_CONFIG.allowedCommands || []).join('\n'),
    allowedReadDirs: (DEFAULT_SECURITY_CONFIG.allowedReadDirectories || []).join('\n'),
    allowedWriteDirs: (DEFAULT_SECURITY_CONFIG.allowedWriteDirectories || []).join('\n'),
    environmentNotes: '',
    additionalNotes: '',
  });
  const pendingProfileNavigation = useProfileNavigationStore(state => state.pendingRequest);
  const consumeProfileNavigation = useProfileNavigationStore(state => state.consumeNavigation);
  const toast = useToast();
  const { runInVm, activeVm } = useVmExecutionTarget();
  const [showEnhanceSessionDialog, setShowEnhanceSessionDialog] = useState(false);
  const [enhanceSessionProvider, setEnhanceSessionProvider] = useState<SessionProvider>('claude');
  const [enhanceSessionModel, setEnhanceSessionModel] = useState<string | null>(null);
  const preferredProviderRef = useRef<SessionProvider>('claude');
  const preferredModelRef = useRef<string | null>(null);
  const [enhanceSessionContext, setEnhanceSessionContext] = useState<string | null>(null);
  const [enhanceExampleTagFilter, setEnhanceExampleTagFilter] = useState<string | string[] | null>(
    null
  );
  const [enhanceSessionInitialMessage, setEnhanceSessionInitialMessage] = useState('');
  const [enhanceSessionInitialSession, setEnhanceSessionInitialSession] =
    useState<SessionConversation | null>(null);
  const [enhanceSessionAutoLaunch, setEnhanceSessionAutoLaunch] = useState(false);
  const [showContainerDocs, setShowContainerDocs] = useState(false);
  const [containerDocsTab, setContainerDocsTab] = useState<
    'overview' | 'create' | 'update' | 'inspect'
  >('overview');
  const serverPortHint = useMemo(() => {
    if (typeof window !== 'undefined' && typeof (window as any) === 'object') {
      const fromWindow = (window as any).AGLIT_SERVER_PORT;
      if (typeof fromWindow === 'string' && fromWindow.trim().length > 0) {
        return fromWindow.trim();
      }
      if (typeof fromWindow === 'number') {
        return String(fromWindow);
      }
    }
    if (typeof process !== 'undefined' && process?.env) {
      const envPort =
        (typeof process.env.SERVER_PORT === 'string' && process.env.SERVER_PORT.trim()) ||
        (typeof process.env.PORT === 'string' && process.env.PORT.trim());
      if (envPort) {
        return envPort;
      }
    }
    return '49117';
  }, []);
  const containerApiBaseUrl = useMemo(() => `http://localhost:${serverPortHint}`, [serverPortHint]);
  const containerDocTabs = useMemo<Array<{ id: typeof containerDocsTab; label: string }>>(
    () => [
      { id: 'overview', label: 'Overview' },
      { id: 'create', label: 'Create Profile' },
      { id: 'update', label: 'Update Profile' },
      { id: 'inspect', label: 'Manage Profile' },
    ],
    []
  );
  const createContainerCurl = useMemo(
    () =>
      [
        `curl -X POST ${containerApiBaseUrl}/agents/root-agent/tools/execute \\`,
        "  -H 'Content-Type: application/json' \\",
        "  -d '{",
        '    "jsonrpc": "2.0",',
        '    "id": "create-container-profile",',
        '    "params": {',
        '      "name": "p1_container_builder_create_container_profile",',
        '      "arguments": {',
        '        "name": "Docs demo container",',
        '        "description": "Locked-down terminal for documentation workflows.",',
        '        "securitySettings": {',
        '          "allowedCommands": ["git", "npm", "pnpm", "ls", "cat"],',
        '          "allowedReadDirectories": ["${workspace}", "${session}"],',
        '          "allowedWriteDirectories": ["${session}"],',
        '          "workingDirectory": "${workspace}",',
        '          "environmentVariables": { "NODE_ENV": "development" }',
        '        }',
        '      }',
        '    },',
        '    "context": {',
        '      "agentId": "root-agent",',
        '      "sessionId": "container-docs-session"',
        '    },',
        '    "_meta": { "sessionId": "container-docs-session" }',
        "  }'",
      ].join('\n'),
    [containerApiBaseUrl]
  );
  const updateContainerCurl = useMemo(
    () =>
      [
        `curl -X POST ${containerApiBaseUrl}/agents/root-agent/tools/execute \\`,
        "  -H 'Content-Type: application/json' \\",
        "  -d '{",
        '    "jsonrpc": "2.0",',
        '    "id": "update-container-profile",',
        '    "params": {',
        '      "name": "p1_container_builder_update_container_profile",',
        '      "arguments": {',
        '        "profileId": "container-profile-id",',
        '        "description": "Allow package upgrades during build.",',
        '        "securitySettings": {',
        '          "allowedCommands": ["git", "pnpm", "npm", "ls", "cat", "curl"],',
        '          "timeoutSeconds": 180,',
        '          "workingDirectory": "${workspace}"',
        '        }',
        '      }',
        '    },',
        '    "context": {',
        '      "agentId": "root-agent",',
        '      "sessionId": "container-docs-session"',
        '    },',
        '    "_meta": { "sessionId": "container-docs-session" }',
        "  }'",
      ].join('\n'),
    [containerApiBaseUrl]
  );
  const inspectContainerCurl = useMemo(
    () =>
      [
        `curl -X POST ${containerApiBaseUrl}/agents/root-agent/tools/execute \\`,
        "  -H 'Content-Type: application/json' \\",
        "  -d '{",
        '    "jsonrpc": "2.0",',
        '    "id": "inspect-container-profile",',
        '    "params": {',
        '      "name": "p1_container_builder_get_container_profile",',
        '      "arguments": { "profileId": "container-profile-id" }',
        '    },',
        '    "context": {',
        '      "agentId": "root-agent",',
        '      "sessionId": "container-docs-session"',
        '    },',
        '    "_meta": { "sessionId": "container-docs-session" }',
        "  }'",
      ].join('\n'),
    [containerApiBaseUrl]
  );

  const creationSteps = useMemo<Step[]>(
    () => [
      {
        key: 'details',
        label: 'Details',
        description: 'Describe the container profile’s purpose and core workflows.',
      },
      {
        key: 'security',
        label: 'Policies',
        description: 'Outline runtime guardrails, filesystem rules, and allowed commands.',
      },
      {
        key: 'build',
        label: 'Review',
        description: 'Confirm the configuration before creating the profile.',
      },
    ],
    []
  );

  const creationStepOrder = useMemo(
    () => creationSteps.map(step => step.key as ContainerCreationStep),
    [creationSteps]
  );

  const creationCurrentIndex = useMemo(
    () => creationStepOrder.findIndex(step => step === creationStep),
    [creationStep, creationStepOrder]
  );

  const isOnFinalCreationStep = creationCurrentIndex === creationStepOrder.length - 1;

  const updateCreationDetails = useCallback(
    <K extends keyof ContainerCreationDraft>(key: K, value: ContainerCreationDraft[K]) => {
      setCreationDetails(prev => ({
        ...prev,
        [key]: value,
      }));
    },
    []
  );
  const handleOpenContainerDocs = useCallback(() => {
    setShowContainerDocs(true);
  }, []);
  const handleCloseContainerDocs = useCallback(() => {
    setShowContainerDocs(false);
  }, []);

  const closeCreationFlow = useCallback(() => {
    setIsCreationFlowOpen(false);
    setCreationStep('details');
    setCreationSaving(false);
  }, []);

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
      console.error('❌ [ContainersPage] Failed to resolve preferred provider:', error);
      return {
        provider: preferredProviderRef.current,
        model: preferredModelRef.current,
      };
    }
  }, []);

  useEffect(() => {
    void fetchPreferredProvider();
  }, [fetchPreferredProvider]);

  const handleCreationBack = useCallback(() => {
    if (creationCurrentIndex <= 0) {
      return;
    }
    const previousKey = creationStepOrder[creationCurrentIndex - 1];
    setCreationStep(previousKey);
  }, [creationCurrentIndex, creationStepOrder]);

  const handleCreationNext = useCallback(() => {
    if (creationCurrentIndex >= creationStepOrder.length - 1) {
      return;
    }
    const nextKey = creationStepOrder[creationCurrentIndex + 1];
    setCreationStep(nextKey);
  }, [creationCurrentIndex, creationStepOrder]);

  const canProceed = useMemo(() => {
    if (creationStep === 'details') {
      return creationDetails.name.trim().length > 0 && creationDetails.summary.trim().length > 0;
    }
    return true;
  }, [creationDetails.name, creationDetails.summary, creationStep]);

  const parseList = useCallback((value: string) => {
    return value
      .split(/[\n,]+/)
      .map(entry => entry.trim())
      .filter(Boolean);
  }, []);

  const creationSummaryPayload = useMemo(() => {
    const allowedCommands = parseList(creationDetails.allowedCommands);
    const allowedReadDirectories = parseList(creationDetails.allowedReadDirs);
    const allowedWriteDirectories = parseList(creationDetails.allowedWriteDirs);
    const categories = parseList(creationDetails.categories);
    const usageNotes = creationDetails.usageNotes
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);

    const summary = creationDetails.summary.trim();
    const environmentNotes = creationDetails.environmentNotes.trim();
    const additionalNotes = creationDetails.additionalNotes.trim();

    return {
      name: creationDetails.name.trim() || 'Container Profile',
      summary,
      usageNotes,
      categories,
      runtime: creationDetails.runtime,
      allowedCommands,
      allowedReadDirectories,
      allowedWriteDirectories,
      environmentNotes,
      additionalNotes,
    };
  }, [creationDetails, parseList]);

  const creationReviewBody = useMemo(() => {
    const payload = creationSummaryPayload;

    const allowedCommands =
      payload.allowedCommands.length > 0
        ? payload.allowedCommands
        : [...(DEFAULT_SECURITY_CONFIG.allowedCommands || [])];
    const allowedReadDirectories =
      payload.allowedReadDirectories.length > 0
        ? payload.allowedReadDirectories
        : [...(DEFAULT_SECURITY_CONFIG.allowedReadDirectories || [])];
    const allowedWriteDirectories =
      payload.allowedWriteDirectories.length > 0
        ? payload.allowedWriteDirectories
        : [...(DEFAULT_SECURITY_CONFIG.allowedWriteDirectories || [])];

    const securitySettings: ContainerSecuritySettings = {
      allowedCommands,
      allowedReadDirectories,
      allowedWriteDirectories,
      containerRuntime: payload.runtime,
    };

    const metadata: Record<string, any> = {};
    if (payload.categories.length > 0) {
      metadata.categories = payload.categories;
    }
    if (payload.summary) {
      metadata.summary = payload.summary;
    }
    if (payload.usageNotes.length > 0) {
      metadata.usageNotes = payload.usageNotes;
    }
    if (payload.environmentNotes) {
      metadata.environmentNotes = payload.environmentNotes;
    }
    if (payload.additionalNotes) {
      metadata.additionalNotes = payload.additionalNotes;
    }

    const descriptionSections: string[] = [];
    if (payload.summary) {
      descriptionSections.push(payload.summary);
    }
    if (payload.usageNotes.length > 0) {
      descriptionSections.push(payload.usageNotes.join('\n'));
    }
    if (payload.environmentNotes) {
      descriptionSections.push(`Environment Notes:\n${payload.environmentNotes}`);
    }
    if (payload.additionalNotes) {
      descriptionSections.push(`Additional Notes:\n${payload.additionalNotes}`);
    }

    const description =
      descriptionSections.length > 0 ? descriptionSections.join('\n\n') : payload.name;

    const body: Record<string, any> = {
      name: payload.name,
      description,
      settings: {
        securitySettings,
      },
    };

    if (Object.keys(metadata).length > 0) {
      body.settings.metadata = metadata;
    }

    return body;
  }, [creationSummaryPayload]);

  const creationSummaryJson = useMemo(
    () => JSON.stringify(creationReviewBody, null, 2),
    [creationReviewBody]
  );

  const [creationSaving, setCreationSaving] = useState(false);

  const renderCreationStepContent = () => {
    if (creationStep === 'details') {
      return (
        <div className="space-y-4">
          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">Profile name</label>
            <input
              type="text"
              value={creationDetails.name}
              onChange={(event: ChangeEvent<HTMLInputElement>) =>
                updateCreationDetails('name', event.target.value)
              }
              placeholder="New Container Profile"
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              Summary / mission
            </label>
            <textarea
              value={creationDetails.summary}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('summary', event.target.value)
              }
              rows={3}
              placeholder="Explain what this container profile enables (e.g., node.js builds, headless CLI automation, secure secret rotation)."
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">Usage notes</label>
            <textarea
              value={creationDetails.usageNotes}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('usageNotes', event.target.value)
              }
              rows={3}
              placeholder={
                'When to use this container...\nRequired binaries or tools...\nValidation checklist...'
              }
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
            />
            <p className="text-xs text-neutral-500">
              Optional. Provide one note per line to capture guidance for teammates.
            </p>
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">Categories</label>
            <input
              type="text"
              value={creationDetails.categories}
              onChange={(event: ChangeEvent<HTMLInputElement>) =>
                updateCreationDetails('categories', event.target.value)
              }
              placeholder="Build Systems, Internal Tooling"
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
            />
            <p className="text-xs text-neutral-500">Comma-separated list used for tagging.</p>
          </div>
        </div>
      );
    }

    if (creationStep === 'security') {
      return (
        <div className="space-y-4">
          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">Runtime</label>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => updateCreationDetails('runtime', 'podman')}
                className={`rounded-xl border px-3 py-2 text-sm transition-all ${
                  creationDetails.runtime === 'podman'
                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-100'
                    : 'border-white/10 bg-white/5 text-neutral-200 hover:border-emerald-300/60 hover:text-emerald-100'
                }`}
              >
                Podman
              </button>
              <button
                type="button"
                onClick={() => updateCreationDetails('runtime', 'docker')}
                className={`rounded-xl border px-3 py-2 text-sm transition-all ${
                  creationDetails.runtime === 'docker'
                    ? 'border-sky-400 bg-sky-500/20 text-sky-100'
                    : 'border-white/10 bg-white/5 text-neutral-200 hover:border-sky-300/60 hover:text-sky-100'
                }`}
              >
                Docker
              </button>
            </div>
            <p className="text-xs text-neutral-500">
              Choose the container engine this profile should run inside.
            </p>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-2">
              <label className="block text-sm font-semibold text-neutral-100">
                Allowed commands
              </label>
              <textarea
                value={creationDetails.allowedCommands}
                onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                  updateCreationDetails('allowedCommands', event.target.value)
                }
                rows={6}
                placeholder={'ls\ncat\ngit\nnpm\nnode'}
                className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-amber-400 focus:outline-none focus:ring-1 focus:ring-amber-400"
              />
              <p className="text-xs text-neutral-500">
                One command per line. Use <code>*</code> for unrestricted access.
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-sm font-semibold text-neutral-100">
                Allowed read directories
              </label>
              <textarea
                value={creationDetails.allowedReadDirs}
                onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                  updateCreationDetails('allowedReadDirs', event.target.value)
                }
                rows={6}
                placeholder={'${workspace}\n${session}\n/tmp'}
                className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-blue-400 focus:outline-none focus:ring-1 focus:ring-blue-400"
              />
              <p className="text-xs text-neutral-500">
                One path per line. Use <code>*</code> to allow any read.
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              Allowed write directories
            </label>
            <textarea
              value={creationDetails.allowedWriteDirs}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('allowedWriteDirs', event.target.value)
              }
              rows={4}
              placeholder={'${workspace}\n${session}\n/tmp'}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-purple-400 focus:outline-none focus:ring-1 focus:ring-purple-400"
            />
            <p className="text-xs text-neutral-500">
              One path per line. Use <code>*</code> to allow any write.
            </p>
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              Environment provisioning notes
            </label>
            <textarea
              value={creationDetails.environmentNotes}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('environmentNotes', event.target.value)
              }
              rows={4}
              placeholder="List required packages, language runtimes, env vars, or services to install."
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-indigo-400 focus:outline-none focus:ring-1 focus:ring-indigo-400"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              Additional security or operational notes
            </label>
            <textarea
              value={creationDetails.additionalNotes}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('additionalNotes', event.target.value)
              }
              rows={4}
              placeholder="Mention secrets handling, MFA requirements, audit expectations, or anything else to remember."
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-rose-400 focus:outline-none focus:ring-1 focus:ring-rose-400"
            />
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-white/10 bg-white/[0.05] p-4 text-sm text-neutral-200">
          Review the configuration below before creating the container profile. Make sure everything
          looks correct.
        </div>
        <pre className="max-h-64 overflow-auto rounded-xl border border-white/10 bg-slate-950/70 p-4 text-xs text-emerald-100">
          {creationSummaryJson}
        </pre>
        <div className="rounded-xl border border-white/10 bg-white/[0.05] p-4 text-xs text-neutral-400">
          This configuration will be used to create the container profile and document its usage.
          Add final context above if something is missing.
        </div>
      </div>
    );
  };

  const getInlineTerminalDescriptor = useCallback(
    (profileId: string) => inlineTerminalSessions[profileId] ?? null,
    [inlineTerminalSessions]
  );

  const requestInlineTerminal = useCallback(
    async (profileId: string) => {
      const descriptor = inlineTerminalSessions[profileId];
      if (descriptor) {
        return descriptor;
      }
      throw new Error('Launch this container profile to open its terminal here.');
    },
    [inlineTerminalSessions]
  );

  const clearInlineTerminal = useCallback(
    async (profileId: string) => {
      const descriptor = inlineTerminalSessions[profileId];
      if (descriptor?.terminalSessionId) {
        try {
          await api.call({
            method: 'DELETE',
            path: '/terminal/sessions/:sessionId',
            params: { sessionId: descriptor.terminalSessionId },
          });
        } catch (error) {
          console.warn('Failed to close container terminal session:', error);
        }
      }
      setInlineTerminalSessions(prev => {
        if (!(profileId in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[profileId];
        return next;
      });
    },
    [inlineTerminalSessions]
  );

  const isProfileLaunching = useCallback(
    (profileId: string) => launchingProfiles.has(profileId),
    [launchingProfiles]
  );

  const loadProfiles = useCallback(async () => {
    try {
      setLoading(true);
      const response = await api.call({ method: 'GET', path: '/terminals/profiles' });
      const profileList = (response.profiles || []).map(normalizeContainerProfile);
      setProfiles(profileList);

      // Only clear selection if currently selected profile no longer exists
      setSelectedProfileId(prev => {
        if (prev && profileList.some((profile: ContainerProfile) => profile.id === prev)) {
          return prev;
        }
        return null;
      });
    } catch (error) {
      console.error('Failed to load container profiles:', error);
    } finally {
      setLoading(false);
    }
  }, [setLoading, setProfiles, setSelectedProfileId]);

  const handleQuickCreateProfile = useCallback(async () => {
    const baseName = 'New Container Profile';
    const existingNames = new Set(profiles.map(profile => profile.name));
    let candidateName = baseName;
    let suffix = 2;
    while (existingNames.has(candidateName)) {
      candidateName = `${baseName} ${suffix}`;
      suffix += 1;
    }

    const defaultSecurity: ContainerSecuritySettings = {
      allowedReadDirectories: [...(DEFAULT_SECURITY_CONFIG.allowedReadDirectories || [])],
      allowedWriteDirectories: [...(DEFAULT_SECURITY_CONFIG.allowedWriteDirectories || [])],
      allowedCommands: [...(DEFAULT_SECURITY_CONFIG.allowedCommands || [])],
      containerRuntime: DEFAULT_SECURITY_CONFIG.containerRuntime,
    };

    try {
      const response = await api.call<{ profile?: ContainerProfile }>({
        method: 'POST',
        path: '/terminals/profiles',
        body: {
          name: candidateName,
          description: '',
          settings: {
            securitySettings: defaultSecurity,
          },
        },
      });

      const createdProfile = response?.profile
        ? normalizeContainerProfile(response.profile as ContainerProfile)
        : null;

      if (createdProfile) {
        setProfiles(prev => {
          const next = [...prev, createdProfile].sort((a, b) => a.name.localeCompare(b.name));
          return next;
        });
        setSelectedProfileId(createdProfile.id);
        toast.success('Container profile created.');
      } else {
        await loadProfiles();
      }
    } catch (error) {
      console.error('Failed to create container profile:', error);
      toast.error('Failed to create container profile. Please try again.');
    }
  }, [loadProfiles, profiles, setProfiles, setSelectedProfileId, toast]);

  const createProfileFromDraft = useCallback(async () => {
    const body = creationReviewBody;
    const response = await api.call<{ profile?: ContainerProfile }>({
      method: 'POST',
      path: '/terminals/profiles',
      body,
    });

    const createdProfile = response?.profile
      ? normalizeContainerProfile(response.profile as ContainerProfile)
      : null;

    if (createdProfile) {
      setProfiles(prev => {
        const next = [...prev, createdProfile].sort((a, b) => a.name.localeCompare(b.name));
        return next;
      });
      setSelectedProfileId(createdProfile.id);
      toast.success('Container profile created.');
    } else {
      await loadProfiles();
    }
  }, [creationReviewBody, loadProfiles, setProfiles, setSelectedProfileId, toast]);

  // Load profiles on component mount and create default containerized profile
  useEffect(() => {
    loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    if (loading) {
      return;
    }
    const request = pendingProfileNavigation;
    if (!request || request.type !== 'container') {
      return;
    }

    setSelectedProfileId(request.profileId);
    consumeProfileNavigation();
  }, [consumeProfileNavigation, loading, pendingProfileNavigation, profiles]);

  const handleLaunchProfile = async (profileId: string) => {
    const profileForLaunch = profiles.find(profile => profile.id === profileId) || null;
    if (!profileForLaunch) {
      toast.error('Selected profile not found.');
      return;
    }

    const requiresContainerForLaunch = profileRequiresContainer(profileForLaunch);
    const runtimeForLaunch = getProfileRuntime(profileForLaunch);

    try {
      console.log('Launching container profile:', profileId);

      // Set loading state for this profile
      setLaunchingProfiles(prev => new Set(prev).add(profileId));

      // Use the dedicated container profile launch API
      const response = await api.call({
        method: 'POST',
        path: '/terminals/profiles/:profileId/launch',
        params: { profileId },
        body: {
          executionMode: executionMode,
          containerRuntime: runtimeForLaunch,
          agentId: 'terminal-profile',
        },
      });

      if (response.success) {
        console.log('✅ Container profile launched successfully');
        console.log('Session ID:', response.session?.sessionId);
        // Refresh profiles to get updated lastUsed time
        await loadProfiles();
        toast.success(
          requiresContainerForLaunch
            ? `Container environment launched inside ${runtimeForLaunch === 'docker' ? 'Docker' : 'Podman'} container.`
            : 'Container environment launched successfully.'
        );

        const sessionInfo = response.session as
          | { sessionId?: string; terminalId?: string }
          | undefined;
        const streamInfo = response.stream as
          | { sessionId?: string; streamId?: string; terminalId?: string }
          | undefined;
        const sessionIdValue =
          typeof sessionInfo?.sessionId === 'string'
            ? sessionInfo.sessionId
            : typeof streamInfo?.sessionId === 'string'
              ? streamInfo.sessionId
              : undefined;
        const streamIdValue =
          (sessionInfo && typeof (sessionInfo as any).streamId === 'string'
            ? ((sessionInfo as any).streamId as string)
            : undefined) ??
          (streamInfo && typeof streamInfo.streamId === 'string' ? streamInfo.streamId : undefined);
        const terminalId =
          (sessionInfo && typeof sessionInfo.terminalId === 'string'
            ? sessionInfo.terminalId
            : undefined) ??
          (streamInfo && typeof streamInfo.terminalId === 'string'
            ? streamInfo.terminalId
            : undefined) ??
          sessionIdValue;

        if (sessionIdValue && streamIdValue) {
          setInlineTerminalSessions(prev => ({
            ...prev,
            [profileId]: {
              sessionId: sessionIdValue,
              streamId: streamIdValue,
              terminalSessionId: terminalId ?? sessionIdValue,
              agentId: 'terminal-profile',
            },
          }));
        }

        if (terminalId) {
          try {
            await api.call({
              method: 'POST',
              path: '/terminal/sessions/:sessionId/open-window',
              params: { sessionId: terminalId },
              body: {
                displayName: profileForLaunch.name,
              },
            });
          } catch (openError) {
            console.error('Failed to open native terminal window:', openError);
            toast.error(
              'Container launched, but the terminal window could not be opened automatically.'
            );
          }
        }
      } else {
        console.error('❌ Failed to launch container profile:', response.error || 'Unknown error');
        toast.error(response.message || 'Failed to launch container profile.');
      }
    } catch (error) {
      console.error('Failed to launch container profile:', error);
      const message = error instanceof Error ? error.message : String(error);
      const normalized = message.toLowerCase();
      if (
        normalized.includes('podman') ||
        normalized.includes('docker') ||
        normalized.includes('container')
      ) {
        toast.error(
          runtimeForLaunch === 'docker'
            ? 'Docker is required for this container profile. Please ensure Docker Desktop is running and try again.'
            : 'Podman is required for this container profile. Please ensure Podman is running (for example, `podman machine start`) and try again.'
        );
      } else {
        toast.error('Failed to launch container profile. Please try again.');
      }
    } finally {
      // Remove loading state for this profile
      setLaunchingProfiles(prev => {
        const newSet = new Set(prev);
        newSet.delete(profileId);
        return newSet;
      });
    }
  };

  const handleDeleteProfile = async (profileId: string) => {
    const profile = profiles.find(p => p.id === profileId);
    if (profile?.isDefault || profile?.settings?.metadata?.managed) {
      toast.error('Default container profiles cannot be deleted.');
      return;
    }

    if (!window.confirm('Are you sure you want to delete this container profile?')) {
      return;
    }

    try {
      await api.call({ method: 'DELETE', path: `/terminals/profiles/${profileId}` });
      setProfiles(prev => prev.filter(p => p.id !== profileId));
      if (selectedProfileId === profileId) {
        setSelectedProfileId(null);
      }
    } catch (error) {
      console.error('Failed to delete container profile:', error);
      toast.error('Failed to delete container profile.');
    }
  };

  const handleSecurityUpdate = useCallback(
    async (profileId: string, config: ContainerSecuritySettings) => {
      const sanitizedReadDirectories = Array.from(
        new Set((config.allowedReadDirectories || []).map(dir => dir.trim()).filter(Boolean))
      );

      const sanitizedWriteDirectories = Array.from(
        new Set((config.allowedWriteDirectories || []).map(dir => dir.trim()).filter(Boolean))
      );

      if (sanitizedReadDirectories.length === 0) {
        sanitizedReadDirectories.push(...(DEFAULT_SECURITY_CONFIG.allowedReadDirectories || []));
      }

      if (sanitizedWriteDirectories.length === 0) {
        sanitizedWriteDirectories.push(...(DEFAULT_SECURITY_CONFIG.allowedWriteDirectories || []));
      }

      const mergedReadDirectories = Array.from(
        new Set([...sanitizedReadDirectories, ...sanitizedWriteDirectories])
      );

      const sanitizedCommands = config.allowedCommands
        ? Array.from(new Set(config.allowedCommands.map(cmd => cmd.trim()).filter(Boolean)))
        : [];

      const effectiveCommands = (() => {
        if (!sanitizedCommands.length) {
          return [...DEFAULT_ALLOWED_COMMANDS];
        }

        if (sanitizedCommands.includes('*')) {
          return ['*'];
        }

        return sanitizedCommands;
      })();

      const workingDirectory = config.workingDirectory?.trim() || undefined;
      const containerRuntimeValue = config.containerRuntime === 'docker' ? 'docker' : 'podman';

      const securityPayload: ContainerSecuritySettings = {
        ...(workingDirectory ? { workingDirectory } : {}),
        allowedReadDirectories: mergedReadDirectories,
        allowedWriteDirectories: sanitizedWriteDirectories,
        allowedCommands: effectiveCommands,
        containerRuntime: containerRuntimeValue,
      };

      try {
        const response = await api.call({
          method: 'PUT',
          path: `/terminals/profiles/${profileId}`,
          body: {
            settings: {
              securitySettings: securityPayload,
            },
          },
        });

        const updatedProfile = response.profile
          ? normalizeContainerProfile(response.profile)
          : null;

        setProfiles(prev =>
          prev
            .map(profile => {
              if (profile.id !== profileId) {
                return profile;
              }

              if (updatedProfile) {
                return updatedProfile;
              }

              return {
                ...profile,
                settings: {
                  ...profile.settings,
                  securitySettings: securityPayload,
                },
              };
            })
            .sort((a, b) => a.name.localeCompare(b.name))
        );
      } catch (error) {
        console.error('Failed to update container security settings:', error);
        throw error;
      }
    },
    []
  );

  const handleProfileDetailsUpdate = useCallback(
    async (
      profileId: string,
      details: { name: string; description: string; categories: string[] }
    ) => {
      const trimmedName = details.name.trim();
      if (!trimmedName) {
        return;
      }

      const trimmedDescription = details.description.trim();
      const existingProfile = profiles.find(profile => profile.id === profileId);
      const existingMetadata = existingProfile?.settings?.metadata ?? {};
      const metadata = { ...existingMetadata, categories: details.categories };

      try {
        const response = await api.call({
          method: 'PUT',
          path: `/terminals/profiles/${profileId}`,
          body: {
            name: trimmedName,
            description: trimmedDescription,
            categories: details.categories,
            settings: {
              metadata,
            },
          },
        });

        if (response.profile) {
          setProfiles(prev =>
            prev
              .map(profile =>
                profile.id === profileId ? normalizeContainerProfile(response.profile) : profile
              )
              .sort((a, b) => a.name.localeCompare(b.name))
          );
        }
      } catch (error) {
        console.error('Failed to update container profile details:', error);
        throw error;
      }
    },
    [profiles, setProfiles]
  );

  // Get selected profile
  const selectedProfile = profiles.find(profile => profile.id === selectedProfileId) || null;
  const requiresContainer = profileRequiresContainer(selectedProfile);
  const selectedRuntime = getProfileRuntime(selectedProfile);

  useEffect(() => {
    if (requiresContainer) {
      setExecutionMode('container');
    }
  }, [requiresContainer]);

  const isSelectedProfileManaged = Boolean(
    selectedProfile?.isDefault || selectedProfile?.settings?.metadata?.managed
  );

  const containerSessionContext = useMemo(() => {
    if (!selectedProfile) {
      return null;
    }

    try {
      const contextPayload = {
        profile: {
          id: selectedProfile.id,
          name: selectedProfile.name,
          description: selectedProfile.description,
          categories: selectedProfile.categories,
          runtime: getProfileRuntime(selectedProfile),
          managed: Boolean(
            selectedProfile.settings?.metadata?.managed || selectedProfile.isDefault
          ),
        },
        settings: selectedProfile.settings ?? {},
      };

      return [
        'Session context: this is the current container profile configuration the user is editing. Use it as the reference when proposing changes.',
        JSON.stringify(contextPayload, null, 2),
      ].join('\n\n');
    } catch (error) {
      console.warn(
        '⚠️ [ContainersPage] Failed to serialize container profile context for builder session:',
        error
      );
      return null;
    }
  }, [selectedProfile]);

  const filteredProfiles = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      return profiles;
    }

    return profiles.filter(profile => {
      const searchableText = [
        profile.name,
        profile.description,
        profile.settings?.securitySettings?.workingDirectory ||
          profile.settings?.securitySettings?.workingDirectory,
        ...(profile.categories || []),
      ]
        .join(' ')
        .toLowerCase();

      return searchableText.includes(query);
    });
  }, [profiles, searchQuery]);

  const filters: FilterPill[] = [{ id: 'all', label: 'All', count: filteredProfiles.length }];

  const profileSections = useMemo(
    () =>
      Array.from(
        filteredProfiles.reduce((map, profile) => {
          const label = primaryContainerCategory(profile);
          const key = label.toLowerCase();
          if (!map.has(key)) {
            map.set(key, { id: key, label, items: [] as ContainerProfile[] });
          }
          map.get(key)!.items.push(profile);
          return map;
        }, new Map<string, { id: string; label: string; items: ContainerProfile[] }>())
      )
        .map(([, section]) => ({
          ...section,
          items: section.items.sort((a, b) => a.name.localeCompare(b.name)),
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [filteredProfiles]
  );

  const handleProfileInfoDirtyChange = useCallback((dirty: boolean) => {
    setProfileInfoDirty(dirty);
  }, []);

  const handleSecurityDirtyChange = useCallback((dirty: boolean) => {
    setSecurityDirty(dirty);
  }, []);

  const handleProfileInfoSavingChange = useCallback((saving: boolean) => {
    setProfileInfoSaving(saving);
  }, []);

  const handleSecuritySavingChange = useCallback((saving: boolean) => {
    setSecuritySaving(saving);
  }, []);

  const tabs: TabConfig[] = useMemo(
    () => [
      {
        id: 'info',
        label: 'Details',
        icon: <Info size={16} />,
        component: ContainerProfileInfoTabContent,
        additionalProps: {
          onUpdateProfile: handleProfileDetailsUpdate,
          onDirtyChange: handleProfileInfoDirtyChange,
          onSavingChange: handleProfileInfoSavingChange,
          resetSignal,
          saveSignal: profileSaveSignal,
          disabled: isSelectedProfileManaged,
        },
      },
      {
        id: 'security',
        label: 'Security',
        icon: <Shield size={16} />,
        component: ContainerSecuritySettingsTabContent,
        additionalProps: {
          onUpdateSecurity: handleSecurityUpdate,
          onDirtyChange: handleSecurityDirtyChange,
          onSavingChange: handleSecuritySavingChange,
          resetSignal,
          saveSignal: securitySaveSignal,
          disabled: isSelectedProfileManaged,
        },
      },
      {
        id: 'sessions',
        label: 'Sessions',
        icon: <History size={16} />,
        component: ContainerSessionHistoryTabContent,
      },
    ],
    [
      handleProfileDetailsUpdate,
      handleProfileInfoDirtyChange,
      handleProfileInfoSavingChange,
      handleSecurityDirtyChange,
      handleSecuritySavingChange,
      handleSecurityUpdate,
      resetSignal,
      profileSaveSignal,
      securitySaveSignal,
      isSelectedProfileManaged,
    ]
  );

  const handleCreationPrimary = useCallback(async () => {
    if (creationSaving) {
      return;
    }

    if (isOnFinalCreationStep) {
      try {
        setCreationSaving(true);
        await createProfileFromDraft();
        closeCreationFlow();
      } catch (error) {
        console.error('Failed to create container profile from creation flow:', error);
        toast.error('Failed to create container profile. Please try again.');
      } finally {
        setCreationSaving(false);
      }
      return;
    }
    handleCreationNext();
  }, [
    closeCreationFlow,
    createProfileFromDraft,
    creationSaving,
    handleCreationNext,
    isOnFinalCreationStep,
    toast,
  ]);

  const applyContainerContext = useCallback(() => {
    const contextPayload = resolveRootAgentContext(
      ROOT_AGENT_CONTEXT_IDS.containerProfile,
      containerSessionContext
    );
    setEnhanceSessionContext(contextPayload.sessionContext);
    setEnhanceExampleTagFilter(contextPayload.examplePhraseTagFilter ?? null);
    return contextPayload.defaultInitialMessage ?? '';
  }, [containerSessionContext]);

  const handleEnhanceProfile = useCallback(
    async (examplePhrase?: AgentExamplePhrase | string) => {
      if (!selectedProfile) {
        toast.error('Select a container profile first.');
        return;
      }

      if (selectedProfile.isDefault || selectedProfile.settings?.metadata?.managed) {
        toast.info('Managed container profiles cannot be enhanced.');
        return;
      }

      const normalizedPhrase =
        typeof examplePhrase === 'string'
          ? normalizeExamplePhrase(examplePhrase)
          : normalizeExamplePhrase(examplePhrase ?? null);
      const starterMessage = normalizedPhrase?.phrase ?? '';
      const autoLaunch = starterMessage.length > 0;

      try {
        const { provider, model } = await fetchPreferredProvider();
        setEnhanceSessionProvider(provider);
        setEnhanceSessionModel(model);
      } catch (error) {
        console.error('Failed to prepare container profile builder session:', error);
        setEnhanceSessionProvider(preferredProviderRef.current);
        setEnhanceSessionModel(preferredModelRef.current);
        toast.error('Unable to resolve preferred provider. Using fallback settings.');
      }

      const defaultMessage = applyContainerContext();
      setEnhanceSessionInitialSession(null);
      setEnhanceSessionInitialMessage(starterMessage || defaultMessage);
      setEnhanceSessionAutoLaunch(autoLaunch);
      setShowEnhanceSessionDialog(true);
    },
    [
      applyContainerContext,
      fetchPreferredProvider,
      preferredModelRef,
      preferredProviderRef,
      selectedProfile,
      toast,
    ]
  );

  const handleEnhanceSessionClose = useCallback(() => {
    setShowEnhanceSessionDialog(false);
    setEnhanceSessionInitialMessage('');
    setEnhanceSessionAutoLaunch(false);
    setEnhanceSessionInitialSession(null);
    setEnhanceSessionContext(null);
    setEnhanceExampleTagFilter(null);
  }, []);

  const handleEnhanceAutoLaunchComplete = useCallback(() => {
    setEnhanceSessionAutoLaunch(false);
  }, []);

  const generateContainerCloneName = useCallback(
    (baseName: string) => {
      const existing = new Set(profiles.map(profile => profile.name.trim()));
      const trimmed = baseName.trim() || 'Container Profile';
      let candidate = `${trimmed} (Copy)`;
      let counter = 2;
      while (existing.has(candidate)) {
        candidate = `${trimmed} (Copy ${counter})`;
        counter += 1;
      }
      return candidate;
    },
    [profiles]
  );

  const handleCloneProfile = useCallback(async () => {
    if (!selectedProfile) return;
    setCloneContainerLoading(true);
    try {
      const cloneName = generateContainerCloneName(selectedProfile.name || 'Container Profile');
      const clonedSettings = JSON.parse(JSON.stringify(selectedProfile.settings ?? {}));
      if (clonedSettings?.metadata) {
        const { managed, slug, ...restMetadata } = clonedSettings.metadata;
        clonedSettings.metadata = restMetadata;
      }

      const response = await api.call<{ profile?: ContainerProfile }>({
        method: 'POST',
        path: '/terminals/profiles',
        body: {
          name: cloneName,
          description: selectedProfile.description || '',
          settings: clonedSettings,
        },
      });

      const createdProfile = response?.profile
        ? normalizeContainerProfile(response.profile as ContainerProfile)
        : null;

      if (createdProfile) {
        setProfiles(prev => {
          const next = [...prev, createdProfile].sort((a, b) => a.name.localeCompare(b.name));
          return next;
        });
        setSelectedProfileId(createdProfile.id);
        toast.success('Container profile cloned.');
      } else {
        await loadProfiles();
      }
    } catch (error) {
      console.error('Failed to clone container profile:', error);
      toast.error('Failed to clone container profile.');
    } finally {
      setCloneContainerLoading(false);
    }
  }, [
    generateContainerCloneName,
    loadProfiles,
    selectedProfile,
    setProfiles,
    setSelectedProfileId,
    toast,
  ]);

  const handleCloseAllContainers = useCallback(async () => {
    try {
      setIsClosingAllContainers(true);

      const response = await api.call<{ sessions?: any[] }>({
        method: 'GET',
        path: '/terminal/sessions',
      });

      const allSessions = Array.isArray(response?.sessions) ? response.sessions : [];
      const containerProfileIds = new Set(profiles.map(profile => profile.id));
      const sessionIdsToClose = new Set<string>();

      for (const session of allSessions) {
        if (!session) {
          continue;
        }

        const sessionId = typeof session.sessionId === 'string' ? session.sessionId : undefined;
        if (!sessionId) {
          continue;
        }

        const belongsToContainerProfile =
          typeof session.profileId === 'string' && containerProfileIds.has(session.profileId);
        const isContainerExecution = session.executionMode === 'container';
        const isTerminalProfileAgent = session.agentId === 'terminal-profile';

        if (belongsToContainerProfile || isContainerExecution || isTerminalProfileAgent) {
          sessionIdsToClose.add(sessionId);
        }
      }

      if (sessionIdsToClose.size === 0) {
        toast.info('No container sessions are currently active.');
        return;
      }

      let failures = 0;
      await Promise.all(
        Array.from(sessionIdsToClose).map(sessionId =>
          api
            .call({
              method: 'DELETE',
              path: '/terminal/sessions/:sessionId',
              params: { sessionId },
            })
            .catch(error => {
              failures += 1;
              console.error(`Failed to close container session ${sessionId}:`, error);
            })
        )
      );

      if (failures === 0) {
        toast.success('All container sessions closed successfully.');
      } else {
        toast.error(
          failures === sessionIdsToClose.size
            ? 'Failed to close container sessions.'
            : 'Some container sessions could not be closed.'
        );
      }

      setShowSettingsModal(false);
      await loadProfiles();
    } catch (error) {
      console.error('Failed to close container sessions:', error);
      toast.error('Failed to close container sessions.');
    } finally {
      setIsClosingAllContainers(false);
    }
  }, [loadProfiles, profiles, toast]);

  // Actions for detail panel
  const actions: ActionConfig[] = selectedProfile
    ? [
        {
          id: 'launch',
          label: launchingProfiles.has(selectedProfile.id) ? 'Launching...' : 'Launch',
          variant: 'primary',
          icon: <ContainerIcon size={16} />,
          loading: launchingProfiles.has(selectedProfile.id),
          onClick: () => handleLaunchProfile(selectedProfile.id),
        },
        createBuildAction({
          label: 'Build',
          disabled: isSelectedProfileManaged,
          onClick: () => {
            void handleEnhanceProfile();
          },
        }),
      ]
    : [];

  const hasUnsavedChanges = profileInfoDirty || securityDirty;

  useEffect(() => {
    setProfileInfoDirty(false);
    setSecurityDirty(false);
    setResetSignal(prev => prev + 1);
  }, [selectedProfile?.id]);

  const handleFooterReset = useCallback(() => {
    setResetSignal(prev => prev + 1);
    setProfileInfoDirty(false);
    setSecurityDirty(false);
  }, []);

  const handleFooterSave = useCallback(() => {
    if (!hasUnsavedChanges || isSelectedProfileManaged || profileInfoSaving || securitySaving) {
      return;
    }
    setProfileSaveSignal(prev => prev + 1);
    setSecuritySaveSignal(prev => prev + 1);
  }, [hasUnsavedChanges, isSelectedProfileManaged, profileInfoSaving, securitySaving]);

  const leftFooterActions: FooterAction[] = selectedProfile
    ? [
        {
          id: 'reset',
          label: 'Reset Changes',
          variant: 'secondary',
          icon: <RotateCcw size={16} />,
          onClick: handleFooterReset,
          disabled:
            !hasUnsavedChanges || profileInfoSaving || securitySaving || isSelectedProfileManaged,
        },
        {
          id: 'delete',
          label: 'Delete Profile',
          variant: 'danger',
          icon: <Trash2 size={16} />,
          onClick: () => {
            void handleDeleteProfile(selectedProfile.id);
          },
          disabled: isSelectedProfileManaged || profileInfoSaving || securitySaving,
          tooltip: isSelectedProfileManaged ? 'Managed profiles cannot be deleted' : undefined,
        },
      ]
    : [];

  const rightFooterActions: FooterAction[] = selectedProfile
    ? [
        {
          id: 'save',
          label: 'Save Changes',
          variant: 'primary',
          onClick: handleFooterSave,
          disabled: !hasUnsavedChanges || isSelectedProfileManaged,
          loading: profileInfoSaving || securitySaving,
        },
      ]
    : [];

  // Custom list item renderer matching task card layout (no icon, tags at bottom)
  const renderListItem = (item: ContainerProfile, isSelected: boolean, onClick: () => void) => {
    const tags = Array.isArray(item.tags)
      ? item.tags.map((tag, index) =>
          typeof tag === 'string'
            ? { id: `${item.id}-tag-${index}`, name: tag }
            : { id: tag.id ?? `${item.id}-tag-${index}`, name: tag.name, color: tag.color }
        )
      : [];

    return (
      <div
        key={item.id}
        className={`px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
          isSelected
            ? 'sidebar-selected text-white shadow-lg'
            : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
        }`}
        onClick={onClick}
      >
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <span
              className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                isSelected ? 'bg-white/20 text-white' : 'bg-slate-900/40 text-slate-400'
              }`}
            >
              <ContainerIcon className="h-4 w-4" />
            </span>
            <div className={`font-medium truncate ${isSelected ? 'text-white' : ''}`}>
              {item.name}
            </div>
          </div>
          <div
            className={`text-xs leading-relaxed line-clamp-2 ${
              isSelected ? 'text-white/80' : 'text-neutral-500 dark:text-neutral-400'
            }`}
          >
            {item.description || 'No description available'}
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
          {(item.settings?.securitySettings?.workingDirectory ||
            item.settings?.securitySettings?.workingDirectory) && (
            <div className={`text-xs ${isSelected ? 'text-blue-300' : 'text-blue-600'}`}>
              {item.settings?.securitySettings?.workingDirectory ||
                item.settings?.securitySettings?.workingDirectory}
            </div>
          )}
        </div>
      </div>
    );
  };

  const vmExecutionHint = runInVm ? (
    <div className="px-8 pb-6">
      <div className="flex gap-3 rounded-2xl border border-emerald-400/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-100">
        <Info className="mt-0.5 h-4 w-4 flex-none" />
        <div className="space-y-1">
          <p className="font-medium text-emerald-100">
            Containers launch inside{' '}
            {activeVm?.name ? (
              <span className="underline decoration-dotted">{activeVm.name}</span>
            ) : (
              'the selected VM'
            )}
            .
          </p>
          <p className="text-emerald-100/80">
            Open the VM to inspect terminal sessions. Aglit proxies container execution through that
            machine and automatically mounts the shared{' '}
            <code className="rounded bg-emerald-500/20 px-1.5">~/.aglit-ai</code> directory so files
            stay synchronized.
          </p>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <>
      <div className="flex h-full flex-col gap-4">
        <SearchListLayout selectedId={selectedProfileId} onBack={() => setSelectedProfileId(null)}>
          <SearchList
            headerActions={
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleOpenContainerDocs}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-sm font-medium text-slate-200 transition hover:border-sky-400/40 hover:text-sky-100 focus:outline-none focus:ring-2 focus:ring-sky-400/40"
                >
                  <BookOpen size={14} />
                  Documentation
                </button>
                <button
                  onClick={() => setShowSettingsModal(true)}
                  className="p-1.5 text-neutral-400 hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded transition-colors"
                  title="Container Settings"
                >
                  <Settings size={16} />
                </button>
              </div>
            }
            sections={profileSections}
            selectedId={selectedProfileId}
            onSelect={setSelectedProfileId}
            loading={loading}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="Search profiles..."
            filters={filters}
            activeFilter="all"
            onFilterChange={() => {}}
            onCreateAction={handleQuickCreateProfile}
            createButtonText="Create"
            emptyStateTitle="No container profiles yet"
            emptyStateDescription="Create your first container profile"
          />

          <DetailView
            item={selectedProfile}
            tabs={tabs}
            actions={actions}
            title={selectedProfile?.name || 'Details'}
            subtitle={
              selectedProfile
                ? selectedProfile.description || 'Document how to use this container profile.'
                : undefined
            }
            quickActions={
              selectedProfile
                ? [
                    {
                      id: 'clone-container-profile',
                      icon: <Copy size={14} />,
                      onClick: () => {
                        void handleCloneProfile();
                      },
                      title: 'Clone container profile',
                      disabled: cloneContainerLoading,
                    },
                  ]
                : []
            }
            emptyStateTitle="Select a container profile to view details"
            emptyStateDescription="Create a new profile or choose one from the list"
            footerLeftActions={leftFooterActions}
            footerRightActions={rightFooterActions}
            afterPanel={vmExecutionHint}
            onBack={() => setSelectedProfileId(null)}
          />
        </SearchListLayout>

        {showContainerDocs && (
          <Dialog
            isOpen={showContainerDocs}
            onClose={handleCloseContainerDocs}
            maxWidth="3xl"
            headerContent={
              <div className="flex flex-col gap-4">
                <div className="flex items-center gap-3">
                  <Sparkles className="h-5 w-5 text-cyan-300" />
                  <div>
                    <h2 className="text-xl font-semibold text-white">
                      Container profiles reference
                    </h2>
                    <p className="text-xs text-slate-400">
                      Build and maintain sandbox templates via the Tools API.
                    </p>
                  </div>
                </div>
                <div className="flex flex-nowrap items-center gap-2 overflow-x-auto border-b border-slate-800/60 pb-3 scrollbar-thin scrollbar-thumb-slate-700/70 scrollbar-track-transparent">
                  {containerDocTabs.map(tab => {
                    const isActive = containerDocsTab === tab.id;
                    const tabId = `container-doc-tab-${tab.id}`;
                    const panelId = `container-doc-panel-${tab.id}`;
                    return (
                      <button
                        key={tab.id}
                        id={tabId}
                        role="tab"
                        aria-controls={panelId}
                        aria-selected={isActive}
                        type="button"
                        onClick={() => setContainerDocsTab(tab.id)}
                        className={`rounded-full px-3 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60 ${
                          isActive
                            ? 'bg-sky-500/20 text-sky-100'
                            : 'bg-slate-900/60 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            }
          >
            <div className="space-y-6 text-slate-200" role="tabpanel">
              {containerDocsTab === 'overview' && (
                <section id="container-doc-panel-overview" className="space-y-3">
                  <h3 className="text-base font-semibold text-sky-200">How the page works</h3>
                  <p>
                    The <strong>Container</strong> page inventories every Podman/Docker sandbox that
                    tools and agents can borrow. Each profile captures metadata, filesystem
                    boundaries, and allowed commands so automation always launches with the correct
                    guardrails.
                  </p>
                  <p>
                    Internally these flows run through the root agent&rsquo;s builder toolkit. Keep
                    <code className="mx-1 rounded bg-slate-900/70 px-1 py-0.5 text-[11px]">
                      SERVER_PORT
                    </code>{' '}
                    (or <code className="font-mono text-[11px] text-sky-200">PORT</code>) set before
                    starting the desktop app so cURL snippets hit the same Express instance that the
                    UI uses.
                  </p>
                  <p className="text-xs text-slate-400">
                    Tip: pair every API call with a descriptive{' '}
                    <code className="font-mono text-[11px] text-sky-200">sessionId</code> so logs in
                    <code className="mx-1 font-mono text-[11px] text-sky-200">
                      ~/Library/Logs/@aglit-ai/desktop-app/main.log
                    </code>{' '}
                    group cleanly when auditing remote changes.
                  </p>
                </section>
              )}
              {containerDocsTab === 'create' && (
                <section id="container-doc-panel-create" className="space-y-3">
                  <h3 className="text-base font-semibold text-sky-200">Create a profile</h3>
                  <p>
                    Call{' '}
                    <code className="font-mono text-[11px] text-sky-200">
                      p1_container_builder_create_container_profile
                    </code>{' '}
                    through the Tools API to bootstrap a sandbox with an allow-list of commands and
                    directories. The builder automatically persists the record in the same store
                    that feeds this page.
                  </p>
                  <CopyableCodeSnippet code={createContainerCurl} language="bash" />
                  <p className="text-xs text-slate-400">
                    The response echoes the serialized profile, including timestamps and the ID you
                    can store in CI.
                  </p>
                </section>
              )}
              {containerDocsTab === 'update' && (
                <section id="container-doc-panel-update" className="space-y-3">
                  <h3 className="text-base font-semibold text-sky-200">Update guardrails</h3>
                  <p>
                    When policies evolve, call{' '}
                    <code className="font-mono text-[11px] text-sky-200">
                      p1_container_builder_update_container_profile
                    </code>{' '}
                    with the <code className="font-mono text-[11px] text-sky-200">profileId</code>{' '}
                    and the fields to merge. Only the provided properties change.
                  </p>
                  <CopyableCodeSnippet code={updateContainerCurl} language="bash" />
                  <p className="text-xs text-slate-400">
                    Leave omitted fields out of the payload to keep previously saved values.
                  </p>
                </section>
              )}
              {containerDocsTab === 'inspect' && (
                <section id="container-doc-panel-inspect" className="space-y-3">
                  <h3 className="text-base font-semibold text-sky-200">Manage &amp; audit</h3>
                  <p>
                    Use{' '}
                    <code className="font-mono text-[11px] text-sky-200">
                      p1_container_builder_get_container_profile
                    </code>{' '}
                    to fetch the latest JSON for diffing or exporting to another tenant. Pair this
                    with{' '}
                    <code className="font-mono text-[11px] text-sky-200">
                      GET /terminal-profiles
                    </code>{' '}
                    if you also need a full catalog.
                  </p>
                  <CopyableCodeSnippet code={inspectContainerCurl} language="bash" />
                  <p className="text-xs text-slate-400">
                    The Tool response mirrors what the UI shows inside the Security tab, making it
                    safe to wire into policy checks or code reviews.
                  </p>
                </section>
              )}
            </div>
          </Dialog>
        )}

        {showEnhanceSessionDialog && selectedProfile && (
          <SessionDialog
            isOpen={showEnhanceSessionDialog}
            onClose={handleEnhanceSessionClose}
            agentId={ROOT_AGENT_ID}
            provider={enhanceSessionProvider}
            defaultModel={enhanceSessionModel}
            initialMessage={enhanceSessionInitialMessage}
            initialSession={enhanceSessionInitialSession}
            autoLaunch={enhanceSessionAutoLaunch}
            onAutoLaunchComplete={handleEnhanceAutoLaunchComplete}
            sessionContext={enhanceSessionContext ?? containerSessionContext}
            examplePhraseTagFilter={
              enhanceExampleTagFilter || ROOT_AGENT_CONTEXT_IDS.containerProfile
            }
          />
        )}

        <Dialog
          isOpen={isCreationFlowOpen}
          onClose={closeCreationFlow}
          title="Create Container Profile"
          maxWidth="4xl"
          showCloseButton
        >
          <div className="space-y-6">
            <Stepper
              steps={creationSteps}
              currentStepKey={creationStep}
              showDescriptions
              onStepClick={stepKey => {
                const key = stepKey as ContainerCreationStep;
                const targetIndex = creationStepOrder.indexOf(key);
                if (targetIndex <= creationCurrentIndex) {
                  setCreationStep(key);
                }
              }}
              className="w-full"
            />

            <div className="min-h-[280px] rounded-2xl border border-white/10 bg-white/5 p-4 dark:bg-slate-900/60">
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

              <GradientButton
                onClick={handleCreationPrimary}
                disabled={!canProceed || creationSaving}
              >
                {creationSaving
                  ? 'Creating...'
                  : isOnFinalCreationStep
                    ? 'Create Container Profile'
                    : 'Next'}
              </GradientButton>
            </div>
          </div>
        </Dialog>

        <Dialog
          isOpen={showSettingsModal}
          onClose={() => setShowSettingsModal(false)}
          title="Container Settings"
          maxWidth="sm"
        >
          <div className="space-y-6 text-slate-200">
            <div className="rounded-2xl border border-sky-300/30 bg-slate-900/70 p-5 shadow-inner">
              <h4 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-100">
                Close All Container Sessions
              </h4>
              <p className="mb-5 text-sm leading-relaxed text-slate-300/80">
                This immediately stops every running container session, including warm sandboxes and
                launch windows tied to these profiles. Any in-progress tasks inside those containers
                will be terminated.
              </p>
              <button
                type="button"
                onClick={handleCloseAllContainers}
                disabled={isClosingAllContainers}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-rose-600 via-red-600 to-rose-700 px-4 py-2.5 text-sm font-semibold text-white shadow-[0_0_25px_rgba(225,29,72,0.45)] transition-all duration-200 hover:shadow-[0_0_35px_rgba(225,29,72,0.65)] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Trash2 size={16} />
                {isClosingAllContainers ? 'Closing…' : 'Close All Containers'}
              </button>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowSettingsModal(false)}
                className="rounded-xl border border-slate-600/70 px-4 py-2 text-sm font-medium text-slate-200 transition-colors duration-200 hover:bg-slate-800/70"
              >
                Close
              </button>
            </div>
          </div>
        </Dialog>
      </div>
    </>
  );
}
