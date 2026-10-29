import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { AgentFact, AgentSecurityConfig } from '@aglit-ai/types';
import {
  AppWindow,
  Bot,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Globe2,
  KeyRound,
  Laptop,
  Lightbulb,
  LockKeyhole,
  Pencil,
  Pin,
  Plus,
  Shield,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserPlus,
  Wrench,
  Zap,
} from 'lucide-react';

import { getApiUrl } from '../../../config/api';
import { runtimeAPI } from '../../../api/runtime-api';
import { executeTool } from '../../../hooks/useToolsAPI';
import { useTaskQueryIdentity } from '../../../hooks/useTaskQueryIdentity';
import { useRemoteWorkspaceSelection } from '../../../hooks/useRemoteWorkspaceSelection';
import { useRemoteBootstrapStore } from '../../../stores/remoteBootstrapStore';
import { Dialog } from '../../Dialog';
import { TeamAccessSettings } from '../../settings/TeamAccessSettings';
import { AgentDevicesSettings } from '../../settings/AgentDevicesSettings';
import type { RemoteHeaderDeviceOption } from '../../aglit/RemoteDeviceSelector';
import { SessionSecurityTab } from './SessionSecurityTab';
import { useSessionProfiles } from './useSessionProfiles';
import { EquipmentRestartButton } from './EquipmentRestartButton';
import {CustomerVmControls} from '../../../../../host-setup-shared/src/ui/CustomerVmControls';
import { CustomerLocalSetupPage } from '../../../../../host-setup-shared/src/ui/CustomerLocalSetupPage';
import { getCustomerLocalSetupBridge } from '../../../../../host-setup-shared/src/ui/customerSetupBridge';
import { isCustomerHostGuestView } from '../../../api/customer-host-transport';

const ITEMS_PER_PAGE = 5;
const AGENT_SETTINGS_REMOTE_HYDRATION_TIMEOUT_MS = 12000;
const TEAM_ENERGY_TIMEOUT_MS = 11000;
const AGENT_SETTINGS_EXECUTION_AGENT_ID = 'root-agent';

