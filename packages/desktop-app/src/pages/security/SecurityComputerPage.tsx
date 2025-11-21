import { useCallback, useEffect, useMemo, useState } from 'react';

import type { SessionConversation, SessionRecording } from '@aglit-ai/types';
import { Loader2, Monitor, RefreshCcw, Settings, Zap } from 'lucide-react';

import { DetailSectionCard } from '../../components/DetailSectionCard';
import { Dialog } from '../../components/Dialog';
import { GradientButton } from '../../components/GradientButton';
import type { SessionScreenCard } from '../../components/ToolActivityPanel';
import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  ListSidebar,
  TwoPaneLayout,
} from '../../components/layouts';
import { SessionLiveStreamPreview } from '../../components/session-viewer/live-stream/SessionLiveStreamPreview';
import { type SetupStep, VMSetupDialog } from '../../components/settings/VMSetupDialog';
import { LOCAL_EXECUTION_ID } from '../../constants/vm';
import api from '../../hooks/api';

interface VMInstance {
  id: string;
  name: string;
  status: string;
}

interface ComputerListItem extends BaseListItem {
  kind: 'local' | 'vm';
  statusLabel: string;
  statusKey: string;
  isActive: boolean;
  vm: VMInstance | null;
}

interface VmExecutionConfig {
  selectedVmId?: string | null;
  sshHost?: string | null;
  sshUser?: string | null;
  workerMode?: boolean;
}

const FALLBACK_CREATED_AT = '1970-01-01T00:00:00.000Z';

const formatVmStatusLabel = (status?: string | null) => {
  if (!status) {
    return 'Unknown';
  }

  const normalized = status.toLowerCase();
  switch (normalized) {
    case 'starting':
      return 'Starting...';
    case 'pending':
      return 'Pending...';
    case 'running':
      return 'Running';
    case 'stopped':
      return 'Stopped';
    case 'powered_off':
      return 'Powered Off';
    case 'paused':
      return 'Paused';
    case 'syncing':
      return 'Syncing...';
    default:
      return status
        .split(/[\s_-]+/)
        .filter(Boolean)
        .map(segment => segment.charAt(0).toUpperCase() + segment.slice(1))
        .join(' ');
  }
};

const PENDING_STATUS_KEYS = new Set(['starting', 'pending', 'provisioning', 'syncing']);

type ExecutionFilter = 'all' | 'core' | 'custom';

const useVmInventory = () => {
  const [vmOptions, setVmOptions] = useState<VMInstance[]>([]);
  const [loadingVms, setLoadingVms] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchVMs = useCallback(async () => {
    try {
      setLoadingVms(true);
      setError(null);
      const response = await api.call<{ success: boolean; data: VMInstance[] }>({
        method: 'GET',
        path: '/vms',
        headers: { 'x-aglit-vm-proxy': '0' },
      });

      if (!response.success) {
        setVmOptions([]);
        setError('Unable to load virtual machines.');
        return;
      }

      const sorted = (response.data ?? []).sort((a, b) => a.name.localeCompare(b.name));
      setVmOptions(sorted);
    } catch (err) {
      console.error('Failed to load virtual machines:', err);
      setVmOptions([]);
      setError('Unable to load virtual machines.');
    } finally {
      setLoadingVms(false);
    }
  }, []);

  useEffect(() => {
    fetchVMs().catch(() => undefined);
  }, [fetchVMs]);

  return { vmOptions, loadingVms, error, refetch: fetchVMs };
};

