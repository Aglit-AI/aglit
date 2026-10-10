import { useTypedTranslation } from '@/i18n';

import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import { BrowserSecurityCard, DesktopAppSecurityCard, StringListEditor } from '@aglit-ai/shared-ui';
import {
  type AgentFact,
  DEFAULT_DESKTOP_APP_PROFILE_IDS,
  type Provider,
  OPENAI_CODEX_REALTIME_VOICES,
  type TerminalProfile,
  type TerminalSecuritySettings,
} from '@aglit-ai/types';
import {
  Bot,
  ExternalLink,
  FolderOpen,
  Globe,
  MessageSquareText,
  Monitor,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  SquareTerminal,
  Users,
} from 'lucide-react';

import { p1_profileTools } from '../../generated/tool-client';
import { useUpdateAgent } from '../../hooks/useAgents';
import { useToast } from '../../hooks/useToast';
import { executeTool } from '../../hooks/useToolsAPI';
import type { Agent } from '../../stores/agentStore';
import { usePageStore } from '../../stores/pageStore';
import { useProfileNavigationStore } from '../../stores/profileNavigationStore';
import { resolveManagedAgentSource } from '../../utils/aglitWorkspace';
import { requireTouchId, shouldRequireTouchId } from '../../utils/touchId';
import { useRemoteWorkspaceSelection } from '../../hooks/useRemoteWorkspaceSelection';
import { useRemoteBootstrapStore } from '../../stores/remoteBootstrapStore';
import { TeamAccessSettings } from '../settings/TeamAccessSettings';
import { Dialog } from '../Dialog';
import { AgentMemoryDialog } from '../chat/dialog/AgentMemoryDialog';
import { ProviderModelSelector } from '../settings/ProviderModelSelector';
import { buildEmployeeVoicePreference } from '../../utils/employeeVoicePreference';
import {
  SettingsSectionShell,
  type SettingsSectionShellItem,
} from '../settings/SettingsSectionShell';

export type HomeAgentSettingsDialogKey = 'details' | 'security' | 'intelligence' | null;

type HomeAgentDetailsItemKey = 'name' | 'description' | 'instructions' | 'startDirectory';
type HomeAgentSecurityItemKey = 'websites' | 'folders' | 'terminal' | 'apps' | 'people';
type HomeAgentIntelligenceItemKey = 'models' | 'voice' | 'memories' | 'instructions' | 'risk';

interface HomeAgentSettingsDialogsProps {
  agent: Agent;
  activeDialog: HomeAgentSettingsDialogKey;
  onClose: () => void;
  compact?: boolean;
}

interface BrowserProfile {
  id: string;
  name: string;
  description?: string;
  isDefault?: boolean;
  settings?: {
    securitySettings?: {
      allowedOrigins?: string[];
    };
    networkAccessControls?: {
      allowAllByDefault?: boolean;
      allowedDomains?: string[];
      allowedURLPatterns?: string[];
    };
    metadata?: {
      managed?: boolean;
    };
    sessionOptions?: Record<string, unknown>;
  };
}

interface DesktopAppProfile {
  id: string;
  name: string;
  description?: string;
  isDefault?: boolean;
  settings?: {
    securitySettings?: {
      allowedAppIds?: string[];
    };
    metadata?: {
      managed?: boolean;
    };
  };
}

interface EntityMemory {
  id: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

interface AgentMemoryOverview {
  overall: {
    text: string | null;
    updatedAt: string | null;
    sizeBytes: number;
    memoryEnabled: boolean;
  } | null;
  apps: Record<string, EntityMemory[]>;
  websites: Record<string, EntityMemory[]>;
  facts: AgentFact[];
}

const truncateText = (value: string, maxLength: number): string => {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, Math.max(0, maxLength - 1)).trimEnd()}...`;
};

const DEFAULT_BROWSER_PROFILE_ID = 'browser-profile-no-sandbox';
const inputClassName =
  'w-full rounded-2xl border border-slate-700/70 bg-slate-950/70 px-4 py-3 text-[12px] text-slate-100 outline-none transition placeholder:text-slate-500 focus:border-sky-400/60';
const textareaClassName = `${inputClassName} min-h-[120px] resize-y`;
const mutedButtonClassName =
  'inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700/70 bg-slate-900/70 px-3 py-2 text-[12px] font-medium text-slate-200 transition hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50';
const primaryButtonClassName =
  'inline-flex items-center justify-center gap-2 rounded-xl border border-sky-300/30 bg-gradient-to-r from-sky-400 via-blue-400 to-cyan-300 px-3 py-2 text-[12px] font-semibold text-slate-950 shadow-[0_16px_30px_-20px_rgba(125,211,252,0.85)] transition hover:from-sky-300 hover:via-blue-300 hover:to-cyan-200 disabled:cursor-not-allowed disabled:opacity-50';

const detailsItems: SettingsSectionShellItem[] = [
  {
    id: 'name',
    label: 'Name',
    description: 'Edit the display name.',
    Icon: Sparkles,
  },
  {
    id: 'description',
    label: 'Description',
    description: 'Edit the short summary.',
    Icon: MessageSquareText,
  },
  {
    id: 'instructions',
    label: 'Instructions',
    description: 'Edit the system prompt.',
    Icon: Bot,
  },
  {
    id: 'startDirectory',
    label: 'Start directory',
    description: 'Choose where coding sessions begin.',
    Icon: FolderOpen,
  },
];

const securityItems: SettingsSectionShellItem[] = [
  { id: 'people', label: 'Access', description: 'Allowed emails and team invitations.', Icon: Users },
  {
    id: 'websites',
    label: 'Websites',
    description: 'Manage browser access.',
    Icon: Globe,
  },
  {
    id: 'folders',
    label: 'Folders',
    description: 'Manage file and folder access.',
    Icon: FolderOpen,
  },
  {
    id: 'terminal',
    label: 'Terminal',
    description: 'Review terminal capabilities.',
    Icon: SquareTerminal,
  },
  {
    id: 'apps',
    label: 'Apps',
    description: 'Manage desktop app access.',
    Icon: Monitor,
  },
];

const intelligenceItems: SettingsSectionShellItem[] = [
  {
    id: 'voice',
    label: 'Voice',
    description: 'Choose this employee’s spoken voice.',
    Icon: MessageSquareText,
  },
  {
    id: 'models',
    label: 'Models',
    description: 'Choose the AI provider and model.',
    Icon: Bot,
  },
  {
    id: 'memories',
    label: 'Memories',
    description: 'Review long-term memory and proposals.',
    Icon: MessageSquareText,
  },
  {
    id: 'instructions',
    label: 'Instructions',
    description: 'Edit the system prompt.',
    Icon: Bot,
  },
  {
    id: 'risk',
    label: 'Risk',
    description: 'Guide Intelligent Approval scoring.',
    Icon: ShieldAlert,
  },
];

const isReadOnlyAgent = (agent: Agent): boolean =>
  Boolean(resolveManagedAgentSource(agent)) || (agent.categories?.includes('System') ?? false);

const isManagedProfile = (
  profile: BrowserProfile | DesktopAppProfile | TerminalProfile | null | undefined
): boolean => {
  if (!profile) {
    return false;
  }
  const metadata =
    typeof profile.settings === 'object' && profile.settings
      ? (profile.settings as { metadata?: { managed?: boolean } }).metadata
      : undefined;
  const isDefaultProfile =
    'isDefault' in profile && typeof profile.isDefault === 'boolean' ? profile.isDefault : false;
  return isDefaultProfile || metadata?.managed === true;
};

const getBrowserAllowedOrigins = (profile: BrowserProfile | null): string[] => {
  if (!profile) {
    return [];
  }

  const directOrigins = profile.settings?.securitySettings?.allowedOrigins;
  if (Array.isArray(directOrigins) && directOrigins.length > 0) {
    return directOrigins.map(origin => origin.trim()).filter(Boolean);
  }

  const networkAccessControls = profile.settings?.networkAccessControls;
  if (!networkAccessControls) {
    return [];
  }

  const allowedDomains = Array.isArray(networkAccessControls.allowedDomains)
    ? networkAccessControls.allowedDomains
    : [];
  const allowedURLPatterns = Array.isArray(networkAccessControls.allowedURLPatterns)
    ? networkAccessControls.allowedURLPatterns
    : [];

  const domainOrigins =
    networkAccessControls.allowAllByDefault === false
      ? allowedDomains.flatMap(domain => [`http://${domain}:*`, `https://${domain}:*`])
      : [];

  return [...domainOrigins, ...allowedURLPatterns].map(origin => origin.trim()).filter(Boolean);
};

