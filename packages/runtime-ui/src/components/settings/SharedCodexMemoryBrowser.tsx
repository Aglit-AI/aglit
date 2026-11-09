import { useEffect, useRef, useState } from 'react';
import { useAgentSettingsDeviceId, useSharedMemoryAction, type SharedMemoryResult } from './agent-settings-action';

/** Search and read only: originating paths come from the existing account backend. */
export function SharedCodexMemoryBrowser({employeeId,refresh}:{employeeId:string;refresh:number}) {
  const request=useSharedMemoryAction(),deviceId=useAgentSettingsDeviceId();
  const [query,setQuery]=useState(''),[result,setResult]=useState<SharedMemoryResult>();
  const [document,setDocument]=useState<SharedMemoryResult>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const epoch=useRef(0);
  useEffect(()=>{epoch.current++;setResult(undefined);setDocument(undefined);setError('');setBusy(false);
    return ()=>{epoch.current++;};},[employeeId,deviceId,refresh]);
  async function search() {
    if(!query.trim()||busy)return;
    const current=++epoch.current;setBusy(true);setError('');setDocument(undefined);
    try {
      const view=await request(employeeId,{memory_query:query.trim()});
      if(!view.sharedMemorySupported||!Array.isArray(view.shared?.matches))throw Error('Shared memory search unavailable');
      if(current===epoch.current)setResult(view.shared);
    }catch{if(current===epoch.current)setError('Couldn’t search shared memories. Try again.');}
    finally{if(current===epoch.current)setBusy(false);}
  }
  async function read(path:string) {
    if(busy||!result?.matches?.some(match=>match.path===path))return;
    const current=++epoch.current;setBusy(true);setError('');
    try {
      const view=await request(employeeId,{memory_path:path});
      if(view.shared?.path!==path||typeof view.shared.content!=='string')throw Error('Shared memory read unavailable');
      if(current===epoch.current)setDocument(view.shared);
    }catch{if(current===epoch.current)setError('Couldn’t read this memory. Its source may be offline.');}
    finally{if(current===epoch.current)setBusy(false);}
  }
  const matches=Array.from(new Map((result?.matches??[]).map(match=>[match.path,match])).values());
  return <section className="space-y-3 rounded-xl border border-neutral-200 p-4" aria-label="Shared memories">
    <h4 className="text-sm font-semibold">Shared memories</h4>
    <p className="text-xs text-neutral-500">Search Codex memories across your signed-in devices. Shared documents are read-only.</p>
    <form className="flex gap-2" onSubmit={event=>{event.preventDefault();void search();}}>
      <input aria-label="Search shared memories" value={query} maxLength={4096} onChange={event=>setQuery(event.target.value)}
        placeholder="Search memories" className="min-w-0 flex-1 rounded-lg border border-neutral-200 px-3 py-2 text-base" />
      <button type="submit" disabled={busy||!query.trim()} className="text-sm underline disabled:opacity-50">{busy?'Loading…':'Search'}</button>
    </form>
    {error&&<p role="alert" className="text-xs text-red-700">{error}</p>}
    {result?.partial&&<p role="status" className="text-xs text-neutral-500">Some devices couldn’t be reached. These results may be incomplete.</p>}
    {result?.truncated&&<p role="status" className="text-xs text-neutral-500">More matches are available. Try a more specific search.</p>}
    {result&&!matches.length&&<p role="status" className="text-sm text-neutral-500">No matching shared memories were found on the devices reached.</p>}
    <ul className="space-y-2">{matches.map(match=><li key={match.path} className="space-y-1">
      <button type="button" disabled={busy} onClick={()=>void read(match.path)} className="break-all text-left text-sm underline">{match.path.split('/').slice(-1)[0]}</button>
      <p className="break-all text-xs text-neutral-500">Source: {match.path}</p>
      <p className="whitespace-pre-wrap text-sm">{match.content}</p>
    </li>)}</ul>
    {document&&<article className="space-y-2 border-t border-neutral-200 pt-3" aria-label="Shared memory document">
      <p className="break-all text-xs text-neutral-500">Source: {document.path}</p>
      <pre className="whitespace-pre-wrap break-words font-sans text-sm">{document.content}</pre>
      {document.truncated&&<p className="text-xs text-neutral-500">This preview is truncated.</p>}
    </article>}
  </section>;
}
