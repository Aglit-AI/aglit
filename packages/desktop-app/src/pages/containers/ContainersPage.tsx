import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import { useTypedTranslation } from '@/i18n';

import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  AgentExamplePhrase,
  SessionConversation,
  Provider as SessionProvider,
} from '@aglit-ai/types';
import { TerminalSecuritySettings as ContainerSecuritySettings } from '@aglit-ai/types';
import { normalizeExamplePhrase } from '@aglit-ai/types';
import {
  Copy,
  History,
  Info,
  RotateCcw,
  Settings,
  Shield,
  Sparkles,
  Terminal,
  Trash2,
} from 'lucide-react';

import { typedApi } from '../../api/desktop-api';
import { Dialog } from '../../components/Dialog';
import { DocsButton } from '../../components/DocsButton';
import { GradientButton } from '../../components/GradientButton';
import { isScopeBadgeLabel, makeScopeBadge } from '../../components/ScopeBadge';
import { Step, Stepper } from '../../components/Stepper';
import { ChatDialog } from '../../components/chat/dialog/ChatDialog';
import { DocsExamples } from '../../components/docs/DocsExamples';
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
import {
  InteractiveTerminal,
  type TerminalSessionDescriptor,
  type TerminalStreamStatus,
} from '../../components/terminal/InteractiveTerminal';
import { p1_profileTools, p1_systemTools } from '../../generated/tool-client';
import { useToast } from '../../hooks/useToast';
import { useProfileNavigationStore } from '../../stores/profileNavigationStore';
import { createBuildAction } from '../../utils/buildAction';
import { fetchProviderSettings } from '../../utils/providerSettings';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '../../utils/rootAgentContext';
import { requireTouchId, shouldRequireTouchId } from '../../utils/touchId';
import { ProfileInfoTab } from './components/tabs/ProfileInfoTab';
import { SecuritySettingsTab } from './components/tabs/SecuritySettingsTab';
import { SessionHistoryTab } from './components/tabs/SessionHistoryTab';

type LaunchProfileResponse = {
  success: boolean;
  error?: string;
  message?: string;
  session?: { sessionId?: string; windowId?: string; streamId?: string; agentId?: string };
  stream?: { sessionId?: string; streamId?: string; windowId?: string };
};

type TerminalProfileResource = {
  resourceId?: string;
  sessionId?: string;
  registeredAt?: number;
  createdAt?: string;
};

const DEFERRED_CONTAINER_LAUNCH_WAIT_SECONDS = 180;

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
  allowedReadDirectories: ['${session}', '/tmp'],
  allowedWriteDirectories: ['${session}', '/tmp'],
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

const parseDeferredToolExecutionId = (result: { error?: string; raw?: unknown }): string | null => {
  const raw = result.raw as
    | {
        _meta?: {
          deferred?: boolean;
          isExecuting?: boolean;
          executionId?: string;
        };
      }
    | undefined;
  const deferred = raw?._meta?.deferred === true || raw?._meta?.isExecuting === true;
  const executionIdFromMeta =
    typeof raw?._meta?.executionId === 'string' ? raw._meta.executionId.trim() : '';
  if (deferred && executionIdFromMeta) {
    return executionIdFromMeta;
  }

  const errorText = typeof result.error === 'string' ? result.error : '';
  const match = errorText.match(/tool execution id:\s*([a-f0-9-]+)/i);
  return match?.[1] ?? null;
};

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const toString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const toSessionShape = (
  value: unknown
): { sessionId?: string; windowId?: string; streamId?: string; agentId?: string } | undefined => {
  const record = toRecord(value);
  if (!record) {
    return undefined;
  }

  const sessionId = toString(record.sessionId);
  const windowId = toString(record.windowId);
  const streamId = toString(record.streamId);
  const agentId = toString(record.agentId);

  if (!sessionId && !windowId && !streamId && !agentId) {
    return undefined;
  }

  return {
    ...(sessionId ? { sessionId } : {}),
    ...(windowId ? { windowId } : {}),
    ...(streamId ? { streamId } : {}),
    ...(agentId ? { agentId } : {}),
  };
};

const normalizeLaunchProfileResponse = (value: unknown): LaunchProfileResponse | null => {
  const record = toRecord(value);
  if (!record) {
    return null;
  }

  const session = toSessionShape(record.session);
  const stream = toSessionShape(record.stream);
  const hasLaunchHandles =
    Boolean(session?.windowId || stream?.windowId || session?.sessionId || stream?.sessionId) ||
    Boolean(session?.streamId || stream?.streamId);
  const success = typeof record.success === 'boolean' ? record.success : hasLaunchHandles;
  if (!success || !hasLaunchHandles) {
    return null;
  }

  return {
    success: true,
    message: toString(record.message),
    session,
    stream,
  };
};

const parseLaunchProfileResponseFromText = (text: string): LaunchProfileResponse | null => {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }

  const parseCandidate = (candidate: string): LaunchProfileResponse | null => {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      return normalizeLaunchProfileResponse(parsed);
    } catch {
      return null;
    }
  };

  const direct = parseCandidate(trimmed);
  if (direct) {
    return direct;
  }

  const firstBraceIndex = trimmed.indexOf('{');
  const lastBraceIndex = trimmed.lastIndexOf('}');
  if (firstBraceIndex >= 0 && lastBraceIndex > firstBraceIndex) {
    const embedded = parseCandidate(trimmed.slice(firstBraceIndex, lastBraceIndex + 1));
    if (embedded) {
      return embedded;
    }
  }

  return null;
};

const parseLaunchResponseFromResponseContent = (
  response: unknown
): LaunchProfileResponse | null => {
  const responseRecord = toRecord(response);
  const content = Array.isArray(responseRecord?.content) ? responseRecord.content : [];
  for (const entry of content) {
    const entryRecord = toRecord(entry);
    const text = toString(entryRecord?.text);
    if (!text) {
      continue;
    }
    const parsedResponse = parseLaunchProfileResponseFromText(text);
    if (parsedResponse) {
      return parsedResponse;
    }
  }
  return null;
};