const getTerminalSecurity = (profile: TerminalProfile | null): TerminalSecuritySettings | null => {
  if (!profile?.settings) {
    return null;
  }

  const settings = profile.settings as {
    securitySettings?: TerminalSecuritySettings;
    sandbox?: TerminalSecuritySettings;
  };

  return settings.securitySettings ?? settings.sandbox ?? null;
};

const getAllowedActionSet = (agent: Agent, toolId: string): Set<string> | null => {
  const enabledToolIds = Array.isArray(agent.toolIds) ? agent.toolIds : [];
  if (!enabledToolIds.includes(toolId)) {
    return null;
  }

  const context = (
    agent.toolIdToAgentSpecificToolContext as
      | Record<string, { allowedActions?: unknown } | undefined>
      | undefined
  )?.[toolId];
  const allowedActions = Array.isArray(context?.allowedActions)
    ? context.allowedActions
        .map(action => (typeof action === 'string' ? action.trim().toLowerCase() : ''))
        .filter(Boolean)
    : [];

  return allowedActions.length > 0 ? new Set(allowedActions) : null;
};

const hasToolActionAccess = (agent: Agent, toolId: string, actions: readonly string[]): boolean => {
  const enabledToolIds = Array.isArray(agent.toolIds) ? agent.toolIds : [];
  if (!enabledToolIds.includes(toolId)) {
    return false;
  }

  const allowedActions = getAllowedActionSet(agent, toolId);
  if (!allowedActions) {
    return true;
  }

  return actions.some(action => allowedActions.has(action.trim().toLowerCase()));
};

function CapabilitySection({
  title,
  items,
}: {
  title: string;
  items: Array<{ label: string; enabled: boolean }>;
}) {
  return (
    <div className="rounded-2xl border border-slate-800/70 bg-slate-950/55 p-4">
      <div className="mb-3 text-xs font-semibold uppercase tracking-[0.08em] text-slate-400">
        {title}
      </div>
      <div className="flex flex-wrap gap-2">
        {items.map(item => (
          <span
            key={item.label}
            className={`inline-flex items-center rounded-full border px-3 py-1 text-[11px] font-medium ${
              item.enabled
                ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
                : 'border-slate-700/70 bg-slate-900/70 text-slate-400'
            }`}
          >
            {item.label}
          </span>
        ))}
      </div>
    </div>
  );
}

function useAgentSecurityProfiles(agent: Agent, enabled: boolean) {
  const [browserProfiles, setBrowserProfiles] = useState<BrowserProfile[]>([]);
  const [terminalProfiles, setTerminalProfiles] = useState<TerminalProfile[]>([]);
  const [desktopProfiles, setDesktopProfiles] = useState<DesktopAppProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadProfiles = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const [browserResult, terminalResult, desktopResult] = await Promise.all([
        p1_profileTools.profile(
          { profile: 'browser', action: 'list' as const },
          'Loading browser profiles for home agent settings'
        ),
        p1_profileTools.profile(
          { profile: 'terminal', action: 'list' as const },
          'Loading terminal profiles for home agent settings'
        ),
        p1_profileTools.profile(
          { profile: 'desktop', action: 'list' as const },
          'Loading desktop app profiles for home agent settings'
        ),
      ]);

      setBrowserProfiles(
        browserResult.success
          ? (((browserResult.data as { profiles?: BrowserProfile[] } | undefined)?.profiles ??
              []) as BrowserProfile[])
          : []
      );
      setTerminalProfiles(
        terminalResult.success
          ? (((terminalResult.data as { profiles?: TerminalProfile[] } | undefined)?.profiles ??
              []) as TerminalProfile[])
          : []
      );
      setDesktopProfiles(
        desktopResult.success
          ? (((desktopResult.data as { profiles?: DesktopAppProfile[] } | undefined)?.profiles ??
              []) as DesktopAppProfile[])
          : []
      );
    } catch (profileError) {
      console.error('Failed to load agent security profiles:', profileError);
      setError(profileError instanceof Error ? profileError.message : 'Failed to load profiles');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    void loadProfiles();
  }, [enabled, loadProfiles]);

  const browserProfile = useMemo(() => {
    const preferredId =
      agent.securityConfig?.browserProfileId ||
      browserProfiles.find(profile => profile.id === DEFAULT_BROWSER_PROFILE_ID)?.id ||
      browserProfiles[0]?.id ||
      '';
    return browserProfiles.find(profile => profile.id === preferredId) ?? null;
  }, [agent.securityConfig?.browserProfileId, browserProfiles]);

  const terminalProfile = useMemo(() => {
    const preferredId = agent.securityConfig?.terminalProfileId?.trim();
    if (!preferredId) {
      return null;
    }
    return terminalProfiles.find(profile => profile.id === preferredId) ?? null;
  }, [agent.securityConfig?.terminalProfileId, terminalProfiles]);

  const desktopProfile = useMemo(() => {
    const preferredId =
      agent.securityConfig?.desktopAppProfileId ||
      desktopProfiles.find(
        profile => profile.id === DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP
      )?.id ||
      desktopProfiles[0]?.id ||
      '';
    return desktopProfiles.find(profile => profile.id === preferredId) ?? null;
  }, [agent.securityConfig?.desktopAppProfileId, desktopProfiles]);

  return {
    browserProfile,
    terminalProfile,
    desktopProfile,
    loading,
    error,
    refresh: loadProfiles,
  };
}

