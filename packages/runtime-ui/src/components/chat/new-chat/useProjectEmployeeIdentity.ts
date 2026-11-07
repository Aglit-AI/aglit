import { useEffect, useState } from 'react';
import { getRuntimeAPI } from '../../../api/runtime-api';

/** The native template is a presentation fallback, never an employee selector.
 * Resolve it through the original runtime, without changing explicit remote IDs. */
export function useProjectEmployeeIdentity(requested?: string | null): string | null {
  const normalized = requested?.trim();
  const needsInstalled = normalized === 'root-agent' &&
    typeof window !== 'undefined' && Boolean(window.electronAPI?.invoke);
  const [installed, setInstalled] = useState<string | null>(null);
  useEffect(() => {
    if (!needsInstalled) return;
    let current = true;
    void getRuntimeAPI().listAgents().then(metadata => {
      const id = metadata.installedEmployeeId?.trim();
      if (current && metadata.success && id && id !== 'root-agent' &&
          metadata.agents?.some(agent => agent.id === id)) setInstalled(id);
    }).catch(() => {});
    return () => { current = false; };
  }, [needsInstalled]);
  return needsInstalled ? installed : normalized && normalized !== 'root-agent' ? normalized : null;
}
