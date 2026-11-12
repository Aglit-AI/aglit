import { p1_systemTools } from '../../../generated/tool-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import { isMobileNativeRuntimeView } from '../../../api/private-native-runtime';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { Dialog } from '../../Dialog';
import { PhoneFolderSyncSettings } from '../../settings/PhoneFolderSyncSettings';
import { ProjectSyncStatus } from '../../settings/ProjectSyncStatus';
import { DevSwarmReview } from './DevSwarmReview';

const button = 'rounded-lg border border-neutral-200 px-3 py-2 text-xs text-neutral-900 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-neutral-500';
type Props = { employeeId: string; teamId?: string; teamName?: string; path: string; onClose(): void; onSaved(enabled: boolean): void };
export function ProjectSyncDialog(props: Props) {
  useEffect(() => {
    // The composer must release the keyboard before this full-page dialog opens.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }, []);
  if (isMobileNativeRuntimeView()) return <Dialog isOpen onClose={props.onClose} title="Status" maxWidth="lg"
    description="Projects sync automatically across your devices. Remove a project to stop syncing it.">
    <PhoneFolderSyncSettings employeeId={props.employeeId} folders={[]} sourceInventoryKnown={false} />
  </Dialog>;
  return <ConnectedProjectSyncDialog {...props} />;
}
function ConnectedProjectSyncDialog({ employeeId, teamId, path, onClose, onSaved }: Props) {
  const [settings, setSettings] = useState<RuntimeApi.FolderSyncSettings>();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [showReview, setShowReview] = useState(true);
  const showSyncStatus = useCallback(() => setShowReview(false), []);
  const [confirmRemoval,setConfirmRemoval]=useState(false);
  const lifetime = useRef(new AbortController());
  const load = useCallback(async (signal: AbortSignal) => {
    let result = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_FOLDER_SYNC, { input: { employeeId }, ...(teamId ? { query: { teamId } } : {}), signal });
    // Project selection also includes this owner's personal projects. Resolve
    // their actual scope rather than leaving a selected project without status.
    if (teamId && !signal.aborted && !result.account_error && !result.folders.some(value => value.local_path === path)) {
      result = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_FOLDER_SYNC, { input: { employeeId }, signal });
    }
    if (!signal.aborted) setSettings(result);
    return result;
  }, [employeeId, teamId, path]);
  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller;
    setBusy(true);
    void load(controller.signal).catch(() => { if (!controller.signal.aborted) setError('Couldn’t load project sync settings. Try again.'); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [load]);
  const folder = settings?.folders.find(value => value.local_path === path);
  const remove=async()=>{
    if(busy||!folder?.account_group_id)return;
    const signal=lifetime.current.signal;setBusy(true);setError('');
    try{
      const result=await p1_systemTools.system({action:'remove_project',employee_id:employeeId,project_id:folder.account_group_id,...(folder.team_id?{team_id:folder.team_id}:{})},'UI: Remove project',
        {employeeId,userInitiated:true,source:'user',userHidden:true,persistExecution:false});
      if(signal.aborted)return;if(!result.success)throw Error('Could not remove project.');
      window.dispatchEvent(new Event('aglit-projects-changed'));onSaved(false);onClose();
    }catch(failure){if(!signal.aborted)setError(failure instanceof Error?failure.message:'Could not remove project.');}
    finally{if(!signal.aborted)setBusy(false);}
  };
  const synchronize = async (resolve: boolean) => {
    if (busy) return;
    const signal = lifetime.current.signal;
    setBusy(true); setError('');
    try {
      const latest = await load(signal);
      if (signal.aborted) return;
      if (latest.account_error) throw Error(latest.account_error);
      const current = latest.folders.find(value => value.local_path === path);
      if (!current?.enabled) throw Error('Enable project sync before synchronizing.');
      const resolvePaths = resolve ? current.conflict_paths?.slice(0, 128) : undefined;
      if (resolve && !resolvePaths?.length) return;
      await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.RUN_AGENT_FOLDER_SYNC, {
        input: { employeeId, folder_id: current.id, ...(resolvePaths ? { resolve_paths: resolvePaths } : {}) },
        ...(current.team_id ? { query: { teamId: current.team_id } } : {}), signal,
      });
      await load(signal);
    } catch (failure) { if (!signal.aborted) setError(failure instanceof Error ? failure.message : 'Couldn’t synchronize this project.'); }
    finally { if (!signal.aborted) setBusy(false); }
  };
  if (!settings && !error) {
    return <Dialog isOpen onClose={onClose} title="Status" showHeaderIcon={false} maxWidth="3xl">
      <p role="status" className="text-xs text-neutral-600">Loading project…</p>
    </Dialog>;
  }
  if (showReview && folder?.enabled && folder.account_group_id) {
    return <DevSwarmReview employeeId={employeeId} teamId={folder.team_id} path={path}
      onClose={onClose} onUnavailable={showSyncStatus} />;
  }
  return <Dialog isOpen onClose={() => { if (!busy) onClose(); }} title="Status" maxWidth="lg"
    description="Registered projects sync automatically across this team’s devices. Remove a project to stop syncing it. File additions, edits and deletions sync both ways while your devices are connected and Aglit is running.">
    <div className="space-y-4 text-neutral-900" aria-busy={busy}>
      <p className="break-all text-xs text-neutral-600">{path}</p>
      {folder && <div className="flex flex-wrap items-center justify-between"><span className="text-xs">Sync status</span><ProjectSyncStatus name={folder.name} status={folder.status} message={folder.message} /></div>}
      {!!folder?.conflict_paths?.length && <p className="text-xs leading-5 text-amber-800">Concurrent versions remain in recovery. Review this computer’s project files, then resolve to use those versions across the synced project.</p>}
      {(error || settings?.account_error) && <p role="alert" className="text-xs text-red-700">{error || settings?.account_error}</p>}
      {confirmRemoval&&<div className="space-y-2 rounded-xl border border-neutral-200 p-3">
        <p className="text-xs">Remove this project from your account on all devices? Local files and recovery copies are retained.</p>
        <button type="button" className={button} disabled={busy} onClick={()=>void remove()}>Remove project from all devices</button>
        <button type="button" className={button} disabled={busy} onClick={()=>setConfirmRemoval(false)}>Cancel</button>
      </div>}
      <div className="flex flex-wrap gap-2">
        {folder?.account_group_id&&<button type="button" className={button} disabled={busy||!!settings?.account_error} onClick={()=>setConfirmRemoval(true)}>Remove project</button>}
        <button type="button" className={button} disabled={busy || !folder?.enabled || !!settings?.account_error} onClick={() => void synchronize(false)}>Sync now</button>
        {!!folder?.conflict_paths?.length && <button type="button" className={button} disabled={busy || !folder.enabled || !!settings?.account_error} onClick={() => void synchronize(true)}>Resolve using this computer’s files ({Math.min(128, folder.conflict_paths.length)})</button>}
        <button type="button" className={button} disabled={busy} onClick={() => { setBusy(true); setError(''); const signal = lifetime.current.signal; void load(signal).catch(() => { if (!signal.aborted) setError('Couldn’t refresh sync settings.'); }).finally(() => { if (!signal.aborted) setBusy(false); }); }}>Refresh status</button>
      </div>
    </div>
  </Dialog>;
}
