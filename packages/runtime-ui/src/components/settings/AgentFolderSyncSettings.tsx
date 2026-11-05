import { useCallback, useEffect, useRef, useState } from 'react';
import { RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';

type Folder = RuntimeApi.FolderSyncFolder;
type View = RuntimeApi.FolderSyncSettings;
const field = 'block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-950 disabled:opacity-50';
const button = 'rounded-xl border border-neutral-200 px-3 py-2 text-xs disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2';
const labels = { sharing: 'Connected', pending: 'Waiting for first sync', syncing: 'Syncing', current: 'Current', paused: 'Paused', conflict: 'Concurrent edits need resolution', limited: 'Transfer limit reached', blocked: 'Needs attention' };
const configuration = (folder: RuntimeApi.FolderSyncFolderView): Folder => ({
  id: folder.id, name: folder.name, role: folder.role, enabled: folder.enabled, excludes: folder.excludes,
  ...(folder.role === 'share' ? { path: folder.path } : { source: folder.source }),
});

export function AgentFolderSyncSettings({ agentId }: { agentId: string }) {
  const [view, setView] = useState<View>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [role, setRole] = useState<'share' | 'follow'>('follow');
  const [name, setName] = useState('');
  const [sourcePath, setSourcePath] = useState('');
  const [connection, setConnection] = useState('');
  const [exclusions, setExclusions] = useState('');
  const [folderExclusions, setFolderExclusions] = useState<Record<string, string>>({});
  const [sourceCodes, setSourceCodes] = useState<Record<string, string>>({});
  const pending = useRef<AbortController | null>(null);
  const load = useCallback(async (signal?: AbortSignal) => {
    const result = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_FOLDER_SYNC, { input: { agentId }, transport: 'http', signal });
    if (!signal?.aborted) setView(result);
    return result;
  }, [agentId]);
  useEffect(() => {
    setView(undefined); setError(undefined); setNotice(undefined); setFolderExclusions({}); setSourceCodes({});
    const controller = new AbortController(); pending.current = controller;
    setBusy(true);
    void load(controller.signal).catch(failure => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Couldn’t load synced folders.'); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => { controller.abort(); pending.current?.abort(); };
  }, [load]);
  const perform = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (busy) return;
    const controller = new AbortController(); pending.current = controller;
    setBusy(true); setError(undefined); setNotice(undefined);
    try { await action(controller.signal); }
    catch (failure) { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Couldn’t update synced folders.'); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  };
  const save = async (folders: Folder[], signal: AbortSignal) => {
    await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.CONFIGURE_AGENT_FOLDER_SYNC, { input: { agentId, folders }, transport: 'http', signal });
    const saved = await load(signal);
    if (!signal.aborted && JSON.stringify(saved.folders.map(configuration)) !== JSON.stringify(folders)) throw Error('Saved folders did not match. Refresh and try again.');
  };
  const add = () => perform(async signal => {
    let source: RuntimeApi.FolderSyncSource | undefined;
    if (role === 'follow') {
      try { source = JSON.parse(connection.trim()) as RuntimeApi.FolderSyncSource; }
      catch { throw Error('Paste connection details copied from the source agent’s Synced folders setting.'); }
    }
    const folder: Folder = { id: crypto.randomUUID(), name: name.trim(), role, enabled: true,
      excludes: exclusions.split('\n').map(line => line.trim()).filter(Boolean),
      ...(role === 'share' ? { path: sourcePath.trim() } : { source }),
    };
    await save([...(view?.folders ?? []).map(configuration), folder], signal);
    if (signal.aborted) return;
    setName(''); setSourcePath(''); setConnection(''); setExclusions(''); setNotice('Folder saved.');
  });
  return <div className="space-y-6 text-neutral-900">
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">Synced folders</h3>
      <p className="text-xs leading-5 text-neutral-600">Keep folders synchronized across computers. Every participant can make changes; updates flow both ways through Aglit’s existing encrypted connection. Synchronization runs inside Aglit.</p>
      <p className="text-xs leading-5 text-neutral-600">Dependencies, Git metadata, credentials and build outputs stay on each computer. Concurrent edits retain every version for explicit resolution.</p>
    </div>
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    {notice && <p role="status" className="text-xs text-neutral-600">{notice}</p>}
    {view && <ul className="divide-y divide-neutral-200">
      {view.folders.map(folder => <li key={folder.id} className="space-y-3 py-4 first:pt-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-semibold">{folder.name}</span>
          <span className={`text-xs ${folder.status === 'conflict' || folder.status === 'blocked' ? 'text-amber-800' : 'text-neutral-500'}`}>{labels[folder.status]}</span>
        </div>
        <p className="break-all text-xs text-neutral-600">{folder.local_path}</p>
        {folder.last_synced_at && <p className="text-xs text-neutral-500">Last checked {new Date(folder.last_synced_at).toLocaleString()}</p>}
        {folder.message && <p className="break-words text-xs text-amber-800">{folder.message}</p>}
        {folder.auth_challenge_id && <label className="block space-y-2 text-xs"><span>Security code shown on the source computer</span>
          <input type="password" inputMode="numeric" autoComplete="off" maxLength={12} value={sourceCodes[folder.id] ?? ''} disabled={busy}
            onChange={event => setSourceCodes(value => ({ ...value, [folder.id]: event.target.value }))} className={field} />
          <span className="block leading-5 text-neutral-500">Enter the existing Remote Access code, then choose Sync now. The code is used for this connection and is not saved.</span>
        </label>}
        {folder.console_url?.startsWith('https://') && <a href={folder.console_url} target="_blank" rel="noopener noreferrer" className="inline-block text-xs underline">Open source computer</a>}
        {folder.status === 'conflict' && <p className="text-xs leading-5 text-neutral-600">Concurrent versions are retained in recovery. Put the intended versions in this computer’s folder, then explicitly resolve those paths. Other files continue synchronizing.</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} disabled={busy} onClick={() => void perform(async signal => {
            await save(view.folders.map(configuration).map(value => value.id === folder.id ? { ...value, enabled: !value.enabled } : value), signal);
          })}>{folder.enabled ? 'Pause' : 'Resume'}</button>
          {<button type="button" className={button} disabled={busy || !folder.enabled} onClick={() => void perform(async signal => {
            const code = sourceCodes[folder.id]?.trim();
            if (code && !/^[0-9]{4,12}$/.test(code)) throw Error('Enter the numeric security code shown on the source computer.');
            try {
              await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.RUN_AGENT_FOLDER_SYNC, { input: { agentId, folder_id: folder.id,
                ...(code && folder.auth_challenge_id ? { source_authentication: { challenge_id: folder.auth_challenge_id, code } } : {}),
              }, transport: 'http', signal });
              await load(signal);
            } finally { if (!signal.aborted) setSourceCodes(value => ({ ...value, [folder.id]: '' })); }
          })}>Sync now</button>}
          {!!folder.conflict_paths?.length && <button type="button" className={button} disabled={busy || !folder.enabled} onClick={() => void perform(async signal => {
            await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.RUN_AGENT_FOLDER_SYNC, { input: { agentId, folder_id: folder.id, resolve_paths: folder.conflict_paths!.slice(0, 128) }, transport: 'http', signal });
            await load(signal);
          })}>Resolve using this computer’s files ({Math.min(128, folder.conflict_paths.length)})</button>}
          <button type="button" className={button} disabled={busy} onClick={() => void perform(async signal => {
            await save(view.folders.filter(value => value.id !== folder.id).map(configuration), signal);
            if (!signal.aborted) setNotice('Folder removed from synchronization. Local files were retained.');
          })}>Stop syncing</button>
        </div>
        <details className="text-xs">
          <summary className="cursor-pointer text-neutral-700">Additional exclusions</summary>
          <label className="mt-2 block space-y-2"><span>One pattern per line</span><textarea rows={3} maxLength={12800} disabled={busy}
            value={folderExclusions[folder.id] ?? folder.excludes.join('\n')}
            onChange={event => setFolderExclusions(value => ({ ...value, [folder.id]: event.target.value }))} className={field} /></label>
          <button type="button" className={`${button} mt-2`} disabled={busy || folderExclusions[folder.id] === undefined} onClick={() => void perform(async signal => {
            const excludes = (folderExclusions[folder.id] ?? '').split('\n').map(line => line.trim()).filter(Boolean);
            await save(view.folders.map(configuration).map(value => value.id === folder.id ? { ...value, excludes } : value), signal);
            if (!signal.aborted) setFolderExclusions(value => { const next = { ...value }; delete next[folder.id]; return next; });
          })}>Save exclusions</button>
        </details>
        {folder.connection && <details className="text-xs">
          <summary className="cursor-pointer text-neutral-700">Connect another employee</summary>
          <p className="mt-2 leading-5 text-neutral-600">Copy these connection details into another employee’s Synced folders setting to join the same bidirectional group. Both computers must already be authorized on the same account.</p>
          <textarea aria-label={`Connection details for ${folder.name}`} readOnly value={JSON.stringify(folder.connection)} rows={4} className={`${field} mt-2 text-xs`} />
          <button type="button" className={`${button} mt-2`} onClick={() => void navigator.clipboard.writeText(JSON.stringify(folder.connection)).then(() => setNotice('Connection details copied.')).catch(() => setError('Select and copy the connection details above.'))}>Copy connection details</button>
        </details>}
      </li>)}
    </ul>}
    {view && view.folders.length < 16 && <form className="space-y-4 border-t border-neutral-200 pt-5" onSubmit={event => { event.preventDefault(); void add(); }}>
      <h4 className="text-sm font-semibold">Add folder</h4>
      <label className="block space-y-2 text-xs"><span>Use this folder to</span>
        <select value={role} disabled={busy} className={field} onChange={event => setRole(event.target.value as 'share' | 'follow')}>
          <option value="follow">Join an existing sync group</option><option value="share">Start a group with an existing folder</option>
        </select>
      </label>
      <label className="block space-y-2 text-xs"><span>Name</span><input required maxLength={100} value={name} disabled={busy} onChange={event => setName(event.target.value)} className={field} /></label>
      {role === 'share' ? <label className="block space-y-2 text-xs"><span>Existing folder path</span><input required maxLength={4096} value={sourcePath} disabled={busy} onChange={event => setSourcePath(event.target.value)} className={field} /><span className="block leading-5 text-neutral-500">Use the full path on this computer. Existing source folders stay in place.</span></label>
        : <label className="block space-y-2 text-xs"><span>Peer connection</span><textarea required value={connection} disabled={busy} rows={4} maxLength={2048} onChange={event => setConnection(event.target.value)} className={field} /><span className="block leading-5 text-neutral-500">Paste details from any participant’s Synced folders setting. This computer’s writable folder is created under the employee’s folder-sync directory.</span></label>}
      <label className="block space-y-2 text-xs"><span>Additional exclusions, one per line</span><textarea value={exclusions} disabled={busy} rows={3} maxLength={12800} onChange={event => setExclusions(event.target.value)} className={field} /></label>
      <button type="submit" className={`${button} bg-black text-white`} disabled={busy || !name.trim() || !(role === 'share' ? sourcePath.trim() : connection.trim())}>{busy ? 'Saving…' : 'Add folder'}</button>
    </form>}
    <button type="button" className={button} disabled={busy} onClick={() => void perform(async signal => { await load(signal); })}>Refresh status</button>
    <p className="text-xs leading-5 text-neutral-500">Sync uses embedded Automerge, with no separate process or listening port. The runtime shares a 1 MiB/s pace and 512 MiB daily payload limit, with 16 MiB per peer pass. Files over 16 MiB are refused. Document history and recovery are bounded. This is a live working copy, not an atomic build snapshot.</p>
  </div>;
}
