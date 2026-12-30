import React from 'react';
import { executeTool, toolErrorMessage } from '../../hooks/useToolsAPI';

type Scope = { employeeId?: string; deviceId?: string; agentName?: string };
type Group = { id:string; employeeId?:string; limit?:number; inUse:number };
type Row = {
  task_id:string; status:string; ticket_id?:string; employee_id:string; device_id:string; name:string;
  teamConcurrencyId?:string; employeeConcurrencyId?:string; run_state?:string; run_reason?:string;
};
type Page = {groups?:Group[]; tasks:Row[]; partial:boolean; next_cursor?:string; unavailable_owners?:{employee_name?:string}[]};
type Assignment = {teamConcurrencyId?:string|null; employeeConcurrencyId?:string|null};
const field = 'rounded border border-neutral-500/40 bg-transparent px-2 py-1 min-w-0 max-w-full';
const button = field + ' hover:bg-neutral-500/10 disabled:opacity-50';
const key = (g:Group) => JSON.stringify([g.employeeId,g.id]);
const capacity = (n?:number) => n === 0 ? '0 (paused)' : n ?? 'Unlimited';

export function TaskConcurrency({source, employees, save}:{
  source:Scope; employees?:Scope[]; save:(row:Row, values:Assignment)=>Promise<void>;
}) {
  const [groups,setGroups] = React.useState<Group[]>([]);
  const [selected,setSelected] = React.useState('');
  const [rows,setRows] = React.useState<Row[]>([]);
  const [notice,setNotice] = React.useState('');
  const [partial,setPartial] = React.useState('');
  const [busy,setBusy] = React.useState(false);
  const [search,setSearch] = React.useState('');
  const [cursor,setCursor] = React.useState<string>();
  const [loaded,setLoaded] = React.useState(false);
  const [owner,setOwner] = React.useState('');
  const [id,setId] = React.useState('');
  const [limit,setLimit] = React.useState('');
  const active = groups.find(g=>key(g)===selected);
  const name = (employee?:string) => employee ? employees?.find(e=>e.employeeId===employee)?.agentName || employee : 'Team';
  async function perform(work:()=>Promise<void>) {
    setBusy(true);
    setNotice('');
    try { await work(); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Task settings unavailable'); }
    finally { setBusy(false); }
  }
  async function read(args:Record<string,unknown>) {
    const result = await executeTool({toolName:'p1_employee',args:{action:'list_tasks',...args},
      employeeId:source.employeeId,deviceId:source.deviceId,x_aglit_ai_tool_reason:'Inspect task concurrency'});
    if (!result.success || !result.data) throw Error(toolErrorMessage(result.error) || 'Unable to load task capacity');
    return result.data as unknown as Page;
  }
  async function refresh() {
    const next:Group[]=[];
    let after:string|undefined;
    do {
      const page = await read({groups_only:true,...(after ? {cursor:after} : {})});
      if (!page.groups) throw Error('Update this computer to inspect concurrency.');
      next.push(...page.groups);
      after=page.next_cursor;
    } while (after);
    setGroups(next);
  }
  function reset() {
    setRows([]); setLoaded(false); setPartial(''); setCursor(undefined);
  }
  async function inspect(after?:string) {
    if (!after) reset();
    await refresh();
    const page = await read({limit:100,...(after ? {cursor:after} : {}),...(search.trim()?{search:search.trim()}:{}),
      ...(active?.employeeId ? {employee_id:active.employeeId,employeeConcurrencyId:active.id} :
        active ? {teamConcurrencyId:active.id} : {})});
    if (page.partial) setPartial('Partial results. Unavailable employees may need an update. '+
      (page.unavailable_owners || []).map(e=>e.employee_name).join(', '));
    setRows(prev=>after ? prev.concat(page.tasks) : page.tasks);
    setCursor(page.next_cursor);
    setLoaded(true);
  }
  async function resize(value?:number) {
    if (!id.trim() || (value !== undefined && (!Number.isSafeInteger(value) || value<0))) throw Error('Enter a group ID and a valid limit.');
    const result = await executeTool({toolName:'p1_employee', args:{action:'resize_group',id:id.trim(),...(value !== undefined ? {limit:value} : {}),...(value === 0 ? {zero_is_paused:true} : {}),...(owner?{owner}:{})},
      employeeId:source.employeeId,deviceId:source.deviceId,x_aglit_ai_tool_reason:'Set task group capacity'});
    if (!result.success) throw Error(toolErrorMessage(result.error) || 'Could not change limit. Team administrator access required.');
    reset(); await refresh();
    setSelected(JSON.stringify([owner || undefined,id.trim()]));
    setLimit(value !== undefined ? String(value) : '');
    setNotice('Saved '+name(owner)+' / '+id.trim()+' · '+capacity(value));
  }
  return <details className="shrink-0 max-h-[48vh] overflow-y-auto px-4 py-2 text-sm border-b border-neutral-500/20"
    onToggle={e=>{if(e.currentTarget.open) void perform(refresh);}}>
    <summary className="cursor-pointer font-medium">Concurrency</summary>
    <fieldset disabled={busy} className="space-y-3 min-w-0 py-3">
      <div className="flex flex-wrap gap-2 items-center">
        <select className={field} aria-label="Concurrency group" value={selected} onChange={e=>{
          const g=groups.find(item=>key(item)===e.target.value);
          setSelected(e.target.value); setId(g?.id || ''); setOwner(g?.employeeId || '');
          setLimit(g?.limit !== undefined ? String(g.limit) : ''); reset(); setSearch('');
        }}>
          <option value="">All tasks / new group</option>
          {groups.map(g=><option key={key(g)} value={key(g)}>{name(g.employeeId)} / {g.id} · {g.inUse} in use · {capacity(g.limit)}</option>)}
        </select>
        <input className={field} placeholder="Task ID or name" aria-label="Search tasks" value={search} onChange={e=>{reset();setSearch(e.target.value);}}/>
        <button type="button" className={button} onClick={()=>void perform(()=>inspect())}>Inspect tasks</button>
      </div>
      <form className="flex flex-wrap gap-2 items-center" onSubmit={e=>{e.preventDefault();void perform(()=>resize(Number(limit)));}}>
        <select className={field} aria-label="Limit scope" value={owner} onChange={e=>setOwner(e.target.value)}>
          <option value="">Team</option>
          {Array.from(new Set([...(employees || []).map(e=>e.employeeId),source.employeeId,...groups.map(g=>g.employeeId)]))
            .map(v=>v ? <option key={v} value={v}>{name(v)}</option> : null)}
        </select>
        <input className={field} required aria-label="Group ID" placeholder="Group ID" value={id} onChange={e=>setId(e.target.value)}/>
        <input className={field+' w-28'} required aria-label="Limit" placeholder="Limit" type="number" min="0" value={limit} onChange={e=>setLimit(e.target.value)}/>
        <button className={button}>Set limit</button>
        <button type="button" disabled={!id.trim()} className={button} onClick={()=>void perform(()=>resize())}>Clear limit</button>
      </form>
      <p>Both groups need space. Blank assignment fields remove that group on save. Running work keeps its slots.</p>
      {loaded && <p>{rows.length} matching tasks · {rows.filter(r=>r.status==='active' && r.run_state==='paused' && r.run_reason?.startsWith('Waiting for concurrency capacity')).length} queued for capacity{cursor?' on loaded pages':''}</p>}
      {partial && <p role="status">{partial}</p>}
      {rows.map(row=>{
        const matched = groups.filter(g=>g.employeeId ? g.employeeId===row.employee_id && g.id===row.employeeConcurrencyId : g.id===row.teamConcurrencyId);
        const unknown = matched.length < Number(!!row.teamConcurrencyId)+Number(!!row.employeeConcurrencyId);
        const effective = Math.min(...matched.map(g=>g.limit ?? Infinity));
        return <form key={JSON.stringify([row.employee_id,row.task_id,row.teamConcurrencyId,row.employeeConcurrencyId])}
          className="border-t border-neutral-500/20 pt-2 space-y-1" onSubmit={e=>{
            e.preventDefault();
            const data=new FormData(e.currentTarget);
            const updates:Assignment={};
            for(const k of ['teamConcurrencyId','employeeConcurrencyId'] as const) {
              const next=String(data.get(k)).trim() || null;
              if(next!==(row[k] || null)) updates[k]=next;
            }
            if(Object.keys(updates).length) void perform(async()=>{await save(row,updates); await inspect();});
          }}>
          <strong>{row.ticket_id || row.task_id} · {row.name}</strong>
          <p>{name(row.employee_id)} · {row.status==='draft'?'Backlog':row.status}
            {row.status==='active' && <> · {row.run_state || 'Idle'} {row.run_reason}</>}</p>
          <p>Effective limit {unknown?'unknown':Number.isFinite(effective)?effective:'unlimited'}
            {matched.map(g=><span key={key(g)}> · {g.employeeId?'Employee':'Team'} {g.id} ({g.inUse} of {capacity(g.limit)})</span>)}</p>
          <div className="flex flex-wrap gap-2">
            <input className={field} aria-label="Team group" name="teamConcurrencyId" placeholder="Team group" defaultValue={row.teamConcurrencyId}/>
            <input className={field} aria-label="Employee group" name="employeeConcurrencyId" placeholder="Employee group" defaultValue={row.employeeConcurrencyId}/>
            <button className={button}>Save assignment</button>
          </div>
        </form>;
      })}
      {cursor && <button type="button" className={button} onClick={()=>void perform(()=>inspect(cursor))}>Load more tasks</button>}
    </fieldset>
    <p role="status">{busy?'Working…':notice}</p>
  </details>;
}
