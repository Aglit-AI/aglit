import { ProviderSetupDialog } from './ProviderSetupDialog';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { useCallback, useEffect, useState } from 'react';
import { RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';

type Snapshot = RuntimeApi.ModelConnectionSnapshot;
type Access = { enabled: boolean; connected: boolean; require_two_factor: boolean; console_url: string };

export function ModelProxySettings({ standalone = false }: { standalone?: boolean }) {
  const remote=getRemoteRuntime().enabled;
  const [snapshot,setSnapshot] = useState<Snapshot>();
  const [access,setAccess] = useState<Access>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [connectAccount,setConnectAccount]=useState(false);
  const [poolName,setPoolName] = useState('');
  const [poolAccounts,setPoolAccounts] = useState<string[]>([]);
  const load = useCallback(async (signal?: AbortSignal) => {
    setBusy(true);setError('');
    try {
      if(remote){const view=await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.LIST_MODEL_CONNECTIONS,{input:{},signal});if(!signal?.aborted)setSnapshot(view);}
      else {const result = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_LOCAL_MODEL_HOST_SETTINGS,{input:{},signal});
      if (!signal?.aborted) {setSnapshot(result.snapshot);setAccess(result.anywhere_access);}}
    } catch (error) {
      console.warn('[ModelProxySettings] Unable to load model proxy settings', error);
      if (!signal?.aborted) setError('Sign in on the hosting computer to manage model proxying.');
    } finally {if(!signal?.aborted)setBusy(false);}
  },[remote]);
  useEffect(()=>{const controller=new AbortController();void load(controller.signal);return()=>controller.abort();},[load]);
  const change = async (connection_id:string,model_id:string,published:boolean) => {
    if (!snapshot || busy) return;
    setBusy(true);setError('');
    try {
      const next = await getRuntimeAPI().requestEndpoint(remote?RuntimeApiEndpoint.SET_MODEL_ENDPOINT_PUBLICATION:RuntimeApiEndpoint.PUBLISH_LOCAL_MODEL_ENDPOINT,{input:{connection_id,model_id,published,expected_revision:snapshot.revision}});
      setSnapshot(next);
    } catch {setError('Unable to save model sharing. Refresh the list and try again.');}
    finally {setBusy(false);}
  };
  const savePool = async () => {
    if (!snapshot || busy || !poolName.trim() || poolAccounts.length < 2) return;
    setBusy(true);setError('');
    try {
      const next = await getRuntimeAPI().requestEndpoint(remote?RuntimeApiEndpoint.SAVE_MODEL_ACCOUNT_POOL:RuntimeApiEndpoint.SAVE_LOCAL_MODEL_ACCOUNT_POOL,{input:{
        id:'local:pool:'+crypto.randomUUID(),name:poolName.trim(),connection_ids:poolAccounts,expected_revision:snapshot.revision,
      }});
      setSnapshot(next);setPoolName('');setPoolAccounts([]);
    } catch {setError('Unable to save this account pool. Refresh and try again.');}
    finally {setBusy(false);}
  };
  const configure = async (value:boolean|string) => {
    if(!snapshot||busy)return;setBusy(true);setError('');
    try {
      const api=getRuntimeAPI();
      const next=typeof value==='boolean'
        ?await api.requestEndpoint(remote?RuntimeApiEndpoint.SET_MODEL_PROXYING:RuntimeApiEndpoint.SET_LOCAL_MODEL_PROXYING,{input:{enabled:value,expected_revision:snapshot.revision}})
        :await api.requestEndpoint(remote?RuntimeApiEndpoint.SET_MODEL_CONNECTION_PREFERENCE:RuntimeApiEndpoint.SET_LOCAL_MODEL_PROXY_PREFERENCE,{input:{connection_id:value||null,expected_revision:snapshot.revision}});
      setSnapshot(next);
    }catch{setError('Unable to save model proxying. Refresh and retry.');}finally{setBusy(false)}
  };
  const connections = snapshot?.connections.filter(connection=>connection.kind==='local'&&connection.available) ?? [];
  const proxySettingsSupported=typeof snapshot?.proxying_enabled==='boolean';
  const accounts = connections.filter(connection=>!connection.id.startsWith('local:pool:') && connection.models.some(model=>model.transport==='provider-credential'));
  return <section className={standalone ? 'space-y-3' : 'space-y-3 border-t border-slate-700/60 pt-4'} aria-label="Model proxying">
    <div className="flex items-center justify-between gap-3">
      {!standalone && <h3 className="text-sm font-semibold text-slate-100">Model proxying</h3>}
      <button type="button" disabled={busy} onClick={()=>void load()} className="ml-auto text-xs text-slate-300 underline underline-offset-2 disabled:opacity-50">Refresh</button>
    </div>
    <p className="text-xs leading-5 text-slate-300">Share models from one connected account or a pool of accounts. Custom endpoints use this computer’s private connection.</p>
    <button type="button" disabled={busy||!proxySettingsSupported} onClick={()=>setConnectAccount(true)} className="rounded border border-slate-600 px-3 py-1.5 text-xs">Connect account or custom endpoint</button>
    <ProviderSetupDialog accountSetupOnly isOpen={connectAccount} onClose={()=>{setConnectAccount(false);void load()}} />
    {snapshot&&!proxySettingsSupported&&<p role="status" className="text-xs text-neutral-500">Update Aglit on the hosting computer to configure model proxying.</p>}
    {snapshot&&proxySettingsSupported&&<div className="space-y-3">
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" role="switch" checked={snapshot.proxying_enabled} disabled={busy}
        onChange={event=>void configure(event.target.checked)} />Enable model proxying</label>
      <label className="block space-y-1 text-xs">Model proxy connection
        <select aria-label="Model proxy connection" disabled={busy} value={snapshot.preferred_connection_id??''} onChange={event=>void configure(event.target.value)}
          className="block w-full rounded border border-slate-600 bg-transparent px-2 py-1.5">
          <option value="">Choose a connection or account pool</option>{snapshot.connections.filter(value=>value.available).map(value=><option key={value.id} value={value.id}>{value.name}</option>)}
        </select>
      </label>
    </div>}
    {access && <div className="space-y-1 text-xs leading-5">
      <p className={access.connected?(standalone?'text-emerald-700':'text-emerald-300'):(standalone?'text-amber-800':'text-amber-200')}>{access.connected?'Anywhere Access connected':access.enabled?'Anywhere Access is enabled, but not connected yet.':'Enable Anywhere Access in this computer’s settings to share models.'}</p>
      <p className="text-slate-400">End-to-end encrypted · Security code {access.require_two_factor?'required by Anywhere Access':'off in Anywhere Access settings'}</p>
    </div>}
    {error && <p role="alert" className={standalone?'text-xs leading-5 text-red-700':'text-xs leading-5 text-amber-200'}>{error}</p>}
    {!snapshot && busy && <p className="text-xs text-slate-400">Loading connected models…</p>}
    {snapshot && !connections.length && <p className="text-xs text-slate-400">Connect a provider account or custom endpoint to set up model proxying.</p>}
    {proxySettingsSupported && accounts.length > 1 && <fieldset className="space-y-2 rounded-lg border border-slate-700/60 p-3">
      <legend className="px-1 text-sm font-medium">Create an account pool</legend>
      <p className="text-xs text-slate-400">Choose connected accounts, then share models from the saved pool.</p>
      <input aria-label="Account pool name" placeholder="Pool name" value={poolName} maxLength={100} disabled={busy}
        onChange={event=>setPoolName(event.target.value)} className="w-full rounded border border-slate-600 bg-transparent px-2 py-1.5 text-sm" />
      {accounts.map(account=><label key={account.id} className="flex items-center gap-2 text-xs">
        <input type="checkbox" disabled={busy} checked={poolAccounts.includes(account.id)} onChange={event=>setPoolAccounts(current=>
          event.target.checked?[...current,account.id]:current.filter(id=>id!==account.id))} />{account.name}
      </label>)}
      <button type="button" disabled={busy||!poolName.trim()||poolAccounts.length<2} onClick={()=>void savePool()}
        className="rounded border border-slate-600 px-3 py-1.5 text-xs disabled:opacity-50">Save account pool</button>
    </fieldset>}
    {!!connections.length && <div className="max-h-52 overflow-y-auto rounded-lg border border-slate-700/60 px-3">
      {connections.flatMap(connection=>connection.models.map(model=>{
        const published = snapshot?.published_models.some(value=>value.connection_id===connection.id&&value.model_id===model.id) ?? false;
        return <label key={connection.id+':'+model.id} className="flex cursor-pointer items-center gap-3 border-b border-slate-800 py-3 last:border-b-0">
          <input type="checkbox" checked={published} disabled={busy||(!remote&&!access?.enabled)} onChange={event=>void change(connection.id,model.id,event.target.checked)} className="h-4 w-4 accent-emerald-400" />
          <span className="min-w-0 flex-1"><span className="block text-xs font-medium text-slate-100">{model.name}</span><span className="block text-[11px] text-slate-400">{connection.name}</span></span>
          {published && <span className={standalone?"shrink-0 text-[11px] text-emerald-700":"shrink-0 text-[11px] text-emerald-300"}>Sharing enabled</span>}
        </label>;
      }))}
    </div>}
  </section>;
}