function useAgentMemoryOverview(agentId: string, enabled: boolean) {
  const [memoryOverview, setMemoryOverview] = useState<AgentMemoryOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadMemoryOverview = useCallback(async () => {
    if (!agentId) {
      setMemoryOverview(null);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const [agentResult, memoriesResult, appMemoriesResult, websiteMemoriesResult] =
        await Promise.all([
          executeTool({
            toolName: 'p1_agent',
            args: { action: 'get', agentId },
            x_aglit_ai_tool_reason: 'UI: Fetch agent memory overview config',
          }),
          executeTool({
            toolName: 'p1_agent',
            args: { action: 'get_memories', agentId },
            x_aglit_ai_tool_reason: 'UI: Fetch agent memory overview',
          }),
          executeTool({
            toolName: 'p1_memory',
            args: { action: 'list', type: 'app', agentId },
            x_aglit_ai_tool_reason: 'UI: Fetch agent app memory overview',
          }),
          executeTool({
            toolName: 'p1_memory',
            args: { action: 'list', type: 'website', agentId },
            x_aglit_ai_tool_reason: 'UI: Fetch agent website memory overview',
          }),
        ]);

      if (!agentResult.success || !agentResult.data) {
        throw new Error(agentResult.error || 'Failed to load agent config');
      }
      if (!memoriesResult.success || !memoriesResult.data) {
        throw new Error(memoriesResult.error || 'Failed to load agent memories');
      }
      if (!appMemoriesResult.success || !appMemoriesResult.data) {
        throw new Error(appMemoriesResult.error || 'Failed to load app memories');
      }
      if (!websiteMemoriesResult.success || !websiteMemoriesResult.data) {
        throw new Error(websiteMemoriesResult.error || 'Failed to load website memories');
      }

      const agentPayload = (agentResult.data as { agent?: Record<string, unknown> }).agent ?? {};
      const memoryPayload = memoriesResult.data as {
        memories?: {
          text?: string;
          updatedAt?: string;
          sizeBytes?: number;
          memoryEnabled?: boolean;
        };
      };
      const appPayload = appMemoriesResult.data as {
        memories?: Record<string, EntityMemory[]>;
      };
      const websitePayload = websiteMemoriesResult.data as {
        memories?: Record<string, EntityMemory[]>;
      };

      setMemoryOverview({
        overall: memoryPayload.memories
          ? {
              text: memoryPayload.memories.text ?? null,
              updatedAt: memoryPayload.memories.updatedAt ?? null,
              sizeBytes: memoryPayload.memories.sizeBytes ?? 0,
              memoryEnabled:
                typeof memoryPayload.memories.memoryEnabled === 'boolean'
                  ? memoryPayload.memories.memoryEnabled
                  : ((agentPayload as { memoryEnabled?: boolean }).memoryEnabled ?? true),
            }
          : null,
        apps: appPayload.memories ?? {},
        websites: websitePayload.memories ?? {},
        facts: ((agentPayload as { facts?: AgentFact[] }).facts ?? []).filter(
          fact => typeof fact?.content === 'string'
        ),
      });
    } catch (memoryError) {
      setError(
        memoryError instanceof Error ? memoryError.message : 'Failed to load memory overview'
      );
      setMemoryOverview(null);
    } finally {
      setLoading(false);
    }
  }, [agentId]);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    void loadMemoryOverview();
  }, [enabled, loadMemoryOverview]);

  return {
    memoryOverview,
    loading,
    error,
    refresh: loadMemoryOverview,
  };
}

function HomeDialogActions({
  onClose,
  onSave,
  saveLabel,
  saving,
  saveDisabled,
  secondaryLabel,
  onSecondary,
}: {
  onClose: () => void;
  onSave?: () => void;
  saveLabel?: string;
  saving?: boolean;
  saveDisabled?: boolean;
  secondaryLabel?: string;
  onSecondary?: () => void;
}) {
  const { t } = useTypedTranslation();

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {onSecondary && secondaryLabel ? (
        <button type="button" onClick={onSecondary} className={mutedButtonClassName}>
          <ExternalLink className="h-4 w-4" />
          {secondaryLabel}
        </button>
      ) : null}
      <button type="button" onClick={onClose} className={mutedButtonClassName}>
        {t('common.action.cancel')}
      </button>
      {onSave ? (
        <button
          type="button"
          onClick={onSave}
          disabled={Boolean(saveDisabled || saving)}
          className={primaryButtonClassName}
        >
          {saving ? 'Saving...' : (saveLabel ?? t('common.action.save'))}
        </button>
      ) : null}
    </div>
  );
}

function ReadOnlyNotice({ message }: { message: string }) {
  return (
    <div className="rounded-2xl border border-amber-400/20 bg-amber-400/10 px-4 py-3 text-[12px] leading-5 text-amber-100/90">
      {message}
    </div>
  );
}

function SectionIntro({ title, description }: { title: string; description: string }) {
  return (
    <div className="mb-5">
      <h2 className="text-[15px] font-semibold text-slate-50">{title}</h2>
      <p className="mt-1 text-[12px] leading-5 text-slate-400">{description}</p>
    </div>
  );
}

