import { useEffect, useState } from 'react';
import { runtimeAPI } from '../api/runtime-api';
import { ROOT_EMPLOYEE_ID } from '../components/chat/dialog/types';
import { isElectronDesktopContext } from '../config/app-execution-context';

/** Read the original desktop runtime's own employee identity. */
export function useInstalledRuntimeEmployee(enabled: boolean) {
  const [employee, setEmployee] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    if (!enabled || !isElectronDesktopContext()) return;
    let current = true;
    void runtimeAPI.listAgents().then(metadata => {
      const installed = metadata.agents?.find(agent => agent.id === metadata.installedEmployeeId);
      if (current && metadata.success && installed && typeof installed.id === 'string' &&
          typeof installed.name === 'string' && installed.id !== ROOT_EMPLOYEE_ID) {
        setEmployee({ id: installed.id, name: installed.name });
      }
    }).catch(() => {});
    return () => { current = false; };
  }, [enabled]);
  return enabled ? employee : null;
}
