import { projectName } from './projectDirectory';
import { useProjectEmployeeIdentity } from './useProjectEmployeeIdentity';
import { useCallback, useEffect, useRef, useState } from 'react';
import { p1_systemTools } from '../../../generated/tool-client';

const key = (scope: string) => `aglit.new-chat.project:${scope}`;
const read = (scope: string): string | null => {
  try { return localStorage.getItem(key(scope)); } catch { return null; }
};
const readProjects = (scope: string): string[] => {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(key(scope) + ':projects') ?? '[]');
    const saved = Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 4096).slice(0, 20) : [];
    const selected = read(scope);
    return [...new Set([...(selected ? [selected] : []), ...saved])].slice(0, 20);
  } catch { const selected = read(scope); return selected ? [selected] : []; }
};
type SharedProject = {id:string;name:string;path:string;enabled:boolean};
const readValue=(scope:string,suffix:string):string|null=>{try{return localStorage.getItem(key(scope)+suffix);}catch{return null;}};
type ProjectContext = {employeeId?: string | null; deviceId?: string | null; teamId?: string};
export function useNewChatProjectDirectory(scope: string, context?: ProjectContext) {
  const [selection, setSelection] = useState<{scope:string;path:string|null;projects:string[];label?:string}>(() => ({scope,path:read(scope) ?? readProjects(scope)[0] ?? null,projects:readProjects(scope),label:readValue(scope,':name') ?? undefined}));
  const [failure, setFailure] = useState({scope,error:''});
  const revision = useRef(0), activeScope = useRef(scope);
  activeScope.current = scope;
  const writes = useRef(Promise.resolve());
  const catalog=useRef<{scope:string;projects:SharedProject[]}>({scope,projects:[]});
  const path = selection.scope === scope ? selection.path : read(scope) ?? readProjects(scope)[0] ?? null;
  const projects = selection.scope === scope ? selection.projects : readProjects(scope);
  const employeeId = useProjectEmployeeIdentity(context?.employeeId);
  const deviceId = context?.deviceId ?? undefined, teamId = context?.teamId;
  const persist = useCallback((next: string | null, projects: string[]) => {
    const selected=catalog.current.scope===scope?catalog.current.projects.find(project=>project.path===next):undefined;
    const label=selected?.name ?? (next ? projectName(next) : undefined);
    setSelection({scope,path:next,projects,label});
    try {
      if (next) localStorage.setItem(key(scope),next);
      else localStorage.removeItem(key(scope));
      if(selected) {localStorage.setItem(key(scope)+':id',selected.id);localStorage.setItem(key(scope)+':name',selected.name);}
      else {localStorage.removeItem(key(scope)+':id');localStorage.removeItem(key(scope)+':name');}
      localStorage.setItem(key(scope)+':projects',JSON.stringify(projects));
    } catch { /* Keep the current selection when browser storage is unavailable. */ }
  },[scope]);
  useEffect(() => {
    if (!employeeId) return;
    let current = true;
    const load = async () => {
      await writes.current;
      if (!current) return;
      const version = revision.current;
      try {
        const result = await p1_systemTools.system({action:'get_project_preferences',employee_id:employeeId,...(teamId?{team_id:teamId}:{})},'UI: Restore recent projects',
          {employeeId,deviceId,userInitiated:true,source:'user',userHidden:true,persistExecution:false});
        if (!current || version !== revision.current || activeScope.current !== scope) return;
        const data = result.data;
        if (!result.success || !data || !('projects' in data) || !Array.isArray(data.projects)) throw Error('Unable to restore shared project selection. Your local choice is retained.');
        const remote = data.projects.filter((value):value is string => typeof value === 'string' && value.length > 0 && value.length <= 4096);
        // A choice made in this UI belongs to this device. Other devices may
        // register projects, but must not replace this device's remembered choice.
        const shared:SharedProject[]='team_projects' in data && Array.isArray(data.team_projects)
          ? data.team_projects.filter((value):value is SharedProject=>!!value && typeof value.id==='string' && typeof value.name==='string' && typeof value.path==='string' && typeof value.enabled==='boolean') : [];
        catalog.current={scope,projects:shared};
        const local=read(scope), rememberedId=readValue(scope,':id');
        const remembered=shared.find(project=>project.enabled && (project.id===rememberedId || !rememberedId && !!local && local.includes(project.id)));
        const selected = remembered?.path ?? local ?? remote[0] ?? null;
        const projects = [...new Set([...(selected?[selected]:[]),...remote,...readProjects(scope)])];
        persist(selected,projects); setFailure({scope,error:''});
      } catch { if (current && version === revision.current) setFailure({scope,error:'Project selection is saved on this device. Sharing it is temporarily unavailable.'}); }
    };
    void load();
    const focus = () => {void load();};
    const visibility = () => { if (document.visibilityState !== 'hidden') void load(); };
    const refresh = setInterval(visibility,30000);
    window.addEventListener('focus',focus);
    document.addEventListener('visibilitychange',visibility);
    window.addEventListener('aglitMobileAppStateChange',visibility);
    return () => {current=false;clearInterval(refresh);window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',visibility);window.removeEventListener('aglitMobileAppStateChange',visibility);};
  },[scope,employeeId,deviceId,teamId,persist]);
  const select = useCallback((next: string) => {
    const version = ++revision.current;
    persist(next,[next,...readProjects(scope).filter(path=>path!==next)].slice(0,20));
    setFailure({scope,error:''});
    if (!employeeId) return;
    writes.current = writes.current.catch(()=>undefined).then(async()=>{
      if (activeScope.current !== scope) return;
      const result = await p1_systemTools.system({action:'select_project',employee_id:employeeId,...(teamId?{team_id:teamId}:{}),path:next},'UI: Remember selected project',
        {employeeId,deviceId,userInitiated:true,source:'user',userHidden:true,persistExecution:false});
      if (!result.success) throw Error('Unable to share selected project');
    }).catch(()=>{if(activeScope.current===scope && revision.current===version)setFailure({scope,error:'Project selection is saved on this device. Sharing it is temporarily unavailable.'});});
  },[scope,employeeId,deviceId,teamId,persist]);
  const label=selection.scope===scope?selection.label:readValue(scope,':name') ?? undefined;
  return [path,select,projects,failure.scope===scope?failure.error:'',label] as const;
}