export function HomeAgentSettingsDialogs({
  agent,
  activeDialog,
  onClose,
  compact = false,
}: HomeAgentSettingsDialogsProps) {
  const { t } = useTypedTranslation();
  const toast = useToast();
  const { deviceId: selectedRemoteDeviceId, selectedWorkspace } = useRemoteWorkspaceSelection();
  const deviceTeamId = useRemoteBootstrapStore(state =>
    state.remoteHeaderDevices.find(device => device.deviceId === selectedRemoteDeviceId)?.employeeTeam?.id
  );
  const teamId = resolveManagedAgentSource(agent)?.teamId || selectedWorkspace.teamId?.trim() || deviceTeamId;
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const requestProfileNavigation = useProfileNavigationStore(state => state.requestNavigation);
  const updateAgent = useUpdateAgent();
  const agentReadOnly = isReadOnlyAgent(agent);
  const shouldLoadProfiles = activeDialog === 'security';
  const { browserProfile, terminalProfile, desktopProfile, loading, error, refresh } =
    useAgentSecurityProfiles(agent, shouldLoadProfiles);

  const [activeDetailsItem, setActiveDetailsItem] = useState<HomeAgentDetailsItemKey>('name');
  const [activeSecurityItem, setActiveSecurityItem] =
    useState<HomeAgentSecurityItemKey>('websites');
  const [activeIntelligenceItem, setActiveIntelligenceItem] =
    useState<HomeAgentIntelligenceItemKey>('models');
  const shouldLoadMemoryOverview =
    activeDialog === 'intelligence' && activeIntelligenceItem === 'memories';
  const {
    memoryOverview,
    loading: memoryOverviewLoading,
    error: memoryOverviewError,
    refresh: refreshMemoryOverview,
  } = useAgentMemoryOverview(agent.id, shouldLoadMemoryOverview);
  const [memoryDialogOpen, setMemoryDialogOpen] = useState(false);

  const [detailsName, setDetailsName] = useState(agent.name ?? '');
  const [detailsDescription, setDetailsDescription] = useState(
    agent.shortDescription?.trim() || agent.description?.trim() || ''
  );
  const [instructionsValue, setInstructionsValue] = useState(agent.systemPrompt ?? '');
  const [detailsStartDirectory, setDetailsStartDirectory] = useState(agent.startDirectory ?? '');
  const [riskInstructionsValue, setRiskInstructionsValue] = useState(agent.riskInstructions ?? '');
  const [agentProvider, setAgentProvider] = useState<Provider | null>(
    agent.providerSettings?.chatProvider ?? null
  );
  const [agentModel, setAgentModel] = useState(agent.providerSettings?.chatModel ?? '');
  const [agentVoice, setAgentVoice] = useState(agent.providerSettings?.realtimeVoice ?? '');

  useEffect(() => {
    setAgentVoice(agent.providerSettings?.realtimeVoice ?? '');
  }, [agent.id, agent.providerSettings?.realtimeVoice, activeDialog]);

  const handleSaveVoice = useCallback(async () => {
    if (agentReadOnly || updateAgent.isPending) return;
    try {
      const providerSettings = buildEmployeeVoicePreference(agent.providerSettings, agentVoice);
      await updateAgent.mutateAsync({ agentId: agent.id, updates: { providerSettings } });
      toast.success('Employee voice updated. Reconnect Voice to use it.');
    } catch (saveError) {
      toast.error(
        saveError instanceof Error ? saveError.message : 'Failed to update employee voice.'
      );
    }
  }, [agent.id, agent.providerSettings, agentReadOnly, agentVoice, toast, updateAgent]);

  const [browserOrigins, setBrowserOrigins] = useState<string[]>([]);
  const [appIds, setAppIds] = useState<string[]>([]);
  const [readDirectories, setReadDirectories] = useState<string[]>([]);
  const [writeDirectories, setWriteDirectories] = useState<string[]>([]);
  const [profileSaving, setProfileSaving] = useState(false);

  useEffect(() => {
    setDetailsName(agent.name ?? '');
    setDetailsDescription(agent.shortDescription?.trim() || agent.description?.trim() || '');
    setInstructionsValue(agent.systemPrompt ?? '');
    setRiskInstructionsValue(agent.riskInstructions ?? '');
    setDetailsStartDirectory(agent.startDirectory ?? '');
    setAgentProvider(agent.providerSettings?.chatProvider ?? null);
    setAgentModel(agent.providerSettings?.chatModel ?? '');
  }, [
    agent.description,
    agent.name,
    agent.providerSettings,
    agent.riskInstructions,
    agent.shortDescription,
    agent.startDirectory,
    agent.systemPrompt,
  ]);

  const handleSaveModels = useCallback(async () => {
    if (agentReadOnly || !agentProvider || !agentModel) return;
    try {
      await updateAgent.mutateAsync({
        agentId: agent.id,
        updates: {
          providerSettings: {
            ...agent.providerSettings,
            chatProvider: agentProvider,
            chatModel: agentModel,
          },
        },
      });
      toast.success('Agent models updated.');
    } catch (saveError) {
      toast.error(
        saveError instanceof Error ? saveError.message : 'Failed to update agent models.'
      );
    }
  }, [
    agent.id,
    agent.providerSettings,
    agentModel,
    agentProvider,
    agentReadOnly,
    toast,
    updateAgent,
  ]);

  useEffect(() => {
    if (activeDialog === 'details') {
      setActiveDetailsItem('name');
    }
    if (activeDialog === 'security') {
      setActiveSecurityItem('websites');
    }
    if (activeDialog === 'intelligence') {
      setActiveIntelligenceItem('models');
    }
  }, [activeDialog]);

  useEffect(() => {
    setBrowserOrigins(getBrowserAllowedOrigins(browserProfile));
  }, [browserProfile]);

  useEffect(() => {
    setAppIds(desktopProfile?.settings?.securitySettings?.allowedAppIds ?? []);
  }, [desktopProfile]);

  useEffect(() => {
    const terminalSecurity = getTerminalSecurity(terminalProfile);
    setReadDirectories(terminalSecurity?.allowedReadDirectories ?? []);
    setWriteDirectories(terminalSecurity?.allowedWriteDirectories ?? []);
  }, [terminalProfile]);

  const openProfileManager = useCallback(
    (kind: 'browser' | 'container' | 'desktop', profileId: string | null | undefined) => {
      if (!profileId) {
        return;
      }
      requestProfileNavigation({ type: kind, profileId, createdAt: Date.now() });
      setCurrentView(kind === 'desktop' ? 'apps' : kind === 'browser' ? 'browser' : 'container');
      onClose();
    },
    [onClose, requestProfileNavigation, setCurrentView]
  );

  const ensureProfileSaveAuthorization = useCallback(
    async (reason: string) => {
      if (!shouldRequireTouchId()) {
        return;
      }

      const auth = await requireTouchId(reason);
      if (!auth.success) {
        throw new Error(t('common.error.touchIdRequired'));
      }
    },
    [t]
  );

  const handleSaveDetails = useCallback(async () => {
    if (agentReadOnly) {
      return;
    }

    const trimmedName = detailsName.trim();
    if (!trimmedName) {
      toast.error('Agent name is required.');
      return;
    }

    const trimmedDescription = detailsDescription.trim();
    const trimmedStartDirectory = detailsStartDirectory.trim();
    const existingShort = agent.shortDescription?.trim() || '';
    const existingDescription = agent.description?.trim() || '';
    const shouldUpdateLongDescription =
      !existingDescription || existingDescription === existingShort || !existingShort;

    try {
      await updateAgent.mutateAsync({
        agentId: agent.id,
        updates: {
          name: trimmedName,
          shortDescription: trimmedDescription || undefined,
          ...(shouldUpdateLongDescription ? { description: trimmedDescription || undefined } : {}),
          systemPrompt: instructionsValue,
          startDirectory: trimmedStartDirectory || undefined,
        },
      });
      toast.success('Agent details updated.');
      onClose();
    } catch (saveError) {
      toast.error(
        saveError instanceof Error ? saveError.message : 'Failed to update agent details.'
      );
    }
  }, [
    agent.description,
    agent.id,
    agent.shortDescription,
    agentReadOnly,
    detailsDescription,
    detailsName,
    detailsStartDirectory,
    instructionsValue,
    onClose,
    toast,
    updateAgent,
  ]);

  const handleSaveInstructions = useCallback(async () => {
    if (agentReadOnly) {
      return;
    }

    try {
      await updateAgent.mutateAsync({
        agentId: agent.id,
        updates: {
          systemPrompt: instructionsValue,
        },
      });
      toast.success('Agent instructions updated.');
    } catch (saveError) {
      toast.error(
        saveError instanceof Error ? saveError.message : 'Failed to update agent instructions.'
      );
    }
  }, [agent.id, agentReadOnly, instructionsValue, toast, updateAgent]);

  const handleSaveRiskInstructions = useCallback(async () => {
    if (agentReadOnly) {
      return;
    }

    try {
      await updateAgent.mutateAsync({
        agentId: agent.id,
        updates: {
          riskInstructions: riskInstructionsValue.trim() || undefined,
        },
      });
      toast.success('Risk instructions updated.');
    } catch (saveError) {
      toast.error(
        saveError instanceof Error ? saveError.message : 'Failed to update risk instructions.'
      );
    }
  }, [agent.id, agentReadOnly, riskInstructionsValue, toast, updateAgent]);

  const handleSaveWebsites = useCallback(async () => {
    if (!browserProfile || isManagedProfile(browserProfile)) {
      return;
    }

    setProfileSaving(true);
    try {
      await ensureProfileSaveAuthorization('Save browser profile security');
      const allowedOrigins = browserOrigins.map(origin => origin.trim()).filter(Boolean);
      const result = await p1_profileTools.profile(
        {
          profile: 'browser',
          action: 'update',
          args: {
            profileId: browserProfile.id,
            securitySettings: {
              ...(browserProfile.settings?.securitySettings || {}),
              allowedOrigins,
            },
            settings: {
              ...(browserProfile.settings || {}),
              sessionOptions: {
                ...(browserProfile.settings?.sessionOptions || {}),
              },
            },
          },
        },
        'Updating browser profile origins from home agent settings'
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to update browser profile');
      }

      toast.success('Website access updated.');
      await refresh();
    } catch (saveError) {
      toast.error(
        saveError instanceof Error ? saveError.message : 'Failed to update website access.'
      );
    } finally {
      setProfileSaving(false);
    }
  }, [browserOrigins, browserProfile, ensureProfileSaveAuthorization, refresh, toast]);

  const handleSaveApps = useCallback(async () => {
    if (!desktopProfile || isManagedProfile(desktopProfile)) {
      return;
    }

    setProfileSaving(true);
    try {
      await ensureProfileSaveAuthorization('Save app profile access');
      const allowedAppIds = appIds.map(appId => appId.trim()).filter(Boolean);
      const result = await p1_profileTools.profile(
        {
          profile: 'desktop',
          action: 'update',
          args: {
            profileId: desktopProfile.id,
            settings: {
              ...(desktopProfile.settings || {}),
              securitySettings: {
                ...(desktopProfile.settings?.securitySettings || {}),
                allowedAppIds,
              },
            },
          },
        },
        'Updating desktop app access from home agent settings'
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to update desktop app profile');
      }

      toast.success('App access updated.');
      await refresh();
    } catch (saveError) {
      toast.error(saveError instanceof Error ? saveError.message : 'Failed to update app access.');
    } finally {
      setProfileSaving(false);
    }
  }, [appIds, desktopProfile, ensureProfileSaveAuthorization, refresh, toast]);

  const handleSaveFolders = useCallback(async () => {
    if (!terminalProfile || isManagedProfile(terminalProfile)) {
      return;
    }

    setProfileSaving(true);
    try {
      await ensureProfileSaveAuthorization('Save terminal profile security');
      const currentSecurity = getTerminalSecurity(terminalProfile) ?? {};
      const sanitizedReadDirectories = readDirectories.map(entry => entry.trim()).filter(Boolean);
      const sanitizedWriteDirectories = writeDirectories.map(entry => entry.trim()).filter(Boolean);
      const mergedReadDirectories = Array.from(
        new Set([...sanitizedReadDirectories, ...sanitizedWriteDirectories])
      );

      const result = await p1_profileTools.profile(
        {
          profile: 'terminal',
          action: 'update' as const,
          args: {
            profileId: terminalProfile.id,
            securitySettings: {
              ...currentSecurity,
              allowedReadDirectories: mergedReadDirectories,
              allowedWriteDirectories: sanitizedWriteDirectories,
            },
          },
        },
        'Updating terminal profile directories from home agent settings'
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to update terminal profile');
      }

      toast.success('Folder access updated.');
      await refresh();
    } catch (saveError) {
      toast.error(
        saveError instanceof Error ? saveError.message : 'Failed to update folder access.'
      );
    } finally {
      setProfileSaving(false);
    }
  }, [
    ensureProfileSaveAuthorization,
    readDirectories,
    refresh,
    terminalProfile,
    toast,
    writeDirectories,
  ]);

  const browserReadOnly = isManagedProfile(browserProfile);
  const terminalReadOnly = isManagedProfile(terminalProfile);
  const appsReadOnly = isManagedProfile(desktopProfile);
  const hasFileTool = useMemo(
    () => Array.isArray(agent.toolIds) && agent.toolIds.includes('p1_file'),
    [agent.toolIds]
  );
  const hasTerminalTool = useMemo(
    () => Array.isArray(agent.toolIds) && agent.toolIds.includes('p1_terminal'),
    [agent.toolIds]
  );
  const browserSessionMode =
    browserProfile?.settings?.sessionOptions?.mode === 'ephemeral-sandbox' ||
    browserProfile?.settings?.sessionOptions?.mode === 'reusable-sandbox'
      ? browserProfile.settings.sessionOptions.mode
      : 'real';
  const browserActionCapabilities = useMemo(
    () => [
      {
        label: 'Read page',
        enabled: hasToolActionAccess(agent, 'p1_browser', ['view', 'query_dom']),
      },
      { label: 'Click', enabled: hasToolActionAccess(agent, 'p1_browser', ['click']) },
      { label: 'Type', enabled: hasToolActionAccess(agent, 'p1_browser', ['type_text']) },
      {
        label: 'Download',
        enabled: hasToolActionAccess(agent, 'p1_browser', [
          'download_file',
          'check_download_progress',
        ]),
      },
    ],
    [agent]
  );
  const browserRuntimeCapabilities = useMemo(
    () => [
      { label: "Use user's browser", enabled: browserSessionMode === 'real' },
      { label: 'Use ephemeral sandbox', enabled: browserSessionMode === 'ephemeral-sandbox' },
      { label: 'Use sandbox', enabled: browserSessionMode === 'reusable-sandbox' },
    ],
    [browserSessionMode]
  );
  const terminalSecurity = useMemo(() => getTerminalSecurity(terminalProfile), [terminalProfile]);
  const hasFileReadAccess = useMemo(
    () => hasToolActionAccess(agent, 'p1_file', ['view', 'open']),
    [agent]
  );
  const hasFileListAccess = useMemo(
    () => hasToolActionAccess(agent, 'p1_file', ['search']),
    [agent]
  );
  const hasFileWriteAccess = useMemo(
    () =>
      hasToolActionAccess(agent, 'p1_file', [
        'write',
        'update',
        'delete',
        'patch',
        'session_write',
        'revert',
      ]),
    [agent]
  );
  const hasAnyFileAccess = hasFileReadAccess || hasFileListAccess || hasFileWriteAccess;
  const hasTerminalTypeAccess = useMemo(
    () => hasToolActionAccess(agent, 'p1_terminal', ['type']),
    [agent]
  );
  const canReadFolders = hasAnyFileAccess;
  const canWriteFolders = hasFileWriteAccess;
  const visibleReadDirectories = useMemo(
    () => (canReadFolders ? readDirectories : []),
    [canReadFolders, readDirectories]
  );
  const visibleWriteDirectories = useMemo(
    () => (canWriteFolders ? writeDirectories : []),
    [canWriteFolders, writeDirectories]
  );
  const folderCapabilities = useMemo(
    () => [
      { label: 'Can read files', enabled: hasFileReadAccess },
      { label: 'Can list files', enabled: hasFileListAccess },
      { label: 'Can write files', enabled: hasFileWriteAccess },
    ],
    [hasFileListAccess, hasFileReadAccess, hasFileWriteAccess]
  );
  const terminalActionCapabilities = useMemo(
    () => [{ label: 'Type commands', enabled: hasTerminalTypeAccess }],
    [hasTerminalTypeAccess]
  );
  const terminalRuntimeCapabilities = useMemo(
    () => [
      {
        label: 'Use real terminal',
        enabled: hasTerminalTool && terminalSecurity?.executionMode !== 'container',
      },
      {
        label: 'Use container',
        enabled: hasTerminalTool && terminalSecurity?.executionMode === 'container',
      },
    ],
    [hasTerminalTool, terminalSecurity?.executionMode]
  );

  const folderSummary = useMemo(() => {
    return {
      readDirectories: canReadFolders ? (terminalSecurity?.allowedReadDirectories ?? []) : [],
      writeDirectories: canWriteFolders ? (terminalSecurity?.allowedWriteDirectories ?? []) : [],
    };
  }, [canReadFolders, canWriteFolders, terminalSecurity]);
  const factPreview = useMemo(
    () => (memoryOverview?.facts ?? []).filter(fact => fact.content.trim().length > 0).slice(0, 5),
    [memoryOverview?.facts]
  );
  const appMemoryPreview = useMemo(
    () =>
      Object.entries(memoryOverview?.apps ?? {})
        .map(([key, entries]) => ({
          key,
          entries: entries.filter(entry => entry.content.trim().length > 0),
        }))
        .filter(group => group.entries.length > 0)
        .slice(0, 3),
    [memoryOverview?.apps]
  );
  const appMemoryCount = useMemo(
    () =>
      Object.values(memoryOverview?.apps ?? {}).reduce(
        (total, entries) => total + entries.length,
        0
      ),
    [memoryOverview?.apps]
  );
  const websiteMemoryPreview = useMemo(
    () =>
      Object.entries(memoryOverview?.websites ?? {})
        .map(([key, entries]) => ({
          key,
          entries: entries.filter(entry => entry.content.trim().length > 0),
        }))
        .filter(group => group.entries.length > 0)
        .slice(0, 3),
    [memoryOverview?.websites]
  );
  const websiteMemoryCount = useMemo(
    () =>
      Object.values(memoryOverview?.websites ?? {}).reduce(
        (total, entries) => total + entries.length,
        0
      ),
    [memoryOverview?.websites]
  );

  const detailsFooter = (
    <HomeDialogActions
      onClose={onClose}
      onSave={() => void handleSaveDetails()}
      saveDisabled={agentReadOnly || !detailsName.trim()}
      saving={updateAgent.isPending}
    />
  );
  const detailsContent = (() => {
    if (activeDetailsItem === 'name') {
      return (
        <div className="space-y-5">
          <SectionIntro
            title="Name"
            description="Update the display name shown for this agent across the home page and launcher."
          />
          {agentReadOnly ? (
            <ReadOnlyNotice message="This agent is managed and can only be edited from its source." />
          ) : null}
          <input
            value={detailsName}
            onChange={event => setDetailsName(event.target.value)}
            className={inputClassName}
            disabled={agentReadOnly || updateAgent.isPending}
          />
        </div>
      );
    }

    if (activeDetailsItem === 'description') {
      return (
        <div className="space-y-5">
          <SectionIntro
            title="Description"
            description="Edit the short summary of what this agent does."
          />
          {agentReadOnly ? (
            <ReadOnlyNotice message="This agent is managed and can only be edited from its source." />
          ) : null}
          <textarea
            value={detailsDescription}
            onChange={event => setDetailsDescription(event.target.value)}
            className={textareaClassName}
            placeholder={t('home.defaultAgentDescription')}
            disabled={agentReadOnly || updateAgent.isPending}
          />
        </div>
      );
    }

    if (activeDetailsItem === 'instructions') {
      return (
        <div className="space-y-5">
          <SectionIntro
            title="Instructions"
            description="Edit the system prompt that shapes how this agent behaves."
          />
          {agentReadOnly ? (
            <ReadOnlyNotice message="This agent is managed and can only be edited from its source." />
          ) : null}
          <textarea
            value={instructionsValue}
            onChange={event => setInstructionsValue(event.target.value)}
            className="min-h-[280px] w-full rounded-2xl border border-slate-700/70 bg-slate-950/70 px-4 py-4 font-mono text-[12px] text-slate-100 outline-none transition placeholder:text-slate-500 focus:border-sky-400/60"
            placeholder={t('agents.detailsTab.systemPromptPlaceholder')}
            disabled={agentReadOnly || updateAgent.isPending}
          />
        </div>
      );
    }

    return (
      <div className="space-y-5">
        <SectionIntro
          title="Start directory"
          description="Choose where the agent starts when it opens tools for coding workflows."
        />
        {agentReadOnly ? (
          <ReadOnlyNotice message="This agent is managed and can only be edited from its source." />
        ) : null}
        <p className="text-[12px] leading-5 text-slate-400">
          {detailsStartDirectory.trim()
            ? `This will start the agent in ${detailsStartDirectory.trim()}, which is useful for coding projects.`
            : 'This will start the agent in the directory you set here, which is useful for coding projects.'}
        </p>
        <input
          value={detailsStartDirectory}
          onChange={event => setDetailsStartDirectory(event.target.value)}
          className={inputClassName}
          placeholder={t('agents.detailsTab.agentOverview.placeholders.startDirectory')}
          disabled={agentReadOnly || updateAgent.isPending}
        />
      </div>
    );
  })();

  let securityFooter: ReactNode = null;
  const securityContent = (() => {
    if (activeSecurityItem === 'people') {
      securityFooter = <HomeDialogActions onClose={onClose} />;
      return <TeamAccessSettings teamId={teamId} />;
    }
    if (activeSecurityItem === 'websites') {
      securityFooter = (
        <HomeDialogActions
          onClose={onClose}
          onSave={browserProfile && !browserReadOnly ? () => void handleSaveWebsites() : undefined}
          saveDisabled={!browserProfile || browserReadOnly}
          saving={profileSaving}
          secondaryLabel={browserProfile ? 'Open' : undefined}
          onSecondary={
            browserProfile ? () => openProfileManager('browser', browserProfile.id) : undefined
          }
        />
      );
      return (
        <div className="space-y-5">
          <SectionIntro
            title="Websites"
            description="Review and edit the browser websites this agent can access."
          />
          {loading ? (
            <div className="rounded-2xl border border-slate-800/70 bg-slate-950/60 px-4 py-5 text-[12px] text-slate-300">
              Loading profile access...
            </div>
          ) : error ? (
            <ReadOnlyNotice message={error} />
          ) : !browserProfile ? (
            <ReadOnlyNotice message="No browser profile is assigned to this agent." />
          ) : (
            <>
              {browserReadOnly ? (
                <ReadOnlyNotice message="This browser profile is managed or default. Open the Browser page for advanced edits." />
              ) : null}
              <CapabilitySection title="Browser actions" items={browserActionCapabilities} />
              <CapabilitySection title="Browser environment" items={browserRuntimeCapabilities} />
              <BrowserSecurityCard
                name={browserProfile.name}
                description={browserProfile.description}
                allowedOrigins={browserOrigins}
                onOriginsChange={browserReadOnly ? undefined : setBrowserOrigins}
                disabled={browserReadOnly || profileSaving}
                variant="settings"
                showProfileTypePrefix={false}
                addButtonLabel="Add website"
              />
            </>
          )}
        </div>
      );
    }

    if (activeSecurityItem === 'folders') {
      securityFooter = (
        <HomeDialogActions
          onClose={onClose}
          onSave={
            terminalProfile && !terminalReadOnly && hasAnyFileAccess
              ? () => void handleSaveFolders()
              : undefined
          }
          saveDisabled={!terminalProfile || terminalReadOnly || !hasAnyFileAccess}
          saving={profileSaving}
          secondaryLabel={terminalProfile ? 'Open terminal profile' : undefined}
          onSecondary={
            terminalProfile ? () => openProfileManager('container', terminalProfile.id) : undefined
          }
        />
      );
      return (
        <div className="space-y-5">
          <SectionIntro
            title="Folders"
            description="Review and edit the folders this agent can access."
          />
          {loading ? (
            <div className="rounded-2xl border border-slate-800/70 bg-slate-950/60 px-4 py-5 text-[12px] text-slate-300">
              Loading profile access...
            </div>
          ) : error ? (
            <ReadOnlyNotice message={error} />
          ) : (
            <>
              {!hasFileTool ? (
                <ReadOnlyNotice message="This agent does not have file access." />
              ) : null}
              {terminalReadOnly ? (
                <ReadOnlyNotice message="This terminal profile is managed or default. Open the Containers page for advanced edits." />
              ) : null}
              {hasFileTool && !terminalProfile ? (
                <ReadOnlyNotice message="No terminal/container profile is assigned, so folder scope is currently empty." />
              ) : null}
              <div className="rounded-[24px] border border-slate-800/70 bg-slate-950/55 p-5">
                <div className="mb-4 flex items-center gap-3">
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-slate-700/70 bg-slate-900/80 text-sky-200">
                    <FolderOpen className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="text-[12px] font-semibold text-white">
                      {terminalProfile?.name ?? 'Folder scope'}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Read access: {folderSummary.readDirectories.length} • Write access:{' '}
                      {folderSummary.writeDirectories.length > 0
                        ? folderSummary.writeDirectories.length
                        : ''}
                    </div>
                  </div>
                </div>
                <CapabilitySection title="Folder permissions" items={folderCapabilities} />

                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <StringListEditor
                    label="Read access"
                    values={visibleReadDirectories}
                    onChange={terminalReadOnly || !canReadFolders ? undefined : setReadDirectories}
                    placeholder="${session}"
                    addPlaceholder="/path/to/directory"
                    addButtonLabel="Add directory"
                    helpText="Files and folders inside these directories can be read or listed."
                    disabled={
                      terminalReadOnly || profileSaving || !canReadFolders || !terminalProfile
                    }
                    variant="settings"
                    pageSize={10}
                  />
                  <StringListEditor
                    label="Write access"
                    values={visibleWriteDirectories}
                    onChange={
                      terminalReadOnly || !canWriteFolders ? undefined : setWriteDirectories
                    }
                    placeholder="${session}"
                    addPlaceholder="/path/to/directory"
                    addButtonLabel="Add directory"
                    helpText="Files and folders inside these directories can be modified."
                    disabled={
                      terminalReadOnly || profileSaving || !canWriteFolders || !terminalProfile
                    }
                    variant="settings"
                    tagColor="yellow"
                    pageSize={10}
                  />
                </div>
              </div>
            </>
          )}
        </div>
      );
    }

    if (activeSecurityItem === 'terminal') {
      securityFooter = (
        <HomeDialogActions
          onClose={onClose}
          secondaryLabel={terminalProfile ? 'Open terminal profile' : undefined}
          onSecondary={
            terminalProfile ? () => openProfileManager('container', terminalProfile.id) : undefined
          }
        />
      );
      return (
        <div className="space-y-5">
          <SectionIntro
            title="Terminal"
            description="Review how this agent can use the terminal environment."
          />
          {loading ? (
            <div className="rounded-2xl border border-slate-800/70 bg-slate-950/60 px-4 py-5 text-[12px] text-slate-300">
              Loading profile access...
            </div>
          ) : error ? (
            <ReadOnlyNotice message={error} />
          ) : !hasTerminalTool ? (
            <ReadOnlyNotice message="This agent does not have terminal access." />
          ) : !terminalProfile ? (
            <ReadOnlyNotice message="No terminal profile is assigned to this agent." />
          ) : (
            <>
              {terminalReadOnly ? (
                <ReadOnlyNotice message="This terminal profile is managed or default. Open the Containers page for advanced edits." />
              ) : null}
              <div className="rounded-[24px] border border-slate-800/70 bg-slate-950/55 p-5">
                <div className="mb-4 flex items-center gap-3">
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-slate-700/70 bg-slate-900/80 text-sky-200">
                    <SquareTerminal className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="text-[12px] font-semibold text-white">
                      {terminalProfile.name}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Review terminal actions and runtime environment.
                    </div>
                  </div>
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <CapabilitySection title="Terminal actions" items={terminalActionCapabilities} />
                  <CapabilitySection
                    title="Terminal environment"
                    items={terminalRuntimeCapabilities}
                  />
                </div>
              </div>
            </>
          )}
        </div>
      );
    }

    securityFooter = (
      <HomeDialogActions
        onClose={onClose}
        onSave={desktopProfile && !appsReadOnly ? () => void handleSaveApps() : undefined}
        saveDisabled={!desktopProfile || appsReadOnly}
        saving={profileSaving}
        secondaryLabel={desktopProfile ? 'Open app profile' : undefined}
        onSecondary={
          desktopProfile ? () => openProfileManager('desktop', desktopProfile.id) : undefined
        }
      />
    );
    return (
      <div className="space-y-5">
        <SectionIntro
          title="Apps"
          description="Review and edit the desktop applications this agent can control."
        />
        {loading ? (
          <div className="rounded-2xl border border-slate-800/70 bg-slate-950/60 px-4 py-5 text-[12px] text-slate-300">
            Loading profile access...
          </div>
        ) : error ? (
          <ReadOnlyNotice message={error} />
        ) : !desktopProfile ? (
          <ReadOnlyNotice message="No desktop app profile is assigned to this agent." />
        ) : (
          <>
            {appsReadOnly ? (
              <ReadOnlyNotice message="This app profile is managed or default. Open the Apps page for advanced edits." />
            ) : null}
            <DesktopAppSecurityCard
              name={desktopProfile.name}
              description={desktopProfile.description}
              allowedAppIds={appIds}
              onAppIdsChange={appsReadOnly ? undefined : setAppIds}
              disabled={appsReadOnly || profileSaving}
              variant="settings"
              showProfileTypePrefix={false}
            />
          </>
        )}
      </div>
    );
  })();

  const memoryStatusLabel = !memoryOverview
    ? 'Memory status unavailable.'
    : memoryOverview.overall?.memoryEnabled === false
      ? 'Memory is disabled for this agent.'
      : 'Memory is enabled for this agent.';

  const intelligenceFooter =
    activeIntelligenceItem === 'voice' ? (
      <HomeDialogActions
        onClose={onClose}
        onSave={() => void handleSaveVoice()}
        saveDisabled={
          agentReadOnly ||
          (agentVoice !== '' && !OPENAI_CODEX_REALTIME_VOICES.some(voice => voice === agentVoice))
        }
        saving={updateAgent.isPending}
      />
    ) : activeIntelligenceItem === 'models' ? (
      <HomeDialogActions
        onClose={onClose}
        onSave={() => void handleSaveModels()}
        saveDisabled={agentReadOnly || !agentProvider || !agentModel}
        saving={updateAgent.isPending}
      />
    ) : activeIntelligenceItem === 'memories' ? (
      <HomeDialogActions
        onClose={onClose}
        secondaryLabel="Open editor"
        onSecondary={() => setMemoryDialogOpen(true)}
      />
    ) : activeIntelligenceItem === 'risk' ? (
      <HomeDialogActions
        onClose={onClose}
        onSave={() => void handleSaveRiskInstructions()}
        saveDisabled={agentReadOnly}
        saving={updateAgent.isPending}
      />
    ) : (
      <HomeDialogActions
        onClose={onClose}
        onSave={() => void handleSaveInstructions()}
        saveDisabled={agentReadOnly}
        saving={updateAgent.isPending}
      />
    );
  const intelligenceContent =
    activeIntelligenceItem === 'voice' ? (
      <div className="space-y-5">
        <SectionIntro
          title="Voice"
          description="Choose the voice used for this employee’s spoken replies. Reconnect Voice after saving."
        />
        {agentReadOnly ? (
          <ReadOnlyNotice message="This employee is managed and its voice can only be edited from its source." />
        ) : null}
        <label className="block space-y-1.5">
          <span className="text-[12px] font-medium text-slate-300">Employee voice</span>
          <select
            aria-label="Employee voice"
            value={agentVoice}
            disabled={agentReadOnly || updateAgent.isPending}
            onChange={event => setAgentVoice(event.target.value)}
            className={inputClassName}
          >
            <option value="">Configured default</option>
            {agentVoice !== '' && !OPENAI_CODEX_REALTIME_VOICES.some(voice => voice === agentVoice) ? (
              <option value={agentVoice} disabled>
                Unavailable saved voice
              </option>
            ) : null}
            {OPENAI_CODEX_REALTIME_VOICES.map(voice => (
              <option key={voice} value={voice}>
                {voice.charAt(0).toUpperCase() + voice.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <p className="text-[12px] leading-5 text-slate-400">
          Configured default keeps this employee’s existing voice preference. Choose Sol for the
          neutral voice.
        </p>
      </div>
    ) : activeIntelligenceItem === 'models' ? (
      <div className="space-y-5">
        <SectionIntro
          title="Models"
          description="Choose the AI provider and model used by this agent for new chats."
        />
        {agentReadOnly ? (
          <ReadOnlyNotice message="This agent is managed and its models can only be edited from its source." />
        ) : null}
        <ProviderModelSelector
          provider={agentProvider}
          model={agentModel}
          disabled={agentReadOnly || updateAgent.isPending}
          onChange={(provider, model) => {
            setAgentProvider(provider);
            setAgentModel(model);
          }}
        />
      </div>
    ) : activeIntelligenceItem === 'memories' ? (
      <div className="space-y-5">
        <SectionIntro
          title="Memories"
          description="Review long-term memory, app and website memories, facts, and learning proposals."
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-2 rounded-full border border-slate-700/70 bg-slate-900/65 px-3 py-1 text-[11px] text-slate-300">
            <MessageSquareText className="h-3.5 w-3.5 text-sky-200" />
            <span>{memoryStatusLabel}</span>
          </div>
          <button
            type="button"
            onClick={() => void refreshMemoryOverview()}
            disabled={memoryOverviewLoading}
            className={mutedButtonClassName}
          >
            {memoryOverviewLoading ? <RefreshCw className="h-4 w-4 animate-spin" /> : null}
            Refresh
          </button>
        </div>
        {memoryOverviewLoading ? (
          <div className="rounded-2xl border border-slate-800/70 bg-slate-950/60 px-4 py-5 text-[12px] text-slate-300">
            Loading memory data...
          </div>
        ) : memoryOverviewError ? (
          <ReadOnlyNotice message={memoryOverviewError} />
        ) : (
          <>
            <section className="rounded-2xl border border-slate-800/70 bg-slate-950/55 p-4">
              <h3 className="text-[12px] font-semibold text-slate-100">Overall memory</h3>
              {memoryOverview?.overall?.text ? (
                <p className="mt-2 whitespace-pre-wrap text-[12px] leading-5 text-slate-300">
                  {truncateText(memoryOverview.overall.text, 1000)}
                </p>
              ) : (
                <p className="mt-2 text-[12px] text-slate-400">
                  No overall memory summary has been saved yet.
                </p>
              )}
              {memoryOverview?.overall?.updatedAt ? (
                <div className="mt-2 text-[11px] text-slate-500">
                  Last updated {new Date(memoryOverview.overall.updatedAt).toLocaleString()}
                </div>
              ) : null}
            </section>

            <div className="grid gap-4 lg:grid-cols-3">
              <section className="rounded-2xl border border-slate-800/70 bg-slate-950/55 p-4">
                <h3 className="text-[12px] font-semibold text-slate-100">
                  Facts ({memoryOverview?.facts?.length ?? 0})
                </h3>
                {factPreview.length === 0 ? (
                  <p className="mt-2 text-[12px] text-slate-400">No user facts saved yet.</p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {factPreview.map(fact => (
                      <li key={fact.id} className="text-[12px] leading-5 text-slate-300">
                        {fact.category ? (
                          <span className="mr-1 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                            {fact.category}
                          </span>
                        ) : null}
                        {truncateText(fact.content, 180)}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="rounded-2xl border border-slate-800/70 bg-slate-950/55 p-4">
                <h3 className="text-[12px] font-semibold text-slate-100">
                  App memories ({appMemoryCount})
                </h3>
                {appMemoryPreview.length === 0 ? (
                  <p className="mt-2 text-[12px] text-slate-400">No app memory entries yet.</p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {appMemoryPreview.map(group => (
                      <li
                        key={group.key}
                        className="rounded-lg border border-slate-800/80 bg-slate-900/50 p-2"
                      >
                        <div className="text-[11px] font-medium text-slate-200">
                          {truncateText(group.key, 28)} ({group.entries.length})
                        </div>
                        <p className="mt-1 text-[12px] text-slate-400">
                          {truncateText(group.entries[0]?.content ?? '', 130)}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="rounded-2xl border border-slate-800/70 bg-slate-950/55 p-4">
                <h3 className="text-[12px] font-semibold text-slate-100">
                  Website memories ({websiteMemoryCount})
                </h3>
                {websiteMemoryPreview.length === 0 ? (
                  <p className="mt-2 text-[12px] text-slate-400">No website memory entries yet.</p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {websiteMemoryPreview.map(group => (
                      <li
                        key={group.key}
                        className="rounded-lg border border-slate-800/80 bg-slate-900/50 p-2"
                      >
                        <div className="text-[11px] font-medium text-slate-200">
                          {truncateText(group.key, 28)} ({group.entries.length})
                        </div>
                        <p className="mt-1 text-[12px] text-slate-400">
                          {truncateText(group.entries[0]?.content ?? '', 130)}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </>
        )}
      </div>
    ) : activeIntelligenceItem === 'risk' ? (
      <div className="space-y-5">
        <SectionIntro
          title="Risk"
          description="Guide how this agent scores tool risk for Intelligent Approval."
        />
        {agentReadOnly ? (
          <ReadOnlyNotice message="This agent is managed and its risk instructions are read-only here." />
        ) : null}
        <div className="rounded-2xl border border-slate-800/70 bg-slate-950/55 p-4">
          <h3 className="text-[12px] font-semibold text-slate-100">Examples</h3>
          <p className="mt-2 text-[12px] leading-5 text-slate-400">
            High risk actions include sending emails, placing purchases, deleting data, publishing,
            submitting forms, credentials, permissions, or security changes. Low risk actions
            include reading pages, searching, drafting without sending, screenshots, and adding an
            item to a cart without checkout.
          </p>
        </div>
        <textarea
          value={riskInstructionsValue}
          onChange={event => setRiskInstructionsValue(event.target.value)}
          className="min-h-[260px] w-full rounded-2xl border border-slate-700/70 bg-slate-950/70 px-4 py-4 text-[12px] text-slate-100 outline-none transition placeholder:text-slate-500 focus:border-sky-400/60"
          placeholder="Example: Treat checkout, sending messages, deleting files, publishing, and changing permissions as high risk. Treat read-only research, drafts, and add-to-cart setup as low risk unless money, credentials, or external submission is involved."
          disabled={agentReadOnly || updateAgent.isPending}
        />
      </div>
    ) : (
      <div className="space-y-5">
        <SectionIntro
          title="Instructions"
          description="Edit the system prompt that shapes how this agent behaves."
        />
        {agentReadOnly ? (
          <ReadOnlyNotice message="This agent is managed and its instructions are read-only here." />
        ) : null}
        <textarea
          value={instructionsValue}
          onChange={event => setInstructionsValue(event.target.value)}
          className="min-h-[320px] w-full rounded-2xl border border-slate-700/70 bg-slate-950/70 px-4 py-4 font-mono text-[12px] text-slate-100 outline-none transition placeholder:text-slate-500 focus:border-sky-400/60"
          placeholder={t('agents.detailsTab.systemPromptPlaceholder')}
          disabled={agentReadOnly || updateAgent.isPending}
        />
      </div>
    );

  return (
    <>
      <Dialog
        isOpen={activeDialog === 'details'}
        onClose={onClose}
        maxWidth={compact ? '4xl' : '6xl'}
        showCloseButton={false}
        headerContent={null}
        contentClassName="p-0"
        contentScrollable={false}
      >
        <SettingsSectionShell
          compact={compact}
          activeItemId={activeDetailsItem}
          items={detailsItems}
          onItemSelect={itemId => setActiveDetailsItem(itemId as HomeAgentDetailsItemKey)}
          onClose={onClose}
          footer={detailsFooter}
        >
          {detailsContent}
        </SettingsSectionShell>
      </Dialog>

      <Dialog
        isOpen={activeDialog === 'security'}
        onClose={onClose}
        maxWidth={compact ? '4xl' : '6xl'}
        showCloseButton={false}
        headerContent={null}
        contentClassName="p-0"
        contentScrollable={false}
      >
        <SettingsSectionShell
          compact={compact}
          activeItemId={activeSecurityItem}
          items={securityItems}
          onItemSelect={itemId => setActiveSecurityItem(itemId as HomeAgentSecurityItemKey)}
          onClose={onClose}
          footer={securityFooter}
        >
          {securityContent}
        </SettingsSectionShell>
      </Dialog>

      <Dialog
        isOpen={activeDialog === 'intelligence'}
        onClose={onClose}
        maxWidth={compact ? '4xl' : '6xl'}
        showCloseButton={false}
        headerContent={null}
        contentClassName="p-0"
        contentScrollable={false}
      >
        <SettingsSectionShell
          compact={compact}
          activeItemId={activeIntelligenceItem}
          items={intelligenceItems}
          onItemSelect={itemId => setActiveIntelligenceItem(itemId as HomeAgentIntelligenceItemKey)}
          onClose={onClose}
          footer={intelligenceFooter}
        >
          {intelligenceContent}
        </SettingsSectionShell>
      </Dialog>

      <AgentMemoryDialog
        isOpen={memoryDialogOpen}
        onClose={() => setMemoryDialogOpen(false)}
        agentId={agent.id}
        agentName={agent.name}
      />
    </>
  );
}