const extractDeferredLaunchProfileResponse = (result: {
  data?: unknown;
  raw?: unknown;
}): LaunchProfileResponse | null => {
  const dataRecord = toRecord(result.data);
  const rawRecord = toRecord(result.raw);
  const rawMeta = toRecord(rawRecord?._meta);
  const rawResult = toRecord(rawMeta?.result);

  const candidates: unknown[] = [
    dataRecord?.responsePayload,
    rawResult?.responsePayload,
    dataRecord,
    rawResult,
  ];

  for (const candidate of candidates) {
    const normalized = normalizeLaunchProfileResponse(candidate);
    if (normalized) {
      return normalized;
    }
  }

  const parsedFromContent =
    parseLaunchResponseFromResponseContent(dataRecord?.response) ||
    parseLaunchResponseFromResponseContent(rawResult?.response);
  if (parsedFromContent) {
    return parsedFromContent;
  }

  return null;
};

const getResourceTimestamp = (resource: TerminalProfileResource): number => {
  if (typeof resource.registeredAt === 'number' && Number.isFinite(resource.registeredAt)) {
    return resource.registeredAt;
  }
  if (typeof resource.createdAt === 'string') {
    const parsed = Date.parse(resource.createdAt);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return 0;
};

const pickLatestLaunchedResource = (
  resources: TerminalProfileResource[],
  existingResourceIds: Set<string>
): TerminalProfileResource | null => {
  if (!Array.isArray(resources) || resources.length === 0) {
    return null;
  }

  const newResources = resources.filter(resource => {
    const resourceId = typeof resource.resourceId === 'string' ? resource.resourceId : '';
    return resourceId && !existingResourceIds.has(resourceId);
  });

  const candidatePool = newResources.length > 0 ? newResources : resources;
  const sorted = [...candidatePool].sort(
    (a, b) => getResourceTimestamp(b) - getResourceTimestamp(a)
  );
  return sorted[0] ?? null;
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
    ? profile.tags
        .map(tag => tag.name)
        .filter((label): label is string => Boolean(label) && !isScopeBadgeLabel(label))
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

const stripImportedPrefix = (value: string | undefined): string => {
  const normalized = (value || '').trim();
  if (!normalized) {
    return '';
  }
  return normalized.replace(/^\[imported\]\s*/i, '').trim();
};

const hasImportedPrefix = (value: string | undefined): boolean =>
  /^\[imported\]\s*/i.test((value || '').trim());

const resolveManagedContainerBadges = (profile: ContainerProfile): string[] => {
  const metadata =
    profile.settings?.metadata && typeof profile.settings.metadata === 'object'
      ? (profile.settings.metadata as Record<string, unknown>)
      : null;
  const managedSource =
    metadata?.managedSource && typeof metadata.managedSource === 'object'
      ? (metadata.managedSource as Record<string, unknown>)
      : null;
  const sourceUrl =
    (typeof (profile as any)?.importSource?.sourceUrl === 'string'
      ? (profile as any).importSource.sourceUrl
      : '') || (typeof metadata?.sourceUrl === 'string' ? metadata.sourceUrl : '');

  const read = (key: string): string | undefined => {
    const direct = managedSource?.[key];
    if (typeof direct === 'string' && direct.trim().length > 0) {
      return direct.trim();
    }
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

  const company = read('companyName') || read('companyId');
  const org = read('organizationName') || read('organizationId');
  const team = read('teamName') || read('teamId');

  const badges: string[] = [];
  if (company) badges.push(makeScopeBadge('company', company));
  if (org) badges.push(makeScopeBadge('org', org));
  if (team) badges.push(makeScopeBadge('team', team));
  return badges.filter(Boolean);
};

const isManagedContainerProfile = (profile: ContainerProfile | null | undefined): boolean =>
  Boolean(
    profile?.isDefault ||
    profile?.settings?.metadata?.managed ||
    (profile ? resolveManagedContainerBadges(profile).length > 0 : false)
  );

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
  const managedTags = resolveManagedContainerBadges(profile).map((badge, index) =>
    createContainerTag(badge, index)
  );

  return {
    ...profile,
    name: stripImportedPrefix(profile.name) || profile.name,
    categories,
    tags: [
      ...managedTags,
      ...normalizedTags.filter(
        tag => !managedTags.some(managedTag => managedTag.name === tag.name)
      ),
    ],
  };
};

const primaryContainerCategory = (profile: ContainerProfile): string =>
  profile.categories?.[0] || 'Uncategorized';

export function ContainersPage() {
  const { t } = useTypedTranslation();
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
  const [showEnhanceChatDialog, setShowEnhanceChatDialog] = useState(false);
  const [_enhanceSessionProvider, setEnhanceSessionProvider] = useState<SessionProvider>('claude');
  const [_enhanceSessionModel, setEnhanceSessionModel] = useState<string | undefined>(undefined);
  const preferredProviderRef = useRef<SessionProvider>('claude');
  const preferredModelRef = useRef<string | undefined>(undefined);
  const [enhanceSessionContext, setEnhanceSessionContext] = useState<string | null>(null);
  const [enhanceExampleTagFilter, setEnhanceExampleTagFilter] = useState<string | string[] | null>(
    null
  );
  const [enhanceSessionInitialMessage, setEnhanceSessionInitialMessage] = useState('');
  const [enhanceSessionInitialSession, setEnhanceSessionInitialSession] =
    useState<SessionConversation | null>(null);
  const [enhanceSessionAutoLaunch, setEnhanceSessionAutoLaunch] = useState(false);
  const [showContainerDocs, setShowContainerDocs] = useState(false);
  const [containerDocsTab, setContainerDocsTab] = useState<'overview' | 'apis'>('overview');
  const [showTerminalDialog, setShowTerminalDialog] = useState(false);
  const [terminalDialogProfileId, setTerminalDialogProfileId] = useState<string | null>(null);
  const [terminalDialogKey, setTerminalDialogKey] = useState(0);
  const [terminalStatus, setTerminalStatus] = useState<TerminalStreamStatus | null>(null);
  const terminalSessionRef = useRef<TerminalSessionDescriptor | null>(null);
  const markProfileLaunching = useCallback(
    (profileId: string | null, launching: boolean) => {
      if (!profileId) {
        return;
      }
      setLaunchingProfiles(prev => {
        const next = new Set(prev);
        if (launching) {
          next.add(profileId);
        } else {
          next.delete(profileId);
        }
        return next;
      });
    },
    [t]
  );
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
      { id: 'overview', label: t('profiles.containers.docs.tabs.overview') },
      { id: 'apis', label: t('profiles.containers.docs.tabs.apis') },
    ],
    [t]
  );
  const terminalProfileOperationIds = useMemo(
    () => ['createTerminalProfile', 'getTerminalProfile', 'updateTerminalProfile'],
    [t]
  );

  const creationSteps = useMemo<Step[]>(
    () => [
      {
        key: 'details',
        label: t('profiles.containers.steps.details.label'),
        description: t('profiles.containers.steps.details.description'),
      },
      {
        key: 'security',
        label: t('profiles.containers.steps.security.label'),
        description: t('profiles.containers.steps.security.description'),
      },
      {
        key: 'build',
        label: t('profiles.containers.steps.review.label'),
        description: t('profiles.containers.steps.review.description'),
      },
    ],
    [t]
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
    model?: string;
  }> => {
    try {
      const { chatProvider: provider, chatModel: model } = await fetchProviderSettings();
      const safeModel = model ?? undefined;

      if (preferredProviderRef.current !== provider) {
        preferredProviderRef.current = provider;
        setEnhanceSessionProvider(provider);
      }

      if (preferredModelRef.current !== safeModel) {
        preferredModelRef.current = safeModel;
        setEnhanceSessionModel(safeModel);
      }

      return { provider, model: safeModel };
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
            <label className="block text-sm font-semibold text-neutral-100">
              {t('profiles.containers.form.profileName')}
            </label>
            <input
              type="text"
              value={creationDetails.name}
              onChange={(event: ChangeEvent<HTMLInputElement>) =>
                updateCreationDetails('name', event.target.value)
              }
              placeholder={t('profiles.containers.form.profileNamePlaceholder')}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              {t('profiles.containers.form.summary')}
            </label>
            <textarea
              value={creationDetails.summary}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('summary', event.target.value)
              }
              rows={3}
              placeholder={t('profiles.containers.form.summaryPlaceholder')}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              {t('profiles.containers.form.usageNotes')}
            </label>
            <textarea
              value={creationDetails.usageNotes}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('usageNotes', event.target.value)
              }
              rows={3}
              placeholder={t('profiles.containers.form.usageNotesPlaceholder')}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
            />
            <p className="text-xs text-neutral-500">
              {t('profiles.containers.form.usageNotesHint')}
            </p>
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              {t('profiles.containers.form.categories')}
            </label>
            <input
              type="text"
              value={creationDetails.categories}
              onChange={(event: ChangeEvent<HTMLInputElement>) =>
                updateCreationDetails('categories', event.target.value)
              }
              placeholder={t('profiles.containers.form.categoriesPlaceholder')}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
            />
            <p className="text-xs text-neutral-500">
              {t('profiles.containers.form.categoriesHint')}
            </p>
          </div>
        </div>
      );
    }

    if (creationStep === 'security') {
      return (
        <div className="space-y-4">
          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              {t('profiles.containers.form.runtime')}
            </label>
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
            <p className="text-xs text-neutral-500">{t('profiles.containers.form.runtimeHint')}</p>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-2">
              <label className="block text-sm font-semibold text-neutral-100">
                {t('profiles.containers.form.allowedCommands')}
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
                {t('profiles.containers.form.allowedCommandsHint')}
              </p>
            </div>

            <div className="space-y-2">
              <label className="block text-sm font-semibold text-neutral-100">
                {t('profiles.containers.form.allowedReadDirs')}
              </label>
              <textarea
                value={creationDetails.allowedReadDirs}
                onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                  updateCreationDetails('allowedReadDirs', event.target.value)
                }
                rows={6}
                placeholder={'${session}\n/tmp'}
                className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-blue-400 focus:outline-none focus:ring-1 focus:ring-blue-400"
              />
              <p className="text-xs text-neutral-500">
                {t('profiles.containers.form.allowedReadDirsHint')}
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              {t('profiles.containers.form.allowedWriteDirs')}
            </label>
            <textarea
              value={creationDetails.allowedWriteDirs}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('allowedWriteDirs', event.target.value)
              }
              rows={4}
              placeholder={'${session}\n/tmp'}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-purple-400 focus:outline-none focus:ring-1 focus:ring-purple-400"
            />
            <p className="text-xs text-neutral-500">
              {t('profiles.containers.form.allowedWriteDirsHint')}
            </p>
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              {t('profiles.containers.form.environmentNotes')}
            </label>
            <textarea
              value={creationDetails.environmentNotes}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('environmentNotes', event.target.value)
              }
              rows={4}
              placeholder={t('profiles.containers.form.environmentNotesPlaceholder')}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-indigo-400 focus:outline-none focus:ring-1 focus:ring-indigo-400"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              {t('profiles.containers.form.additionalNotes')}
            </label>
            <textarea
              value={creationDetails.additionalNotes}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('additionalNotes', event.target.value)
              }
              rows={4}
              placeholder={t('profiles.containers.form.additionalNotesPlaceholder')}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-rose-400 focus:outline-none focus:ring-1 focus:ring-rose-400"
            />
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-white/10 bg-white/[0.05] p-4 text-sm text-neutral-200">
          {t('profiles.containers.review.description')}
        </div>
        <pre className="max-h-64 overflow-auto rounded-xl border border-white/10 bg-slate-950/70 p-4 text-xs text-emerald-100">
          {creationSummaryJson}
        </pre>
        <div className="rounded-xl border border-white/10 bg-white/[0.05] p-4 text-xs text-neutral-400">
          {t('profiles.containers.review.hint')}
        </div>
      </div>
    );
  };

  const loadProfiles = useCallback(async () => {
    try {
      setLoading(true);
      const result = await p1_profileTools.profile(
        { profile: 'terminal', action: 'list' as const },
        'Loading terminal profiles'
      );
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to load profiles');
      }
      const resultData = result.data as { profiles?: any[] };
      const profileList = (resultData.profiles ?? []).map(normalizeContainerProfile);
      const managedNames = new Set(
        profileList
          .filter(profile => resolveManagedContainerBadges(profile).length > 0)
          .map(profile => stripImportedPrefix(profile.name).toLowerCase())
      );
      const dedupedProfiles = profileList.filter(profile => {
        const normalizedName = stripImportedPrefix(profile.name).toLowerCase();
        const isManaged = resolveManagedContainerBadges(profile).length > 0;
        const isLegacy = hasImportedPrefix(profile.name) && !isManaged;
        return !(isLegacy && managedNames.has(normalizedName));
      });
      setProfiles(dedupedProfiles);

      // Only clear selection if currently selected profile no longer exists
      setSelectedProfileId(prev => {
        if (prev && dedupedProfiles.some((profile: ContainerProfile) => profile.id === prev)) {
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
    const baseName = t('profiles.container.newProfile');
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
      if (shouldRequireTouchId()) {
        const auth = await requireTouchId('Create terminal profile');
        if (!auth.success) {
          throw new Error(t('common.error.touchIdRequired'));
        }
      }
      const result = await p1_profileTools.profile(
        {
          profile: 'terminal',
          action: 'create' as const,
          args: {
            name: candidateName,
            description: '',
            securitySettings: defaultSecurity,
          },
        },
        'Quick creating terminal profile'
      );

      const resultData = result.data as { profile?: any } | undefined;
      if (!result.success || !resultData?.profile) {
        throw new Error(result.error || 'Failed to create profile');
      }

      const createdProfile = normalizeContainerProfile(resultData.profile as ContainerProfile);
      setProfiles(prev => {
        const next = [...prev, createdProfile].sort((a, b) => a.name.localeCompare(b.name));
        return next;
      });
      setSelectedProfileId(createdProfile.id);
      toast.success(t('profiles.status.created'));
    } catch (error) {
      console.error('Failed to create terminal profile:', error);
      toast.error(t('profiles.status.createFailed'));
    }
  }, [loadProfiles, profiles, setProfiles, setSelectedProfileId, t, toast]);

  const createProfileFromDraft = useCallback(async () => {
    const body = creationReviewBody;
    if (shouldRequireTouchId()) {
      const auth = await requireTouchId('Create terminal profile');
      if (!auth.success) {
        toast.error(t('common.error.touchIdRequired'));
        return;
      }
    }
    const result = await p1_profileTools.profile(
      {
        profile: 'terminal',
        action: 'create' as const,
        args: {
          name: body.name,
          description: body.description,
          securitySettings: body.settings?.securitySettings,
          settings: body.settings,
        },
      },
      'Creating terminal profile from wizard'
    );

    const resultData = result.data as { profile?: any } | undefined;
    if (!result.success || !resultData?.profile) {
      toast.error(t('profiles.status.createFailed'));
      return;
    }

    const createdProfile = normalizeContainerProfile(resultData.profile as ContainerProfile);
    setProfiles(prev => {
      const next = [...prev, createdProfile].sort((a, b) => a.name.localeCompare(b.name));
      return next;
    });
    setSelectedProfileId(createdProfile.id);
    toast.success(t('profiles.status.created'));
  }, [creationReviewBody, loadProfiles, setProfiles, setSelectedProfileId, t, toast]);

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

  const listTerminalProfileResources = useCallback(
    async (profileId: string, toolSessionId: string): Promise<TerminalProfileResource[]> => {
      try {
        const result = await p1_profileTools.profile(
          {
            profile: 'terminal',
            action: 'get_resources' as const,
            args: { profileId },
          },
          'Loading terminal resources for deferred launch resolution',
          {
            sessionId: toolSessionId,
            hiddenFromConversation: true,
            userInitiated: true,
            source: 'user',
          }
        );

        const data = result.data as { resources?: TerminalProfileResource[] } | undefined;
        if (!result.success || !Array.isArray(data?.resources)) {
          return [];
        }
        return data.resources;
      } catch (error) {
        console.warn('Failed to load terminal resources for profile launch:', error);
        return [];
      }
    },
    []
  );

  const waitForDeferredTerminalLaunch = useCallback(
    async (toolExecutionId: string, toolSessionId: string): Promise<boolean> => {
      const result = await p1_systemTools.system(
        {
          action: 'wait',
          seconds: DEFERRED_CONTAINER_LAUNCH_WAIT_SECONDS,
          tool_execution_id: toolExecutionId,
          poll_interval_ms: 250,
        },
        'Waiting for deferred terminal profile launch',
        {
          sessionId: toolSessionId,
          hiddenFromConversation: true,
          userInitiated: true,
          source: 'user',
        }
      );
      return result.success;
    },
    []
  );

  const handleLaunchProfile = useCallback(
    async (profileId: string, opts?: { interactive?: boolean; suppressToast?: boolean }) => {
      const profileForLaunch = profiles.find(profile => profile.id === profileId) || null;
      if (!profileForLaunch) {
        toast.error(t('profiles.status.notFound'));
        return;
      }

      const requiresContainerForLaunch = profileRequiresContainer(profileForLaunch);
      const runtimeForLaunch = getProfileRuntime(profileForLaunch);

      try {
        // Set loading state for this profile
        markProfileLaunching(profileId, true);

        const toolSessionId = `terminal-profile-launch-${profileId}-${Date.now()}`;
        const existingResources = await listTerminalProfileResources(profileId, toolSessionId);
        const existingResourceIds = new Set(
          existingResources
            .map(resource => (typeof resource.resourceId === 'string' ? resource.resourceId : ''))
            .filter(Boolean)
        );

        // Use the dedicated terminal profile launch tool
        const result = await p1_profileTools.profile(
          { profile: 'terminal', action: 'launch' as const, args: { profileId } },
          'Launching terminal profile',
          {
            sessionId: toolSessionId,
            hiddenFromConversation: true,
            userInitiated: true,
            source: 'user',
          }
        );

        let response: LaunchProfileResponse | null = null;
        const resultData = result.data as
          | { message?: string; session?: any; stream?: any }
          | undefined;
        if (result.success) {
          response = {
            success: true,
            error: result.error,
            message: resultData?.message,
            session: resultData?.session,
            stream: resultData?.stream,
          };
        } else {
          const deferredExecutionId = parseDeferredToolExecutionId(result);
          if (!deferredExecutionId) {
            response = {
              success: false,
              error: result.error,
              message: resultData?.message,
            };
          } else {
            const completed = await waitForDeferredTerminalLaunch(
              deferredExecutionId,
              toolSessionId
            );
            if (!completed) {
              response = {
                success: false,
                error: result.error,
                message: t('profiles.status.launchFailed'),
              };
            } else {
              const deferredToolResult = await p1_systemTools.system(
                {
                  action: 'view_tool_result',
                  toolExecutionId: deferredExecutionId,
                  sessionId: toolSessionId,
                },
                'Resolving deferred terminal launch result',
                {
                  sessionId: toolSessionId,
                  hiddenFromConversation: true,
                  userInitiated: true,
                  source: 'user',
                }
              );
              const resolvedLaunchResponse = deferredToolResult.success
                ? extractDeferredLaunchProfileResponse({
                    data: deferredToolResult.data,
                    raw: deferredToolResult.raw,
                  })
                : null;

              if (resolvedLaunchResponse?.session?.windowId) {
                response = resolvedLaunchResponse;
              } else {
                const resourcesAfterLaunch = await listTerminalProfileResources(
                  profileId,
                  toolSessionId
                );
                const launchedResource = pickLatestLaunchedResource(
                  resourcesAfterLaunch,
                  existingResourceIds
                );
                const windowId =
                  typeof launchedResource?.resourceId === 'string'
                    ? launchedResource.resourceId
                    : '';
                const sessionId =
                  typeof launchedResource?.sessionId === 'string' ? launchedResource.sessionId : '';

                if (!windowId) {
                  response = {
                    success: false,
                    message: t('profiles.status.launchFailed'),
                  };
                } else {
                  response = {
                    success: true,
                    message: 'Terminal session launched successfully.',
                    session: {
                      sessionId: sessionId || windowId,
                      windowId,
                      streamId: windowId,
                      agentId: 'terminal-profile',
                    },
                    stream: {
                      sessionId: sessionId || windowId,
                      streamId: windowId,
                      windowId,
                    },
                  };
                }
              }
            }
          }
        }

        if (response?.success) {
          // Refresh profiles to get updated lastUsed time
          await loadProfiles();
          if (!opts?.suppressToast) {
            toast.success(
              requiresContainerForLaunch
                ? t('profiles.status.launchedInContainer', {
                    runtime: runtimeForLaunch === 'docker' ? 'Docker' : 'Podman',
                  })
                : t('profiles.status.launched')
            );
          }

          const sessionInfo = response.session as
            | { sessionId?: string; windowId?: string }
            | undefined;
          const streamInfo = response.stream as
            | { sessionId?: string; streamId?: string; windowId?: string }
            | undefined;
          if (opts?.interactive && response.session?.windowId && response.session?.streamId) {
            terminalSessionRef.current = {
              sessionId: response.session.sessionId ?? response.session.windowId,
              streamId: response.session.streamId,
              terminalSessionId: response.session.windowId,
              agentId: response.session.agentId ?? 'terminal-profile',
            };
            setTerminalDialogProfileId(profileId);
            setTerminalDialogKey(key => key + 1);
            setShowTerminalDialog(true);
            setTerminalStatus(null);
          } else {
            const sessionIdValue =
              typeof sessionInfo?.sessionId === 'string'
                ? sessionInfo.sessionId
                : typeof streamInfo?.sessionId === 'string'
                  ? streamInfo.sessionId
                  : undefined;
            const windowId =
              (sessionInfo && typeof sessionInfo.windowId === 'string'
                ? sessionInfo.windowId
                : undefined) ??
              (streamInfo && typeof streamInfo.windowId === 'string'
                ? streamInfo.windowId
                : undefined) ??
              sessionIdValue;

            if (windowId) {
              try {
                await typedApi.post(
                  '/terminal/sessions/{sessionId}/open-window',
                  { displayName: profileForLaunch.name },
                  { params: { sessionId: windowId } }
                );
              } catch (openError) {
                console.error('Failed to open native terminal window:', openError);
                toast.error(t('profiles.status.launchedButWindowFailed'));
              }
            }
          }
        } else {
          console.error(
            'Failed to launch container profile:',
            response?.error || result.error || 'Unknown error'
          );
          toast.error(response?.message || t('profiles.status.launchFailed'));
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
              ? t('profiles.status.dockerRequired')
              : t('profiles.status.podmanRequired')
          );
        } else {
          toast.error(t('profiles.status.launchFailed'));
        }
      } finally {
        markProfileLaunching(profileId, false);
      }
    },
    [
      listTerminalProfileResources,
      loadProfiles,
      markProfileLaunching,
      profiles,
      t,
      toast,
      waitForDeferredTerminalLaunch,
    ]
  );

  const launchInteractiveTerminal = useCallback(async () => {
    const descriptor = terminalSessionRef.current;
    if (descriptor) {
      return descriptor;
    }
    throw new Error(t('profiles.status.failedToLaunchProfile'));
  }, []);

  const handleTerminalStatusChange = useCallback((status: TerminalStreamStatus) => {
    setTerminalStatus(status);
    if (status === 'ended' || status === 'completed' || status === 'error') {
      terminalSessionRef.current = null;
    }
  }, []);

  const closeTerminalDialog = useCallback(() => {
    setShowTerminalDialog(false);
    setTerminalDialogProfileId(null);
    setTerminalStatus(null);
    terminalSessionRef.current = null;
  }, []);

  const handleDeleteProfile = async (profileId: string) => {
    const profile = profiles.find(p => p.id === profileId);
    if (isManagedContainerProfile(profile)) {
      toast.error(t('profiles.status.cannotDeleteManaged'));
      return;
    }

    if (!window.confirm(t('profiles.containers.confirmDelete'))) {
      return;
    }

    try {
      const result = await p1_profileTools.profile(
        { profile: 'terminal', action: 'delete', args: { profileId } },
        'Deleting terminal profile'
      );
      if (!result.success) {
        throw new Error(result.error || 'Failed to delete profile');
      }
      setProfiles(prev => prev.filter(p => p.id !== profileId));
      if (selectedProfileId === profileId) {
        setSelectedProfileId(null);
      }
    } catch (error) {
      console.error('Failed to delete terminal profile:', error);
      toast.error(t('profiles.status.deleteFailed'));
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
        if (shouldRequireTouchId()) {
          const auth = await requireTouchId('Save terminal profile security');
          if (!auth.success) {
            throw new Error(t('common.error.touchIdRequired'));
          }
        }
        const result = await p1_profileTools.profile(
          {
            profile: 'terminal',
            action: 'update' as const,
            args: { profileId, securitySettings: securityPayload },
          },
          'Updating terminal profile security settings'
        );

        const resultData = result.data as { profile?: any } | undefined;
        if (!result.success || !resultData?.profile) {
          throw new Error(result.error || 'Failed to update security settings');
        }

        const updatedProfile = normalizeContainerProfile(resultData.profile as ContainerProfile);

        setProfiles(prev =>
          prev
            .map(profile => (profile.id === profileId ? updatedProfile : profile))
            .sort((a, b) => a.name.localeCompare(b.name))
        );
      } catch (error) {
        console.error('Failed to update terminal security settings:', error);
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
        if (shouldRequireTouchId()) {
          const auth = await requireTouchId('Save terminal profile');
          if (!auth.success) {
            throw new Error(t('common.error.touchIdRequired'));
          }
        }
        const result = await p1_profileTools.profile(
          {
            profile: 'terminal',
            action: 'update' as const,
            args: {
              profileId,
              name: trimmedName,
              description: trimmedDescription,
              settings: { metadata },
            },
          },
          'Updating terminal profile details'
        );

        const resultData = result.data as { profile?: any } | undefined;
        if (!result.success || !resultData?.profile) {
          throw new Error(result.error || 'Failed to update profile details');
        }

        const updated = normalizeContainerProfile(resultData.profile as ContainerProfile);
        setProfiles(prev =>
          prev
            .map(profile => (profile.id === profileId ? updated : profile))
            .sort((a, b) => a.name.localeCompare(b.name))
        );
      } catch (error) {
        console.error('Failed to update terminal profile details:', error);
        throw error;
      }
    },
    [profiles, setProfiles, t]
  );

  // Get selected profile
  const selectedProfile = profiles.find(profile => profile.id === selectedProfileId) || null;
  const requiresContainer = profileRequiresContainer(selectedProfile);
  useEffect(() => {
    if (requiresContainer && executionMode !== 'container') {
      setExecutionMode('container');
    }
  }, [executionMode, requiresContainer]);

  const isSelectedProfileManaged = isManagedContainerProfile(selectedProfile);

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
    } catch {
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
        label: t('profiles.containers.tabs.details'),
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
        label: t('profiles.containers.tabs.security'),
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
        label: t('profiles.containers.tabs.sessions'),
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
      t,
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
        toast.error(t('profiles.status.createFailed'));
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
    t,
    toast,
  ]);

  const applyContainerContext = useCallback(() => {
    const contextPayload = resolveRootAgentContext(
      ROOT_AGENT_CONTEXT_IDS.terminalProfile,
      containerSessionContext
    );
    setEnhanceSessionContext(contextPayload.sessionContext);
    setEnhanceExampleTagFilter(contextPayload.examplePhraseTagFilter ?? null);
    return contextPayload.defaultInitialMessage ?? '';
  }, [containerSessionContext]);

  const handleEnhanceProfile = useCallback(
    async (examplePhrase?: AgentExamplePhrase | string) => {
      if (!selectedProfile) {
        toast.error(t('profiles.status.selectFirst'));
        return;
      }

      if (isManagedContainerProfile(selectedProfile)) {
        toast.info(t('profiles.status.cannotEnhanceManaged'));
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
        toast.error(t('profiles.status.providerResolveFailed'));
      }

      const defaultMessage = applyContainerContext();
      setEnhanceSessionInitialSession(null);
      setEnhanceSessionInitialMessage(starterMessage || defaultMessage);
      setEnhanceSessionAutoLaunch(autoLaunch);
      setShowEnhanceChatDialog(true);
    },
    [
      applyContainerContext,
      fetchPreferredProvider,
      preferredModelRef,
      preferredProviderRef,
      selectedProfile,
      t,
      toast,
    ]
  );

  const handleEnhanceSessionClose = useCallback(() => {
    setShowEnhanceChatDialog(false);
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
      const cloneName = generateContainerCloneName(selectedProfile.name || 'Terminal Profile');
      const clonedSettings = JSON.parse(JSON.stringify(selectedProfile.settings ?? {}));
      if (clonedSettings?.metadata) {
        const { managed: _managed, slug: _slug, ...restMetadata } = clonedSettings.metadata;
        clonedSettings.metadata = restMetadata;
      }

      // Extract security settings for the tool API
      const { securitySettings, ...otherSettings } = clonedSettings;

      const result = await p1_profileTools.profile(
        {
          profile: 'terminal',
          action: 'create' as const,
          args: {
            name: cloneName,
            description: selectedProfile.description || '',
            securitySettings,
            settings: otherSettings,
          },
        },
        'Cloning terminal profile'
      );

      const resultData = result.data as { profile?: any } | undefined;
      if (!result.success || !resultData?.profile) {
        throw new Error(result.error || 'Failed to clone profile');
      }

      const createdProfile = normalizeContainerProfile(resultData.profile as ContainerProfile);
      setProfiles(prev => {
        const next = [...prev, createdProfile].sort((a, b) => a.name.localeCompare(b.name));
        return next;
      });
      setSelectedProfileId(createdProfile.id);
      toast.success(t('profiles.status.cloned'));
    } catch (error) {
      console.error('Failed to clone terminal profile:', error);
      toast.error(t('profiles.status.cloneFailed'));
    } finally {
      setCloneContainerLoading(false);
    }
  }, [generateContainerCloneName, selectedProfile, setProfiles, setSelectedProfileId, t, toast]);

  const handleCloseAllContainers = useCallback(async () => {
    try {
      setIsClosingAllContainers(true);

      const response = await p1_profileTools.profile(
        { profile: 'terminal', action: 'list_sessions' as const },
        'UI: List terminal sessions for closing all containers'
      );

      const responseData = response?.data as { sessions?: any[] } | undefined;
      const allSessions = Array.isArray(responseData?.sessions) ? responseData.sessions : [];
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
        toast.info(t('profiles.status.noActiveSessions'));
        return;
      }

      let failures = 0;
      await Promise.all(
        Array.from(sessionIdsToClose).map(sessionId =>
          p1_profileTools
            .profile(
              { profile: 'terminal', action: 'close_session', args: { sessionId } },
              'UI: Close container session'
            )
            .catch((error: unknown) => {
              failures += 1;
              console.error(`Failed to close container session ${sessionId}:`, error);
            })
        )
      );

      if (failures === 0) {
        toast.success(t('profiles.status.allSessionsClosed'));
      } else {
        toast.error(
          failures === sessionIdsToClose.size
            ? t('profiles.status.closeSessionsFailed')
            : t('profiles.status.someSessionsCloseFailed')
        );
      }

      setShowSettingsModal(false);
      await loadProfiles();
    } catch (error) {
      console.error('Failed to close container sessions:', error);
      toast.error(t('profiles.status.closeSessionsFailed'));
    } finally {
      setIsClosingAllContainers(false);
    }
  }, [loadProfiles, profiles, t, toast]);

  // Actions for detail panel
  const actions: ActionConfig[] = selectedProfile
    ? [
        {
          id: 'launch',
          label: launchingProfiles.has(selectedProfile.id)
            ? t('common.status.launching')
            : t('common.action.launch'),
          variant: 'primary',
          icon: <Terminal size={16} />,
          loading: launchingProfiles.has(selectedProfile.id),
          onClick: () => handleLaunchProfile(selectedProfile.id),
        },
        createBuildAction({
          label: t('common.action.build'),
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
          label: t('common.action.resetChanges'),
          variant: 'secondary',
          icon: <RotateCcw size={16} />,
          onClick: handleFooterReset,
          disabled:
            !hasUnsavedChanges || profileInfoSaving || securitySaving || isSelectedProfileManaged,
        },
        {
          id: 'delete',
          label: t('common.action.deleteProfile'),
          variant: 'danger',
          icon: <Trash2 size={16} />,
          onClick: () => {
            void handleDeleteProfile(selectedProfile.id);
          },
          disabled: isSelectedProfileManaged || profileInfoSaving || securitySaving,
          tooltip: isSelectedProfileManaged
            ? t('profiles.status.cannotDeleteManagedTooltip')
            : undefined,
        },
      ]
    : [];

  const rightFooterActions: FooterAction[] = selectedProfile
    ? [
        {
          id: 'save',
          label: t('common.action.saveChanges'),
          variant: 'primary',
          onClick: handleFooterSave,
          disabled: !hasUnsavedChanges || isSelectedProfileManaged,
          loading: profileInfoSaving || securitySaving,
        },
      ]
    : [];

  return (
    <>
      <div className="flex h-full flex-col gap-4">
        <SearchListLayout selectedId={selectedProfileId} onBack={() => setSelectedProfileId(null)}>
          <SearchList
            titleAction={<DocsButton onClick={handleOpenContainerDocs} />}
            headerActions={
              <button
                onClick={() => setShowSettingsModal(true)}
                className="p-1.5 text-neutral-400 hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded transition-colors"
                title={t('profiles.containers.settings.title')}
              >
                <Settings size={16} />
              </button>
            }
            sections={profileSections}
            selectedId={selectedProfileId}
            onSelect={setSelectedProfileId}
            loading={loading}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder={t('profiles.containers.searchPlaceholder')}
            filters={filters}
            activeFilter="all"
            onFilterChange={() => {}}
            onCreateAction={handleQuickCreateProfile}
            createButtonText={t('common.action.create')}
            pageTitle={t('builder.containers.title')}
            pageDescription={t('builder.containers.description')}
            emptyStateTitle={t('profiles.containers.emptyState.title')}
            emptyStateDescription={t('profiles.containers.emptyState.description')}
          />

          <DetailView
            item={selectedProfile}
            tabs={tabs}
            actions={actions}
            title={stripImportedPrefix(selectedProfile?.name) || t('profiles.containers.details')}
            subtitle={
              selectedProfile
                ? selectedProfile.description || t('profiles.containers.documentUsage')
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
                      title: t('profiles.containers.cloneProfile'),
                      disabled: cloneContainerLoading,
                    },
                  ]
                : []
            }
            emptyStateTitle={t('profiles.containers.selectToView')}
            emptyStateDescription={t('profiles.containers.createOrChoose')}
            footerLeftActions={leftFooterActions}
            footerRightActions={rightFooterActions}
            afterPanel={null}
            onBack={() => setSelectedProfileId(null)}
          />
        </SearchListLayout>

        {showContainerDocs && (
          <Dialog
            isOpen={showContainerDocs}
            onClose={handleCloseContainerDocs}
            maxWidth="3xl"
            headerContent={
              <div className="flex flex-col gap-4 px-4 pt-4 sm:px-6 sm:pt-6">
                <div className="flex items-center gap-3">
                  <Sparkles className="h-5 w-5 text-cyan-300" />
                  <div>
                    <h2 className="text-xl font-semibold text-white">
                      {t('profiles.containers.docs.title')}
                    </h2>
                    <p className="text-xs text-slate-400">
                      {t('profiles.containers.docs.subtitle')}
                    </p>
                  </div>
                </div>
                <div>
                  <div className="flex flex-nowrap items-center gap-2 overflow-x-auto border-b border-slate-800/60 pb-3 scrollbar-thin scrollbar-thumb-slate-700/70 scrollbar-track-transparent">
                    {containerDocTabs.map(tab => {
                      const isActive = containerDocsTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setContainerDocsTab(tab.id)}
                          className={`flex-shrink-0 rounded-t-lg border-b-2 px-4 py-2 text-sm font-semibold transition ${
                            isActive
                              ? 'border-sky-400 text-sky-100'
                              : 'border-transparent text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>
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
              {containerDocsTab === 'apis' && (
                <>
                  <section className="space-y-3">
                    <h3 className="text-base font-semibold text-sky-200">Terminal profile APIs</h3>
                    <p>
                      Create or update terminal profiles through the REST endpoints, then fetch the
                      profile details to audit the latest configuration.
                    </p>
                    <DocsExamples
                      baseUrl={containerApiBaseUrl}
                      operationIds={terminalProfileOperationIds}
                      exampleGroup="api"
                    />
                    <p className="text-xs text-slate-400">
                      The create/update response echoes the serialized profile, including the ID you
                      can store in CI.
                    </p>
                  </section>
                </>
              )}
            </div>
          </Dialog>
        )}

        {showEnhanceChatDialog && selectedProfile && (
          <ChatDialog
            isOpen={showEnhanceChatDialog}
            onClose={handleEnhanceSessionClose}
            agentId={ROOT_AGENT_ID}
            initialMessage={enhanceSessionInitialMessage}
            initialSession={enhanceSessionInitialSession}
            autoLaunch={enhanceSessionAutoLaunch}
            onAutoLaunchComplete={handleEnhanceAutoLaunchComplete}
            sessionContext={enhanceSessionContext ?? containerSessionContext}
            examplePhraseTagFilter={
              enhanceExampleTagFilter || ROOT_AGENT_CONTEXT_IDS.terminalProfile
            }
          />
        )}

        <Dialog
          isOpen={isCreationFlowOpen}
          onClose={closeCreationFlow}
          title={t('profiles.containers.createTitle')}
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
                {t('common.action.back')}
              </button>

              <GradientButton
                onClick={handleCreationPrimary}
                disabled={!canProceed || creationSaving}
              >
                {creationSaving
                  ? t('common.status.creating')
                  : isOnFinalCreationStep
                    ? t('profiles.containers.createButton')
                    : t('common.action.next')}
              </GradientButton>
            </div>
          </div>
        </Dialog>

        <Dialog
          isOpen={showSettingsModal}
          onClose={() => setShowSettingsModal(false)}
          title={t('profiles.containers.settings.title')}
          maxWidth="sm"
        >
          <div className="space-y-6 text-slate-200">
            <div className="rounded-2xl border border-sky-300/30 bg-slate-900/70 p-5 shadow-inner">
              <h4 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-100">
                {t('profiles.containers.settings.closeAllTitle')}
              </h4>
              <p className="mb-5 text-sm leading-relaxed text-slate-300/80">
                {t('profiles.containers.settings.closeAllDescription')}
              </p>
              <button
                type="button"
                onClick={handleCloseAllContainers}
                disabled={isClosingAllContainers}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-rose-600 via-red-600 to-rose-700 px-4 py-2.5 text-sm font-semibold text-white shadow-[0_0_25px_rgba(225,29,72,0.45)] transition-all duration-200 hover:shadow-[0_0_35px_rgba(225,29,72,0.65)] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Trash2 size={16} />
                {isClosingAllContainers
                  ? t('common.status.closing')
                  : t('profiles.containers.settings.closeAllButton')}
              </button>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowSettingsModal(false)}
                className="rounded-xl border border-slate-600/70 px-4 py-2 text-sm font-medium text-slate-200 transition-colors duration-200 hover:bg-slate-800/70"
              >
                {t('common.action.close')}
              </button>
            </div>
          </div>
        </Dialog>
      </div>

      {showTerminalDialog && terminalSessionRef.current && terminalDialogProfileId && (
        <Dialog
          isOpen={showTerminalDialog}
          onClose={closeTerminalDialog}
          title={`${t('profiles.containers.terminal.title')} – ${
            profiles.find(profile => profile.id === terminalDialogProfileId)?.name ||
            t('profiles.containers.terminal.defaultName')
          }`}
          maxWidth="5xl"
        >
          <div className="flex flex-col gap-4">
            <InteractiveTerminal
              key={`container-terminal-${terminalDialogKey}`}
              launchTerminal={launchInteractiveTerminal}
              autoLaunch
              title={t('profiles.containers.terminal.title')}
              onStatusChange={handleTerminalStatusChange}
              metadata={{ privacyMode: 'private', surface: 'container-manager' }}
            />
            {terminalStatus === 'error' && (
              <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-100/90">
                {t('profiles.containers.terminal.error')}
              </div>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
