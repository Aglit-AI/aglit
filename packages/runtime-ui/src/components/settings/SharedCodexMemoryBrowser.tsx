import { useEffect, useRef, useState } from 'react';
import { MarkdownRenderer } from '../MarkdownRenderer';
import { useAgentSettingsDeviceId, useSharedMemoryAction, type SharedMemoryResult } from './agent-settings-action';

const PAGE_SIZE = 10;
function readableTitle(path: string, content: string) {
  const heading = /^#{1,3}\s+(.+)$/m.exec(content)?.[1];
  const raw = heading || path.split('/').at(-1)?.replace(/\.md$/i, '') || '';
  const title = raw.replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '')
    .replace(/\b[0-9a-f]{8,64}\b/gi, '').replace(/^\d{4}-\d{2}-\d{2}(?:T[\d:-]+Z?)?[-_ ]*/, '')
    .replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return title ? title[0].toUpperCase() + title.slice(1, 100) : 'Shared memory';
}

/** Search and read only: originating paths come from the existing account backend. */
export function SharedCodexMemoryBrowser({employeeId,refresh}:{employeeId:string;refresh:number}) {
  const request=useSharedMemoryAction(),deviceId=useAgentSettingsDeviceId();
  const [query,setQuery]=useState(''),[result,setResult]=useState<SharedMemoryResult>();
  const [document,setDocument]=useState<SharedMemoryResult>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const epoch=useRef(0);
  const [page,setPage]=useState(0);
  useEffect(()=>{epoch.current++;setPage(0);setResult(undefined);setDocument(undefined);setError('');setBusy(false);
    return ()=>{epoch.current++;};},[employeeId,deviceId,refresh]);
  async function search() {
    if(!query.trim()||busy)return;
    const current=++epoch.current;setBusy(true);setError('');setDocument(undefined);setPage(0);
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
  const pageCount=Math.max(1,Math.ceil(matches.length/PAGE_SIZE)),currentPage=Math.min(page,pageCount-1);
  const visible=matches.slice(currentPage*PAGE_SIZE,(currentPage+1)*PAGE_SIZE);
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
    {result?.truncated&&<p role="status" className="text-xs text-neutral-500">This search reached its result limit. Refine your search to find other memories.</p>}
    {result&&!matches.length&&<p role="status" className="text-sm text-neutral-500">No matching shared memories were found on the devices reached.</p>}
    <ul className="space-y-2">{visible.map(match=><li key={match.path} className="space-y-1">
      <button type="button" disabled={busy} onClick={()=>void read(match.path)} className="break-all text-left text-sm underline">{readableTitle(match.path,match.content)}</button>
      <p className="whitespace-pre-wrap text-sm">{match.content.replace(/^#{1,6}\s+/gm,'').replace(/\s+/g,' ').slice(0,220)}{match.content.length>220?'…':''}</p>
    </li>)}</ul>
    {matches.length>0&&<nav aria-label="Shared memory result pages" className="flex items-center justify-between gap-3 text-sm">
      <button type="button" disabled={busy||currentPage===0} onClick={()=>{setPage(currentPage-1);setDocument(undefined);}} className="underline disabled:opacity-40">Previous</button>
      <span role="status">{currentPage*PAGE_SIZE+1}–{Math.min((currentPage+1)*PAGE_SIZE,matches.length)} of {matches.length} memories · Page {currentPage+1} of {pageCount}</span>
      <button type="button" disabled={busy||currentPage+1>=pageCount} onClick={()=>{setPage(currentPage+1);setDocument(undefined);}} className="underline disabled:opacity-40">Next</button>
    </nav>}
    {document&&<article className="space-y-2 border-t border-neutral-200 pt-3" aria-label="Shared memory document">
      <h5 className="text-sm font-semibold">{readableTitle(document.path??'',document.content??'')}</h5>
      <MarkdownRenderer content={document.content??''} className="break-words text-sm" />
      {document.truncated&&<p className="text-xs text-neutral-500">This preview is truncated.</p>}
    </article>}
  </section>;
}
