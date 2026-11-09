import { folderSyncNeedsSpace, folderSyncSpaceWarning } from './folderSyncSettings';
import { p1_systemTools } from '../../generated/tool-client';
import { useEffect, useState } from 'react';
import { isMobileNativeRuntimeView, mobileNativeRuntimeEmployeeId } from '../../api/private-native-runtime';
import type { RuntimeApi } from '@aglit-ai/types';
import { phoneFolderSync, phoneSyncAvailable, subscribePhoneSync, type PhoneSyncChange } from '../../services/mobile-folder-sync';
const button = 'min-h-11 rounded-xl border border-neutral-200 px-3 py-2 text-xs disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2';
export function PhoneFolderSyncSettings({ employeeId, folders, sourceInventoryKnown = true }: { employeeId: string; folders: RuntimeApi.FolderSyncFolderView[]; sourceInventoryKnown?: boolean }) {
  const [available, setAvailable] = useState(phoneSyncAvailable);
  const [phone, setPhone] = useState<RuntimeApi.FolderSyncFolderView[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [confirmRemoval,setConfirmRemoval]=useState<string|null>(null);
  const load = async () => { setPhone(await (await phoneFolderSync()).list(employeeId)); setError(''); };
  useEffect(() => {
    let alive = true;
    const refresh = (change?: PhoneSyncChange) => { if (alive && change?.employeeId === employeeId) { setPhone(change.folders); setError(''); return; } if (alive && phoneSyncAvailable()) void phoneFolderSync().then(service => service.list(employeeId)).then(value => { if (alive) { setPhone(value); setError(''); } }).catch(failure => { if (alive) setError(failure instanceof Error ? failure.message : 'Couldn’t load phone copies. Try again.'); }); };
    const bridgeChanged = () => { setAvailable(phoneSyncAvailable()); refresh(); };
    const unsubscribe = subscribePhoneSync(refresh); refresh();
    window.addEventListener('aglit-mobile-computers-changed', bridgeChanged);
    return () => { alive = false; unsubscribe(); window.removeEventListener('aglit-mobile-computers-changed', bridgeChanged); };
  }, [employeeId]);
  if (!available) return null;
  const perform = async (action: () => Promise<void | RuntimeApi.FolderSyncFolderView[]>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { const result = await action(); if (Array.isArray(result)) setPhone(result); else await load(); } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not synchronize phone files'); }
    finally { setBusy(false); }
  };
  const matches = (local: RuntimeApi.FolderSyncFolderView, source: RuntimeApi.FolderSyncFolderView) => Boolean(source.connection && local.source &&
    source.connection.device_id === local.source.device_id && source.connection.employee_id === local.source.employee_id &&
    source.connection.folder_id === local.source.folder_id && source.connection.identity_fingerprint === local.source.identity_fingerprint && source.team_id === local.team_id);
  const rows = [
    ...folders.map(source => ({ source: source as RuntimeApi.FolderSyncFolderView | undefined, local: phone.find(item => matches(item, source)) })),
    ...phone.filter(local => !folders.some(source => matches(local, source))).map(local => ({ source: undefined, local })),
  ];
  return <section className="space-y-3 border-t border-neutral-200 pt-5" aria-label="Phone file synchronization" data-native-employee-matches={isMobileNativeRuntimeView() ? employeeId === mobileNativeRuntimeEmployeeId() : undefined}>
    <h4 className="text-sm font-semibold">Files on this phone</h4>
    <p className="text-xs leading-5 text-neutral-600">Keep a writable offline copy in Files → aglit-ai. Edits sync with your other computers while Aglit is active and connected. Temporary failures retry automatically while Aglit is active and connected. Each account keeps its own copies.</p>
    {error && <div className="space-y-2"><p role="alert" className="text-xs text-red-700">{error}</p>
      <button type="button" className={button} disabled={busy} onClick={() => void perform(load)}>Retry</button></div>}
    {rows.map(({ source, local }) => {
      const folder = source ?? { id: local!.id, name: local!.name, enabled: false };
      const projectId=source?.account_group_id??local?.account_group_id;
      return <div key={folder.id} className="space-y-2 py-2">
        <p className="text-xs font-semibold">{folder.name}</p>
        {sourceInventoryKnown && !source && <p className="text-xs text-neutral-600">This computer is not currently sharing this folder. Its phone copy is retained.</p>}
        {local && folderSyncNeedsSpace(local.message) && <p role="alert" className="text-xs text-amber-800">{folderSyncSpaceWarning}</p>}
        {local && <><p role="status" className="text-xs text-neutral-600">{local.status === 'current' ? 'Available offline' : local.status === 'paused' ? 'Paused on this phone' : local.status === 'conflict' ? 'Concurrent edits need resolution' : local.message || 'Waiting to synchronize'}</p>
          <p className="break-all text-xs text-neutral-500">Files → aglit-ai → {folder.name}</p></>}
        {!local && <p role="status" className="text-xs text-neutral-600">Preparing project...</p>}
        <div className="flex flex-wrap gap-2">
          {!local ? <button type="button" className={button} disabled={busy || !folder.enabled || !source?.connection} onClick={() => void perform(async () => { await (await phoneFolderSync()).add(employeeId, source!); })}>Retry sync</button> : <>
            <button type="button" className={button} disabled={busy || !local.enabled || (sourceInventoryKnown && !folder.enabled)} onClick={() => void perform(async () => { await (await phoneFolderSync()).run(); })}>Sync phone now</button>
            {!!local.conflict_paths?.length && <button type="button" className={button} disabled={busy || !local.enabled} onClick={() => void perform(async () => { await (await phoneFolderSync()).resolve(employeeId, local.id, local.conflict_paths!); })}>Resolve using this phone’s files</button>}
          </>}
          {projectId && <button type="button" className={button} disabled={busy} onClick={()=>setConfirmRemoval(projectId)}>Remove project</button>}
        </div>
        {projectId&&confirmRemoval===projectId&&<div className="space-y-2 rounded-xl border border-neutral-200 p-3">
          <p className="text-xs">Remove this project from your account on all devices? Local files and recovery copies are retained.</p>
          <button type="button" className={button} disabled={busy} onClick={()=>void perform(async()=>{
            const targetEmployee=isMobileNativeRuntimeView()?mobileNativeRuntimeEmployeeId():employeeId;
            if(!targetEmployee)throw Error('Original project employee unavailable');
            const result=await p1_systemTools.system({action:'remove_project',employee_id:targetEmployee,project_id:projectId,...((source?.team_id??local?.team_id)?{team_id:source?.team_id??local?.team_id}:{})},'UI: Remove project',
              {employeeId:targetEmployee,userInitiated:true,source:'user',userHidden:true,persistExecution:false});
            if(!result.success)throw Error('Could not remove project.');
            setConfirmRemoval(null);window.dispatchEvent(new Event('aglit-projects-changed'));
            const service=await phoneFolderSync();await service.run();return service.list(employeeId);
          })}>Remove project from all devices</button>
          <button type="button" className={button} disabled={busy} onClick={()=>setConfirmRemoval(null)}>Cancel</button>
        </div>}
      </div>;
    })}
    <p className="text-xs leading-5 text-neutral-500">Registered projects sync automatically across your devices. Remove a project to stop syncing it.</p>
  </section>;
}
