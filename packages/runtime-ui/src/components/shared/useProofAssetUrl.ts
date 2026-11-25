import { useEffect, useState } from 'react';
import { loadRemoteDeviceInventory } from '../../stores/remoteDeviceInventory';
import { resolveEmployeeChatDevice } from '../../utils/employeeChatDevice';
import { appendSessionAssetAgentQuery, appendSessionAssetDeviceScope } from './secureMediaRouting';

type Scope = { deviceId?: string | null; employeeId?: string | null };

/** An asset's owner is independent of the task or desktop displaying its proof. */
export async function resolveProofAssetUrl(asset: string, fallback: Scope): Promise<string> {
  const target = new URL(asset, window.location.origin);
  const match = target.pathname.match(/^\/session-assets\/([^/]+)\/([^/]+)\//);
  if (!match) throw new Error('This proof has no saved image.');
  const owner = decodeURIComponent(match[1]);
  const explicitDevice = target.searchParams.get('deviceId')?.trim();
  if (explicitDevice) return appendSessionAssetAgentQuery(asset);
  if ((owner === fallback.employeeId || owner === 'sessions') && fallback.deviceId) {
    return appendSessionAssetAgentQuery(appendSessionAssetDeviceScope(asset, fallback));
  }
  const inventory = await loadRemoteDeviceInventory();
  const source = resolveEmployeeChatDevice(inventory.devices, owner, null, true);
  if (!source) throw new Error('The computer holding this proof is unavailable.');
  return appendSessionAssetAgentQuery(appendSessionAssetDeviceScope(asset, {
    deviceId: source.deviceId, employeeId: owner,
  }));
}

export function useProofAssetUrl(asset: string | undefined, scope: Scope, retry: number) {
  const [result, setResult] = useState<{ asset?: string; uri?: string; failed?: boolean }>({});
  useEffect(() => {
    let cancelled = false;
    setResult({ asset });
    if (asset) void resolveProofAssetUrl(asset, scope).then(
      uri => { if (!cancelled) setResult({ asset, uri }); },
      () => { if (!cancelled) setResult({ asset, failed: true }); },
    );
    return () => { cancelled = true; };
  }, [asset, scope.deviceId, scope.employeeId, retry]);
  return result.asset === asset ? result : {};
}
