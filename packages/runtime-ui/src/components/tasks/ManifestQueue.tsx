import React from 'react';
import {executeTool,toolErrorMessage} from '../../hooks/useToolsAPI';

type Page={batch:string;mode:string;canRunOne?:boolean;offset:number;reason?:string;items?:{
  n:number;line:number;state:string;owner?:string;task?:string;reason?:string
}[]}&Partial<Record<typeof counts[number],number>>;
const counts=['queued','dispatched','running','blocked','terminal','duplicate','rejected'] as const;
const field='rounded border border-neutral-500/40 bg-transparent px-2 py-1 min-w-0 max-w-full';
const button=field+' hover:bg-neutral-500/10 disabled:opacity-50';

export function ManifestQueue({source}:{source:{employeeId?:string;deviceId?:string}}){
  const [batch,setBatch]=React.useState('');
  const [file,setFile]=React.useState<File>();
  const [session,setSession]=React.useState('');
  const [filter,setFilter]=React.useState('');
  const [page,setPage]=React.useState<Page>();
  const [busy,setBusy]=React.useState(false);
  const [error,setError]=React.useState('');
  async function send(op:'append'|'seal'|'page'|'start'|'once'|'pause',fields:Record<string,unknown>={}){
    const result=await executeTool({toolName:'p1_employee',employeeId:source.employeeId,deviceId:source.deviceId,
      ...(op==='start'||op==='once'?{sessionId:session}:{}),args:{action:'task_queue',batch,op,...fields},
      x_aglit_ai_tool_reason:'Manage task queue on the registered project source'});
    if(!result.success||!result.data)throw Error(toolErrorMessage(result.error)||'Queue unavailable');
    const data=result.data as unknown as Page;
    if(data.batch!==batch||!data.mode)throw Error('Queue checkpoint unavailable');
    setPage(data);
    return data;
  }
  async function upload(input:File){
    const reader=input.stream().getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
    let buffer='',header='',offset=0,size=0,lines:string[]=[];
    async function flush(){
      if(!lines.length)return;
      const data=await send('append',{header,offset,chunk:lines.join('\n')});
      if(data.offset<offset+lines.length)throw Error('Unconfirmed checkpoint');
      offset+=lines.length;lines=[];size=0;
    }
    try{
      while(true){
        const {done,value}=await reader.read();
        buffer+=decoder.decode(value,{stream:!done});
        const parts=buffer.split('\n');
        buffer=parts.pop()!;
        if(done && buffer)parts.push(buffer);
        for(const raw of parts){
          const line=raw.replace(/\r$/,'')||'null';
          if(!header){header=line;continue;}
          if(line.length>48000)throw Error('Record exceeds 48000 characters');
          if(lines.length===100||size+line.length>48000)await flush();
          lines.push(line);size+=line.length+1;
        }
        if(buffer.length>48001)throw Error('Oversized manifest record');
        if(done)break;
      }
      await flush();
      if(!offset)throw Error('Choose a manifest with a header and tasks');
      const result=await send('seal',{offset});
      if(result.offset!==offset||result.mode==='importing')throw Error('Incomplete or changed manifest');
    }finally{await reader.cancel();}
  }
  async function run(op:'page'|'import'|'pause'|'start'|'once',cursor=0){
    setBusy(true);setError('');
    try{
      if(op==='import'){if(file)await upload(file);}
      else if(op!=='page')await send(op);
      await send('page',{cursor,...(filter?{filter}:{})});
    }catch(e){setError(e instanceof Error?e.message:'Queue unavailable');}
    finally{setBusy(false);}
  }
  return <details className="rounded-lg border border-neutral-500/30 p-3 text-sm">
    <summary className="cursor-pointer font-medium">Task queues</summary>
    <p className="my-2">Import on the project source. Choose the same file and batch to resume. Imports wait for Start.</p>
    <fieldset disabled={busy} className="flex min-w-0 flex-wrap items-center gap-2">
      <input aria-label="Batch ID" className={field} placeholder="Batch ID" value={batch} onChange={e=>{setBatch(e.target.value);setPage(undefined);}}/>
      <input aria-label="NDJSON manifest" className="max-w-full" type="file" onChange={e=>setFile(e.target.files?.[0])}/>
      <button className={button} disabled={!file||!batch} onClick={()=>void run('import')}>Import or resume</button>
      <input aria-label="Source chat ID" className={field} placeholder="Project source chat ID" value={session} onChange={e=>setSession(e.target.value)}/>
      <button className={button} disabled={!session||!page?.canRunOne} onClick={()=>void run('once')}>Run one</button>
      <button className={button} disabled={!session||page?.mode!=='paused'} onClick={()=>void run('start')}>Start queue</button>
      <button className={button} disabled={page?.mode!=='active'&&page?.mode!=='once'} onClick={()=>void run('pause')}>Pause new claims</button>
      <select className={field} aria-label="Queue state" value={filter} onChange={e=>{setFilter(e.target.value);setPage(undefined);}}>
        <option value="">All states</option>{counts.slice(0,5).map(s=><option key={s}>{s}</option>)}
      </select>
      <button className={button} disabled={!batch} onClick={()=>void run('page')}>Refresh</button>
      {page?.items?.length===50&&<button className={button} onClick={()=>void run('page',page.items![49].n)}>Next 50</button>}
    </fieldset>
    {error&&<p role="alert">{error}</p>}
    {page&&<div className="mt-2 break-words">
      <p aria-live="polite">{page.mode} · {page.offset} rows · {counts.map(k=>k+' '+(page[k]??0)).join(' · ')}</p>
      {page.mode==='once'&&<p>Waiting for capacity to assign one task.</p>}
      {page.mode==='draining'&&<p>Monitoring one assignment. No further tasks will start automatically.</p>}
      <p>{page.reason}</p>
      <ol className="max-h-64 overflow-y-auto">{page.items?.map(r=><li className="border-b border-neutral-500/20 py-1" key={r.n}>
        Row {r.line} · {r.state} {r.owner} {r.task} {r.reason}
      </li>)}</ol>
    </div>}
  </details>;
}
