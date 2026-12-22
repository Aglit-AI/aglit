import { agentSettingsAction, AgentSettingsDeviceContext } from '../../settings/agent-settings-action';
import { CodexMemorySettings } from '../../settings/CodexMemorySettings';
import { isMobileNativeRuntimeView } from '../../../api/private-native-runtime';
import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  createRuntimeApiClient, RuntimeApiEndpoint, type RuntimeApi,
  type RuntimeApiEndpointType, type RuntimeApiInput, type RuntimeApiOutput,
} from '@aglit-ai/types';
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  KeyRound,
  Laptop,
  Lightbulb,
  Pencil,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wrench,
} from 'lucide-react';

import type { ApiAgent } from '../../../types/api';
import { AgentPasswordSettings } from '../../settings/AgentPasswordSettings';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { requestScopedRemoteJson } from '../../../api/scoped-remote-request';
import { useTaskQueryIdentity } from '../../../hooks/useTaskQueryIdentity';
import { Dialog } from '../../Dialog';
import { OneTimeCodeField } from '../../shared/OneTimeCodeField';
import { AgentDevicesSettings } from '../../settings/AgentDevicesSettings';
import type { RemoteHeaderDeviceOption } from '../../aglit/RemoteDeviceSelector';
import { AgentApprovalSettingsPanel } from '../../settings/AgentApprovalSettingsPanel';
import { AgentHintsSettingsPanel } from '../../settings/AgentHintsSettingsPanel';
import { AgentGlobalSkillSettingsPanel } from '../../settings/AgentGlobalSkillSettingsPanel';
import { AgentSkillNotesSettingsPanel } from '../../settings/AgentSkillNotesSettingsPanel';
import { AgentSystemPromptSettingsPanel } from '../../settings/AgentSystemPromptSettingsPanel';
import { AgentNameSettingsPanel } from '../../settings/AgentNameSettingsPanel';
import { AgentModelsSettings } from '../../settings/AgentModelSettingsPanel';
import { EquipmentRestartButton } from './EquipmentRestartButton';
import {CustomerVmControls} from '../../../../../host-setup-shared/src/ui/CustomerVmControls';
import { CustomerLocalSetupPage } from '../../../../../host-setup-shared/src/ui/CustomerLocalSetupPage';
import { getCustomerLocalSetupBridge } from '../../../../../host-setup-shared/src/ui/customerSetupBridge';
import { isCustomerHostGuestView } from '../../../api/customer-host-transport';

const AGENT_SETTINGS_REMOTE_HYDRATION_TIMEOUT_MS = 12000;
const SCOPED_SETTINGS_READ_TIMEOUT_MS = 60000;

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

export type EmployeeSettingsTab =
  | 'name'
  | 'overview'
  | 'memory'
  | 'skills'
  | 'equipment'
  | 'virtual-machine'
  | 'passwords'
  | 'approvals'
  | 'hints'
  | 'delete'
  | 'models';

type AgentMemoriesData = RuntimeApi.GetAgentMemoryOverviewOutput['memories'];
type EntityMemory = AgentMemoriesData['apps'][string][number];
type AgentSkillsOverview = RuntimeApi.GetAgentSkillOverviewOutput['skills'];

interface AgentConfigData {
  id?: string;
  name?: string;
  description?: string;
  systemPrompt?: string;
  memoryEnabled?: boolean;
  riskInstructions?: string;
  tools?: unknown[];
  toolIds?: string[];
  providerSettings?: ApiAgent['providerSettings'];
  enableAutopilotByDefault?: boolean;
}

interface EmployeeSettingsDialogProps {
  isOpen: boolean;
  localVmSettingsOnly?: boolean;
  onClose: () => void;
  employeeId: string;
  agentName?: string;
  targetDeviceId?: string;
  initialAgentConfig?: AgentConfigData | null;
  equipmentDevices?: readonly RemoteHeaderDeviceOption[];
  onDeleteEmployee?: () => void | Promise<void>;
}

