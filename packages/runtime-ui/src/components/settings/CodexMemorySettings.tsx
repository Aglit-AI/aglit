import { isMobileNativeRuntimeView, mobileNativeRuntimeBridge } from '../../api/private-native-runtime';
import { requestScopedRemoteJson } from '../../api/scoped-remote-request';
import { useAgentSettingsAction, useAgentSettingsDeviceId, type AgentMemoryView } from './agent-settings-action';
import { SharedCodexMemoryBrowser } from './SharedCodexMemoryBrowser';
import { useEffect, useState } from 'react';
import { CodexMemoryDocumentEditor } from './CodexMemoryDocumentEditor';

export function CodexMemorySettings({ employeeId, sharedOnly = false }: { employeeId: string; sharedOnly?: boolean }) {
  const agentSettingsAction = useAgentSettingsAction();
  const deviceId = useAgentSettingsDeviceId();
  const [view, setView] = useState<AgentMemoryView>();
  const [sharedMemorySupported, setSharedMemorySupported] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [sharing, setSharing] = useState(false);
  const [shareNotice, setShareNotice] = useState('');
  const [shared, setShared] = useState<boolean>();
  const [shareError, setShareError] = useState('');
  const memorySharing = isMobileNativeRuntimeView() ? mobileNativeRuntimeBridge()?.requestMemorySharing : undefined;
  const sharingState = isMobileNativeRuntimeView() ? mobileNativeRuntimeBridge()?.memorySharingState : undefined;
  useEffect(() => {
    let current = true; setShared(undefined); setShareError('');
    if(sharingState)void sharingState().then(value=>{if(current)setShared(value.shared);})
      .catch(()=>{if(current)setShareError('Couldn’t load memory sharing settings. Try again.');});
    return ()=>{current=false;};
  }, [employeeId, attempt, sharingState]);
  const requestSharing = async (enabled=true) => {
    if (!memorySharing || sharing) return;
    setSharing(true); setShareNotice(''); setShareError('');
    try {
      const result = await memorySharing(enabled);
      setShared(result.shared); setShareNotice(result.shared ? 'Memory sharing is enabled.' : 'Memory sharing is paused.');
    } catch { setShareError('Couldn’t share memories. Try again.'); }
    finally { setSharing(false); }
  };
  useEffect(() => {
    const controller = new AbortController();
    setView(undefined); setError(''); setSharedMemorySupported(false);
    const readAccess = agentSettingsAction('memories', employeeId);
    const readLocal = deviceId && !sharedOnly && !isMobileNativeRuntimeView()
      ? requestScopedRemoteJson<AgentMemoryView>(
        { deviceId }, `/agents/${encodeURIComponent(employeeId)}/codex-memories`, 'GET', undefined,
        { cache: 'no-store', signal: controller.signal, timeoutMs: 60000 },
      )
      : readAccess;
    void readAccess.then(value => {
      if (!controller.signal.aborted) setSharedMemorySupported(value.sharedMemorySupported === true);
    }).catch(() => {});
    void readLocal.then(value => { if (!controller.signal.aborted) setView(value); })
      .catch(() => { if (!controller.signal.aborted) setError('Couldn’t load Codex memories.'); });
    return () => controller.abort();
  }, [agentSettingsAction, employeeId, deviceId, sharedOnly, attempt]);
  if (sharedOnly) return <div className="space-y-4">
    {!view && !error && <p role="status" className="text-sm text-neutral-500">Loading shared memories…</p>}
    {error && <p role="alert" className="text-sm text-red-700">Couldn’t load shared memories. <button type="button" className="underline" onClick={() => setAttempt(value => value + 1)}>Try again</button></p>}
    {sharedMemorySupported && <SharedCodexMemoryBrowser key={employeeId} employeeId={employeeId} refresh={attempt} />}
  </div>;
  return <div className="space-y-4">
    <div className="flex items-center justify-between gap-3">
      <h3 className="text-sm font-semibold text-neutral-950">Codex memories</h3>
      <div className="flex items-center gap-3">
        {memorySharing && (sharingState ? <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={shared ?? true} disabled={sharing || shared === undefined}
            onChange={event=>void requestSharing(event.target.checked)} /> Share across devices
        </label> : <button type="button" disabled={sharing} className="text-xs underline disabled:opacity-50" onClick={() => void requestSharing()}>{sharing ? 'Sharing…' : 'Share across devices'}</button>)}
        <button type="button" className="text-xs underline" onClick={() => setAttempt(value => value + 1)}>Refresh</button>
      </div>
    </div>
    <p className="text-xs text-neutral-500">Memories saved by Codex on this computer. Edits are checked against the latest saved contents.</p>
    {shareNotice && <p role="status" className="text-xs text-neutral-500">{shareNotice}</p>}
    {shareError && <p role="alert" className="text-xs text-red-700">{shareError}</p>}
    {!view && !error && <p role="status" className="text-sm text-neutral-500">Loading Codex memories…</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error} <button type="button" className="underline" onClick={() => setAttempt(value => value + 1)}>Try again</button></p>}
    {view?.status === 'empty' && <p role="status" className="text-sm text-neutral-500">No memory summaries yet.</p>}
    {view?.status === 'unavailable' && <p role="status" className="text-sm text-neutral-500">This app version doesn’t support viewing native Codex memories yet.</p>}
    {view?.status === 'unsupported' && <p role="status" className="text-sm text-neutral-500">Codex memories are available when this computer uses Codex.</p>}
    {sharedMemorySupported && <SharedCodexMemoryBrowser key={employeeId} employeeId={employeeId} refresh={attempt} />}
    {view?.documents.map(document => <section key={document.name} className="space-y-2 rounded-xl border border-neutral-200 p-4">
      <CodexMemoryDocumentEditor key={document.name} employeeId={employeeId} name={document.name} text={document.text} onSaved={() => setAttempt(value => value + 1)} />
    </section>)}
  </div>;
}
