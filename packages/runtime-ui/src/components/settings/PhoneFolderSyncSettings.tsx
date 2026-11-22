import { useState } from 'react';
import type { RuntimeApi } from '@aglit-ai/types';
import { isMobileNativeRuntimeView, mobileNativeRuntimeEmployeeId } from '../../api/private-native-runtime';
import { p1_systemTools } from '../../generated/tool-client';

export function PhoneFolderSyncSettings({ employeeId, folders }: { employeeId:string; folders:RuntimeApi.FolderSyncFolderView[] }) {
  const [selected,setSelected] = useState<string>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  if (!isMobileNativeRuntimeView() || mobileNativeRuntimeEmployeeId() !== employeeId) return null;
  const remove = async (projectId:string, teamId?:string) => {
    setBusy(true);
    setError('');
    try {
      const result = await p1_systemTools.system({action:'remove_project',employee_id:employeeId,project_id:projectId,team_id:teamId},
        'Remove shared project',{employeeId,userInitiated:true,source:'user',userHidden:true,persistExecution:false});
      if (!result.success) throw Error('Could not remove the project');
      setSelected(undefined);
      window.dispatchEvent(new Event('aglit-projects-changed'));
      window.dispatchEvent(new Event('aglit-native-projects-changed'));
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Project removal failed'); }
    finally { setBusy(false); }
  };
  return <section className="space-y-3 border-t border-neutral-200 pt-5" aria-label="Shared projects on this phone">
    <h4 className="text-sm font-semibold">Shared projects on this phone</h4>
    <p className="text-xs">Open a shared project in Files while its source computer is online. Edits save directly to that computer.</p>
    {folders.filter(folder=>folder.account_group_id).map(folder=><div key={folder.id} className="space-y-2 text-xs">
      <span>{folder.name}</span>{' '}
      {selected === folder.account_group_id ? <>
        <p>Remove this project from your account on all devices?</p>
        <button disabled={busy} onClick={()=>void remove(folder.account_group_id!,folder.team_id)}>Remove from all devices</button>{' '}
        <button disabled={busy} onClick={()=>setSelected(undefined)}>Cancel</button>
      </> : <button disabled={busy} onClick={()=>setSelected(folder.account_group_id)}>Remove project</button>}
    </div>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}