const EmployeeSettingsDialogContent = memo(function EmployeeSettingsDialogContent({
  isOpen,
  onClose,
  employeeId,
  agentName,
  targetDeviceId,
  initialAgentConfig = null,
  equipmentDevices = [],
  onDeleteEmployee,
}: EmployeeSettingsDialogProps) {
  const { t } = useTypedTranslation();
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
  }, [isOpen, employeeId]);
  // Legacy learnings use typed endpoints instead of the settings tool. Bind reads
  // and edits to the same computer as the dialog, including when another chat is active.
  const requestMemory = useCallback(<K extends RuntimeApiEndpointType,>(
    endpoint: K, options: { input: RuntimeApiInput<K>; cache?: RequestCache; transport?: 'http' },
  ): Promise<RuntimeApiOutput<K>> => {
    if (!targetDeviceId) return getRuntimeAPI().requestEndpoint(endpoint, options);
    const { path, method, body } = createRuntimeApiClient({ context: 'remote' }).prepare(endpoint, options.input);
    return requestScopedRemoteJson<RuntimeApiOutput<K>>(
      { deviceId: targetDeviceId }, path, method, body, { cache: options.cache }
    );
  }, [targetDeviceId]);
  const settingsIdentity = useTaskQueryIdentity(targetDeviceId);
  const skillsScope = JSON.stringify([employeeId, targetDeviceId, settingsIdentity.key, settingsIdentity.ready]);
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
  const [activeTab, setActiveTab] = useState<EmployeeSettingsTab>(() => isCustomerHostGuestView() ? 'equipment' : 'overview');
  const [agentConfig, setAgentConfig] = useState<AgentConfigData | null>(initialAgentConfig);
  const [memoryError, setMemoryError] = useState('');
  const [memoryLoading, setMemoryLoading] = useState(false);
  const usesCodexMemories = isMobileNativeRuntimeView() || !agentConfig?.providerSettings?.chatProvider || agentConfig.providerSettings.chatProvider === 'codex';
  const [memories, setMemories] = useState<AgentMemoriesData | null>(null);
  const [skills, setSkills] = useState<AgentSkillsOverview | null>(null);
  const [loadedSkillsScope, setLoadedSkillsScope] = useState<string | null>(null);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [skillsAttempt, setSkillsAttempt] = useState(0);
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [loading, setLoading] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [needsPairing, setNeedsPairing] = useState(false);
  const [pairing, setPairing] = useState<{ submit: (code: string | null) => void } | null>(null);
  const [code, setCode] = useState('');
  const pairOnRetry = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    if (!isOpen || !initialAgentConfig) return;
    setAgentConfig(previous => ({
      ...initialAgentConfig,
      ...(previous ?? {}),
      toolIds: previous?.toolIds ?? initialAgentConfig.toolIds,
      tools: previous?.tools ?? initialAgentConfig.tools,
    }));
    setMemoryEnabled(initialAgentConfig.memoryEnabled ?? true);
  }, [initialAgentConfig, isOpen]);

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
    setSkills(null);
    setLoadedSkillsScope(null);
    setSkillsError(null);
    setEditingOverall(false);
    setOverallEditText('');
    setEditingMemory(null);
    setMemoryEditContent('');
    setSaving(false);
  }, [skillsScope, renderGeneration]);

  // Settings reads use authenticated APIs, without creating model tool approvals.
  useEffect(() => {
    if (!isOpen || !employeeId || !settingsIdentity.ready) return;
    let cancelled = false;
    const controller = new AbortController();
    const allowPairing = pairOnRetry.current;
    pairOnRetry.current = false;
    const generation = scopeGeneration.current.generation;
    const isCurrent = () => !cancelled && scopeGeneration.current.generation === generation;
    const load = async () => {
      setLoading(true);
      setNeedsPairing(false);
      setPairing(null);
      setCode('');
      setLoadedSettings(null);
      setError(null);
      try {
        const path = `/agents/${encodeURIComponent(employeeId)}`;
        const timeoutMs = targetDeviceId ? SCOPED_SETTINGS_READ_TIMEOUT_MS : AGENT_SETTINGS_REMOTE_HYDRATION_TIMEOUT_MS;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
        const options = { cache: 'no-store' as const, signal };
        const requestPairingCode = (deviceId: string) => new Promise<string | null>(resolve => {
          if (!isCurrent() || signal.aborted || deviceId !== targetDeviceId) return resolve(null);
          const cancel = () => resolve(null);
          signal.addEventListener('abort', cancel, { once: true });
          setPairing({ submit(value) {
            signal.removeEventListener('abort', cancel);
            setPairing(null);
            setCode('');
            resolve(isCurrent() && !signal.aborted ? value : null);
          } });
        });
        const { agent } = await (targetDeviceId
          ? requestScopedRemoteJson<{ agent?: AgentConfigData }>({ deviceId: targetDeviceId }, path, 'GET', undefined, {
              ...options, timeoutMs, requestPairingCode: allowPairing ? requestPairingCode : undefined,
            })
          : getRuntimeAPI().fetchJson<{ agent?: AgentConfigData }>('GET', path, undefined, options));
        if (!isCurrent()) return;
        if (!agent || agent.id !== employeeId) throw new Error('Agent settings unavailable');
        setAgentConfig(agent);
        setMemoryEnabled(agent.memoryEnabled ?? true);
        setLoadedSettings({ key: skillsScope, generation });
      } catch (failure) {
        if (!isCurrent()) return;
        const { code, status, name, message } = (failure ?? {}) as { code?: string; status?: number; name?: string; message?: string };
        const pairingRequired = Boolean(targetDeviceId && code === 'device_pairing_required');
        // A failure with a code already explains itself, such as a computer that is updating.
        const unreachable = name === 'TimeoutError' || (!code && [408, 502, 503, 504].includes(status ?? 0));
        console.warn('[EmployeeSettings] could not load', { employeeId, deviceId: targetDeviceId, status, code, reason: message });
        setNeedsPairing(pairingRequired || allowPairing);
        setError(pairingRequired ? 'Pair this computer to view Employee Settings.'
          : unreachable ? 'This computer isn’t responding. Check that it is on and online, then try again.'
          : failure instanceof Error ? failure.message : 'Couldn’t load agent settings.');
      } finally {
        controller.abort();
        if (isCurrent()) {
          setPairing(null);
          setCode('');
          setLoading(false);
        }
      }
    };
    void load();
    return () => { cancelled = true; controller.abort(); };
  }, [isOpen, employeeId, skillsScope, settingsIdentity.ready, loadAttempt, targetDeviceId]);

  useEffect(() => {
    if (!isOpen || !settingsReady || activeTab !== 'memory' || usesCodexMemories || isCustomerHostGuestView()) return;
    let current = true;
    setMemoryLoading(true); setMemoryError('');
    void withAgentSettingsTimeout(requestMemory(RuntimeApiEndpoint.GET_AGENT_MEMORY_OVERVIEW, {
      input: { employeeId }, cache: 'no-store',
    }), 'Agent memories').then(value => {
      if (!current) return;
      if (!value.success) throw new Error('Memories unavailable');
      setMemories(value.memories); setMemoryEnabled(value.memoryEnabled);
    }).catch(() => { if (current) setMemoryError('Couldn’t load this agent’s local learnings.'); })
      .finally(() => { if (current) setMemoryLoading(false); });
    return () => { current = false; };
  }, [isOpen, settingsReady, activeTab, usesCodexMemories, employeeId, skillsScope, loadAttempt, requestMemory]);

  // A remote Skills read must wait for this employee's settings handshake.
  // Otherwise a denial before pairing can stay visible after confirmation.
  const skillsReady = settingsIdentity.ready && (!targetDeviceId || settingsReady);
  useEffect(() => {
    if (!isOpen || !skillsReady || activeTab !== 'skills') return;
    let current = true;
    setLoadedSkillsScope(null);
    setSkillsError(null);
    void agentSettingsAction('skills', employeeId, undefined, targetDeviceId).then(value => {
      if (!current) return;
      if (!value.success) throw new Error('Skills unavailable');
      setSkills(value.skills); setLoadedSkillsScope(skillsScope);
    }).catch(() => { if (current) { setSkillsError('Skills are unavailable.'); setLoadedSkillsScope(skillsScope); } });
    return () => { current = false; };
  }, [isOpen, skillsReady, activeTab, employeeId, skillsScope, targetDeviceId, skillsAttempt]);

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
      const result = await requestMemory(RuntimeApiEndpoint.UPDATE_AGENT_OVERALL_MEMORY, {
        input: { employeeId, text: overallEditText }, transport: 'http',
      });
      if (!isCurrent()) return;
      if (!result.success) throw new Error('Failed to update overall memories');
      setMemories(prev =>
        prev
          ? {
              ...prev,
              overall: result.overall
                ? {
                    text: result.overall.text ?? null,
                    updatedAt: result.overall.updatedAt ?? null,
                    sizeBytes: result.overall.sizeBytes ?? 0,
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
  }, [employeeId, overallEditText, isSettingsScopeCurrent, settingsReady, requestMemory]);

  // Delete overall memories
  const handleDeleteOverall = useCallback(async () => {
    const isCurrent = isSettingsScopeCurrent;
    if (!settingsReady || !isCurrent()) return;
    setSaving(true);
    setError(null);
    try {
      const result = await requestMemory(RuntimeApiEndpoint.DELETE_AGENT_OVERALL_MEMORY, {
        input: { employeeId }, transport: 'http',
      });
      if (!isCurrent()) return;
      if (!result.success) throw new Error('Failed to delete overall memories');
      setMemories(prev => (prev ? { ...prev, overall: null } : prev));
    } catch (err) {
      if (!isCurrent()) return;
      setError(err instanceof Error ? err.message : 'Failed to delete overall memories');
    } finally {
      if (isCurrent()) setSaving(false);
    }
  }, [employeeId, isSettingsScopeCurrent, settingsReady, requestMemory]);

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
      const result = type === 'app'
        ? await requestMemory(RuntimeApiEndpoint.UPDATE_AGENT_APP_MEMORY, {
            input: { employeeId, appId: key, memoryId, content: memoryEditContent }, transport: 'http',
          })
        : await requestMemory(RuntimeApiEndpoint.UPDATE_AGENT_WEBSITE_MEMORY, {
            input: { employeeId, memoryId, urlKey: key, content: memoryEditContent }, transport: 'http',
          });
      if (!isCurrent()) return;
      if (!result.success || !result.memory) throw new Error('Failed to update memory');
      const updatedMemory = result.memory;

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
  }, [employeeId, editingMemory, memoryEditContent, isSettingsScopeCurrent, settingsReady, requestMemory]);

  // Delete a memory
  const handleDeleteMemory = useCallback(
    async (type: 'app' | 'website', key: string, memoryId: string) => {
      const isCurrent = isSettingsScopeCurrent;
      if (!settingsReady || !isCurrent()) return;
      setSaving(true);
      setError(null);
      try {
        const result = type === 'app'
          ? await requestMemory(RuntimeApiEndpoint.DELETE_AGENT_APP_MEMORY, {
              input: { employeeId, appId: key, memoryId }, transport: 'http',
            })
          : await requestMemory(RuntimeApiEndpoint.DELETE_AGENT_WEBSITE_MEMORY, {
              input: { employeeId, memoryId, urlKey: key }, transport: 'http',
            });
        if (!isCurrent()) return;
        if (!result.success) throw new Error('Failed to delete memory');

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
    [employeeId, isSettingsScopeCurrent, settingsReady, requestMemory]
  );

  // Cancel editing memory
  const handleCancelEditMemory = useCallback(() => {
    setEditingMemory(null);
    setMemoryEditContent('');
  }, []);

  const agentDisplayName = (settingsReady ? agentConfig?.name?.trim() : null) || agentName?.trim() || 'Employee';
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

  const allTabs: { id: EmployeeSettingsTab; label: string; icon: React.ReactNode }[] = [
    { id: 'name', label: 'Name', icon: <Pencil className="h-3.5 w-3.5" /> },
    { id: 'overview', label: 'Soul', icon: <Bot className="h-3.5 w-3.5" /> },
    { id: 'models', label: 'Models', icon: <Bot className="h-3.5 w-3.5" /> },
    { id: 'passwords', label: 'Passwords', icon: <KeyRound className="h-3.5 w-3.5" /> },
    { id: 'approvals', label: 'Approval Settings', icon: <ShieldCheck className="h-3.5 w-3.5" /> },
    { id: 'hints', label: 'Hints', icon: <Lightbulb className="h-3.5 w-3.5" /> },
    { id: 'equipment', label: 'Devices', icon: <Laptop className="h-3.5 w-3.5" /> },
    ...(localVmSettingsAvailable ? [{ id: 'virtual-machine' as const, label: 'Virtual machine', icon: <Laptop className="h-3.5 w-3.5" /> }] : []),
    { id: 'memory', label: 'Memories', icon: <Lightbulb className="h-3.5 w-3.5" /> },
    { id: 'skills', label: 'Skills', icon: <Wrench className="h-3.5 w-3.5" /> },
    ...(onDeleteEmployee ? [{ id: 'delete' as const, label: 'Delete', icon: <Trash2 className="h-3.5 w-3.5" /> }] : []),
  ];

  const tabs = allTabs;
  const sectionLoadsIndependently = activeTab === 'memory' || activeTab === 'hints' ||
    activeTab === 'passwords' || (activeTab === 'skills' && !targetDeviceId);

  const renderSkillsTab = () => {
    if (!skillsReady || loadedSkillsScope !== skillsScope) {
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
          <button type="button" className="ml-2 underline" onClick={() => setSkillsAttempt(attempt => attempt + 1)}>Try again</button>
        </p>
      );
    }
    const globalSkills = skills?.globalSkills ?? [];
    return (
      <div className="space-y-3">
        <details key={skillsScope} className="group rounded-xl border border-neutral-200 bg-white">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-3 py-3 text-sm font-semibold text-neutral-950 hover:bg-neutral-50 sm:px-4 [&::-webkit-details-marker]:hidden">
            Edit skill instructions
            <ChevronDown className="h-4 w-4 shrink-0 text-neutral-500 group-open:rotate-180" aria-hidden="true" />
          </summary>
          <div className="border-t border-neutral-100 p-3 sm:p-4">
            <AgentSkillNotesSettingsPanel employeeId={employeeId} text={skills?.text ?? ''} onSaved={text => setSkills(value => ({ ...value, text, globalSkills: value?.globalSkills ?? [] }))} />
          </div>
        </details>
        <section className="space-y-3 rounded-xl border border-neutral-200 bg-white p-3 sm:p-4" aria-label="Installed skills">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-neutral-950">Installed skills</h3>
            <span className="rounded-full bg-neutral-100 px-2 py-1 text-[10px] text-neutral-700">
              {globalSkills.length}
            </span>
          </div>
          {globalSkills.length > 0 ? (
            <div className="divide-y divide-neutral-200 rounded-lg border border-neutral-200">
              {globalSkills.map(skill => (
                <details
                  key={skill.id}
                  className="group min-w-0"
                >
                  <summary className="flex cursor-pointer list-none items-start gap-3 px-3 py-2.5 hover:bg-neutral-50 [&::-webkit-details-marker]:hidden">
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm font-semibold text-neutral-900">
                        {skill.name}
                      </span>
                      {skill.description && <span className="mt-0.5 block break-words text-xs leading-5 text-neutral-600">{skill.description}</span>}
                    </span>
                    <span className="shrink-0 rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] capitalize text-neutral-600">{skill.kind}</span>
                    <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500 group-open:rotate-180" aria-hidden="true" />
                  </summary>
                  <div className="space-y-2 border-t border-neutral-100 px-3 py-3">
                    {(skill.website || skill.appId) && <p className="break-all font-mono text-xs text-neutral-500">{skill.website || skill.appId}</p>}
                    {skill.readOnly ? (
                      <p className="text-[10px] text-neutral-500">Managed skill · read only</p>
                    ) : null}
                    <AgentGlobalSkillSettingsPanel key={skill.id} employeeId={employeeId} skill={skill}
                      onSaved={updated => setSkills(value => value ? { ...value, globalSkills: value.globalSkills.map(item => item.id === updated.id ? updated : item) } : value)} />
                  </div>
                </details>
              ))}
            </div>
          ) : (
            <p className="mt-3 text-[10px] text-neutral-500">
              No website, app, or general skills linked.
            </p>
          )}
        </section>
      </div>
    );
  };

  const renderLearningsTab = () => {
    if (memoryLoading) {
      return (
        <div className="flex items-center justify-center py-8 text-neutral-600 text-xs">
          Loading memories...
        </div>
      );
    }

    if (memoryError) return <p role="alert" className="text-sm text-red-700">{memoryError} <button type="button" className="underline" onClick={() => setLoadAttempt(value => value + 1)}>Try again</button></p>;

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
          <div className="rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] overflow-hidden">
            <div className="px-3 py-2 border-b border-neutral-200/50 bg-[var(--aglit-color-surface)] flex items-center justify-between">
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
                    className="w-full rounded-md border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] px-2.5 py-1.5 text-xs text-neutral-950 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 resize-none"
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
          <div className="rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] overflow-hidden">
            <div className="px-3 py-2 border-b border-neutral-200/50 bg-[var(--aglit-color-surface)]">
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
                          className="rounded-md border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] p-2"
                        >
                          {isEditing ? (
                            <div className="space-y-2">
                              <textarea
                                value={memoryEditContent}
                                onChange={e => setMemoryEditContent(e.target.value)}
                                rows={2}
                                className="w-full rounded-md border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] px-2.5 py-1.5 text-xs text-neutral-950 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 resize-none"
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
          <div className="rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] overflow-hidden">
            <div className="px-3 py-2 border-b border-neutral-200/50 bg-[var(--aglit-color-surface)]">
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
                          className="rounded-md border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] p-2"
                        >
                          {isEditing ? (
                            <div className="space-y-2">
                              <textarea
                                value={memoryEditContent}
                                onChange={e => setMemoryEditContent(e.target.value)}
                                rows={2}
                                className="w-full rounded-md border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] px-2.5 py-1.5 text-xs text-neutral-950 focus:border-sky-400/60 focus:outline-none focus:ring-1 focus:ring-sky-500/50 resize-none"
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

  const renderApprovalSettingsTab = () => <AgentApprovalSettingsPanel key={skillsScope} employeeId={employeeId}
    settings={{ enableAutopilotByDefault: agentConfig?.enableAutopilotByDefault === true,
      riskInstructions: agentConfig?.riskInstructions ?? '' }}
    onSaved={settings => { if (isSettingsScopeCurrent()) setAgentConfig(previous => previous ? { ...previous, ...settings } : previous); }} />;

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
              <div className="border-t border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] px-4 py-3 sm:px-5">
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
          Open Employee Settings from the employee dropdown to see this employee&apos;s assigned devices.
        </div>
      )}
      <AgentDevicesSettings key={employeeId} employeeId={employeeId} />
    </div>
  );

  return (
      <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Employee Settings"
      description={agentDisplayName}
      headerContent={
        <div className="flex flex-shrink-0 items-center justify-between border-b border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] px-4 py-4 text-[var(--aglit-color-text)] sm:px-6 sm:py-5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex h-10 w-10 flex-none items-center justify-center rounded-[12px] border border-neutral-200 bg-neutral-950 text-white">
              <Bot className="h-[18px] w-[18px]" />
            </span>
            <div className="min-w-0">
              <h2 className="hidden truncate text-lg font-semibold leading-tight text-neutral-950 sm:block">
                Employee Settings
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
      contentClassName="bg-[var(--aglit-color-surface)] text-[var(--aglit-color-text)] px-2 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pt-2 sm:px-5 sm:pb-5 sm:pt-5"
    >
      <div className="grid min-h-0 gap-3 text-xs sm:min-h-[460px] sm:grid-cols-[180px_minmax(0,1fr)] sm:gap-4 sm:text-sm">
        <div className="overflow-x-auto overscroll-x-contain border-b border-[var(--aglit-color-border)] pb-1 sm:overflow-visible sm:border-b-0 sm:pb-0">
          <div className="flex min-w-max snap-x snap-mandatory gap-1 sm:min-w-0 sm:flex-col sm:border-r sm:border-[var(--aglit-color-border)] sm:pr-3">
            {tabs.map(tab => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => { setActiveTab(tab.id); setConfirmDelete(false); setDeleteError(''); }}
                  className={`flex min-h-11 snap-start items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-[11px] font-semibold transition-colors sm:min-h-0 sm:rounded-md sm:border-b-0 sm:py-1.5 sm:text-xs ${
                    isActive
                      ? 'border-[var(--aglit-color-accent)] bg-[var(--aglit-color-accent-surface)] text-[var(--aglit-color-link)]'
                      : 'border-transparent text-[var(--aglit-color-secondary)] hover:bg-[var(--aglit-color-raised)] hover:text-[var(--aglit-color-text)]'
                  }`}
                >
                  {tab.icon}
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="min-w-0 space-y-2 [&_[role=alert]]:text-[var(--aglit-color-danger)]">
          {settingsReady && error && (
            <div className="rounded-lg border border-[var(--aglit-color-danger)] bg-[var(--aglit-color-surface)] px-3 py-2 text-xs text-[var(--aglit-color-danger)]">
              {error}
            </div>
          )}

          <div className="max-h-[calc(100dvh-12rem)] overflow-y-auto overscroll-contain pr-1 sm:max-h-[520px]">
            {pairing ? (
              <form className="space-y-4" onSubmit={event => {
                event.preventDefault();
                if (/^\d{6}$/.test(code)) pairing.submit(code);
              }}>
                <p>Enter the six-digit code shown on {agentDisplayName}’s computer.</p>
                <OneTimeCodeField inputId="employee-settings-code" label="Security code" value={code}
                  onChange={value => setCode(value.replace(/\D/g, ''))}
                  resendLabel="Retry pairing" resendPendingLabel="Retrying…"
                  onResend={() => {
                    pairing.submit(null);
                    pairOnRetry.current = true;
                    setLoadAttempt(value => value + 1);
                  }} />
                <div className="flex gap-3">
                  <button type="submit" disabled={code.length !== 6}
                    className="rounded-lg bg-[var(--aglit-color-primary)] px-4 py-2 text-[var(--aglit-color-on-primary)] disabled:opacity-50">Verify</button>
                  <button type="button" onClick={() => pairing.submit(null)}>Cancel</button>
                </div>
              </form>
            ) : activeTab === 'delete' && onDeleteEmployee ? (
              <section className="space-y-3 rounded-xl border border-red-200 p-4">
                <h3 className="text-sm font-semibold text-neutral-950">Delete employee</h3>
                <p className="text-xs leading-5 text-neutral-600">Remove {agentDisplayName} and disconnect its remote access. Chats, files, and saved computer data are kept.</p>
                {deleteError && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{deleteError}</p>}
                <div className="flex flex-wrap gap-2">
                  {confirmDelete && <button type="button" disabled={deleting} onClick={() => setConfirmDelete(false)} className="rounded-lg border px-3 py-2">Cancel</button>}
                  <button type="button" disabled={deleting} className="rounded-lg bg-red-700 px-3 py-2 font-semibold text-white disabled:opacity-50"
                    onClick={async () => {
                      if (!confirmDelete) { setConfirmDelete(true); return; }
                      setDeleting(true); setDeleteError('');
                      try { await onDeleteEmployee(); onClose(); }
                      catch (failure) { setDeleteError(failure instanceof Error ? failure.message : 'Employee removal failed.'); }
                      finally { setDeleting(false); }
                    }}>{deleting ? 'Deleting…' : confirmDelete ? 'Confirm deletion' : 'Delete employee'}</button>
                </div>
              </section>
            ) : activeTab === 'virtual-machine' && localVmSettingsAvailable ? localVmControlsOnly ? <CustomerVmControls /> : <CustomerLocalSetupPage embedded /> : activeTab === 'equipment' && isCustomerHostGuestView() ? renderEquipmentTab() : settingsReady || (settingsIdentity.ready && sectionLoadsIndependently && !needsPairing) ? (
              <>
            {activeTab === 'name' && <AgentNameSettingsPanel key={skillsScope} employeeId={employeeId} name={agentDisplayName} voiceGender={agentConfig?.providerSettings?.voiceGender} onSaved={(name,voiceGender) => setAgentConfig(value => ({ ...value, name, providerSettings: { ...value?.providerSettings, voiceGender } }))} />}
            {activeTab === 'overview' && <AgentSystemPromptSettingsPanel key={skillsScope} employeeId={employeeId} systemPrompt={agentConfig?.systemPrompt} onSaved={systemPrompt => setAgentConfig(value => ({ ...value, systemPrompt }))} />}
            {activeTab === 'memory' && (usesCodexMemories ? <CodexMemorySettings key={skillsScope} employeeId={employeeId} /> : <><CodexMemorySettings key={skillsScope} employeeId={employeeId} sharedOnly />{renderLearningsTab()}</>)}
            {activeTab === 'skills' && renderSkillsTab()}
            {activeTab === 'hints' && <AgentHintsSettingsPanel key={skillsScope} employeeId={employeeId} />}
            {activeTab === 'equipment' && renderEquipmentTab()}
            {isOpen && activeTab === 'passwords' && <AgentPasswordSettings key={skillsScope} employeeId={employeeId} deviceId={targetDeviceId} />}
            {activeTab === 'approvals' && renderApprovalSettingsTab()}
            {activeTab === 'models' && <AgentModelsSettings key={skillsScope} employeeId={employeeId} providerSettings={agentConfig?.providerSettings} />}
              </>
            ) : (
              <div className="py-8 text-center text-xs text-neutral-600">
                <p role={error ? 'alert' : 'status'}>{!settingsIdentity.ready ? 'Sign in to load Employee Settings.' : loading ? 'Loading Employee Settings…' : error || 'Employee Settings are unavailable.'}</p>
                {settingsIdentity.ready && !loading && (
                  <button type="button" className="mt-2 underline" onClick={() => {
                    pairOnRetry.current = needsPairing;
                    setLoadAttempt(value => value + 1);
                  }}>{needsPairing ? 'Pair computer' : 'Try again'}</button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
});

/** Stopped native VM settings do not mount guest data hooks or imply runtime readiness. */
export const EmployeeSettingsDialog = memo(function EmployeeSettingsDialog(props: EmployeeSettingsDialogProps) {
  return props.localVmSettingsOnly ? <Dialog isOpen={props.isOpen} onClose={props.onClose}
    title="Employee Settings" description="Virtual machine" maxWidth="3xl" zIndex={100015}>
    <CustomerLocalSetupPage embedded />
  </Dialog> : <AgentSettingsDeviceContext.Provider value={props.targetDeviceId}><EmployeeSettingsDialogContent {...props} /></AgentSettingsDeviceContext.Provider>;
});