export function SecurityComputerPage() {
  const { vmOptions, loadingVms, error: vmError, refetch: refetchVms } = useVmInventory();
  const [runInVm, setRunInVm] = useState(false);
  const [activeVmId, setActiveVmId] = useState<string>(LOCAL_EXECUTION_ID);
  const [selectedVmId, setSelectedVmId] = useState<string>(LOCAL_EXECUTION_ID);
  const [savingTarget, setSavingTarget] = useState(false);
  const [pendingVmId, setPendingVmId] = useState<string | null>(null);
  const [isSetupRunning] = useState(false);
  const [verificationStatus, setVerificationStatus] = useState<{
    status: 'pending' | 'checking' | 'ready' | 'error';
    message?: string;
  } | null>(null);
  const [setupInitialStep, setSetupInitialStep] = useState<SetupStep>('config');
  const [setupVerifyTargetId, setSetupVerifyTargetId] = useState<string | null>(null);

  const [openingUtm, setOpeningUtm] = useState(false);
  const [startingVm, setStartingVm] = useState(false);
  const [pendingVmStates, setPendingVmStates] = useState<Record<string, 'starting'>>({});
  const [vmExecutionConfig, setVmExecutionConfig] = useState<VmExecutionConfig | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<ExecutionFilter>('all');
  const [startingVmId, setStartingVmId] = useState<string | null>(null);
  const [confirmTargetId, setConfirmTargetId] = useState<string | null>(null);
  const [desktopReplays, setDesktopReplays] = useState<SessionScreenCard[]>([]);
  const [desktopReplaysLoading, setDesktopReplaysLoading] = useState(false);
  const [desktopReplaysError, setDesktopReplaysError] = useState<string | null>(null);
  const [showCreateGuide, setShowCreateGuide] = useState(false);

  const fetchRunMode = useCallback(async () => {
    try {
      const runModeResponse = await api.call<{
        success: boolean;
        data?: { runInVirtualMachine?: boolean };
      }>({
        method: 'GET',
        path: '/system/settings/run-in-virtual-machine',
        headers: { 'x-aglit-vm-proxy': '0' },
      });

      let nextRunInVm =
        runModeResponse.success && runModeResponse.data?.runInVirtualMachine === true;

      const configResponse = await api.call<{
        success: boolean;
        data?: {
          selectedVmId?: string | null;
          sshHost?: string | null;
          sshUser?: string | null;
          workerMode?: boolean;
          localForwardPort?: number | null;
        };
      }>({
        method: 'GET',
        path: '/system/vm-execution/config',
        headers: { 'x-aglit-vm-proxy': '0' },
      });

      let configData = configResponse.success ? (configResponse.data ?? null) : null;

      const selectedVmIdRaw = configData?.selectedVmId ?? null;
      const selectedVmIdTrimmed =
        typeof selectedVmIdRaw === 'string' && selectedVmIdRaw.trim().length > 0
          ? selectedVmIdRaw.trim()
          : null;
      const isSelectionLocal = !selectedVmIdTrimmed || selectedVmIdTrimmed === LOCAL_EXECUTION_ID;

      if (configResponse.success && configData) {
        const staleForwardPort =
          !nextRunInVm &&
          typeof configData.localForwardPort === 'number' &&
          Number.isFinite(configData.localForwardPort);

        if (staleForwardPort) {
          try {
            await api.call({
              method: 'POST',
              path: '/system/vm-execution/deactivate',
              headers: { 'x-aglit-vm-proxy': '0' },
            });
            const refreshed = await api.call<{
              success: boolean;
              data?: {
                selectedVmId?: string | null;
                sshHost?: string | null;
                sshUser?: string | null;
                workerMode?: boolean;
                localForwardPort?: number | null;
              };
            }>({
              method: 'GET',
              path: '/system/vm-execution/config',
              headers: { 'x-aglit-vm-proxy': '0' },
            });
            if (refreshed.success) {
              configData = refreshed.data ?? null;
            }
          } catch (cleanupError) {
            console.warn('Failed to clean up stale VM tunnel config:', cleanupError);
          }
        }

        if (!nextRunInVm && !isSelectionLocal) {
          try {
            await api.call({
              method: 'PUT',
              path: '/system/vm-execution/config',
              body: {
                selectedVmId: null,
                workerMode: configData?.workerMode === true,
                localForwardPort: null,
              },
              headers: { 'x-aglit-vm-proxy': '0' },
            });
            configData = {
              ...configData,
              selectedVmId: null,
              localForwardPort: undefined,
              workerMode: configData?.workerMode === true,
            };
          } catch (resetError) {
            console.warn('Failed to clear VM selection while in local mode:', resetError);
          }
        }

        if (nextRunInVm && isSelectionLocal) {
          try {
            await api.call({
              method: 'PUT',
              path: '/system/settings/run-in-virtual-machine',
              body: { runInVirtualMachine: false },
              headers: { 'x-aglit-vm-proxy': '0' },
            });
            nextRunInVm = false;
          } catch (syncError) {
            console.warn('Failed to reconcile run-in-VM setting with local selection:', syncError);
          }
        }

        setVmExecutionConfig(configData);

        const remoteCandidate =
          selectedVmIdTrimmed && selectedVmIdTrimmed !== LOCAL_EXECUTION_ID
            ? selectedVmIdTrimmed
            : null;

        if (remoteCandidate) {
          setSelectedVmId(prev => (prev && prev !== LOCAL_EXECUTION_ID ? prev : remoteCandidate));
          setActiveVmId(nextRunInVm ? remoteCandidate : LOCAL_EXECUTION_ID);
        } else {
          setSelectedVmId(prev =>
            prev && prev !== LOCAL_EXECUTION_ID ? prev : LOCAL_EXECUTION_ID
          );
          setActiveVmId(LOCAL_EXECUTION_ID);
        }
      } else {
        setVmExecutionConfig(null);
        setActiveVmId(LOCAL_EXECUTION_ID);
      }

      setRunInVm(nextRunInVm);
    } catch (err) {
      console.warn('Failed to load VM execution settings', err);
      setVmExecutionConfig(null);
      setActiveVmId(LOCAL_EXECUTION_ID);
      setRunInVm(false);
    }
  }, []);

  useEffect(() => {
    fetchRunMode().catch(() => undefined);
  }, [fetchRunMode]);

  const closeSetupDialog = useCallback(() => {
    setPendingVmId(null);
    setSetupVerifyTargetId(null);
    setSetupInitialStep('config');
    setVerificationStatus(null);
  }, []);

  const updateExecutionTargetOnServer = useCallback(async (value: string) => {
    const nextIsLocal = value === LOCAL_EXECUTION_ID;

    const payload: Record<string, any> = {
      selectedVmId: nextIsLocal ? null : value,
    };
    if (nextIsLocal) {
      payload.localForwardPort = null;
    } else {
      payload.workerMode = false;
    }

    await api.call({
      method: 'PUT',
      path: '/system/vm-execution/config',
      body: payload,
      headers: { 'x-aglit-vm-proxy': '0' },
    });

    return { nextIsLocal };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const api = (window as any)?.electronAPI;
    const subscribe = api?.vmExecution?.onModeChanged;
    if (typeof subscribe !== 'function') {
      return;
    }
    const unsubscribe = subscribe(() => {
      fetchRunMode().catch(() => undefined);
    });
    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, [fetchRunMode]);

  useEffect(() => {
    let cancelled = false;

    const loadDesktopReplays = async () => {
      try {
        setDesktopReplaysLoading(true);
        setDesktopReplaysError(null);

        const response = await api.call<{
          success: boolean;
          conversations?: SessionConversation[];
        }>({
          method: 'GET',
          path: '/sessions/recent',
          params: {
            limit: '20',
            sortBy: 'lastActivity',
            sortOrder: 'desc',
            includeMessages: 'false',
            includeToolExecutions: 'false',
          },
          headers: { 'x-aglit-vm-proxy': '0' },
        });

        if (cancelled) {
          return;
        }

        if (!response?.success || !Array.isArray(response.conversations)) {
          setDesktopReplays([]);
          setDesktopReplaysError('Unable to load desktop session recordings.');
          return;
        }

        const cards: SessionScreenCard[] = [];

        for (const conversation of response.conversations) {
          const recordings = Array.isArray(conversation.recordings)
            ? (conversation.recordings as SessionRecording[])
            : [];

          for (const recording of recordings) {
            const streamType = String(recording.streamType ?? '');
            const isAppRecording = streamType === 'app' || streamType === 'desktop';
            if (!isAppRecording || !recording.recordingPath) {
              continue;
            }

            const startTime =
              conversation.startTime instanceof Date
                ? conversation.startTime
                : new Date(conversation.startTime);
            const updatedAt =
              recording.endTime instanceof Date
                ? recording.endTime
                : recording.endTime
                  ? new Date(recording.endTime)
                  : conversation.lastActivity instanceof Date
                    ? conversation.lastActivity
                    : new Date(conversation.lastActivity);

            cards.push({
              id: `${conversation.id}-${recording.streamId}-app-replay`,
              title: conversation.title || 'App session',
              subtitle: conversation.agentName,
              kind: 'desktop',
              status: 'done',
              timestamp: startTime,
              description: conversation.metadata?.project ?? 'Desktop automation replay',
              streamId: recording.streamId,
              sessionId: conversation.id,
              recordingPath: recording.recordingPath,
              thumbnailPath: recording.thumbnail ?? undefined,
              lastUpdatedAt: updatedAt?.getTime(),
              isLive: false,
            });
          }
        }

        cards.sort((a, b) => {
          const aTime = a.lastUpdatedAt ?? a.timestamp.getTime();
          const bTime = b.lastUpdatedAt ?? b.timestamp.getTime();
          return bTime - aTime;
        });

        setDesktopReplays(cards);
      } catch (error) {
        if (!cancelled) {
          console.error('Failed to load desktop session replays:', error);
          setDesktopReplaysError('Unable to load desktop session recordings.');
        }
      } finally {
        if (!cancelled) {
          setDesktopReplaysLoading(false);
        }
      }
    };

    loadDesktopReplays().catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, []);

  const handleExecutionTargetChange = useCallback(
    async (value: string) => {
      if (savingTarget || isSetupRunning) {
        return;
      }

      const previousSelected = selectedVmId;
      const previousRunState = runInVm;

      setSelectedVmId(value);
      setSavingTarget(true);

      const nextIsLocalCandidate = value === LOCAL_EXECUTION_ID;

      try {
        const { nextIsLocal } = await updateExecutionTargetOnServer(value);
        if (nextIsLocal) {
          setRunInVm(false);
        }
        setActiveVmId(nextIsLocal ? LOCAL_EXECUTION_ID : value);
        setPendingVmId(null);
        if (nextIsLocal) {
          setVerificationStatus(null);
        }

        if (nextIsLocal) {
          const switchMode =
            typeof window !== 'undefined'
              ? (window as any)?.electronAPI?.vmExecution?.switchMode
              : undefined;
          if (typeof switchMode === 'function') {
            const result = await switchMode({ mode: 'local' });
            if (result && result.success === false) {
              throw new Error(result.error || 'Failed to switch execution back to this computer.');
            }
          } else {
            await api.call({
              method: 'POST',
              path: '/system/vm-execution/deactivate',
              headers: { 'x-aglit-vm-proxy': '0' },
            });
          }

          await api.call({
            method: 'PUT',
            path: '/system/settings/run-in-virtual-machine',
            body: { runInVirtualMachine: false },
            headers: { 'x-aglit-vm-proxy': '0' },
          });
          setRunInVm(false);
        } else {
          const switchMode =
            typeof window !== 'undefined'
              ? (window as any)?.electronAPI?.vmExecution?.switchMode
              : undefined;
          if (typeof switchMode === 'function') {
            const result = await switchMode({ mode: 'remote', vmId: value });
            if (result && result.success === false) {
              throw new Error(result.error || 'Failed to switch execution to the VM.');
            }
          } else {
            const activationResponse = await api.call<{
              success: boolean;
              error?: string;
            }>({
              method: 'POST',
              path: '/system/vm-execution/activate',
              body: { vmId: value },
              headers: { 'x-aglit-vm-proxy': '0' },
            });
            if (!activationResponse?.success) {
              throw new Error(
                activationResponse?.error || 'Failed to activate VM execution on the remote host'
              );
            }
          }

          await api.call({
            method: 'PUT',
            path: '/system/settings/run-in-virtual-machine',
            body: { runInVirtualMachine: true },
            headers: { 'x-aglit-vm-proxy': '0' },
          });

          setRunInVm(true);
        }
      } catch (err: any) {
        console.error('Failed to update execution target', err);
        alert(`Failed to update execution target: ${err?.message ?? 'Unknown error'}`);
        setSelectedVmId(previousSelected);
        setRunInVm(previousRunState);
      } finally {
        setSavingTarget(false);
        fetchRunMode().catch(() => undefined);
      }
    },
    [
      fetchRunMode,
      isSetupRunning,
      runInVm,
      savingTarget,
      selectedVmId,
      updateExecutionTargetOnServer,
    ]
  );

  const handleOpenUtm = useCallback(async () => {
    try {
      setOpeningUtm(true);
      const response = await api.call<{ success: boolean; error?: string }>({
        method: 'POST',
        path: '/vms/open',
        headers: { 'x-aglit-vm-proxy': '0' },
      });
      if (!response.success) {
        throw new Error(response.error || 'Failed to open UTM');
      }
    } catch (error: any) {
      console.error('Failed to open UTM:', error);
      alert(`Failed to open UTM: ${error.message}`);
    } finally {
      setOpeningUtm(false);
    }
  }, []);

  const handleStartVm = useCallback(
    async (vmId: string) => {
      if (!vmId || vmId === LOCAL_EXECUTION_ID) {
        alert('Select a VM before starting.');
        return;
      }

      try {
        setStartingVm(true);
        setStartingVmId(vmId);
        const response = await api.call<{ success: boolean; error?: string; message?: string }>({
          method: 'POST',
          path: `/vms/${vmId}/start`,
          body: { type: 'gui' },
          headers: { 'x-aglit-vm-proxy': '0' },
        });

        if (!response.success) {
          throw new Error(response.error || 'Failed to start VM');
        }

        if (response.message) {
          alert(response.message);
        }

        setPendingVmStates(prev => ({ ...prev, [vmId]: 'starting' }));
        setTimeout(() => {
          refetchVms().catch(() => undefined);
        }, 2000);
      } catch (error: any) {
        console.error('Failed to start VM:', error);
        alert(`Failed to start VM: ${error.message}`);
      } finally {
        setStartingVm(false);
        setStartingVmId(null);
      }
    },
    [refetchVms]
  );

  const handleSyncVm = useCallback(
    async (vm: VMInstance | null) => {
      if (!vm || vm.id === LOCAL_EXECUTION_ID) {
        alert('Select a VM before syncing.');
        return;
      }

      try {
        const response = await api.call<{ success: boolean; message: string; error?: string }>({
          method: 'POST',
          path: '/vms/macos/sync',
          body: { vmName: vm.name ?? undefined, powerOn: true },
          headers: { 'x-aglit-vm-proxy': '0' },
        });

        if (!response.success) {
          throw new Error(response.error || 'Sync failed');
        }

        alert(response.message);
        void refetchVms();
      } catch (error: any) {
        console.error('Failed to sync VM:', error);
        alert(`Failed to sync VM: ${error.message}`);
      }
    },
    [refetchVms]
  );

  const effectiveActiveVmId = useMemo(() => {
    if (runInVm) {
      if (activeVmId && activeVmId !== LOCAL_EXECUTION_ID) {
        return activeVmId;
      }
      const configuredVmId = vmExecutionConfig?.selectedVmId ?? null;
      if (configuredVmId && configuredVmId !== LOCAL_EXECUTION_ID) {
        return configuredVmId;
      }
    }
    return LOCAL_EXECUTION_ID;
  }, [runInVm, activeVmId, vmExecutionConfig?.selectedVmId]);

  const activeVm = useMemo(
    () =>
      effectiveActiveVmId === LOCAL_EXECUTION_ID
        ? null
        : (vmOptions.find(vm => vm.id === effectiveActiveVmId) ?? null),
    [effectiveActiveVmId, vmOptions]
  );
  const isUsingLocal = effectiveActiveVmId === LOCAL_EXECUTION_ID;
  const activeVmName = activeVm?.name ?? null;

  const machineItems = useMemo<ComputerListItem[]>(() => {
    const localItem: ComputerListItem = {
      id: LOCAL_EXECUTION_ID,
      name: 'This Computer',
      description: 'Run agents locally with full desktop access.',
      createdAt: FALLBACK_CREATED_AT,
      kind: 'local',
      statusKey: isUsingLocal ? 'active' : 'available',
      statusLabel: isUsingLocal ? 'In Use' : 'Available',
      isActive: isUsingLocal,
      vm: null,
      tags: [{ id: 'core', name: 'Core' }],
    };

    const virtualMachines = vmOptions.map(vm => {
      const pendingStatus = pendingVmStates[vm.id];
      const rawStatus = pendingStatus ?? vm.status ?? 'unknown';
      const statusKey = rawStatus.toLowerCase();
      const isActive = runInVm && effectiveActiveVmId === vm.id;

      return {
        id: vm.id,
        name: vm.name,
        description: 'Isolated macOS virtual machine.',
        createdAt: FALLBACK_CREATED_AT,
        kind: 'vm' as const,
        statusKey,
        statusLabel: isActive ? 'In Use' : formatVmStatusLabel(rawStatus),
        isActive,
        vm,
        tags: [{ id: 'custom', name: 'Custom' }],
      };
    });

    return [localItem, ...virtualMachines];
  }, [effectiveActiveVmId, isUsingLocal, pendingVmStates, runInVm, vmOptions]);

  const filters = useMemo<FilterPill[]>(() => {
    const coreCount = machineItems.filter(item => item.kind === 'local').length;
    const customCount = machineItems.filter(item => item.kind === 'vm').length;
    return [
      { id: 'all', label: 'All', count: machineItems.length },
      { id: 'core', label: 'Core', count: coreCount },
      { id: 'custom', label: 'Custom', count: customCount },
    ];
  }, [machineItems]);

  const filteredItems = useMemo(() => {
    let items = machineItems;

    if (activeFilter === 'core') {
      items = machineItems.filter(item => item.kind === 'local');
    } else if (activeFilter === 'custom') {
      items = machineItems.filter(item => item.kind === 'vm');
    }

    if (searchQuery.trim()) {
      const query = searchQuery.trim().toLowerCase();
      items = items.filter(item => {
        const matchesName = item.name.toLowerCase().includes(query);
        const matchesDescription = (item.description ?? '').toLowerCase().includes(query);
        const matchesStatus =
          item.statusLabel.toLowerCase().includes(query) ||
          item.statusKey.toLowerCase().includes(query) ||
          (item.vm?.status ?? '').toLowerCase().includes(query);

        return matchesName || matchesDescription || matchesStatus;
      });
    }

    return items;
  }, [machineItems, activeFilter, searchQuery]);

  useEffect(() => {
    if (machineItems.length === 0) {
      if (selectedVmId !== LOCAL_EXECUTION_ID) {
        setSelectedVmId(LOCAL_EXECUTION_ID);
      }
      return;
    }

    const hasSelection = machineItems.some(item => item.id === selectedVmId);
    if (!hasSelection) {
      setSelectedVmId(machineItems[0].id);
    }
  }, [machineItems, selectedVmId]);

  useEffect(() => {
    if (activeFilter === 'custom' && !machineItems.some(item => item.kind === 'vm')) {
      setActiveFilter('all');
    }
  }, [activeFilter, machineItems]);

  useEffect(() => {
    if (filteredItems.length === 0) {
      return;
    }

    const isSelectedVisible = filteredItems.some(item => item.id === selectedVmId);
    if (!isSelectedVisible) {
      setSelectedVmId(filteredItems[0].id);
    }
  }, [filteredItems, selectedVmId]);

  const selectedItem = useMemo(
    () => machineItems.find(item => item.id === selectedVmId) ?? machineItems[0] ?? null,
    [machineItems, selectedVmId]
  );

  const handleFilterChange = useCallback((filterId: string) => {
    if (filterId === 'all' || filterId === 'core' || filterId === 'custom') {
      setActiveFilter(filterId as ExecutionFilter);
    } else {
      setActiveFilter('all');
    }
  }, []);

  const renderListItem = useCallback(
    (item: ComputerListItem, isSelected: boolean, onClick: () => void) => (
      <button
        type="button"
        onClick={onClick}
        className={`w-full px-4 py-3 rounded-xl text-left text-sm transition-all duration-300 ${
          isSelected
            ? 'sidebar-selected text-white shadow-lg'
            : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
        }`}
      >
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium truncate">{item.name}</span>
              {item.isActive && (
                <span className="inline-flex items-center gap-1 text-xs text-emerald-300">
                  <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse shadow-[0_0_8px_rgba(16,185,129,0.8)]" />
                  <span className="sr-only">In use</span>
                </span>
              )}
            </div>
            <p
              className={`mt-1 text-xs leading-relaxed ${
                isSelected ? 'text-white/80' : 'text-neutral-500 dark:text-neutral-400'
              }`}
            >
              {item.kind === 'local'
                ? 'Run agents locally with full desktop access.'
                : 'Isolated macOS virtual machine for agent execution.'}
            </p>
            {item.tags && item.tags.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {item.tags.slice(0, 2).map((tag, index) => (
                  <span
                    key={(typeof tag === 'string' ? tag : tag.id) ?? `tag-${index}`}
                    className={`text-[11px] px-2 py-0.5 rounded-full border ${
                      isSelected
                        ? 'border-white/40 text-white/90'
                        : 'border-neutral-400/40 text-neutral-500 dark:text-neutral-300'
                    }`}
                  >
                    {typeof tag === 'string' ? tag : tag.name}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </button>
    ),
    []
  );

  const OverviewTab = useCallback(
    ({ item }: { item: ComputerListItem }) => {
      const isLocal = item.kind === 'local';
      const vm = item.vm;

      let headerBadgeClass =
        'inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium';
      let headerDotClass = 'h-2 w-2 rounded-full';

      if (item.isActive) {
        headerBadgeClass += ' border-emerald-400/60 bg-emerald-500/10 text-emerald-300';
        headerDotClass += ' bg-emerald-400';
      } else if (PENDING_STATUS_KEYS.has(item.statusKey)) {
        headerBadgeClass += ' border-amber-400/60 bg-amber-500/10 text-amber-300';
        headerDotClass += ' bg-amber-400';
      } else {
        headerBadgeClass += ' border-neutral-500/40 bg-neutral-600/10 text-neutral-400';
        headerDotClass += ' bg-neutral-400';
      }

      return (
        <div className="space-y-6 pb-10 pt-6">
          <DetailSectionCard
            title="Execution target"
            description={
              isLocal
                ? 'Use this machine for full desktop access and direct integration with native apps.'
                : 'Switch to this virtual machine when you need an isolated workspace for agent runs.'
            }
          >
            <div className="flex flex-col gap-4">
              {verificationStatus?.status === 'checking' && (
                <div className="flex items-center gap-2 rounded-lg border border-sky-400/40 bg-sky-950/40 px-3 py-2 text-xs text-sky-100">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Verifying SSH access…
                </div>
              )}
              {verificationStatus?.status === 'error' && verificationStatus.message && (
                <div className="rounded-lg border border-red-400/40 bg-red-900/30 px-3 py-2 text-xs text-red-100">
                  {verificationStatus.message}
                </div>
              )}
              {verificationStatus?.status === 'ready' && (
                <div className="rounded-lg border border-emerald-400/40 bg-emerald-900/30 px-3 py-2 text-xs text-emerald-100">
                  Connection verified. Agents will launch inside this VM.
                </div>
              )}
              <p className="text-sm text-neutral-500 dark:text-neutral-300">
                {item.isActive
                  ? 'Agents currently execute here. Use the "Use Machine" action above to switch when needed.'
                  : isLocal
                    ? 'Use the "Use Machine" action above to run agents on this computer.'
                    : 'Use the "Use Machine" action above to route agent runs through this VM.'}
              </p>
              <div className="flex justify-end">
                <span className={headerBadgeClass}>
                  <span className={headerDotClass} />
                  {item.statusLabel}
                </span>
              </div>
            </div>
          </DetailSectionCard>

          {!isLocal && vm && (
            <DetailSectionCard
              title="VM controls"
              description="Power on the VM, sync the latest automation bundle, or open UTM for manual inspection."
            >
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleStartVm(vm.id)}
                  disabled={startingVm && startingVmId === vm.id}
                  className="inline-flex items-center gap-1 rounded-md border border-white/10 px-3 py-1.5 text-xs font-medium text-neutral-200 transition hover:border-sky-300/50 hover:text-sky-200 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Zap size={12} />
                  {startingVm && startingVmId === vm.id ? 'Starting...' : 'Start'}
                </button>
                <button
                  type="button"
                  onClick={() => handleSyncVm(vm)}
                  className="inline-flex items-center gap-1 rounded-md border border-white/10 px-3 py-1.5 text-xs font-medium text-neutral-200 transition hover:border-sky-300/50 hover:text-sky-200"
                >
                  <RefreshCcw size={12} /> Sync Bundle
                </button>
                <button
                  type="button"
                  onClick={handleOpenUtm}
                  disabled={openingUtm}
                  className="inline-flex items-center gap-1 rounded-md border border-white/10 px-3 py-1.5 text-xs font-medium text-neutral-200 transition hover:border-sky-300/50 hover:text-sky-200 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Settings size={12} />
                  {openingUtm ? 'Opening...' : 'Open UTM'}
                </button>
              </div>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                Make sure the VM is running before invoking browser, terminal, or desktop tools
                against it.
              </p>
            </DetailSectionCard>
          )}

          {!isLocal && (
            <DetailSectionCard
              title="Keep this VM awake"
              description="Prevent long-running automation from pausing by making sure the VM never sleeps."
            >
              <ul className="list-disc space-y-2 pl-5 text-sm text-neutral-500 dark:text-neutral-300">
                <li>
                  In System Settings &gt; Displays &gt; Advanced, enable{' '}
                  <span className="font-medium">
                    Prevent automatic sleeping when the display is off
                  </span>
                  .
                </li>
                <li>
                  Set the sleep timers under System Settings &gt; Lock Screen and System Settings
                  &gt; Battery to <span className="font-medium">Never</span> while the VM is plugged
                  in.
                </li>
                <li>
                  Keep a Terminal window running{' '}
                  <code className="rounded bg-neutral-800/70 px-2 py-1 font-mono text-xs text-neutral-100">
                    caffeinate -dimsu
                  </code>{' '}
                  or apply{' '}
                  <code className="rounded bg-neutral-800/70 px-2 py-1 font-mono text-xs text-neutral-100">
                    sudo pmset -c disablesleep 1
                  </code>{' '}
                  so macOS stays awake throughout recording and tool capture sessions.
                </li>
              </ul>
            </DetailSectionCard>
          )}

          <DetailSectionCard
            title="Current mode"
            description="Confirm where automation will execute by default."
          >
            <p className="text-sm text-neutral-500 dark:text-neutral-300">
              {runInVm
                ? `Agents currently run inside \"${activeVmName ?? 'selected VM'}\".`
                : 'Agents currently run on this computer.'}
            </p>
            <p className="text-sm text-neutral-500 dark:text-neutral-300">
              Configure networking, SSH credentials, and worker mode from the virtual machine
              builder dialog.
            </p>
          </DetailSectionCard>

          <DetailSectionCard
            title="Desktop session replays"
            description="Watch recent desktop automation runs captured on this machine."
          >
            {desktopReplaysLoading ? (
              <div className="flex items-center gap-3 text-sm text-neutral-500 dark:text-neutral-400">
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
                Loading recordings…
              </div>
            ) : desktopReplaysError ? (
              <div className="rounded-xl border border-rose-300/60 bg-rose-50/60 p-4 text-sm text-rose-600 dark:border-rose-500/40 dark:bg-rose-900/20 dark:text-rose-200">
                {desktopReplaysError}
              </div>
            ) : desktopReplays.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-neutral-200/80 bg-neutral-50/80 px-6 py-8 text-center text-sm text-neutral-500 dark:border-neutral-700/60 dark:bg-neutral-900/30 dark:text-neutral-400">
                No desktop session recordings found yet. Launch desktop tools to capture replays.
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {desktopReplays.slice(0, 4).map(stream => {
                  const derivedStreamId = stream.streamId ?? stream.id;
                  const derivedSessionId = stream.sessionId ?? `standalone-${derivedStreamId}`;
                  return (
                    <SessionLiveStreamPreview
                      key={`${derivedSessionId}:${derivedStreamId}`}
                      sessionId={derivedSessionId}
                      streamId={derivedStreamId}
                      initialCard={stream}
                      appearance="compact"
                    />
                  );
                })}
              </div>
            )}
          </DetailSectionCard>
        </div>
      );
    },
    [
      activeVmName,
      desktopReplays,
      desktopReplaysError,
      desktopReplaysLoading,
      handleOpenUtm,
      handleStartVm,
      handleSyncVm,
      openingUtm,
      runInVm,
      startingVm,
      startingVmId,
      verificationStatus,
    ]
  );

  const SshTab = useCallback(
    ({ item }: { item: ComputerListItem }) => {
      const sshHost = vmExecutionConfig?.sshHost?.trim() ?? '';
      const sshUser = vmExecutionConfig?.sshUser?.trim() ?? '';
      const hasCredentials = sshHost.length > 0 && sshUser.length > 0 && item.kind === 'vm';

      if (item.kind === 'local') {
        return (
          <div className="space-y-6 pb-10 pt-6">
            <DetailSectionCard
              title="Local execution"
              description="This computer does not require SSH access – tools run directly through the desktop app."
            >
              <p className="text-sm text-neutral-500 dark:text-neutral-300">
                Browser, terminal, and desktop tools execute locally. Use the VM builder if you need
                an isolated target that exposes SSH for remote automation.
              </p>
            </DetailSectionCard>
          </div>
        );
      }

      return (
        <div className="space-y-6 pb-10 pt-6">
          <DetailSectionCard
            title="SSH connection"
            description="Use these credentials for bundle sync helpers and direct maintenance access."
          >
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-1">
                <div className="text-xs uppercase tracking-wide text-neutral-400 dark:text-neutral-500">
                  Host
                </div>
                <div className="rounded-lg border border-white/10 bg-neutral-900/60 px-3 py-2 text-sm text-neutral-100">
                  {hasCredentials ? sshHost : 'Not configured'}
                </div>
              </div>
              <div className="space-y-1">
                <div className="text-xs uppercase tracking-wide text-neutral-400 dark:text-neutral-500">
                  User
                </div>
                <div className="rounded-lg border border-white/10 bg-neutral-900/60 px-3 py-2 text-sm text-neutral-100">
                  {hasCredentials ? sshUser : 'Not configured'}
                </div>
              </div>
            </div>
            <p className="mt-4 text-xs text-neutral-500 dark:text-neutral-400">
              Update credentials from the VM builder dialog. They are stored securely so the app can
              tunnel automation traffic into this VM.
            </p>
          </DetailSectionCard>

          <DetailSectionCard
            title="Enable SSH access"
            description="Keep the VM reachable for long-running automation sessions."
          >
            <ul className="list-disc space-y-2 pl-5 text-sm text-neutral-500 dark:text-neutral-300">
              <li>Enable Remote Login under System Settings &gt; Sharing inside the VM.</li>
              <li>
                Ensure port 22 is forwarded in UTM or your hypervisor so the host can reach this VM.
              </li>
              <li>
                Test connectivity with{' '}
                <code className="rounded bg-neutral-800/70 px-2 py-1 font-mono text-xs text-neutral-100">
                  ssh {hasCredentials ? `${sshUser}@${sshHost}` : 'user@hostname'}
                </code>{' '}
                before switching automation to this machine.
              </li>
            </ul>
          </DetailSectionCard>
        </div>
      );
    },
    [vmExecutionConfig]
  );

  const SessionsTab = useCallback(
    (_: { item: ComputerListItem }) => {
      if (desktopReplaysLoading) {
        return (
          <div className="mt-6 flex min-h-[240px] items-center justify-center text-sm text-neutral-500 dark:text-neutral-300">
            <div className="flex items-center gap-2">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
              Loading desktop sessions…
            </div>
          </div>
        );
      }

      if (desktopReplaysError) {
        return (
          <div className="mt-6 rounded-2xl border border-rose-300/60 bg-rose-50/60 p-5 text-sm text-rose-600 dark:border-rose-500/40 dark:bg-rose-900/20 dark:text-rose-200">
            {desktopReplaysError}
          </div>
        );
      }

      if (desktopReplays.length === 0) {
        return (
          <div className="mt-6 flex min-h-[240px] items-center justify-center rounded-2xl border border-dashed border-neutral-300/70 bg-white/70 px-6 py-10 text-sm text-neutral-500 shadow-sm dark:border-neutral-700/60 dark:bg-neutral-900/40 dark:text-neutral-300">
            No desktop session recordings captured yet. Launch desktop tools to start building this
            history.
          </div>
        );
      }

      return (
        <div className="mt-6 space-y-5 pb-10">
          <p className="text-sm text-neutral-500 dark:text-neutral-300">
            Recent desktop automations recorded on this workspace. Select a replay to review the
            captured video and stream details.
          </p>
          <div className="grid gap-4 lg:grid-cols-2">
            {desktopReplays.map(stream => {
              const derivedStreamId = stream.streamId ?? stream.id;
              const derivedSessionId = stream.sessionId ?? `standalone-${derivedStreamId}`;
              return (
                <SessionLiveStreamPreview
                  key={`${derivedSessionId}:${derivedStreamId}`}
                  sessionId={derivedSessionId}
                  streamId={derivedStreamId}
                  initialCard={stream}
                />
              );
            })}
          </div>
        </div>
      );
    },
    [desktopReplays, desktopReplaysError, desktopReplaysLoading]
  );

  const detailTabs = useMemo(
    () => [
      {
        id: 'overview',
        label: 'Overview',
        component: OverviewTab,
      },
      {
        id: 'sessions',
        label: 'Sessions',
        component: SessionsTab,
        badge:
          desktopReplays.length > 0 ? Math.min(desktopReplays.length, 99).toString() : undefined,
      },
      {
        id: 'ssh',
        label: 'SSH Access',
        component: SshTab,
      },
    ],
    [OverviewTab, SessionsTab, SshTab, desktopReplays.length]
  );

  const detailSubtitle =
    selectedItem?.kind === 'local'
      ? 'Run agents locally with full desktop access.'
      : selectedItem?.kind === 'vm'
        ? 'Isolated macOS virtual machine for agent execution.'
        : 'Select a computer or VM to manage execution.';

  const sidebarDescription =
    'Select where your agents run. Use This Computer for unrestricted access or choose a VM for isolation.';

  const handleRequestUseMachine = useCallback((targetId: string) => {
    setVerificationStatus(null);
    setConfirmTargetId(targetId);
  }, []);

  const handleDismissConfirm = useCallback(() => {
    setConfirmTargetId(null);
  }, []);

  const handleConfirmUseMachine = useCallback(async () => {
    if (!confirmTargetId) {
      return;
    }

    const targetId = confirmTargetId;
    setConfirmTargetId(null);
    setVerificationStatus(null);

    if (targetId === LOCAL_EXECUTION_ID) {
      await handleExecutionTargetChange(targetId);
      return;
    }

    const targetVm = vmOptions.find(vm => vm.id === targetId) ?? null;
    if (!targetVm) {
      alert('Selected virtual machine is no longer available. Refresh the list and try again.');
      return;
    }

    const hasSshConfig = Boolean(
      vmExecutionConfig?.sshHost?.trim() && vmExecutionConfig?.sshUser?.trim()
    );

    const nextStep: SetupStep = hasSshConfig ? 'verify' : 'config';
    setSetupInitialStep(nextStep);
    setSetupVerifyTargetId(targetId);
    setPendingVmId(targetId);
  }, [
    confirmTargetId,
    handleExecutionTargetChange,
    vmExecutionConfig?.sshHost,
    vmExecutionConfig?.sshUser,
    vmOptions,
  ]);

  const handleSetupVerifyContinue = useCallback(async () => {
    if (!setupVerifyTargetId) {
      return true;
    }
    if (savingTarget) {
      return false;
    }

    setSavingTarget(true);
    setVerificationStatus({ status: 'checking' });

    try {
      const activationResponse = await api.call<{ success: boolean; error?: string }>({
        method: 'POST',
        path: '/system/vm-execution/activate',
        body: { vmId: setupVerifyTargetId },
        headers: { 'x-aglit-vm-proxy': '0' },
      });

      if (!activationResponse?.success) {
        const message =
          activationResponse?.error ||
          'Unable to activate the VM bridge. Resolve the SSH issue and try again.';
        setVerificationStatus({ status: 'error', message });
        setSavingTarget(false);
        return false;
      }

      const nextIsLocalCandidate = setupVerifyTargetId === LOCAL_EXECUTION_ID;
      const { nextIsLocal } = await updateExecutionTargetOnServer(setupVerifyTargetId);
      if (nextIsLocal) {
        setRunInVm(false);
        await api.call({
          method: 'PUT',
          path: '/system/settings/run-in-virtual-machine',
          body: { runInVirtualMachine: false },
          headers: { 'x-aglit-vm-proxy': '0' },
        });
      }
      setActiveVmId(nextIsLocal ? LOCAL_EXECUTION_ID : setupVerifyTargetId);
      setSelectedVmId(setupVerifyTargetId);
      setPendingVmId(null);
      if (nextIsLocal) {
        setVerificationStatus(null);
      } else {
        setVerificationStatus({ status: 'ready' });
        await api.call({
          method: 'PUT',
          path: '/system/settings/run-in-virtual-machine',
          body: { runInVirtualMachine: true },
          headers: { 'x-aglit-vm-proxy': '0' },
        });
        setRunInVm(true);
      }

      setSavingTarget(false);
      void fetchRunMode();
      void refetchVms();
      closeSetupDialog();
    } catch (error: any) {
      console.error('Failed to activate VM bridge:', error);
      const message =
        error?.message || 'Failed to connect to the VM. Confirm SSH access and try again.';
      setVerificationStatus({ status: 'error', message });
      setSavingTarget(false);
    }

    return false;
  }, [
    closeSetupDialog,
    fetchRunMode,
    refetchVms,
    savingTarget,
    setupVerifyTargetId,
    updateExecutionTargetOnServer,
  ]);

  const confirmTarget = useMemo(
    () => machineItems.find(item => item.id === confirmTargetId) ?? null,
    [confirmTargetId, machineItems]
  );

  const detailActions = useMemo<ActionConfig[]>(() => {
    if (!selectedItem) {
      return [];
    }

    const actions: ActionConfig[] = [];
    const isVm = selectedItem.kind === 'vm';

    if (isVm) {
      actions.push({
        id: 'setup-machine',
        label: 'Setup',
        variant: 'secondary',
        icon: <Settings size={16} />,
        disabled: isSetupRunning,
        onClick: () => {
          setSetupInitialStep('config');
          setSetupVerifyTargetId(null);
          setPendingVmId(selectedItem.id);
        },
      });
    }

    actions.push({
      id: 'use-machine-action',
      label: selectedItem.isActive ? 'In Use' : 'Use Machine',
      variant: selectedItem.isActive ? 'secondary' : 'primary',
      disabled: selectedItem.isActive || savingTarget || isSetupRunning,
      loading: !selectedItem.isActive && savingTarget,
      onClick: () => handleRequestUseMachine(selectedItem.id),
    });

    return actions;
  }, [handleRequestUseMachine, isSetupRunning, savingTarget, selectedItem]);

  return (
    <div className="flex h-full flex-col">
      <TwoPaneLayout>
        <ListSidebar<ComputerListItem>
          title="Computer"
          description={sidebarDescription}
          items={filteredItems}
          selectedId={selectedItem?.id ?? null}
          onSelect={setSelectedVmId}
          loading={loadingVms}
          error={vmError}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Search computers or VMs..."
          filters={filters}
          activeFilter={activeFilter}
          onFilterChange={handleFilterChange}
          onCreateAction={() => setShowCreateGuide(true)}
          createButtonText="Create"
          renderItem={renderListItem}
          emptyStateTitle="No computers found"
          emptyStateDescription="Adjust your filters or create a new VM to get started."
          noResultsTitle="No results match your search"
          noResultsDescription="Try a different search term or clear filters."
        />

        <DetailView<ComputerListItem>
          item={selectedItem}
          tabs={detailTabs}
          actions={detailActions}
          title={selectedItem?.name ?? 'Computer'}
          subtitle={detailSubtitle}
          emptyStateTitle="Select a computer or VM to view details"
          emptyStateDescription="Choose a target from the sidebar to manage execution."
        />
      </TwoPaneLayout>

      <Dialog
        isOpen={confirmTargetId !== null}
        onClose={handleDismissConfirm}
        title="Switch execution target"
        maxWidth="sm"
        showCloseButton
      >
        <div className="space-y-4 text-sm text-neutral-200">
          <p>
            Switch automation to{' '}
            <span className="font-semibold text-white">
              {confirmTarget?.name ?? 'this machine'}
            </span>
            ?
          </p>
          <p className="text-neutral-400">
            Browser, terminal, and desktop tools will launch inside this environment until you
            change it again.
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={handleDismissConfirm}
              className="rounded-xl border border-white/15 px-4 py-2 text-sm text-neutral-300 hover:border-white/25 hover:text-white"
            >
              Cancel
            </button>
            <GradientButton onClick={handleConfirmUseMachine} disabled={savingTarget}>
              Use Machine
            </GradientButton>
          </div>
        </div>
      </Dialog>

      <VMSetupDialog
        isOpen={pendingVmId !== null}
        onClose={closeSetupDialog}
        vmId={pendingVmId ?? ''}
        vmName={pendingVmId ? (vmOptions.find(vm => vm.id === pendingVmId)?.name ?? '') : 'New VM'}
        onComplete={async () => {
          await fetchRunMode();
          await refetchVms();
          closeSetupDialog();
        }}
        initialStep={setupInitialStep}
        onVerifyContinue={handleSetupVerifyContinue}
        verifyBusy={savingTarget}
        initialSshHost={vmExecutionConfig?.sshHost ?? ''}
        initialSshUser={vmExecutionConfig?.sshUser ?? ''}
        initialWorkerMode={vmExecutionConfig?.workerMode === true}
      />

      <Dialog
        isOpen={showCreateGuide}
        onClose={() => setShowCreateGuide(false)}
        title="Create a VM in UTM"
        maxWidth="lg"
        showCloseButton
      >
        <div className="space-y-5 text-sm text-neutral-200">
          <p>
            Use UTM to create the macOS virtual machine that Aglit will run inside. Once it appears
            in the Computer list, select it and click <span className="font-semibold">Setup</span>{' '}
            to finish configuring SSH and worker mode.
          </p>
          <div className="rounded-2xl border border-white/10 bg-neutral-900/60 p-5">
            <ol className="space-y-3 list-decimal list-inside text-neutral-300">
              <li>
                Install UTM from <span className="font-semibold">Settings → Dependencies</span> (or
                download it from{' '}
                <a
                  href="https://mac.getutm.app/download"
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-300 underline decoration-dotted hover:text-sky-200"
                >
                  mac.getutm.app
                </a>
                ).
              </li>
              <li>
                Open UTM and create a new macOS VM (Virtualize → macOS). Allocate at least 4 CPU
                cores, 8&nbsp;GB RAM, and enable the shared directory you plan to sync with.
              </li>
              <li>
                Start the VM, complete the macOS setup, enable Remote Login (SSH), and leave the VM
                unlocked so Aglit can automate it.
              </li>
              <li>
                Return here, choose the VM in the sidebar, and press{' '}
                <span className="font-semibold">Setup</span> to connect it to Aglit.
              </li>
            </ol>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreateGuide(false)}
              className="rounded-xl border border-white/15 px-4 py-2 text-sm text-neutral-300 hover:border-white/25 hover:text-white"
            >
              Close
            </button>
            <GradientButton onClick={handleOpenUtm} disabled={openingUtm}>
              {openingUtm ? 'Opening UTM…' : 'Open UTM'}
            </GradientButton>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