const withAgentSettingsTimeout = async <T,>(promise: Promise<T>, label: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out`)),
          AGENT_SETTINGS_REMOTE_HYDRATION_TIMEOUT_MS
        );
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
};

const formatTimestamp = (value?: string) => {
  if (!value) return 'Unknown time';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
};

// Pagination component - compact
function Pagination({
  currentPage,
  totalPages,
  onPageChange,
}: {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}) {
  if (totalPages <= 1) return null;

  return (
    <div className="flex items-center justify-center gap-1.5 pt-2">
      <button
        type="button"
        onClick={() => onPageChange(currentPage - 1)}
        disabled={currentPage === 1}
        className="p-0.5 rounded hover:bg-neutral-200/50 text-neutral-600 hover:text-neutral-900 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
      >
        <ChevronLeft className="w-3.5 h-3.5" />
      </button>
      <span className="text-[10px] text-neutral-500">
        {currentPage}/{totalPages}
      </span>
      <button
        type="button"
        onClick={() => onPageChange(currentPage + 1)}
        disabled={currentPage === totalPages}
        className="p-0.5 rounded hover:bg-neutral-200/50 text-neutral-600 hover:text-neutral-900 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
      >
        <ChevronRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

// Tab header with description and create button - compact
function TabHeader({
  description,
  onCreateClick,
  createLabel = 'Create',
  showCreate = true,
}: {
  description: string;
  onCreateClick?: () => void;
  createLabel?: string;
  showCreate?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2 mb-2">
      <p className="text-[11px] text-neutral-500 flex-1">{description}</p>
      {showCreate && onCreateClick && (
        <button
          type="button"
          onClick={onCreateClick}
          className="flex items-center gap-1 px-2 py-0.5 rounded bg-sky-600 hover:bg-sky-500 text-white text-[10px] font-medium transition-colors shrink-0"
        >
          <Plus className="w-2.5 h-2.5" />
          {createLabel}
        </button>
      )}
    </div>
  );
}

export type AgentMemoryTab =
  | 'overview'
  | 'memory'
  | 'skills'
  | 'equipment'
  | 'virtual-machine'
  | 'passwords'
  | 'approvals'
  | 'proposals'
  | 'facts'
  | 'access'
  | 'security'
  | 'mishearings';

interface EntityMemory {
  id: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

interface AgentLearningProposal {
  id?: string;
  agentId?: string;
  agentName?: string;
  sessionId?: string;
  createdAt?: string;
  summary?: string;
  memory?: string;
  examplePhrases?: Array<{ phrase: string; tags?: string[] }>;
  introductionPhrases?: string[];
  scenarios?: Array<{ id: string; name: string; description?: string }>;
}

interface ToolLearningProposal {
  id?: string;
  agentId?: string;
  agentName?: string;
  sessionId?: string;
  createdAt?: string;
  name?: string;
  description?: string;
  categories?: string[];
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  sampleUtterances?: string[];
  appId?: string;
  website?: string;
}

interface LearningProposalsFile {
  agents: AgentLearningProposal[];
  tools: ToolLearningProposal[];
  updatedAt?: string;
}

interface AgentMemoriesData {
  overall: {
    text: string | null;
    updatedAt: string | null;
    sizeBytes: number;
  } | null;
  apps: Record<string, EntityMemory[]>;
  websites: Record<string, EntityMemory[]>;
}

interface AgentSkillSummary {
  id: string;
  name: string;
  description?: string;
  kind: 'website' | 'app' | 'general';
  website?: string;
  appId?: string;
  content?: string;
  readOnly?: boolean;
  actions?: Array<{ id: string; name: string; description?: string; content?: string }>;
}

interface ProjectValidationSkillSummary {
  id: string;
  name: string;
  description: string;
  kind: 'code' | 'website' | 'app' | 'project';
  relativePath: string;
  target: string;
  website?: string;
  appId?: string;
  excerpt: string;
}

interface AgentSkillsOverview {
  text: string;
  projectRoot?: string;
  globalSkills: AgentSkillSummary[];
  validationSkills: ProjectValidationSkillSummary[];
}

interface AgentConfigData {
  id?: string;
  name?: string;
  description?: string;
  systemPrompt?: string;
  memoryEnabled?: boolean;
  riskInstructions?: string;
  permissions?: unknown;
  tools?: unknown[];
  toolIds?: string[];
  devices?: unknown;
  equipment?: unknown;
  deviceAccess?: unknown;
  securityConfig?: AgentSecurityConfig;
  securityProfileId?: string;
  enableAutopilotByDefault?: boolean;
}

interface TeamEnergyWindowSummary {
  label: string;
  usedPercent: number | null;
  remainingLabel: string | null;
  resetAt: string | null;
}

interface TeamEnergySummary {
  poolName: string;
  allocatedLabel: string;
  availableShares: number | null;
  totalShares: number | null;
  fiveHour: TeamEnergyWindowSummary;
  weekly: TeamEnergyWindowSummary;
  generatedAt: string | null;
}

const formatAccessList = (values: unknown, fallback: string): string[] => {
  if (!Array.isArray(values)) {
    return [fallback];
  }
  const normalized = values
    .map(value => (typeof value === 'string' ? value.trim() : ''))
    .filter(Boolean);
  return normalized.length > 0 ? normalized : [fallback];
};

interface AgentMemoryDialogProps {
  isOpen: boolean;
  localVmSettingsOnly?: boolean;
  onClose: () => void;
  agentId: string;
  agentName?: string;
  initialAgentConfig?: AgentConfigData | null;
  equipmentDevices?: readonly RemoteHeaderDeviceOption[];
}

const AgentMemoryDialogContent = memo(function AgentMemoryDialogContent({
  isOpen,
  onClose,
  agentId,
  agentName,
  initialAgentConfig = null,
  equipmentDevices = [],
}: AgentMemoryDialogProps) {
  const { t } = useTypedTranslation();
  const settingsExecutionAgentId=isCustomerHostGuestView()?agentId:AGENT_SETTINGS_EXECUTION_AGENT_ID;
  const [localVmSettingsAvailable, setLocalVmSettingsAvailable] = useState(false);
  const [localVmControlsOnly,setLocalVmControlsOnly]=useState(false);
  useEffect(() => {
    let current = true;
    setLocalVmSettingsAvailable(false);setLocalVmControlsOnly(false);
    const bridge = isOpen && isCustomerHostGuestView() ? getCustomerLocalSetupBridge() : null;
    if (bridge) void bridge.getState().then(state => {
      if (current) setLocalVmSettingsAvailable(state.localSetupAvailable === true && state.vm.state === 'enrolled');
    }).catch(async () => {
      // A source guest exposes only the scoped VM controls, never account setup.
      try{const state=await bridge.getVmControlState?.();if(current&&state&&(state.state!=='unavailable'||state.disk)){setLocalVmControlsOnly(true);setLocalVmSettingsAvailable(true);}}catch{/* Adopted managed hosts do not mount fresh VM setup. */}
    });
    return () => { current = false; };
  }, [isOpen, agentId]);
  const { selectedWorkspace, deviceId } = useRemoteWorkspaceSelection();
  const deviceTeamId = useRemoteBootstrapStore(state =>
    state.remoteHeaderDevices.find(device => device.deviceId === deviceId)?.employeeTeam?.id
  );
  const teamId = selectedWorkspace.teamId?.trim() || deviceTeamId;
  const settingsIdentity = useTaskQueryIdentity();
  const skillsScope = JSON.stringify([agentId, deviceId, selectedWorkspace.id, settingsIdentity.key, settingsIdentity.ready]);
  const scopeGeneration = useRef({ key: skillsScope, generation: 0 });
  if (scopeGeneration.current.key !== skillsScope) {
    scopeGeneration.current = { key: skillsScope, generation: scopeGeneration.current.generation + 1 };
  }
  const renderGeneration = scopeGeneration.current.generation;
  const isSettingsScopeCurrent = useCallback(
    () => settingsIdentity.ready && scopeGeneration.current.generation === renderGeneration,
    [renderGeneration, settingsIdentity.ready]
  );
  const [loadedSettings, setLoadedSettings] = useState<{ key: string; generation: number } | null>(null);
  const settingsReady = settingsIdentity.ready && loadedSettings?.key === skillsScope && loadedSettings.generation === renderGeneration;
  const [activeTab, setActiveTab] = useState<AgentMemoryTab>(() => isCustomerHostGuestView() ? 'equipment' : 'overview');
  const [agentConfig, setAgentConfig] = useState<AgentConfigData | null>(initialAgentConfig);
  const [memories, setMemories] = useState<AgentMemoriesData | null>(null);
  const [skills, setSkills] = useState<AgentSkillsOverview | null>(null);
  const [loadedSkillsScope, setLoadedSkillsScope] = useState<string | null>(null);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [facts, setFacts] = useState<AgentFact[]>([]);
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [teamEnergy, setTeamEnergy] = useState<TeamEnergySummary | null>(null);
  const [, setTeamEnergyError] = useState<string | null>(null);
  const [learningProposals, setLearningProposals] = useState<LearningProposalsFile | null>(null);
  const [loadingProposals, setLoadingProposals] = useState(false);
  const [proposalsError, setProposalsError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !initialAgentConfig) return;
    setAgentConfig(previous => ({
      ...initialAgentConfig,
      ...(previous ?? {}),
      securityConfig: previous?.securityConfig ?? initialAgentConfig.securityConfig,
      toolIds: previous?.toolIds ?? initialAgentConfig.toolIds,
      tools: previous?.tools ?? initialAgentConfig.tools,
      permissions: previous?.permissions ?? initialAgentConfig.permissions,
      devices: previous?.devices ?? initialAgentConfig.devices,
      equipment: previous?.equipment ?? initialAgentConfig.equipment,
      deviceAccess: previous?.deviceAccess ?? initialAgentConfig.deviceAccess,
    }));
    setMemoryEnabled(initialAgentConfig.memoryEnabled ?? true);
  }, [initialAgentConfig, isOpen]);

  // For editing facts
  const [editingFactId, setEditingFactId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [newFactContent, setNewFactContent] = useState('');
  const [newFactCategory, setNewFactCategory] = useState('');

  // For mishearings (STT corrections)
  const [sttCorrections, setSttCorrections] = useState<Record<string, string>>({});
  const [editingSttCorrections, setEditingSttCorrections] = useState<
    { misheard: string; corrected: string }[]
  >([]);
  const [newMisheard, setNewMisheard] = useState('');
  const [newCorrected, setNewCorrected] = useState('');

  // Pagination state
  const [factsPage, setFactsPage] = useState(1);
  const [mishearingsPage, setMishearingsPage] = useState(1);

  // Creating mode state
  const [isCreatingFact, setIsCreatingFact] = useState(false);
  const [isCreatingMishearing, setIsCreatingMishearing] = useState(false);

  // Check if there are unsaved STT corrections
  const hasUnsavedSttChanges = useMemo(() => {
    const currentObj: Record<string, string> = {};
    for (const { misheard, corrected } of editingSttCorrections) {
      if (misheard.trim() && corrected.trim()) {
        currentObj[misheard.trim().toLowerCase()] = corrected.trim();
      }
    }
    return JSON.stringify(currentObj) !== JSON.stringify(sttCorrections);
  }, [editingSttCorrections, sttCorrections]);

  // For editing learnings
  const [editingOverall, setEditingOverall] = useState(false);
  const [overallEditText, setOverallEditText] = useState('');
  const [editingMemory, setEditingMemory] = useState<{
    type: 'app' | 'website';
    key: string; // appId or urlKey
    memoryId: string;
  } | null>(null);
  const [memoryEditContent, setMemoryEditContent] = useState('');

  useEffect(() => {
    setLoadedSettings(null);
    setAgentConfig(null);
    setMemories(null);
    setFacts([]);
    setLearningProposals(null);
    setSttCorrections({});
    setEditingSttCorrections([]);
    setNewMisheard('');
    setNewCorrected('');
    setEditingFactId(null);
    setEditContent('');
    setEditCategory('');
    setNewFactContent('');
    setNewFactCategory('');
    setEditingOverall(false);
    setOverallEditText('');
    setEditingMemory(null);
    setMemoryEditContent('');
    setSaving(false);
    setLoadingProposals(false);
    setProposalsError(null);
  }, [skillsScope, renderGeneration]);

  // Fetch memories when dialog opens (use tools API)
  useEffect(() => {
    if (!isOpen || !agentId || !settingsIdentity.ready) return;
    let cancelled = false;
    const generation = scopeGeneration.current.generation;
    const isCurrent = () => !cancelled && scopeGeneration.current.generation === generation;

    const fetchMemories = async () => {
      setLoading(true);
      setLoadedSettings(null);
      setSkills(null);
      setLoadedSkillsScope(null);
      setSkillsError(null);
      setError(null);
      setTeamEnergy(null);
      setTeamEnergyError(null);
      try {
        if (isCustomerHostGuestView()) {
          // Settings opened by the owner are not a model invocation. Use the
          // canonical scoped metadata API; never manufacture a tool/chat scope.
          const agent = await withAgentSettingsTimeout(runtimeAPI.getAgent(agentId), 'Agent config');
          if (!isCurrent()) return;
          if (!agent || agent.id !== agentId) throw new Error('Original mini computer employee unavailable');
          setAgentConfig(agent);
          setLoadedSettings({ key: skillsScope, generation });
          return;
        }
        const [
          agentResult,
          memoriesResult,
          appMemoriesResult,
          websiteMemoriesResult,
          skillsResult,
        ] = await Promise.allSettled([
          withAgentSettingsTimeout(
            executeTool({
              agentId: settingsExecutionAgentId,
              toolName: 'p1_agent',
              args: { action: 'get', agentId },
              x_aglit_ai_tool_reason: 'UI: Fetch agent config',
            }),
            'Agent config'
          ),
          withAgentSettingsTimeout(
            executeTool({
              agentId: settingsExecutionAgentId,
              toolName: 'p1_agent',
              args: { action: 'get_memories', agentId },
              x_aglit_ai_tool_reason: 'UI: Fetch agent memories',
            }),
            'Agent memories'
          ),
          withAgentSettingsTimeout(
            executeTool({
              agentId: settingsExecutionAgentId,
              toolName: 'p1_memory',
              args: { action: 'list', type: 'app', agentId },
              x_aglit_ai_tool_reason: 'UI: Fetch app memories',
            }),
            'App memories'
          ),
          withAgentSettingsTimeout(
            executeTool({
              agentId: settingsExecutionAgentId,
              toolName: 'p1_memory',
              args: { action: 'list', type: 'website', agentId },
              x_aglit_ai_tool_reason: 'UI: Fetch website memories',
            }),
            'Website memories'
          ),
          withAgentSettingsTimeout(
            executeTool({
              agentId: settingsExecutionAgentId,
              toolName: 'p1_agent',
              args: { action: 'get_skills', agentId },
              x_aglit_ai_tool_reason: 'UI: Fetch agent skills and project CUJs',
            }),
            'Agent skills'
          ),
        ]);

        if (!isCurrent()) return;
        const loadErrors: string[] = [];
        const readSettledToolResult = (
          result: PromiseSettledResult<{ success: boolean; data?: unknown; error?: string }>,
          fallbackError: string,
          scope: 'dialog' | 'teamEnergy' = 'dialog'
        ): unknown | null => {
          const recordError = (message: string) => {
            if (scope === 'teamEnergy') {
              setTeamEnergyError('Team Energy is temporarily unavailable.');
              return;
            }
            loadErrors.push(message);
          };
          if (result.status === 'rejected') {
            recordError(result.reason instanceof Error ? result.reason.message : fallbackError);
            return null;
          }
          if (!result.value.success || !result.value.data) {
            recordError(result.value.error || fallbackError);
            return null;
          }
          return result.value.data;
        };

        const agentData = readSettledToolResult(agentResult, 'Failed to load agent config') as {
          agent?: AgentConfigData;
        } | null;
        const memoriesData = readSettledToolResult(memoriesResult, 'Failed to load memories') as {
          memories?: {
            text?: string;
            updatedAt?: string;
            sizeBytes?: number;
            memoryEnabled?: boolean;
          };
        } | null;
        const appMemoriesData = readSettledToolResult(
          appMemoriesResult,
          'Failed to load app memories'
        ) as {
          memories?: Record<string, EntityMemory[]>;
        } | null;
        const websiteMemoriesData = readSettledToolResult(
          websiteMemoriesResult,
          'Failed to load website memories'
        ) as {
          memories?: Record<string, EntityMemory[]>;
        } | null;
        const skillsData = readSettledToolResult(skillsResult, 'Failed to load agent skills') as {
          skills?: Partial<AgentSkillsOverview>;
        } | null;

        setLoadedSkillsScope(skillsScope);
        setSkillsError(skillsData?.skills ? null : 'Skills are unavailable. Close and reopen settings to retry.');
        const agentPayload = agentData?.agent ?? null;
        if (agentPayload) {
          setLoadedSettings({ key: skillsScope, generation });
          setAgentConfig(agentPayload);
          setFacts(((agentPayload as any).facts as AgentFact[]) ?? []);
        } else if (initialAgentConfig) {
          setAgentConfig(previous => previous ?? initialAgentConfig);
        }

        const memoryPayload = memoriesData ?? {};
        setMemories({
          overall: memoryPayload.memories
            ? {
                text: memoryPayload.memories.text ?? null,
                updatedAt: memoryPayload.memories.updatedAt ?? null,
                sizeBytes: memoryPayload.memories.sizeBytes ?? 0,
              }
            : null,
          apps: appMemoriesData?.memories ?? {},
          websites: websiteMemoriesData?.memories ?? {},
        });
        setSkills({
          text: typeof skillsData?.skills?.text === 'string' ? skillsData.skills.text : '',
          projectRoot:
            typeof skillsData?.skills?.projectRoot === 'string'
              ? skillsData.skills.projectRoot
              : undefined,
          globalSkills: Array.isArray(skillsData?.skills?.globalSkills)
            ? skillsData.skills.globalSkills
            : [],
          validationSkills: Array.isArray(skillsData?.skills?.validationSkills)
            ? skillsData.skills.validationSkills
            : [],
        });
        setMemoryEnabled(
          typeof memoryPayload.memories?.memoryEnabled === 'boolean'
            ? memoryPayload.memories.memoryEnabled
            : ((agentPayload as any)?.memoryEnabled ?? initialAgentConfig?.memoryEnabled ?? true)
        );
        if (loadErrors.length > 0) {
          setError(loadErrors[0] ?? 'Some agent settings failed to load');
        }
      } catch (err) {
        if (!isCurrent()) return;
        setLoadedSkillsScope(skillsScope);
        setSkillsError(err instanceof Error ? err.message : 'Failed to load skills');
        setError(err instanceof Error ? err.message : 'Failed to load memories');
        if (initialAgentConfig) {
          setAgentConfig(previous => previous ?? initialAgentConfig);
          setMemories(previous => previous ?? { overall: null, apps: {}, websites: {} });
        }
      } finally {
        if (isCurrent()) setLoading(false);
      }
    };

    const fetchSttCorrections = async () => {
      if (isCustomerHostGuestView()) return;
      try {
        const response = await fetch(
          `${getApiUrl()}/system/voice/stt/corrections?agentId=${encodeURIComponent(agentId)}`
        );
        const data = await response.json();
        if (!isCurrent()) return;
        if (data.success && data.corrections) {
          setSttCorrections(data.corrections);
        }
      } catch (err) {
        console.error('Failed to load STT corrections:', err);
      }
    };

    const fetchTeamEnergy = async () => {
      if (isCustomerHostGuestView()) return;
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const result = await Promise.race([
          executeTool({
            agentId: settingsExecutionAgentId,
            toolName: 'p1_agent',
            args: { action: 'get', agentId, includeTeamEnergy: true },
            x_aglit_ai_tool_reason: 'UI: Fetch optional Team Energy',
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('request timed out')),
              TEAM_ENERGY_TIMEOUT_MS
            );
          }),
        ]);
        const data = result.success ? (result.data as { teamEnergy?: TeamEnergySummary }) : null;
        if (!isCurrent()) return;
        if (!data?.teamEnergy) {
          throw new Error(result.error || 'no live energy data returned');
        }
        setTeamEnergy(data.teamEnergy);
      } catch {
        if (isCurrent()) setTeamEnergyError('Team Energy is temporarily unavailable.');
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    void fetchMemories();
    void fetchTeamEnergy();
    void fetchSttCorrections();
    return () => { cancelled = true; };
  }, [isOpen, agentId, initialAgentConfig, skillsScope, settingsIdentity.ready]);

  const fetchLearningProposals = useCallback(async () => {
    const isCurrent = isSettingsScopeCurrent;
    if (!isCurrent()) return;
    setLoadingProposals(true);
    setProposalsError(null);
    try {
      const result = await executeTool({
        agentId: settingsExecutionAgentId,
        toolName: 'p1_memory',
        args: { action: 'get_learning_proposals' },
        x_aglit_ai_tool_reason: 'UI: Fetch learning proposals',
      });
      if (!isCurrent()) return;
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to load learning proposals');
      }
      const payload = result.data as { proposals?: LearningProposalsFile };
      const incoming = payload?.proposals;
      setLearningProposals(
        incoming
          ? {
              agents: Array.isArray(incoming.agents) ? incoming.agents : [],
              tools: Array.isArray(incoming.tools) ? incoming.tools : [],
              updatedAt: incoming.updatedAt,
            }
          : { agents: [], tools: [], updatedAt: undefined }
      );
    } catch (err) {
      if (!isCurrent()) return;
      setProposalsError(err instanceof Error ? err.message : 'Failed to load learning proposals');
    } finally {
      if (isCurrent()) setLoadingProposals(false);
    }
  }, [isSettingsScopeCurrent]);

  useEffect(() => {
    if (!isOpen || activeTab !== 'proposals') return;
    if (learningProposals) return;
    void fetchLearningProposals();
  }, [isOpen, activeTab, learningProposals, fetchLearningProposals]);

  // Sync editing corrections when tab switches to mishearings
  useEffect(() => {
    if (activeTab === 'mishearings') {
      const correctionList = Object.entries(sttCorrections).map(([misheard, corrected]) => ({
        misheard,
        corrected,
      }));
      setEditingSttCorrections(correctionList);
    }
  }, [activeTab, sttCorrections]);

  const agentLearningProposals = useMemo(() => {
    const entries = learningProposals?.agents ?? [];
    return agentId ? entries.filter(entry => entry.agentId === agentId) : entries;
  }, [agentId, learningProposals?.agents]);

  const toolLearningProposals = useMemo(() => {
    const entries = learningProposals?.tools ?? [];
    return agentId ? entries.filter(entry => entry.agentId === agentId) : entries;
  }, [agentId, learningProposals?.tools]);

  // Save facts
  const handleSaveFacts = useCallback(
    async (updatedFacts: AgentFact[]) => {
      const isCurrent = isSettingsScopeCurrent;
      if (!settingsReady || !isCurrent()) return;
      setSaving(true);
      setError(null);
      try {
        const result = await executeTool({
          agentId: settingsExecutionAgentId,
          toolName: 'p1_agent',
          args: {
            action: 'update',
            agentId,
            facts: updatedFacts,
          } as any,
          x_aglit_ai_tool_reason: 'UI: Update agent facts',
        });
        if (!isCurrent()) return;
        if (!result.success || !result.data) {
          throw new Error(result.error || 'Failed to save facts');
        }
        const payload = result.data as { config?: { facts?: AgentFact[] } };
        setFacts(payload.config?.facts || updatedFacts);
      } catch (err) {
        if (!isCurrent()) return;
        setError(err instanceof Error ? err.message : 'Failed to save facts');
      } finally {
        if (isCurrent()) setSaving(false);
      }
    },
    [agentId, executeTool, isSettingsScopeCurrent, settingsReady]
  );

  // Add new fact
  const handleAddFact = useCallback(() => {
    if (!newFactContent.trim()) return;
    const newFact: AgentFact = {
      id: crypto.randomUUID(),
      content: newFactContent.trim(),
      category: newFactCategory.trim() || undefined,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const updatedFacts = [...facts, newFact];
    setFacts(updatedFacts);
    setNewFactContent('');
    setNewFactCategory('');
    void handleSaveFacts(updatedFacts);
  }, [facts, newFactContent, newFactCategory, handleSaveFacts]);

  // Delete fact
  const handleDeleteFact = useCallback(
    (factId: string) => {
      const updatedFacts = facts.filter(f => f.id !== factId);
      setFacts(updatedFacts);
      void handleSaveFacts(updatedFacts);
    },
    [facts, handleSaveFacts]
  );

  // Start editing fact
  const handleStartEdit = useCallback((fact: AgentFact) => {
    setEditingFactId(fact.id);
    setEditContent(fact.content);
    setEditCategory(fact.category || '');
  }, []);

  // Save edited fact
  const handleSaveEdit = useCallback(() => {
    if (!editingFactId || !editContent.trim()) return;
    const updatedFacts = facts.map(f =>
      f.id === editingFactId
        ? {
            ...f,
            content: editContent.trim(),
            category: editCategory.trim() || undefined,
            updatedAt: new Date().toISOString(),
          }
        : f
    );
    setFacts(updatedFacts);
    setEditingFactId(null);
    setEditContent('');
    setEditCategory('');
    void handleSaveFacts(updatedFacts);
  }, [editingFactId, editContent, editCategory, facts, handleSaveFacts]);

  // Cancel editing
  const handleCancelEdit = useCallback(() => {
    setEditingFactId(null);
    setEditContent('');
    setEditCategory('');
  }, []);

  // --- Learnings editing handlers ---

  // Start editing overall memories
  const handleStartEditOverall = useCallback(() => {
    setEditingOverall(true);
    setOverallEditText(memories?.overall?.text || '');
  }, [memories?.overall?.text]);

  // Save overall memories
  const handleSaveOverall = useCallback(async () => {
    const isCurrent = isSettingsScopeCurrent;
    if (!settingsReady || !isCurrent()) return;
    setSaving(true);
    setError(null);
    try {
      const result = await executeTool({
        agentId: settingsExecutionAgentId,
        toolName: 'p1_agent',
        args: {
          action: 'update_memories',
          agentId,
          memoryText: overallEditText,
        },
        x_aglit_ai_tool_reason: 'UI: Update agent memories',
      });
      if (!isCurrent()) return;
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to update overall memories');
      }
      const payload = result.data as {
        memories?: { text?: string; updatedAt?: string; sizeBytes?: number };
      };
      setMemories(prev =>
        prev
          ? {
              ...prev,
              overall: payload.memories
                ? {
                    text: payload.memories.text ?? null,
                    updatedAt: payload.memories.updatedAt ?? null,
                    sizeBytes: payload.memories.sizeBytes ?? 0,
                  }
                : prev.overall,
            }
          : prev
      );
      setEditingOverall(false);
      setOverallEditText('');
    } catch (err) {
      if (!isCurrent()) return;
      setError(err instanceof Error ? err.message : 'Failed to update overall memories');
    } finally {
      if (isCurrent()) setSaving(false);
    }
  }, [agentId, overallEditText, executeTool, isSettingsScopeCurrent, settingsReady]);

  // Delete overall memories
  const handleDeleteOverall = useCallback(async () => {
    const isCurrent = isSettingsScopeCurrent;
    if (!settingsReady || !isCurrent()) return;
    setSaving(true);
    setError(null);
    try {
      const result = await executeTool({
        agentId: settingsExecutionAgentId,
        toolName: 'p1_agent',
        args: { action: 'clear_memories', agentId },
        x_aglit_ai_tool_reason: 'UI: Clear agent memories',
      });
      if (!isCurrent()) return;
      if (!result.success) {
        throw new Error(result.error || 'Failed to delete overall memories');
      }
      setMemories(prev => (prev ? { ...prev, overall: null } : prev));
    } catch (err) {
      if (!isCurrent()) return;
      setError(err instanceof Error ? err.message : 'Failed to delete overall memories');
    } finally {
      if (isCurrent()) setSaving(false);
    }
  }, [agentId, executeTool, isSettingsScopeCurrent, settingsReady]);

  // Cancel editing overall
  const handleCancelEditOverall = useCallback(() => {
    setEditingOverall(false);
    setOverallEditText('');
  }, []);

  // Start editing an app or website memory
  const handleStartEditMemory = useCallback(
    (type: 'app' | 'website', key: string, memory: EntityMemory) => {
      setEditingMemory({ type, key, memoryId: memory.id });
      setMemoryEditContent(memory.content);
    },
    []
  );

  // Save an edited memory
  const handleSaveMemory = useCallback(async () => {
    const isCurrent = isSettingsScopeCurrent;
    if (!settingsReady || !isCurrent()) return;
    if (!editingMemory) return;
    setSaving(true);
    setError(null);
    try {
      const { type, key, memoryId } = editingMemory;
      const result = await executeTool({
        agentId: settingsExecutionAgentId,
        toolName: 'p1_memory',
        args: {
          action: 'update',
          type,
          agentId,
          entityId: key,
          memoryId,
          content: memoryEditContent,
        },
        x_aglit_ai_tool_reason: 'UI: Update memory',
      });
      if (!isCurrent()) return;
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to update memory');
      }
      const payload = result.data as { memory?: EntityMemory };
      const updatedMemory = payload.memory ?? {
        id: memoryId,
        content: memoryEditContent,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // Update local state
      setMemories(prev => {
        if (!prev) return prev;
        if (type === 'app') {
          const updatedApps = { ...prev.apps };
          if (updatedApps[key]) {
            updatedApps[key] = updatedApps[key].map(m => (m.id === memoryId ? updatedMemory : m));
          }
          return { ...prev, apps: updatedApps };
        } else {
          const updatedWebsites = { ...prev.websites };
          if (updatedWebsites[key]) {
            updatedWebsites[key] = updatedWebsites[key].map(m =>
              m.id === memoryId ? updatedMemory : m
            );
          }
          return { ...prev, websites: updatedWebsites };
        }
      });

      setEditingMemory(null);
      setMemoryEditContent('');
    } catch (err) {
      if (!isCurrent()) return;
      setError(err instanceof Error ? err.message : 'Failed to update memory');
    } finally {
      if (isCurrent()) setSaving(false);
    }
  }, [agentId, editingMemory, memoryEditContent, executeTool, isSettingsScopeCurrent, settingsReady]);

  // Delete a memory
  const handleDeleteMemory = useCallback(
    async (type: 'app' | 'website', key: string, memoryId: string) => {
      const isCurrent = isSettingsScopeCurrent;
      if (!settingsReady || !isCurrent()) return;
      setSaving(true);
      setError(null);
      try {
        const result = await executeTool({
          agentId: settingsExecutionAgentId,
          toolName: 'p1_memory',
          args: {
            action: 'delete',
            type,
            agentId,
            entityId: key,
            memoryId,
          },
          x_aglit_ai_tool_reason: 'UI: Delete memory',
        });
        if (!isCurrent()) return;
        if (!result.success) {
          throw new Error(result.error || 'Failed to delete memory');
        }

        // Update local state
        setMemories(prev => {
          if (!prev) return prev;
          if (type === 'app') {
            const updatedApps = { ...prev.apps };
            if (updatedApps[key]) {
              updatedApps[key] = updatedApps[key].filter(m => m.id !== memoryId);
              if (updatedApps[key].length === 0) {
                delete updatedApps[key];
              }
            }
            return { ...prev, apps: updatedApps };
          } else {
            const updatedWebsites = { ...prev.websites };
            if (updatedWebsites[key]) {
              updatedWebsites[key] = updatedWebsites[key].filter(m => m.id !== memoryId);
              if (updatedWebsites[key].length === 0) {
                delete updatedWebsites[key];
              }
            }
            return { ...prev, websites: updatedWebsites };
          }
        });
      } catch (err) {
        if (!isCurrent()) return;
        setError(err instanceof Error ? err.message : 'Failed to delete memory');
      } finally {
        if (isCurrent()) setSaving(false);
      }
    },
    [agentId, executeTool, isSettingsScopeCurrent, settingsReady]
  );

  // Cancel editing memory
  const handleCancelEditMemory = useCallback(() => {
    setEditingMemory(null);
    setMemoryEditContent('');
  }, []);

  // --- Mishearings (STT corrections) handlers ---

  const handleAddSttCorrection = useCallback(() => {
    if (!newMisheard.trim() || !newCorrected.trim()) return;
    setEditingSttCorrections(prev => [
      ...prev,
      { misheard: newMisheard.trim().toLowerCase(), corrected: newCorrected.trim() },
    ]);
    setNewMisheard('');
    setNewCorrected('');
  }, [newMisheard, newCorrected]);

  const handleRemoveSttCorrection = useCallback((index: number) => {
    setEditingSttCorrections(prev => prev.filter((_, i) => i !== index));
  }, []);

  const handleUpdateSttCorrection = useCallback(
    (index: number, field: 'misheard' | 'corrected', value: string) => {
      setEditingSttCorrections(prev =>
        prev.map((c, i) => (i === index ? { ...c, [field]: value } : c))
      );
    },
    []
  );

  const handleSaveSttCorrections = useCallback(async () => {
    const isCurrent = isSettingsScopeCurrent;
    if (!settingsReady || !isCurrent()) return;
    setSaving(true);
    setError(null);
    try {
      // Convert array back to object
      const correctionsObj: Record<string, string> = {};
      for (const { misheard, corrected } of editingSttCorrections) {
        if (misheard.trim() && corrected.trim()) {
          correctionsObj[misheard.trim().toLowerCase()] = corrected.trim();
        }
      }

      await fetch(`${getApiUrl()}/system/voice/stt/corrections`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId,
          corrections: correctionsObj,
        }),
      });

      if (!isCurrent()) return;
      setSttCorrections(correctionsObj);
    } catch (err) {
      if (!isCurrent()) return;
      setError(err instanceof Error ? err.message : 'Failed to save speech corrections');
    } finally {
      if (isCurrent()) setSaving(false);
    }
  }, [agentId, editingSttCorrections, isSettingsScopeCurrent, settingsReady]);

  const agentDisplayName = (settingsReady ? agentConfig?.name?.trim() : null) || agentName?.trim() || 'Agent';
  const systemInstructions = agentConfig?.systemPrompt?.trim() || '';
  const riskInstructions = agentConfig?.riskInstructions?.trim() || '';
  const toolIds = useMemo(() => {
    const explicit = Array.isArray(agentConfig?.toolIds) ? agentConfig.toolIds : [];
    const fromTools = Array.isArray(agentConfig?.tools)
      ? agentConfig.tools
          .map(tool => {
            if (!tool || typeof tool !== 'object') return null;
            const record = tool as Record<string, unknown>;
            const id = record.id ?? record.toolId ?? record.name;
            return typeof id === 'string' && id.trim() ? id.trim() : null;
          })
          .filter((id): id is string => Boolean(id))
      : [];
    return Array.from(new Set([...explicit, ...fromTools])).sort();
  }, [agentConfig?.toolIds, agentConfig?.tools]);

  const permissionsSummary = useMemo(() => {
    const permissions = agentConfig?.permissions;
    if (!permissions || typeof permissions !== 'object') return [];
    return Object.entries(permissions as Record<string, unknown>)
      .map(([key, value]) => {
        if (typeof value === 'boolean') return `${key}: ${value ? 'enabled' : 'disabled'}`;
        if (typeof value === 'string') return `${key}: ${value}`;
        if (Array.isArray(value))
          return `${key}: ${value.length} item${value.length === 1 ? '' : 's'}`;
        return `${key}: configured`;
      })
      .sort();
  }, [agentConfig?.permissions]);

  const equipmentItems = useMemo(
    () =>
      Array.from(
        new Map(
          equipmentDevices
            .filter(device => device.deviceId?.trim())
            .map(device => [device.deviceId.trim(), device] as const)
        ).values()
      ),
    [equipmentDevices]
  );

  const emptyToolsById = useMemo(() => new Map<string, { id?: string; name: string }>(), []);
  const { sessionProfileIds, fetchedProfiles } = useSessionProfiles({
    currentSession: null,
    agentSecurityConfig: agentConfig?.securityConfig,
    availableToolsById: emptyToolsById,
    isPublicLayout: false,
  });

  const agentSessionProfiles = useMemo(
    () => ({
      ...sessionProfileIds,
      ...fetchedProfiles,
    }),
    [fetchedProfiles, sessionProfileIds]
  );
  const websiteAccessList = useMemo(
    () =>
      formatAccessList(
        agentSessionProfiles.browserProfile?.allowedOrigins,
        agentSessionProfiles.browserProfileId
          ? `Managed browser profile: ${agentSessionProfiles.browserProfileId}`
          : 'No website allowlist exposed.'
      ),
    [agentSessionProfiles.browserProfile?.allowedOrigins, agentSessionProfiles.browserProfileId]
  );
  const folderAccessList = ['Files on the assigned device; managed employees execute inside their VM.'];
  const appAccessList = useMemo(
    () =>
      formatAccessList(
        agentSessionProfiles.desktopAppProfile?.allowedAppIds,
        agentSessionProfiles.desktopAppProfileId
          ? `Managed app profile: ${agentSessionProfiles.desktopAppProfileId}`
          : 'No app allowlist exposed.'
      ),
    [
      agentSessionProfiles.desktopAppProfile?.allowedAppIds,
      agentSessionProfiles.desktopAppProfileId,
    ]
  );

  const allTabs: { id: AgentMemoryTab; label: string; icon: React.ReactNode }[] = [
    { id: 'overview', label: 'System Prompt', icon: <Bot className="h-3.5 w-3.5" /> },
    { id: 'security', label: 'Permissions', icon: <Shield className="h-3.5 w-3.5" /> },
    { id: 'access', label: 'Access', icon: <UserPlus className="h-3.5 w-3.5" /> },
    { id: 'passwords', label: 'Passwords', icon: <KeyRound className="h-3.5 w-3.5" /> },
    { id: 'approvals', label: 'Approval Settings', icon: <ShieldCheck className="h-3.5 w-3.5" /> },
    { id: 'equipment', label: 'Equipment', icon: <Laptop className="h-3.5 w-3.5" /> },
    ...(localVmSettingsAvailable ? [{ id: 'virtual-machine' as const, label: 'Virtual machine', icon: <Laptop className="h-3.5 w-3.5" /> }] : []),
    { id: 'memory', label: 'Memory', icon: <Lightbulb className="h-3.5 w-3.5" /> },
    { id: 'skills', label: 'Skills', icon: <Wrench className="h-3.5 w-3.5" /> },
    { id: 'facts', label: 'Facts', icon: <Pin className="h-3.5 w-3.5" /> },
  ];

  // The native customer surface has scoped device/VM settings. Optional
  // model-only settings must not render defaults from metadata-only responses.
  const tabs = isCustomerHostGuestView()
    ? allTabs.filter(tab => tab.id === 'equipment' || tab.id === 'virtual-machine')
    : allTabs;

  const renderOverviewTab = () => (
    <div className="rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-center gap-3 border-b border-neutral-100 pb-4">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-neutral-100 text-neutral-700">
          <Bot className="h-5 w-5" />
        </span>
        <div>
          <div className="text-sm font-semibold text-neutral-950">System prompt</div>
          <p className="mt-0.5 text-[11px] text-neutral-500">
            Core instructions used for every conversation with this agent.
          </p>
        </div>
      </div>
      <div className="pt-4">
        {systemInstructions ? (
          <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap rounded-xl bg-neutral-50 p-4 font-sans text-xs leading-5 text-neutral-800">
            {systemInstructions}
          </pre>
        ) : loading ? (
          <p className="text-xs text-neutral-500">Loading agent instructions...</p>
        ) : (
          <p className="text-xs text-neutral-500">No custom system instructions found.</p>
        )}
      </div>
    </div>
  );

  const renderTeamEnergyTab = () => {
    const energyWindows = [
      {
        label: '5 hour',
        percentLabel: 'Pending',
        remainingLabel: 'Shared pool',
        resetLabel: 'Updates with live usage',
      },
      {
        label: 'Weekly',
        percentLabel: 'Pending',
        remainingLabel: 'Shared pool',
        resetLabel: 'Updates with live usage',
      },
    ];

    return (
      <div className="space-y-3">
        <div className="rounded-lg border border-amber-300/20 bg-amber-300/10 p-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-amber-300/20 bg-amber-300/10 text-amber-200">
                  <Zap className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold uppercase text-amber-100/90">
                    Team Energy
                  </div>
                  <div className="truncate text-[11px] text-neutral-600">
                    Default team pool - 1 team share
                  </div>
                </div>
              </div>
              <p className="max-w-xl text-xs leading-5 text-neutral-700">
                This employee uses shared team energy. You can get more energy by hiring more
                employees.
              </p>
            </div>
            <button
              type="button"
              disabled
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-amber-300/25 bg-amber-300/10 px-2.5 py-1.5 text-[11px] font-semibold text-amber-50 opacity-60"
            >
              <UserPlus className="h-3.5 w-3.5" />
              Hire
            </button>
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          {energyWindows.map(window => (
            <div
              key={window.label}
              className="rounded-lg border border-neutral-200/70 bg-white/70 px-3 py-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-neutral-900">{window.label}</span>
                <span className="text-[11px] text-neutral-600">{window.percentLabel} used</span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-neutral-100">
                <div className="h-full w-0 rounded-full bg-amber-300" />
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-neutral-500">
                <span className="truncate">{window.remainingLabel}</span>
                <span className="shrink-0">{window.resetLabel}</span>
              </div>
            </div>
          ))}
        </div>

        <div className="rounded-lg border border-neutral-200/70 bg-neutral-50/50 p-3 text-xs leading-5 text-neutral-600">
          Live team energy allocation currently flows through session settings. Agent settings shows
          the same team-energy concept, but does not expose billing, checkout, password, or payment
          data.
        </div>
      </div>
    );
  };

  const renderSecurityTab = () => (
    <div className="space-y-3">
      <SessionSecurityTab sessionProfiles={agentSessionProfiles} />
      <div className="rounded-lg border border-neutral-200/70 bg-white/70 p-3">
        <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-neutral-600">
          <KeyRound className="h-3.5 w-3.5" />
          Secrets and payment data
        </div>
        <p className="mt-2 text-xs text-neutral-700">
          Sensitive values are masked in this surface. The current agent API does not expose raw
          passwords, credit cards, or API keys to the agent settings dialog.
        </p>
        <div className="mt-2 rounded-md border border-neutral-200/60 bg-neutral-50/40 px-3 py-2 text-xs text-neutral-500">
          Masked values only: ********
        </div>
      </div>
      <div className="rounded-lg border border-neutral-200/70 bg-white/70 p-3">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-neutral-600">
          Permissions
        </div>
        {permissionsSummary.length > 0 ? (
          <ul className="mt-2 space-y-1 text-xs text-neutral-700">
            {permissionsSummary.map(item => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-xs text-neutral-500">
            No structured permissions summary is exposed for this agent.
          </p>
        )}
      </div>
      <div className="rounded-lg border border-neutral-200/70 bg-white/70 p-3">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-neutral-600">
          Risk instructions
        </div>
        {riskInstructions ? (
          <p className="mt-2 whitespace-pre-wrap text-xs text-neutral-700">{riskInstructions}</p>
        ) : (
          <p className="mt-2 text-xs text-neutral-500">No explicit risk instructions found.</p>
        )}
      </div>
    </div>
  );

  const renderTeamEnergyTabV2 = () => {
    const energyWindows = teamEnergy ? [teamEnergy.fiveHour, teamEnergy.weekly] : [];
    const formatPercent = (value: number | null): string =>
      value === null ? 'Unavailable' : `${Math.round(value)}%`;
    const formatReset = (value: string | null): string | null => {
      if (!value) return null;
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? null : `Resets ${date.toLocaleString()}`;
    };

    return (
      <div className="space-y-3">
        <div className="rounded-xl border border-amber-300/20 bg-gradient-to-br from-amber-300/15 to-amber-50 p-4">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-300/25 bg-amber-300/10 text-amber-200">
              <Zap className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-amber-50">Team Energy</div>
              <div className="mt-0.5 truncate text-[11px] text-neutral-600">
                {teamEnergy
                  ? `${teamEnergy.poolName} · ${teamEnergy.allocatedLabel}`
                  : loading
                    ? 'Loading shared capacity…'
                    : 'Shared capacity is currently unavailable'}
              </div>
            </div>
          </div>
        </div>

        {energyWindows.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2">
            {energyWindows.map(window => {
              const progress =
                window.usedPercent === null ? 0 : Math.max(0, Math.min(100, window.usedPercent));
              const resetLabel = formatReset(window.resetAt);
              return (
                <div
                  key={window.label}
                  className="rounded-xl border border-neutral-200/80 bg-white/75 p-3.5"
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs font-semibold text-neutral-950">{window.label}</span>
                    <span className="text-[11px] font-medium text-amber-200">
                      {formatPercent(window.usedPercent)} used
                    </span>
                  </div>
                  <div className="mt-3 h-2 overflow-hidden rounded-full bg-neutral-100">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-amber-400 to-orange-300 transition-[width]"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                  <div className="mt-2 flex items-start justify-between gap-3 text-[10px] text-neutral-500">
                    <span>{window.remainingLabel ?? 'Remaining capacity unavailable'}</span>
                    {resetLabel ? <span className="text-right">{resetLabel}</span> : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-neutral-200/80 bg-neutral-50/40 px-4 py-6 text-center text-xs text-neutral-600">
            {loading
              ? 'Loading live Team Energy usage…'
              : 'Live Team Energy usage is unavailable for this account.'}
          </div>
        )}
        {teamEnergy?.generatedAt ? (
          <p className="text-right text-[10px] text-neutral-500">
            Updated {new Date(teamEnergy.generatedAt).toLocaleString()}
          </p>
        ) : null}
      </div>
    );
  };

  const renderSecurityTabV2 = () => {
    const accessSections = [
      {
        label: 'Websites',
        description: 'Browser destinations',
        values: websiteAccessList,
        icon: <Globe2 className="h-4 w-4" />,
        accent: 'bg-sky-50 text-sky-700',
      },
      {
        label: 'Apps',
        description: 'Desktop applications',
        values: appAccessList,
        icon: <AppWindow className="h-4 w-4" />,
        accent: 'bg-violet-50 text-violet-700',
      },
      {
        label: 'Folders',
        description: 'Readable or writable locations',
        values: folderAccessList,
        icon: <FolderOpen className="h-4 w-4" />,
        accent: 'bg-emerald-50 text-emerald-700',
      },
      {
        label: 'Tools',
        description: 'Enabled capabilities',
        values: toolIds.length > 0 ? toolIds : ['No explicit tools exposed.'],
        icon: <Wrench className="h-4 w-4" />,
        accent: 'bg-amber-50 text-amber-700',
      },
    ];

    return (
      <div className="space-y-4">
        <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm">
          {accessSections.map(section => (
            <div
              key={section.label}
              className="border-b border-neutral-100 p-4 last:border-b-0 sm:p-5"
            >
              <div className="flex items-start gap-3">
                <span
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${section.accent}`}
                >
                  {section.icon}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-sm font-semibold text-neutral-950">{section.label}</span>
                    <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-medium text-neutral-600">
                      {section.values.length}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-neutral-500">{section.description}</p>
                  <div className="mt-3 overflow-hidden rounded-xl border border-neutral-100 bg-neutral-50/70">
                    {section.values.map(value => (
                      <div
                        key={value}
                        className="flex min-w-0 items-center gap-2 border-b border-neutral-100 px-3 py-2.5 last:border-b-0"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                        <span className="min-w-0 break-all text-[11px] leading-4 text-neutral-700">
                          {value}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm">
          <div className="flex items-center gap-2 text-[11px] font-semibold text-neutral-700">
            <Shield className="h-3.5 w-3.5 text-emerald-600" />
            Permissions
          </div>
          {permissionsSummary.length > 0 ? (
            <ul className="mt-2 space-y-1 text-[11px] text-neutral-600">
              {permissionsSummary.map(item => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[11px] text-neutral-500">
              No additional structured permissions.
            </p>
          )}
        </div>
      </div>
    );
  };

  const renderSkillsTab = () => {
    if (!settingsIdentity.ready || loadedSkillsScope !== skillsScope) {
      return (
        <p role="status" className="py-8 text-center text-xs text-neutral-600">
          Loading skills...
        </p>
      );
    }
    if (skillsError) {
      return (
        <p
          role="alert"
          className="rounded-lg border border-neutral-200 p-3 text-xs text-neutral-700"
        >
          {skillsError}
        </p>
      );
    }
    const validationSkills = skills?.validationSkills ?? [];
    const globalSkills = skills?.globalSkills ?? [];
    const kindLabel: Record<ProjectValidationSkillSummary['kind'], string> = {
      code: 'Code CUJ',
      website: 'Website CUJ',
      app: 'App CUJ',
      project: 'Project CUJ',
    };

    return (
      <div className="space-y-3">
        <div className="rounded-xl border border-neutral-200/80 bg-white/75 p-3.5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-neutral-950">Required validation CUJs</div>
              <p className="mt-1 text-[10px] text-neutral-500">
                Bounded discovery of project-owned *.skills.md files. Each file is one manual E2E
                journey that applies to its target code, website, app, or project.
              </p>
            </div>
            <span className="rounded-full bg-neutral-100 px-2 py-1 text-[10px] text-neutral-700">
              {validationSkills.length}
            </span>
          </div>
          {skills?.projectRoot ? (
            <p
              className="mt-2 truncate font-mono text-[9px] text-neutral-500"
              title={skills.projectRoot}
            >
              {skills.projectRoot}
            </p>
          ) : null}
          {validationSkills.length > 0 ? (
            <div className="mt-3 space-y-2">
              {validationSkills.map(skill => (
                <details
                  key={skill.id}
                  className="rounded-lg border border-neutral-200/80 bg-neutral-50/55 px-3 py-2"
                >
                  <summary className="cursor-pointer list-none">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="truncate text-[11px] font-semibold text-neutral-900">
                          {skill.name}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[9px] text-neutral-500">
                          {skill.relativePath}
                        </div>
                      </div>
                      <span className="shrink-0 rounded-full border border-sky-500/25 bg-sky-500/10 px-2 py-0.5 text-[9px] text-sky-300">
                        {kindLabel[skill.kind]}
                      </span>
                    </div>
                  </summary>
                  <div className="mt-2 border-t border-neutral-200/70 pt-2">
                    <p className="text-[10px] leading-4 text-neutral-600">{skill.description}</p>
                    <dl className="mt-2 grid gap-1 text-[9px] text-neutral-500">
                      <div>
                        <dt className="inline font-semibold text-neutral-600">Target: </dt>
                        <dd className="inline font-mono">{skill.target}</dd>
                      </div>
                      {skill.website ? <div>Website: {skill.website}</div> : null}
                      {skill.appId ? <div>App: {skill.appId}</div> : null}
                    </dl>
                    <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-neutral-50 p-2 text-[9px] leading-4 text-neutral-600">
                      {skill.excerpt}
                    </pre>
                  </div>
                </details>
              ))}
            </div>
          ) : (
            <p className="mt-3 rounded-lg border border-dashed border-neutral-200 px-3 py-4 text-center text-[10px] text-neutral-500">
              No project validation skills found. Add a colocated &lt;file-name&gt;.skills.md file
              for each customer journey that must be manually verified.
            </p>
          )}
        </div>

        <div className="rounded-xl border border-neutral-200/80 bg-white/75 p-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="text-xs font-semibold text-neutral-950">Agent skills</div>
            <span className="rounded-full bg-neutral-100 px-2 py-1 text-[10px] text-neutral-700">
              {globalSkills.length}
            </span>
          </div>
          {globalSkills.length > 0 ? (
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {globalSkills.map(skill => (
                <details
                  key={skill.id}
                  className="rounded-lg border border-neutral-200/80 bg-neutral-50/55 p-2.5"
                >
                  <summary className="cursor-pointer text-[11px]">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[11px] font-semibold text-neutral-900">
                        {skill.name}
                      </span>
                      <span className="rounded-full border border-neutral-200 px-1.5 py-0.5 text-[9px] capitalize text-neutral-600">
                        {skill.kind}
                      </span>
                    </div>
                    {skill.description ? (
                      <p className="mt-1 text-[10px] leading-4 text-neutral-500">
                        {skill.description}
                      </p>
                    ) : null}
                    {skill.website || skill.appId ? (
                      <p className="mt-1 truncate font-mono text-[9px] text-neutral-500">
                        {skill.website || skill.appId}
                      </p>
                    ) : null}
                    <span className="mt-2 block text-[10px] font-medium text-sky-700">
                      View skill details
                    </span>
                  </summary>
                  <div className="mt-2 border-t border-neutral-200 pt-2">
                    {skill.readOnly ? (
                      <p className="text-[10px] text-neutral-500">Managed skill · read only</p>
                    ) : null}
                    <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-5 text-neutral-700">
                      {skill.content || 'No skill instructions provided.'}
                    </pre>
                    {skill.actions?.map(action => (
                      <section key={action.id} className="mt-3">
                        <h4 className="text-[11px] font-semibold text-neutral-900">
                          {action.name}
                        </h4>
                        {action.description ? (
                          <p className="mt-1 text-[10px] text-neutral-600">{action.description}</p>
                        ) : null}
                        {action.content ? (
                          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-5 text-neutral-700">
                            {action.content}
                          </pre>
                        ) : null}
                      </section>
                    ))}
                  </div>
                </details>
              ))}
            </div>
          ) : (
            <p className="mt-3 text-[10px] text-neutral-500">
              No website, app, or general skills linked.
            </p>
          )}
          {skills?.text ? (
            <details className="mt-3 rounded-lg border border-neutral-200/80 bg-neutral-50/55 px-3 py-2">
              <summary className="cursor-pointer text-[10px] font-semibold text-neutral-700">
                Agent-specific skill notes
              </summary>
              <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap text-[10px] leading-4 text-neutral-600">
                {skills.text}
              </pre>
            </details>
          ) : null}
        </div>
      </div>
    );
  };

  const renderLearningsTab = () => {
    if (loading) {
      return (
        <div className="flex items-center justify-center py-8 text-neutral-600 text-xs">
          Loading memories...
        </div>
      );
    }

    if (!memoryEnabled) {
      return (
        <div className="text-center py-8 text-neutral-600 text-xs">
          Memory is disabled for this agent. Enable it in agent settings.
        </div>
      );
    }

    const hasOverallMemory = memories?.overall?.text;
    const hasAppMemories = Object.keys(memories?.apps || {}).length > 0;
    const hasWebsiteMemories = Object.keys(memories?.websites || {}).length > 0;
    const hasNoMemories = !hasOverallMemory && !hasAppMemories && !hasWebsiteMemories;

    if (hasNoMemories) {
      return (
        <div className="text-center py-8 text-neutral-600 text-xs">
          No learnings yet. The agent will learn from your interactions over time.
        </div>
      );
    }

    return (
      <div className="space-y-4">
        {/* Overall Memories */}
        {hasOverallMemory && (
          <div className="rounded-lg border border-neutral-200/70 bg-white/70 overflow-hidden">
            <div className="px-3 py-2 border-b border-neutral-200/50 bg-neutral-100/30 flex items-center justify-between">
              <span className="text-[11px] font-semibold text-neutral-700 uppercase tracking-wide">
                General Learnings
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleStartEditOverall}
                  disabled={saving}
                  className="p-1 rounded hover:bg-neutral-200/50 text-neutral-600 hover:text-neutral-900 transition-colors disabled:opacity-50"
                  title={t('common.action.edit')}
                >
                  <Pencil className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={handleDeleteOverall}
                  disabled={saving}
                  className="p-1 rounded hover:bg-neutral-200/50 text-neutral-600 hover:text-rose-400 transition-colors disabled:opacity-50"
                  title={t('common.action.delete')}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            </div>
            <div className="px-3 py-2">
              {editingOverall ? (
                <div className="space-y-2">
                  <textarea
                    value={overallEditText}
                    onChange={e => setOverallEditText(e.target.value)}
                    rows={4}
                    className="w-full rounded-md border border-neutral-200/70 bg-neutral-50/60 px-2.5 py-1.5 text-xs text-neutral-950 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 resize-none"
                  />
                  <div className="flex items-center gap-2 justify-end">
                    <button
                      type="button"
                      onClick={handleCancelEditOverall}
                      className="rounded-md border border-neutral-200 px-2.5 py-1 text-xs font-semibold text-neutral-700 transition hover:bg-neutral-100"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveOverall}
                      disabled={saving}
                      className="rounded-md bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
                    >
                      {saving ? 'Saving...' : 'Save'}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="text-xs text-neutral-700 whitespace-pre-wrap">
                    {memories?.overall?.text}
                  </p>
                  {memories?.overall?.updatedAt && (
                    <p className="mt-2 text-[10px] text-neutral-500">
                      Last updated: {new Date(memories.overall.updatedAt).toLocaleDateString()}
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* App Memories */}
        {hasAppMemories && (
          <div className="rounded-lg border border-neutral-200/70 bg-white/70 overflow-hidden">
            <div className="px-3 py-2 border-b border-neutral-200/50 bg-neutral-100/30">
              <span className="text-[11px] font-semibold text-neutral-700 uppercase tracking-wide">
                App Learnings
              </span>
            </div>
            <div className="divide-y divide-neutral-200/50">
              {Object.entries(memories?.apps || {}).map(([appId, appMemories]) => (
                <div key={appId} className="px-3 py-2">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="inline-block px-1.5 py-0.5 rounded text-[10px] bg-sky-500/20 text-sky-300">
                      {appId}
                    </span>
                  </div>
                  <ul className="space-y-2">
                    {appMemories.map(memory => {
                      const isEditing =
                        editingMemory?.type === 'app' &&
                        editingMemory.key === appId &&
                        editingMemory.memoryId === memory.id;
                      return (
                        <li
                          key={memory.id}
                          className="rounded-md border border-neutral-200/50 bg-neutral-50/40 p-2"
                        >
                          {isEditing ? (
                            <div className="space-y-2">
                              <textarea
                                value={memoryEditContent}
                                onChange={e => setMemoryEditContent(e.target.value)}
                                rows={2}
                                className="w-full rounded-md border border-neutral-200/70 bg-neutral-50/60 px-2.5 py-1.5 text-xs text-neutral-950 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 resize-none"
                              />
                              <div className="flex items-center gap-2 justify-end">
                                <button
                                  type="button"
                                  onClick={handleCancelEditMemory}
                                  className="rounded-md border border-neutral-200 px-2 py-0.5 text-[10px] font-semibold text-neutral-700 transition hover:bg-neutral-100"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={handleSaveMemory}
                                  disabled={saving || !memoryEditContent.trim()}
                                  className="rounded-md bg-sky-600 px-2 py-0.5 text-[10px] font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
                                >
                                  Save
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-start justify-between gap-2">
                              <p className="text-xs text-neutral-700 flex-1">{memory.content}</p>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleStartEditMemory('app', appId, memory)}
                                  disabled={saving}
                                  className="p-0.5 rounded hover:bg-neutral-200/50 text-neutral-600 hover:text-neutral-900 transition-colors disabled:opacity-50"
                                  title={t('common.action.edit')}
                                >
                                  <Pencil className="w-2.5 h-2.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteMemory('app', appId, memory.id)}
                                  disabled={saving}
                                  className="p-0.5 rounded hover:bg-neutral-200/50 text-neutral-600 hover:text-rose-400 transition-colors disabled:opacity-50"
                                  title={t('common.action.delete')}
                                >
                                  <Trash2 className="w-2.5 h-2.5" />
                                </button>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Website Memories */}
        {hasWebsiteMemories && (
          <div className="rounded-lg border border-neutral-200/70 bg-white/70 overflow-hidden">
            <div className="px-3 py-2 border-b border-neutral-200/50 bg-neutral-100/30">
              <span className="text-[11px] font-semibold text-neutral-700 uppercase tracking-wide">
                Website Learnings
              </span>
            </div>
            <div className="divide-y divide-neutral-200/50">
              {Object.entries(memories?.websites || {}).map(([urlKey, websiteMemories]) => (
                <div key={urlKey} className="px-3 py-2">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="inline-block px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/20 text-emerald-300">
                      {urlKey}
                    </span>
                  </div>
                  <ul className="space-y-2">
                    {websiteMemories.map(memory => {
                      const isEditing =
                        editingMemory?.type === 'website' &&
                        editingMemory.key === urlKey &&
                        editingMemory.memoryId === memory.id;
                      return (
                        <li
                          key={memory.id}
                          className="rounded-md border border-neutral-200/50 bg-neutral-50/40 p-2"
                        >
                          {isEditing ? (
                            <div className="space-y-2">
                              <textarea
                                value={memoryEditContent}
                                onChange={e => setMemoryEditContent(e.target.value)}
                                rows={2}
                                className="w-full rounded-md border border-neutral-200/70 bg-neutral-50/60 px-2.5 py-1.5 text-xs text-neutral-950 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 resize-none"
                              />
                              <div className="flex items-center gap-2 justify-end">
                                <button
                                  type="button"
                                  onClick={handleCancelEditMemory}
                                  className="rounded-md border border-neutral-200 px-2 py-0.5 text-[10px] font-semibold text-neutral-700 transition hover:bg-neutral-100"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={handleSaveMemory}
                                  disabled={saving || !memoryEditContent.trim()}
                                  className="rounded-md bg-sky-600 px-2 py-0.5 text-[10px] font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
                                >
                                  Save
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-start justify-between gap-2">
                              <p className="text-xs text-neutral-700 flex-1">{memory.content}</p>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleStartEditMemory('website', urlKey, memory)}
                                  disabled={saving}
                                  className="p-0.5 rounded hover:bg-neutral-200/50 text-neutral-600 hover:text-neutral-900 transition-colors disabled:opacity-50"
                                  title={t('common.action.edit')}
                                >
                                  <Pencil className="w-2.5 h-2.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteMemory('website', urlKey, memory.id)}
                                  disabled={saving}
                                  className="p-0.5 rounded hover:bg-neutral-200/50 text-neutral-600 hover:text-rose-400 transition-colors disabled:opacity-50"
                                  title={t('common.action.delete')}
                                >
                                  <Trash2 className="w-2.5 h-2.5" />
                                </button>
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderPasswordsTab = () => {
    const hasPasswordAccess = toolIds.includes('p1_passwords');
    return (
      <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm">
        <div className="flex items-start gap-3 p-4 sm:p-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-neutral-100 text-neutral-700">
            <LockKeyhole className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-3">
              <div className="text-sm font-semibold text-neutral-950">Managed passwords</div>
              <span
                className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${
                  hasPasswordAccess
                    ? 'bg-emerald-50 text-emerald-700'
                    : 'bg-neutral-100 text-neutral-500'
                }`}
              >
                {hasPasswordAccess ? 'Available' : 'No access'}
              </span>
            </div>
            <p className="mt-1 text-[11px] leading-5 text-neutral-500">
              {hasPasswordAccess
                ? 'This agent can use all managed website credentials and device passcodes available on its assigned device.'
                : 'The Passwords capability is not enabled for this agent.'}
            </p>
          </div>
        </div>
        {hasPasswordAccess ? (
          <div className="border-t border-neutral-100 bg-neutral-50/60 px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2 text-[11px] text-neutral-600">
              <KeyRound className="h-3.5 w-3.5" />
              Secret values are always masked and are only retrieved during an expected sign-in.
            </div>
          </div>
        ) : null}
      </div>
    );
  };

  const renderApprovalSettingsTab = () => {
    const autopilotByDefault = agentConfig?.enableAutopilotByDefault === true;
    return (
      <div className="space-y-4">
        <div className="rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm sm:p-5">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-neutral-100 text-neutral-700">
              <ShieldCheck className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-neutral-950">Default approval mode</div>
              <p className="mt-1 text-[11px] text-neutral-500">
                Applied when a new conversation starts with this agent.
              </p>
              <div className="mt-4 flex items-center justify-between rounded-xl border border-neutral-100 bg-neutral-50 px-3 py-3">
                <div>
                  <div className="text-xs font-semibold text-neutral-900">
                    {autopilotByDefault ? 'Autopilot' : 'Workspace default'}
                  </div>
                  <div className="mt-0.5 text-[10px] text-neutral-500">
                    {autopilotByDefault
                      ? 'Tools run without individual approval prompts.'
                      : 'Uses the approval mode configured for the workspace.'}
                  </div>
                </div>
                <span
                  className={`h-2.5 w-2.5 rounded-full ${
                    autopilotByDefault ? 'bg-emerald-500' : 'bg-neutral-400'
                  }`}
                />
              </div>
            </div>
          </div>
        </div>
        {riskInstructions ? (
          <div className="rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="text-xs font-semibold text-neutral-950">Risk instructions</div>
            <p className="mt-2 whitespace-pre-wrap text-[11px] leading-5 text-neutral-600">
              {riskInstructions}
            </p>
          </div>
        ) : null}
      </div>
    );
  };

  const renderEquipmentTab = () => (
    <div className="space-y-3">
      {equipmentItems.length > 0 ? (
        equipmentItems.map(device => {
          const specs = [
            device.specs?.marketingName ?? device.specs?.modelName ?? device.specs?.model,
            device.specs?.osVersion,
            device.specs?.memoryGb ? `${device.specs.memoryGb} GB memory` : null,
            device.specs?.storageGb ? `${device.specs.storageGb} GB storage` : null,
          ].filter((value): value is string => typeof value === 'string' && value.length > 0);
          const attachedCount = Array.isArray(device.attachedDevices)
            ? device.attachedDevices.length
            : 0;
          return (
            <div
              key={device.deviceId}
              className="overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm"
            >
              <div className="flex items-start gap-3 p-4 sm:p-5">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-neutral-100 text-neutral-700">
                  <Laptop className="h-5 w-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-3">
                    <div className="truncate text-sm font-semibold text-neutral-950">
                      {device.deviceName}
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                        device.isHealthy === false
                          ? 'bg-neutral-100 text-neutral-500'
                          : 'bg-emerald-50 text-emerald-700'
                      }`}
                    >
                      {device.isHealthy === false ? 'Offline' : 'Available'}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] capitalize text-neutral-500">
                    {device.platform ?? 'computer'} · {device.registrationType ?? 'personal'}
                  </p>
                </div>
              </div>
              <div className="border-t border-neutral-100 bg-neutral-50/60 px-4 py-3 sm:px-5">
                <EquipmentRestartButton device={device} />
                <div className="space-y-2 text-[11px] text-neutral-600">
                  {specs.map(spec => (
                    <div key={spec} className="flex items-center gap-2">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                      <span>{spec}</span>
                    </div>
                  ))}
                  {attachedCount > 0 ? (
                    <div className="flex items-center gap-2">
                      <Smartphone className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
                      <span>
                        {attachedCount} attached device{attachedCount === 1 ? '' : 's'}
                      </span>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })
      ) : (
        <div className="rounded-2xl border border-dashed border-neutral-200 bg-neutral-50 px-5 py-8 text-center text-xs leading-5 text-neutral-500">
          Open Agent Settings from the device dropdown to see this agent&apos;s assigned equipment.
        </div>
      )}
      <AgentDevicesSettings key={agentId} agentId={agentId} />
    </div>
  );

  const renderProposalsTab = () => {
    const updatedAtLabel = learningProposals?.updatedAt
      ? formatTimestamp(learningProposals.updatedAt)
      : null;
    const hasAny = agentLearningProposals.length > 0 || toolLearningProposals.length > 0;

    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between text-[11px] text-neutral-600">
          <span>{updatedAtLabel ? `Updated ${updatedAtLabel}` : 'No proposals yet.'}</span>
          <button
            type="button"
            onClick={fetchLearningProposals}
            disabled={loadingProposals}
            className="rounded border border-neutral-200/60 bg-white/60 px-2 py-0.5 text-[10px] text-neutral-900 transition hover:border-sky-400/40 hover:text-white disabled:opacity-60"
          >
            {loadingProposals ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>

        {loadingProposals && !learningProposals && (
          <div className="text-center py-6 text-neutral-600 text-xs">
            {t('agents.memories.proposals.loading')}
          </div>
        )}

        {proposalsError && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {proposalsError}
          </div>
        )}

        {!loadingProposals && !proposalsError && !hasAny && (
          <div className="text-center py-6 text-neutral-600 text-xs">
            No learning proposals yet. The agent will surface suggestions after sessions.
          </div>
        )}

        {agentLearningProposals.length > 0 && (
          <div className="space-y-2">
            <div className="text-[11px] font-semibold text-neutral-600 uppercase tracking-wide">
              Suggested learnings
            </div>
            {agentLearningProposals.map((proposal, index) => (
              <div
                key={proposal.id ?? `${proposal.sessionId ?? 'session'}-${index}`}
                className="rounded-lg border border-neutral-200/70 bg-white/70 p-3 text-xs text-neutral-900"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-neutral-600">
                  <span>{proposal.sessionId ? `Session ${proposal.sessionId}` : 'Session'}</span>
                  <span>{formatTimestamp(proposal.createdAt)}</span>
                </div>
                {proposal.summary ? (
                  <p className="mt-2 text-xs text-neutral-950">{proposal.summary}</p>
                ) : null}
                {proposal.memory ? (
                  <div className="mt-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-600">
                      Learning
                    </p>
                    <p className="mt-1 text-xs text-neutral-900">{proposal.memory}</p>
                  </div>
                ) : null}
                {proposal.examplePhrases?.length ? (
                  <div className="mt-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-600">
                      Example phrases
                    </p>
                    <ul className="mt-1 space-y-1 text-xs text-neutral-900">
                      {proposal.examplePhrases.map((phrase, phraseIndex) => (
                        <li key={`${phrase.phrase}-${phraseIndex}`}>"{phrase.phrase}"</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {proposal.introductionPhrases?.length ? (
                  <div className="mt-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-600">
                      Introduction phrases
                    </p>
                    <ul className="mt-1 space-y-1 text-xs text-neutral-900">
                      {proposal.introductionPhrases.map((phrase, phraseIndex) => (
                        <li key={`${phrase}-${phraseIndex}`}>{phrase}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {proposal.scenarios?.length ? (
                  <div className="mt-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-600">
                      Scenarios
                    </p>
                    <ul className="mt-1 space-y-1 text-xs text-neutral-900">
                      {proposal.scenarios.map(scenario => (
                        <li key={scenario.id}>
                          <span className="font-semibold text-neutral-950">{scenario.name}</span>
                          {scenario.description ? (
                            <span className="text-neutral-600"> · {scenario.description}</span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}

        {toolLearningProposals.length > 0 && (
          <div className="space-y-2">
            <div className="text-[11px] font-semibold text-neutral-600 uppercase tracking-wide">
              Tool proposals
            </div>
            {toolLearningProposals.map((proposal, index) => (
              <div
                key={proposal.id ?? `${proposal.name ?? 'tool'}-${index}`}
                className="rounded-lg border border-neutral-200/70 bg-white/70 p-3 text-xs text-neutral-900"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-neutral-600">
                  <span>{proposal.name || 'Untitled tool'}</span>
                  <span>{formatTimestamp(proposal.createdAt)}</span>
                </div>
                {proposal.description ? (
                  <p className="mt-2 text-xs text-neutral-950">{proposal.description}</p>
                ) : null}
                {proposal.categories?.length ? (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {proposal.categories.map(category => (
                      <span
                        key={category}
                        className="rounded-full border border-neutral-200/60 bg-neutral-100/60 px-2 py-0.5 text-[10px] text-neutral-700"
                      >
                        {category}
                      </span>
                    ))}
                  </div>
                ) : null}
                {proposal.sampleUtterances?.length ? (
                  <div className="mt-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-600">
                      Sample utterances
                    </p>
                    <div className="mt-1 text-[11px] text-neutral-700">
                      {proposal.sampleUtterances.join(' · ')}
                    </div>
                  </div>
                ) : null}
                {proposal.appId || proposal.website ? (
                  <div className="mt-2 text-[11px] text-neutral-600">
                    {proposal.appId ? `App: ${proposal.appId}` : null}
                    {proposal.appId && proposal.website ? ' · ' : null}
                    {proposal.website ? `Site: ${proposal.website}` : null}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderFactsTab = () => {
    const totalPages = Math.ceil(facts.length / ITEMS_PER_PAGE);
    const paginatedFacts = facts.slice(
      (factsPage - 1) * ITEMS_PER_PAGE,
      factsPage * ITEMS_PER_PAGE
    );

    const handleCreateFact = () => {
      setIsCreatingFact(true);
      setNewFactContent('');
      setNewFactCategory('');
    };

    const handleCancelCreateFact = () => {
      setIsCreatingFact(false);
      setNewFactContent('');
      setNewFactCategory('');
    };

    const handleSubmitFact = () => {
      handleAddFact();
      setIsCreatingFact(false);
    };

    return (
      <div className="space-y-2">
        <TabHeader
          description={t('agents.memories.facts.description')}
          onCreateClick={handleCreateFact}
          createLabel={t('common.action.add')}
        />

        {/* Create form */}
        {isCreatingFact && (
          <div className="border-b border-neutral-200/50 pb-2 mb-1 space-y-1.5">
            <input
              type="text"
              value={newFactContent}
              onChange={e => setNewFactContent(e.target.value)}
              placeholder={t('agents.memories.facts.contentPlaceholder')}
              className="w-full rounded border border-neutral-200/70 bg-white/60 px-2 py-1 text-[11px] text-neutral-950 placeholder:text-neutral-500 focus:border-sky-500/50 focus:outline-none"
              autoFocus
            />
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={newFactCategory}
                onChange={e => setNewFactCategory(e.target.value)}
                placeholder={t('agents.memories.facts.categoryOptionalPlaceholder')}
                className="flex-1 rounded border border-neutral-200/70 bg-white/60 px-2 py-1 text-[11px] text-neutral-950 placeholder:text-neutral-500 focus:border-sky-500/50 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCancelCreateFact}
                className="px-2 py-0.5 text-[10px] text-neutral-600 hover:text-neutral-900"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSubmitFact}
                disabled={!newFactContent.trim() || saving}
                className="rounded bg-sky-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                Save
              </button>
            </div>
          </div>
        )}

        {/* Facts list */}
        {facts.length === 0 ? (
          <div className="text-center py-4 text-neutral-500 text-[11px]">
            {t('agents.memories.facts.empty')}
          </div>
        ) : (
          <>
            <div className="space-y-1">
              {paginatedFacts.map(fact => (
                <div
                  key={fact.id}
                  className="group flex items-start gap-2 py-1 px-1.5 rounded hover:bg-neutral-100/40"
                >
                  {editingFactId === fact.id ? (
                    <div className="flex-1 space-y-1.5">
                      <input
                        type="text"
                        value={editContent}
                        onChange={e => setEditContent(e.target.value)}
                        className="w-full rounded border border-neutral-200/70 bg-white/60 px-2 py-1 text-[11px] text-neutral-950 focus:border-sky-500/50 focus:outline-none"
                      />
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={editCategory}
                          onChange={e => setEditCategory(e.target.value)}
                          placeholder={t('agents.memories.facts.categoryPlaceholder')}
                          className="flex-1 rounded border border-neutral-200/70 bg-white/60 px-2 py-1 text-[11px] text-neutral-950 placeholder:text-neutral-500 focus:border-sky-500/50 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={handleCancelEdit}
                          className="px-2 py-0.5 text-[10px] text-neutral-600 hover:text-neutral-900"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={handleSaveEdit}
                          disabled={!editContent.trim() || saving}
                          className="rounded bg-sky-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex-1 min-w-0">
                        <p className="text-[11px] text-neutral-900">{fact.content}</p>
                        {fact.category && (
                          <span className="inline-block mt-0.5 px-1 py-0.5 rounded text-[9px] bg-sky-500/20 text-sky-300">
                            {fact.category}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button
                          type="button"
                          onClick={() => handleStartEdit(fact)}
                          className="p-0.5 text-neutral-600 hover:text-neutral-900"
                          title={t('common.action.edit')}
                        >
                          <Pencil className="w-2.5 h-2.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteFact(fact.id)}
                          disabled={saving}
                          className="p-0.5 text-neutral-600 hover:text-rose-400 disabled:opacity-50"
                          title={t('common.action.delete')}
                        >
                          <Trash2 className="w-2.5 h-2.5" />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
            <Pagination
              currentPage={factsPage}
              totalPages={totalPages}
              onPageChange={setFactsPage}
            />
          </>
        )}
      </div>
    );
  };

  const renderMishearingsTab = () => {
    const totalPages = Math.ceil(editingSttCorrections.length / ITEMS_PER_PAGE);
    const paginatedCorrections = editingSttCorrections.slice(
      (mishearingsPage - 1) * ITEMS_PER_PAGE,
      mishearingsPage * ITEMS_PER_PAGE
    );

    const handleCreateMishearing = () => {
      setIsCreatingMishearing(true);
      setNewMisheard('');
      setNewCorrected('');
    };
    const handleCancelCreateMishearing = () => {
      setIsCreatingMishearing(false);
    };
    const handleSubmitMishearing = () => {
      handleAddSttCorrection();
      setIsCreatingMishearing(false);
    };

    return (
      <div className="space-y-2">
        <TabHeader
          description={t('agents.memories.mishearings.description')}
          onCreateClick={handleCreateMishearing}
          createLabel={t('common.action.add')}
        />

        {/* Create form */}
        {isCreatingMishearing && (
          <div className="border-b border-neutral-200/50 pb-2 mb-1 flex items-center gap-1.5">
            <input
              type="text"
              value={newMisheard}
              onChange={e => setNewMisheard(e.target.value)}
              placeholder={t('agents.memories.mishearings.misheardPlaceholder')}
              className="flex-1 rounded border border-neutral-200/70 bg-white/60 px-2 py-1 text-[11px] text-neutral-950 placeholder:text-neutral-500 focus:border-sky-500/50 focus:outline-none"
              autoFocus
              onKeyDown={e => e.key === 'Enter' && handleSubmitMishearing()}
            />
            <span className="text-neutral-500 text-[10px]">→</span>
            <input
              type="text"
              value={newCorrected}
              onChange={e => setNewCorrected(e.target.value)}
              placeholder={t('agents.memories.mishearings.correctPlaceholder')}
              className="flex-1 rounded border border-neutral-200/70 bg-white/60 px-2 py-1 text-[11px] text-neutral-950 placeholder:text-neutral-500 focus:border-sky-500/50 focus:outline-none"
              onKeyDown={e => e.key === 'Enter' && handleSubmitMishearing()}
            />
            <button
              type="button"
              onClick={handleCancelCreateMishearing}
              className="px-2 py-0.5 text-[10px] text-neutral-600 hover:text-neutral-900"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSubmitMishearing}
              disabled={!newMisheard.trim() || !newCorrected.trim()}
              className="rounded bg-sky-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              Save
            </button>
          </div>
        )}

        {/* Corrections list */}
        {editingSttCorrections.length === 0 ? (
          <div className="text-center py-4 text-neutral-500 text-[11px]">
            {t('agents.memories.mishearings.empty')}
          </div>
        ) : (
          <>
            <div className="space-y-1">
              {paginatedCorrections.map((correction, index) => {
                const actualIndex = (mishearingsPage - 1) * ITEMS_PER_PAGE + index;
                return (
                  <div
                    key={actualIndex}
                    className="group flex items-center gap-1.5 py-1 px-1.5 rounded hover:bg-neutral-100/40"
                  >
                    <input
                      type="text"
                      value={correction.misheard}
                      onChange={e =>
                        handleUpdateSttCorrection(actualIndex, 'misheard', e.target.value)
                      }
                      placeholder={t('agents.memories.mishearings.misheardPlaceholder')}
                      className="flex-1 rounded border border-neutral-200/70 bg-white/60 px-2 py-0.5 text-[11px] text-neutral-950 placeholder:text-neutral-500 focus:border-sky-500/50 focus:outline-none"
                    />
                    <span className="text-neutral-500 text-[10px]">→</span>
                    <input
                      type="text"
                      value={correction.corrected}
                      onChange={e =>
                        handleUpdateSttCorrection(actualIndex, 'corrected', e.target.value)
                      }
                      placeholder={t('agents.memories.mishearings.correctPlaceholder')}
                      className="flex-1 rounded border border-neutral-200/70 bg-white/60 px-2 py-0.5 text-[11px] text-neutral-950 placeholder:text-neutral-500 focus:border-sky-500/50 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleRemoveSttCorrection(actualIndex)}
                      className="p-0.5 text-neutral-600 hover:text-rose-400 opacity-0 group-hover:opacity-100 transition-opacity"
                      title={t('common.action.remove')}
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                    </button>
                  </div>
                );
              })}
            </div>
            <Pagination
              currentPage={mishearingsPage}
              totalPages={totalPages}
              onPageChange={setMishearingsPage}
            />
          </>
        )}

        {/* Save button */}
        {hasUnsavedSttChanges && (
          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={handleSaveSttCorrections}
              disabled={saving}
              className="rounded bg-sky-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        )}
      </div>
    );
  };

  // These renderers remain temporarily available while stored legacy tab ids are
  // migrated to the refined tab implementations above. Reading the bindings keeps
  // strict builds honest without exposing the retired tabs in the UI.
  void renderTeamEnergyTab;
  void renderTeamEnergyTabV2;
  void renderSecurityTab;
  void renderProposalsTab;
  void renderMishearingsTab;

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Agent Settings"
      description={agentDisplayName}
      headerContent={
        <div className="flex flex-shrink-0 items-center justify-between border-b border-neutral-200 bg-white px-4 py-4 text-neutral-950 sm:px-6 sm:py-5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex h-10 w-10 flex-none items-center justify-center rounded-[12px] border border-neutral-200 bg-neutral-950 text-white">
              <Bot className="h-[18px] w-[18px]" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold leading-tight text-neutral-950 sm:text-lg">
                Agent Settings
              </h2>
              {agentDisplayName ? (
                <p className="truncate text-xs leading-relaxed text-neutral-500 sm:text-sm">
                  {agentDisplayName}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      }
      maxWidth="3xl"
      zIndex={100015}
      contentClassName="bg-white/90 px-2 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-2 sm:px-5 sm:pb-5 sm:pt-5"
    >
      <div className="grid min-h-0 gap-3 text-xs sm:min-h-[460px] sm:grid-cols-[180px_minmax(0,1fr)] sm:gap-4 sm:text-sm">
        <div className="overflow-x-auto overscroll-x-contain border-b border-neutral-200 pb-1 sm:overflow-visible sm:border-b-0 sm:pb-0">
          <div className="flex min-w-max snap-x snap-mandatory gap-1 sm:min-w-0 sm:flex-col sm:border-r sm:border-blue-100 sm:pr-3">
            {tabs.map(tab => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex min-h-11 snap-start items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-[11px] font-semibold transition-colors sm:min-h-0 sm:rounded-md sm:border-b-0 sm:py-1.5 sm:text-xs ${
                    isActive
                      ? 'border-blue-600 bg-blue-50 text-blue-800'
                      : 'border-transparent text-neutral-600 hover:bg-blue-50/70 hover:text-blue-950'
                  }`}
                >
                  {tab.icon}
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="min-w-0 space-y-2">
          {settingsReady && error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div className="max-h-[calc(100dvh-12rem)] overflow-y-auto overscroll-contain pr-1 sm:max-h-[520px]">
            {activeTab === 'virtual-machine' && localVmSettingsAvailable ? localVmControlsOnly ? <CustomerVmControls /> : <CustomerLocalSetupPage embedded /> : activeTab === 'equipment' && isCustomerHostGuestView() ? renderEquipmentTab() : settingsReady ? (
              <>
            {activeTab === 'overview' && renderOverviewTab()}
            {activeTab === 'memory' && renderLearningsTab()}
            {activeTab === 'skills' && renderSkillsTab()}
            {activeTab === 'equipment' && renderEquipmentTab()}
            {activeTab === 'passwords' && renderPasswordsTab()}
            {activeTab === 'approvals' && renderApprovalSettingsTab()}
            {activeTab === 'facts' && renderFactsTab()}
            {activeTab === 'security' && renderSecurityTabV2()}
            {activeTab === 'access' && <TeamAccessSettings teamId={teamId} />}
              </>
            ) : (
              <p role="status" className="py-8 text-center text-xs text-neutral-600">
                {!settingsIdentity.ready ? 'Sign in to load agent settings.' : loading ? 'Loading agent settings...' : 'Agent settings are unavailable. Close and reopen to retry.'}
              </p>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
});

/** Stopped native VM settings do not mount guest data hooks or imply runtime readiness. */
export const AgentMemoryDialog = memo(function AgentMemoryDialog(props: AgentMemoryDialogProps) {
  return props.localVmSettingsOnly ? <Dialog isOpen={props.isOpen} onClose={props.onClose}
    title="Agent Settings" description="Virtual machine" maxWidth="3xl" zIndex={100015}>
    <CustomerLocalSetupPage embedded />
  </Dialog> : <AgentMemoryDialogContent {...props} />;
});
