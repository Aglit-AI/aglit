import { useDeviceChanges } from '../../hooks/useDeviceChanges';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Monitor, ShieldOff } from 'lucide-react';
import type { RemoteClientSession } from '@aglit-ai/types';
import { typedApi } from '../../api/desktop-api';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { isCustomerHostGuestView } from '../../api/customer-host-transport';

/** Only the local owner inventory can manage trust; remote clients cannot revoke peers. */
export function RemoteAccessDevices() {
  const localDesktop = isCustomerHostGuestView() ||
    (!getRemoteRuntime().enabled && typeof window.electronAPI?.invoke === 'function');
  const [sessions, setSessions] = useState<RemoteClientSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [canRevoke, setCanRevoke] = useState(false);
  const [pendingRevocation, setPendingRevocation] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const detailId = useId();
  const requestVersion = useRef(0);
  const load = useCallback(async (signal?: AbortSignal) => {
    const version = ++requestVersion.current;
    try {
      const result = await typedApi.call<{ success: boolean; revocationProtocolVersion?: number; pendingRevocations?: number; error?: string; summary?: { sessions: RemoteClientSession[] } }>({
        method: 'GET', path: '/system/security/remote-sessions', skipCache: true,
      });
      if (!result.summary) throw Error(result.error || 'Unable to load trusted devices.');
      if (!signal?.aborted && requestVersion.current === version) { setSessions(result.summary.sessions); setCanRevoke(result.revocationProtocolVersion === 1); setPendingRevocation((result.pendingRevocations ?? 0) > 0); setError(null); }
    } catch (failure) {
      if (!signal?.aborted && requestVersion.current === version) setError(failure instanceof Error ? failure.message : 'Unable to load trusted devices.');
    } finally { if (!signal?.aborted && requestVersion.current === version) setLoading(false); }
  }, []);
  useEffect(() => {
    if (!localDesktop) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => { controller.abort(); requestVersion.current++; };
  }, [load, localDesktop]);
  useDeviceChanges('remote-devices', () => void load(), {
    enabled: localDesktop && !isCustomerHostGuestView(), minIntervalMs: 1000,
  });
  if (!localDesktop) return null;
  const devices = new Map<string, RemoteClientSession>();
  for (const session of [...sessions].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
    const key = session.signingPublicKey || session.deviceFingerprint;
    const previous = devices.get(key);
    if (!previous || previous.status !== 'active' && session.status === 'active') devices.set(key, session);
  }
  async function revoke(session: RemoteClientSession) {
    if (!canRevoke || revoking || !window.confirm(`Revoke access for ${session.deviceLabel || 'this device'}? Its sessions and private tunnels will stop, and it will need to pair again.`)) return;
    setRevoking(session.sessionId);
    setError(null);
    try {
      const result = await typedApi.delete('/system/security/remote-sessions/{sessionId}', {
        params: { sessionId: session.sessionId },
      });
      if (!result.success) throw Error('Unable to revoke this device.');
      if (result.summary) setSessions(result.summary.sessions as RemoteClientSession[]);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : 'Unable to revoke this device.';
      if (message.includes('Revoked on this computer.')) {
        setSessions(previous => previous.filter(entry => session.signingPublicKey ? entry.signingPublicKey !== session.signingPublicKey : entry.sessionId !== session.sessionId));
        setPendingRevocation(true);
      } else setError(message);
    }
    finally { setRevoking(null); }
  }
  return <section aria-label="Trusted devices" className="text-neutral-950">
    <h3 className="text-sm font-semibold">Trusted devices</h3>
    <button type="button" onClick={() => void load()} className="text-xs underline">Refresh devices</button>
    <p className="mt-1 text-xs leading-5 text-neutral-500">Devices allowed to connect to this computer.</p>
    {!loading && !canRevoke && <p role="status" className="mt-3 text-xs leading-5 text-amber-700">Update this computer to enable device revocation.</p>}
    {pendingRevocation && <p role="status" className="mt-3 text-xs leading-5 text-amber-700">Access is revoked here. Waiting for confirmation from other trusted computers.</p>}
    {error && <div role="alert" className="mt-3 text-xs leading-5 text-red-600">{error} <button type="button" onClick={() => void load()} className="underline">Retry</button></div>}
    {loading ? <p role="status" className="mt-4 text-xs text-neutral-500">Loading devices…</p> : devices.size === 0 && !error ? <p className="mt-4 text-xs text-neutral-500">No devices have paired with this computer yet.</p> : null}
    <div className="mt-3 divide-y divide-neutral-100 overflow-hidden rounded-xl border border-neutral-200 bg-white empty:hidden">
      {[...devices.values()].map((session, index) => {
        const open = expanded.has(session.sessionId);
        const active = session.status === 'active' && (!session.expiresAt || Date.parse(session.expiresAt) > Date.now());
        return <div key={session.sessionId}>
          <div className="flex min-h-16 items-center gap-3 px-4 py-3">
            <Monitor size={18} className="shrink-0 text-neutral-400" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{session.deviceLabel || session.userAgentSummary || 'Unnamed device'}</p>
              <p className="mt-0.5 text-xs text-neutral-500">{error ? 'Status unavailable' : active ? 'Trusted' : session.status === 'revoked' ? 'Revoked' : 'Expired'}</p>
            </div>
            <button type="button" aria-label={`${open ? 'Collapse' : 'Expand'} ${session.deviceLabel || 'device'}`} aria-expanded={open} aria-controls={`${detailId}-${index}`} title={open ? 'Collapse' : 'Expand'}
              onClick={() => setExpanded(previous => { const next = new Set(previous); if (open) next.delete(session.sessionId); else next.add(session.sessionId); return next; })}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900">
              <ChevronDown size={16} className={`transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
            </button>
            <button type="button" disabled={!canRevoke || !active || revoking !== null} onClick={() => void revoke(session)}
              aria-label={`Revoke ${session.deviceLabel || 'device'}`}
              className="rounded-lg border border-neutral-200 px-3 py-2 text-xs font-medium text-red-600 hover:border-red-200 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-40">
              {revoking === session.sessionId ? 'Revoking…' : 'Revoke'}
            </button>
          </div>
          {open && <div id={`${detailId}-${index}`} className="space-y-2 border-t border-neutral-100 bg-neutral-50 px-4 py-3 text-xs leading-5 text-neutral-500">
            <p className="break-all">{session.userEmail}</p>
            {session.userAgentSummary && <p>{session.userAgentSummary}</p>}
            <p>Paired {new Date(session.createdAt).toLocaleString()}</p>
            {session.lastAccessedAt && <p>Last active {new Date(session.lastAccessedAt).toLocaleString()}</p>}
            {session.status === 'revoked' && <p className="flex items-center gap-2"><ShieldOff size={14} />Pair again on this computer to restore access.</p>}
          </div>}
        </div>;
      })}
    </div>
  </section>;
}
