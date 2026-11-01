import { useCallback, useEffect, useState } from 'react';
import { RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';

type Snapshot = RuntimeApi.ModelConnectionSnapshot;
type Access = { enabled: boolean; connected: boolean; require_two_factor: boolean; console_url: string };

export function ModelSharingSettings({ standalone = false }: { standalone?: boolean }) {
  const [snapshot,setSnapshot] = useState<Snapshot>();
  const [access,setAccess] = useState<Access>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const load = useCallback(async (signal?: AbortSignal) => {
    setBusy(true);setError('');
    try {
      const result = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_LOCAL_MODEL_HOST_SETTINGS,{input:{},signal});
      if (!signal?.aborted) {setSnapshot(result.snapshot);setAccess(result.anywhere_access);}
    } catch (error) {
      console.warn('[ModelSharingSettings] Unable to load local model settings', error);
      if (!signal?.aborted) setError('Open Desktop on the hosting computer and sign in to manage shared models.');
    } finally {if(!signal?.aborted)setBusy(false);}
  },[]);
  useEffect(()=>{const controller=new AbortController();void load(controller.signal);return()=>controller.abort();},[load]);
  const change = async (connection_id:string,model_id:string,published:boolean) => {
    if (!snapshot || busy) return;
    setBusy(true);setError('');
    try {
      const next = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.PUBLISH_LOCAL_MODEL_ENDPOINT,{input:{connection_id,model_id,published,expected_revision:snapshot.revision}});
      setSnapshot(next);
    } catch {setError('Unable to save model sharing. Refresh the list and try again.');}
    finally {setBusy(false);}
  };
  const connections = snapshot?.connections.filter(connection=>connection.kind==='local'&&connection.available) ?? [];
  return <section className={standalone ? 'space-y-3' : 'space-y-3 border-t border-slate-700/60 pt-4'} aria-label="Share models">
    <div className="flex items-center justify-between gap-3">
      {!standalone && <h3 className="text-sm font-semibold text-slate-100">Share models with your other devices</h3>}
      <button type="button" disabled={busy} onClick={()=>void load()} className="ml-auto text-xs text-slate-300 underline underline-offset-2 disabled:opacity-50">Refresh</button>
    </div>
    <p className="text-xs leading-5 text-slate-300">Allow your other devices to use selected models through this computer. Your provider login stays here.</p>
    {access && <div className="space-y-1 text-xs leading-5">
      <p className={access.connected?(standalone?'text-emerald-700':'text-emerald-300'):(standalone?'text-amber-800':'text-amber-200')}>{access.connected?'Anywhere Access connected':access.enabled?'Anywhere Access is enabled, but not connected yet.':'Enable Anywhere Access in this computer’s settings to share models.'}</p>
      <p className="text-slate-400">End-to-end encrypted · Security code {access.require_two_factor?'required by Anywhere Access':'off in Anywhere Access settings'}</p>
    </div>}
    {error && <p role="alert" className={standalone?'text-xs leading-5 text-red-700':'text-xs leading-5 text-amber-200'}>{error}</p>}
    {!snapshot && busy && <p className="text-xs text-slate-400">Loading connected models…</p>}
    {snapshot && !connections.length && <p className="text-xs text-slate-400">Connect a provider on this computer to choose models to share.</p>}
    {!!connections.length && <div className="max-h-52 overflow-y-auto rounded-lg border border-slate-700/60 px-3">
      {connections.flatMap(connection=>connection.models.map(model=>{
        const published = snapshot?.published_models.some(value=>value.connection_id===connection.id&&value.model_id===model.id) ?? false;
        return <label key={connection.id+':'+model.id} className="flex cursor-pointer items-center gap-3 border-b border-slate-800 py-3 last:border-b-0">
          <input type="checkbox" checked={published} disabled={busy||!access?.enabled} onChange={event=>void change(connection.id,model.id,event.target.checked)} className="h-4 w-4 accent-emerald-400" />
          <span className="min-w-0 flex-1"><span className="block text-xs font-medium text-slate-100">{model.name}</span><span className="block text-[11px] text-slate-400">{connection.name}</span></span>
          {published && <span className={standalone?"shrink-0 text-[11px] text-emerald-700":"shrink-0 text-[11px] text-emerald-300"}>Sharing enabled</span>}
        </label>;
      }))}
    </div>}
  </section>;
}
