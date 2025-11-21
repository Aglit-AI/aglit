import { useCallback, useEffect, useState } from 'react';

import api from './api';
import { LOCAL_EXECUTION_ID } from '@/constants/vm';

interface VmInfo {
  id: string;
  name: string;
  status?: string;
}

interface RunModeResponse {
  success: boolean;
  data?: {
    runInVirtualMachine?: boolean;
  };
}

interface VmExecutionConfigResponse {
  success: boolean;
  data?: {
    selectedVmId?: string | null;
  };
}

interface VmListResponse {
  success: boolean;
  data?: VmInfo[];
}

export function useVmExecutionTarget() {
  const [runInVm, setRunInVm] = useState<boolean>(false);
  const [activeVm, setActiveVm] = useState<VmInfo | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const [runMode, config] = await Promise.all([
        api.call<RunModeResponse>({
          method: 'GET',
          path: '/system/settings/run-in-virtual-machine',
        }),
        api.call<VmExecutionConfigResponse>({
          method: 'GET',
          path: '/system/vm-execution/config',
        }),
      ]);

      const shouldRunInVm = Boolean(runMode?.success && runMode.data?.runInVirtualMachine);
      setRunInVm(shouldRunInVm);

      if (shouldRunInVm) {
        const selectedVmId = config?.success ? (config.data?.selectedVmId ?? null) : null;
        if (selectedVmId && selectedVmId !== LOCAL_EXECUTION_ID) {
          const vmList = await api.call<VmListResponse>({
            method: 'GET',
            path: '/vms',
          });

          if (vmList.success && Array.isArray(vmList.data)) {
            const match = vmList.data.find(vm => vm.id === selectedVmId) ?? null;
            setActiveVm(match);
          } else {
            setActiveVm(null);
          }
        } else {
          setActiveVm(null);
        }
      } else {
        setActiveVm(null);
      }
    } catch (err: any) {
      console.warn('[VM Execution] Failed to fetch execution target:', err);
      setError(err?.message ?? 'Failed to load VM execution target');
      setRunInVm(false);
      setActiveVm(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh().catch(() => {
      /* handled in refresh */
    });
  }, [refresh]);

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
      refresh().catch(() => {
        /* handled in refresh */
      });
    });

    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, [refresh]);

  return {
    runInVm,
    activeVm,
    loading,
    error,
    refresh,
  };
}
