/**
 * Virtual Machine Settings Component
 *
 * Allows users to launch Aglit in a virtual machine.
 * When launched, the host app closes and Aglit runs in an isolated UTM VM.
 */

import api from '@/hooks/api';
import { Monitor, RefreshCcw, Info } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

interface VMInstance {
  id: string;
  name: string;
  status: string;
}

const LOCAL_EXECUTION_ID = 'local-device';

export function VMSettings() {
  const [vmOptions, setVmOptions] = useState<VMInstance[]>([]);
  const [activeVmId, setActiveVmId] = useState<string>(LOCAL_EXECUTION_ID);
  const [selectedVmId, setSelectedVmId] = useState<string>(LOCAL_EXECUTION_ID);
  const [loadingVms, setLoadingVms] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [openingUtm, setOpeningUtm] = useState(false);
  const [startingVm, setStartingVm] = useState(false);
  const [pendingVmStates, setPendingVmStates] = useState<Record<string, 'starting'>>({});
  const [error, setError] = useState<string | null>(null);
  const [runInVm, setRunInVm] = useState<boolean>(false);
  const [savingRunSetting, setSavingRunSetting] = useState<boolean>(false);
  const [sshHost, setSshHost] = useState('');
  const [sshUser, setSshUser] = useState('');
  const [workerMode, setWorkerMode] = useState(true);
  const [isSetupRunning, setIsSetupRunning] = useState(false);
  const [pendingVmId, setPendingVmId] = useState<string | null>(null);

  const fetchVMs = useCallback(async () => {
    try {
      setLoadingVms(true);
      setError(null);
      const response = await api.call<{ success: boolean; data: VMInstance[] }>({
        method: 'GET',
        path: '/vms',
      });

      if (response.success) {
        const sorted = (response.data ?? []).sort((a, b) => a.name.localeCompare(b.name));
        setVmOptions(sorted);
        setSelectedVmId(prev => {
          if (prev === LOCAL_EXECUTION_ID) {
            return prev;
          }
          if (sorted.some(vm => vm.id === prev)) {
            return prev;
          }
          return sorted.length > 0 ? sorted[0].id : LOCAL_EXECUTION_ID;
        });
        setPendingVmStates(prev => {
          if (Object.keys(prev).length === 0) {
            return prev;
          }
          const next = { ...prev };
          for (const vm of sorted) {
            if (next[vm.id] && vm.status === 'running') {
              delete next[vm.id];
            } else if (next[vm.id] && vm.status === 'poweroff') {
              delete next[vm.id];
            }
          }
          for (const id of Object.keys(next)) {
            if (!sorted.some(vm => vm.id === id)) {
              delete next[id];
            }
          }
          return next;
        });
      } else {
        setError('Unable to load UTM virtual machines.');
      }
    } catch (err: any) {
      console.error('Failed to load VM list:', err);
      setError('Unable to load UTM virtual machines.');
      setVmOptions([]);
      setSelectedVmId(LOCAL_EXECUTION_ID);
    }
    finally {
      setLoadingVms(false);
    }
  }, []);

  useEffect(() => {
    fetchVMs().catch(() => {
      /* handled in fetchVMs */
    });
  }, [fetchVMs]);

  const fetchRunInVmSetting = useCallback(async () => {
    try {
      const response = await api.call<{ success: boolean; data?: { runInVirtualMachine?: boolean } }>(
        {
          method: 'GET',
          path: '/system/settings/run-in-virtual-machine',
        }
      );

      if (response.success) {
        const nextValue = response.data?.runInVirtualMachine === true;
        setRunInVm(nextValue);
      }

      const configResponse = await api.call<{
        success: boolean;
        data?: {
          selectedVmId?: string | null;
          sshHost?: string | null;
          sshUser?: string | null;
          workerMode?: boolean;
        };
      }>(
        {
          method: 'GET',
          path: '/system/vm-execution/config',
        }
      );

      if (configResponse.success) {
        const storedVmId = configResponse.data?.selectedVmId ?? null;
        if (storedVmId && storedVmId !== LOCAL_EXECUTION_ID) {
          setActiveVmId(storedVmId);
          setSelectedVmId(storedVmId);
        } else if (!storedVmId) {
          setActiveVmId(LOCAL_EXECUTION_ID);
          setSelectedVmId(LOCAL_EXECUTION_ID);
        }

        setSshHost(configResponse.data?.sshHost ?? '');
        setSshUser(configResponse.data?.sshUser ?? '');
        setWorkerMode(configResponse.data?.workerMode !== false);
      }
    } catch (err) {
      console.warn('Failed to load run-in-VM setting', err);
    }
  }, []);

  useEffect(() => {
    fetchRunInVmSetting().catch(() => {
      /* handled */
    });
  }, [fetchRunInVmSetting]);

  useEffect(() => {
    if (!runInVm) {
      if (activeVmId !== LOCAL_EXECUTION_ID) {
        setActiveVmId(LOCAL_EXECUTION_ID);
      }
      if (selectedVmId !== LOCAL_EXECUTION_ID) {
        setSelectedVmId(LOCAL_EXECUTION_ID);
      }
      return;
    }

    if (selectedVmId === LOCAL_EXECUTION_ID && vmOptions.length > 0) {
      setSelectedVmId(vmOptions[0].id);
    }
    if (activeVmId === LOCAL_EXECUTION_ID && vmOptions.length > 0) {
      setActiveVmId(vmOptions[0].id);
    }
  }, [runInVm, selectedVmId, activeVmId, vmOptions]);

  const handleOpenUTM = async () => {
    try {
      setOpeningUtm(true);
      const response = await api.call<{ success: boolean; error?: string }>({
        method: 'POST',
        path: '/vms/open',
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
  };

  const handleStartVm = async () => {
    if (!selectedVmId || selectedVmId === LOCAL_EXECUTION_ID) {
      alert('Select a virtual machine before starting.');
      return;
    }

    try {
      setStartingVm(true);
      const response = await api.call<{ success: boolean; message?: string; error?: string }>({
        method: 'POST',
        path: `/vms/${selectedVmId}/start`,
        body: { type: 'gui' },
      });
      if (!response.success) {
        throw new Error(response.error || 'Failed to start VM');
      }
      if (response.message) {
        alert(response.message);
      }
      setPendingVmStates(prev => ({ ...prev, [selectedVmId]: 'starting' }));
    } catch (error: any) {
      console.error('Failed to start VM:', error);
      alert(`Failed to start VM: ${error.message}`);
    } finally {
      setStartingVm(false);
      setTimeout(() => {
        fetchVMs().catch(() => {
          /* handled in fetchVMs */
        });
      }, 2000);
    }
  };

  const handleSync = async () => {
    if (!selectedVmId || selectedVmId === LOCAL_EXECUTION_ID) {
      alert('Select a virtual machine before syncing.');
      return;
    }

    try {
      setIsSyncing(true);
      const vmName = selectedVm?.name ?? null;
      const response = await api.call<{
        success: boolean;
        message: string;
        data?: {
          hostPath?: string | null;
          vmName?: string;
          sharedFolderConfigured?: boolean;
          vmFound?: boolean;
          bundleCopied?: boolean;
          userDataCopied?: boolean;
          poweredOn?: boolean;
          attemptedPowerOn?: boolean;
        };
      }>({
        method: 'POST',
        path: '/vms/macos/sync',
        body: vmName ? { vmName, powerOn: true } : { powerOn: true },
      });

      const hostPath = response.data?.hostPath;
      const vmFound = response.data?.vmFound;
      const sharedFolderConfigured = response.data?.sharedFolderConfigured;
      const bundleCopied = response.data?.bundleCopied;
      const userDataCopiedFlag = response.data?.userDataCopied;
      const poweredOn = response.data?.poweredOn;
      const attemptedPowerOn = response.data?.attemptedPowerOn;
      const targetName = vmName ?? 'aglit-ai-mac';

      const details = [
        hostPath ? `• Files available on host at: ${hostPath}` : undefined,
        bundleCopied
          ? '• Packaged desktop bundle copied for installation inside the VM.'
          : userDataCopiedFlag
            ? '• User data synced. Package the desktop bundle with `npm run package` if you need it inside the VM.'
            : undefined,
        vmFound
          ? sharedFolderConfigured
            ? '• Shared folder updated. Mount `aglit-ai` inside the VM to access files.'
            : '• VM detected. If the shared folder is not mounted automatically, open UTM settings and add the host folder manually.'
          : `• Create or import the "${targetName}" VM in UTM first, then run Sync again.`,
        poweredOn
          ? '• VM powered on after syncing.'
          : attemptedPowerOn && vmFound
            ? '• VM did not start automatically. Open UTM and power it on manually.'
            : undefined,
      ]
        .filter(Boolean)
        .join('\n');

      alert(`${response.message}${details ? `\n\n${details}` : ''}`);
      void fetchVMs();
    } catch (error: any) {
      console.error('Failed to sync VM artifacts:', error);
      alert(`Failed to sync VM artifacts: ${error.message}`);
      void fetchVMs();
    } finally {
      setIsSyncing(false);
    }
  };

  const selectedVm = useMemo(
    () =>
      selectedVmId === LOCAL_EXECUTION_ID
        ? null
        : vmOptions.find(vm => vm.id === selectedVmId) ?? null,
    [selectedVmId, vmOptions]
  );

  const derivedStatus =
    (selectedVm && pendingVmStates[selectedVm.id]) || selectedVm?.status || null;
  const activeTargetId = runInVm ? activeVmId : LOCAL_EXECUTION_ID;
  const activeVm =
    activeTargetId === LOCAL_EXECUTION_ID
      ? null
      : vmOptions.find(vm => vm.id === activeTargetId) ?? null;
  const selectionTitle = activeTargetId === LOCAL_EXECUTION_ID ? 'Computer Selected' : 'Virtual Machine Selected';
  const selectionDescription = activeTargetId === LOCAL_EXECUTION_ID
    ? 'You can configure Aglit AI to run on your computer or a virtual machine. Your computer gives the most flexibility and control, while virtual machines offer higher levels of security.'
    : `Aglit AI currently runs inside “${activeVm?.name ?? 'your virtual machine'}”. Update the SSH details below if anything has changed.`;

  const handleTargetSelection = (value: string) => {
    if (savingRunSetting || isSetupRunning) {
      return;
    }

    if (value === LOCAL_EXECUTION_ID) {
      setPendingVmId(null);
      setSelectedVmId(LOCAL_EXECUTION_ID);
      void handleExecutionTargetChange(LOCAL_EXECUTION_ID);
      return;
    }

    if (value === selectedVmId && value === activeVmId) {
      return;
    }

    setPendingVmId(value);
    setSelectedVmId(value);
  };

  const handleExecutionTargetChange = async (value: string) => {
    if (savingRunSetting) {
      return;
    }

    const nextIsLocal = value === LOCAL_EXECUTION_ID;
    const previousSelection = selectedVmId;
    const previousRunState = runInVm;

    setSelectedVmId(value);
    setSavingRunSetting(true);

    try {
      await api.call({
        method: 'PUT',
        path: '/system/vm-execution/config',
        body: {
          selectedVmId: nextIsLocal ? null : value,
          workerMode: nextIsLocal ? workerMode : false,
        },
      });

      await api.call({
        method: 'PUT',
        path: '/system/settings/run-in-virtual-machine',
        body: { runInVirtualMachine: !nextIsLocal },
      });

      setRunInVm(!nextIsLocal);
      setActiveVmId(nextIsLocal ? LOCAL_EXECUTION_ID : value);
      setPendingVmId(null);

      if (!nextIsLocal && value === LOCAL_EXECUTION_ID && vmOptions[0]) {
        setSelectedVmId(vmOptions[0].id);
      }

      if (!nextIsLocal && value !== LOCAL_EXECUTION_ID) {
        setSelectedVmId(value);
      }

      if (typeof window !== 'undefined' && (window as any).electronAPI?.vmExecution?.switchMode) {
        await (window as any).electronAPI.vmExecution.switchMode({
          mode: nextIsLocal ? 'local' : 'remote',
          vmId: nextIsLocal ? undefined : value,
        });
      } else {
        if (nextIsLocal) {
          await api.call({ method: 'POST', path: '/system/vm-execution/deactivate' });
        } else {
          await api.call({ method: 'POST', path: '/system/vm-execution/activate', body: { vmId: value } });
        }
      }

      await fetchRunInVmSetting();
    } catch (err: any) {
      console.error('Failed to update run-in-VM setting', err);
      alert(`Failed to update VM execution mode: ${err?.message ?? 'Unknown error'}`);
      setSelectedVmId(previousSelection);
      setRunInVm(previousRunState);
      try {
        await api.call({
          method: 'PUT',
          path: '/system/settings/run-in-virtual-machine',
          body: { runInVirtualMachine: previousRunState },
        });
        if (!previousRunState) {
          await api.call({
            method: 'POST',
            path: '/system/vm-execution/deactivate',
          });
        }
      } catch (revertError) {
        console.warn('Failed to revert run-in-VM setting after error:', revertError);
      }
    } finally {
      setSavingRunSetting(false);
    }
  };

  const handleSetupCancel = () => {
    if (isSetupRunning) {
      return;
    }
    setPendingVmId(null);
    setSelectedVmId(activeVmId);
  };

  const handleSetupContinue = async () => {
    if (!pendingVmId) {
      return;
    }

    if (!sshHost.trim() || !sshUser.trim()) {
      alert('Enter the VM hostname or IP address and SSH username before continuing.');
      return;
    }

    setIsSetupRunning(true);

    try {
      const payload: Record<string, unknown> = {
        selectedVmId: pendingVmId,
        sshHost: sshHost.trim(),
        sshUser: sshUser.trim(),
        workerMode,
      };

      await api.call({
        method: 'PUT',
        path: '/system/vm-execution/config',
        body: payload,
      });

      const setupResponse = await api.call({
        method: 'POST',
        path: '/system/vm-execution/setup',
        body: { vmId: pendingVmId },
      });

      if (!setupResponse?.success) {
        throw new Error(setupResponse?.error || 'VM setup failed');
      }

      const activationResponse = await api.call({
        method: 'POST',
        path: '/system/vm-execution/activate',
        body: { vmId: pendingVmId },
      });

      if (!activationResponse?.success) {
        throw new Error(activationResponse?.error || 'Failed to activate VM execution');
      }

      await api.call({
        method: 'PUT',
        path: '/system/settings/run-in-virtual-machine',
        body: { runInVirtualMachine: true },
      });

      await fetchRunInVmSetting();

      setRunInVm(true);
      setActiveVmId(pendingVmId);
      setSelectedVmId(pendingVmId);
      setPendingVmId(null);

      alert('A terminal window has opened so you can complete the VM setup. Enter the VM password if prompted and allow the installer to finish.');
    } catch (error: any) {
      console.error('Failed to configure VM execution', error);
      alert(`Failed to configure the virtual machine: ${error?.message ?? 'Unknown error'}`);
      setSelectedVmId(activeVmId);
      setPendingVmId(null);
      await fetchRunInVmSetting().catch(() => {
        /* ignore */
      });
    } finally {
      setIsSetupRunning(false);
    }
  };

  return (
    <>
      <div className="flex items-center gap-2 mb-3">
        <Monitor size={16} className="text-blue-300" />
        <h4 className="text-md font-medium text-blue-100">Computer</h4>
      </div>
      <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/30 space-y-4">
        <div>
          <p className="text-sm font-medium text-blue-100">{selectionTitle}</p>
          <p className="mt-1 text-[11px] text-blue-100/50">{selectionDescription}</p>
          {pendingVmId && (
            <p className="mt-2 text-[11px] text-amber-300/80">
              Finish the steps below to finish moving Aglit into “
              {vmOptions.find(vm => vm.id === pendingVmId)?.name ?? 'your virtual machine'}”.
            </p>
          )}
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-medium text-blue-100/80">
            <span className="inline-flex items-center gap-1">
              {selectionTitle}
              <span
                className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-blue-400/30 text-blue-100/70"
                title="To run inside a VM, create one in UTM, enable SSH, then fill in the connection details and click Continue to finalize setup."
              >
                <Info size={10} />
              </span>
            </span>
            <button
              type="button"
              onClick={fetchVMs}
              disabled={loadingVms || isSyncing}
              className="inline-flex items-center gap-1 rounded-md border border-blue-400/30 px-2 py-1 text-[11px] text-blue-100 hover:bg-blue-500/10 disabled:opacity-60"
            >
              <RefreshCcw className={`h-3 w-3 ${loadingVms ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
          <select
            value={selectedVmId}
            onChange={event => handleTargetSelection(event.target.value)}
            disabled={loadingVms || savingRunSetting || isSetupRunning}
            className="w-full rounded-md border border-blue-400/30 bg-slate-900/50 px-2 py-1.5 text-xs text-blue-100 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <option value={LOCAL_EXECUTION_ID}>This Device</option>
            {vmOptions.length === 0 ? (
              <option value="" disabled>
                {loadingVms ? 'Loading VMs...' : 'No UTM VMs detected'}
              </option>
            ) : (
              vmOptions.map(vm => (
                <option key={vm.id} value={vm.id}>
                  {vm.name} {vm.status === 'running' ? '(running)' : ''}
                </option>
              ))
            )}
          </select>
          {savingRunSetting && (
            <p className="text-[11px] text-blue-100/60">Updating execution mode…</p>
          )}
          {error && <p className="text-[11px] text-red-300">{error}</p>}
        </div>
        <p className="text-xs text-blue-100/60">
          {runInVm
            ? selectedVm
              ? `Running inside “${selectedVm.name}” (${derivedStatus ?? selectedVm.status})`
              : 'Running inside the last configured virtual machine.'
            : 'Running directly on this computer.'}
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={handleOpenUTM}
            disabled={openingUtm}
            className="flex-1 min-w-[160px] px-3 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 disabled:opacity-70 text-blue-100 rounded-md border border-blue-400/30 transition-colors"
          >
            {openingUtm ? 'Opening...' : 'Open VM Manager'}
          </button>
      <button
        onClick={handleStartVm}
        disabled={
          startingVm || selectedVmId === LOCAL_EXECUTION_ID || !selectedVmId || savingRunSetting || isSetupRunning
        }
            className="flex-1 min-w-[160px] px-3 py-1.5 text-xs bg-slate-700 hover:bg-slate-600 disabled:opacity-70 text-blue-100 rounded-md border border-blue-400/30 transition-colors"
          >
            {startingVm ? 'Starting...' : 'Start VM'}
          </button>
      <button
        onClick={handleSync}
        disabled={
          isSyncing || selectedVmId === LOCAL_EXECUTION_ID || !selectedVmId || savingRunSetting || isSetupRunning
        }
            className="flex-1 min-w-[160px] px-3 py-1.5 text-xs bg-blue-500 hover:bg-blue-600 disabled:bg-blue-500 disabled:opacity-70 text-white rounded-md transition-colors"
          >
            {isSyncing ? 'Syncing...' : 'Sync Aglit with VM'}
          </button>
        </div>
      </div>

      <div className="p-3 rounded-lg border border-blue-400/30 bg-slate-900/20 space-y-4">
        <div className="space-y-1">
          <p className="text-sm font-medium text-blue-100">VM Connection</p>
          <p className="text-[11px] text-blue-100/50">
            Provide the SSH details for the VM so Aglit can copy the desktop app, install keep-alive scripts, and forward the desktop API securely.
          </p>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <label className="space-y-1 text-[11px] text-blue-100/80">
            <span>SSH Host</span>
            <input
              type="text"
              value={sshHost}
              onChange={event => setSshHost(event.target.value)}
              disabled={isSetupRunning}
              className="w-full rounded-md border border-blue-400/30 bg-slate-900/50 px-2 py-1.5 text-xs text-blue-100 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:opacity-60"
              placeholder="vm-hostname.local"
              autoComplete="off"
            />
          </label>
          <label className="space-y-1 text-[11px] text-blue-100/80">
            <span>SSH Username</span>
            <input
              type="text"
              value={sshUser}
              onChange={event => setSshUser(event.target.value)}
              disabled={isSetupRunning}
              className="w-full rounded-md border border-blue-400/30 bg-slate-900/50 px-2 py-1.5 text-xs text-blue-100 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:opacity-60"
              placeholder="aglit"
              autoComplete="off"
            />
          </label>
        </div>

        {pendingVmId && (
          <div className="rounded-lg border border-blue-400/40 bg-slate-900/60 p-3 text-[12px] text-blue-100/80 shadow-inner">
            <p>
              Finish preparing <span className="font-medium">{vmOptions.find(vm => vm.id === pendingVmId)?.name ?? 'your virtual machine'}</span> before switching Aglit over.
            </p>
            <ol className="mt-2 space-y-1 list-decimal list-inside">
              <li>Enable SSH/Remote Login (macOS: System Settings → General → Sharing → Remote Login).</li>
              <li>Confirm the account above has sudo access.</li>
              <li>Keep the VM unlocked so the installer can finish.</li>
            </ol>
            <p className="mt-2">
              When you click Continue we&apos;ll save these details, open a terminal so you can enter the VM password, and automatically install the Aglit desktop app plus keep-alive scripts.
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={handleSetupCancel}
                disabled={isSetupRunning}
                className="rounded-md border border-blue-400/30 px-3 py-1.5 text-xs text-blue-100 hover:bg-blue-500/10 disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSetupContinue}
                disabled={isSetupRunning}
                className="rounded-md bg-blue-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-600 disabled:opacity-60"
              >
                {isSetupRunning ? 'Configuring…' : 'Continue'}
              </button>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between text-[11px] text-blue-100/80">
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              className="rounded border-blue-400/30 bg-slate-900"
              checked={workerMode}
              onChange={event => setWorkerMode(event.target.checked)}
              disabled={isSetupRunning}
            />
            <span>Expose remote access from this device (Worker Mode)</span>
          </label>
          <span className="text-blue-100/50">
            {runInVm
              ? workerMode
                ? 'VM will serve public/user tunnels.'
                : 'VM will act only as the thin client.'
              : workerMode
                ? 'This machine will serve public/user tunnels.'
                : 'Remote access paused on this machine.'}
          </span>
        </div>

      </div>
    </>
  );
}
