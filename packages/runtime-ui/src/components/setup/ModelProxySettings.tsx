import { loadRemoteDeviceInventory } from '../../stores/remoteDeviceInventory';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { readVerifiedDeviceFingerprint } from '../../api/verified-device-identity';
import { getRemoteUserEmail } from '../../config/api-auth-storage';
import { ProviderSetupDialog } from './ProviderSetupDialog';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { useCallback, useEffect, useState } from 'react';
import { RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';

type Snapshot = RuntimeApi.ModelConnectionSnapshot;
type Access = { enabled: boolean; connected: boolean; require_two_factor: boolean; console_url: string };

export function ModelProxySettings({ standalone = false, dialogZIndex, onSettingsChange }: { standalone?: boolean; dialogZIndex?: number; onSettingsChange?(): void }) {
  const remote=getRemoteRuntime().enabled;
  const currentDeviceId=useRemoteScopeStore(state=>state.deviceId);
  const [employees,setEmployees]=useState<{deviceId:string;deviceName:string}[]>([]);
  const [host,setHost]=useState('local');
  const [hostSnapshot,setHostSnapshot]=useState<Snapshot>();
  const [hostError,setHostError]=useState('');
  const [hostLoading,setHostLoading]=useState(false);
  useEffect(()=>{let current=true;void loadRemoteDeviceInventory().then(view=>{
    if(current)setEmployees(view.devices.filter(value=>!value.localOnly).map(value=>({deviceId:value.deviceId,deviceName:value.deviceName||value.deviceId})));
  }).catch(()=>{});return()=>{current=false}},[]);
  const [snapshot,setSnapshot] = useState<Snapshot>();
  const [access,setAccess] = useState<Access>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [connectAccount,setConnectAccount]=useState<false | 'builtin' | 'custom'>(false);
  const [poolName,setPoolName] = useState('');
  const [poolAccounts,setPoolAccounts] = useState<string[]>([]);
  const load = useCallback(async (signal?: AbortSignal) => {
    setBusy(true);setError('');setSnapshot(undefined);
    try {
      if(remote){const view=await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.LIST_MODEL_CONNECTIONS,{input:{},signal});if(!signal?.aborted)setSnapshot(view);}
      else {const result = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_LOCAL_MODEL_HOST_SETTINGS,{input:{},signal});
      if (!signal?.aborted) {setSnapshot(result.snapshot);setAccess(result.anywhere_access);}}
    } catch (error) {
      console.warn('[ModelProxySettings] Unable to load model proxy settings', error);
      if (!signal?.aborted) setError('Sign in on the hosting computer to manage model proxying.');
    } finally {if(!signal?.aborted)setBusy(false);}
  },[remote,currentDeviceId]);
  useEffect(()=>{const controller=new AbortController();void load(controller.signal);return()=>controller.abort();},[load]);
  const change = async (connection_id:string,model_id:string,published:boolean) => {
    if (!snapshot || busy) return;
    setBusy(true);setError('');
    try {
      const next = await getRuntimeAPI().requestEndpoint(remote?RuntimeApiEndpoint.SET_MODEL_ENDPOINT_PUBLICATION:RuntimeApiEndpoint.PUBLISH_LOCAL_MODEL_ENDPOINT,{input:{connection_id,model_id,published,expected_revision:snapshot.revision}});
      setSnapshot(next);onSettingsChange?.();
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
      setSnapshot(next);onSettingsChange?.();setPoolName('');setPoolAccounts([]);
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
      setSnapshot(next);onSettingsChange?.();
    }catch{setError('Unable to save model proxying. Refresh and retry.');}finally{setBusy(false)}
  };
  useEffect(()=>{
    if(!snapshot)return;
    const selected=snapshot.connections.find(value=>value.id===snapshot.preferred_connection_id);
    setHost(selected?.kind==='remote'?selected.id:'local');
  },[snapshot]);
  useEffect(()=>{
    setHostSnapshot(undefined);setHostError('');
    if(host==='local')return;
    const target=snapshot?.connections.find(value=>value.id===host);
    if(!target?.device_id)return;
    const controller=new AbortController();setHostLoading(true);
    void getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.LIST_MODEL_CONNECTIONS,{input:{},query:{deviceId:target.device_id},cache:'no-store',transport:'http',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])})
      .then(view=>{if(!controller.signal.aborted)setHostSnapshot(view)})
      .catch(()=>{if(!controller.signal.aborted)setHostError('Couldn’t load accounts on this employee. Check its connection and try Refresh.')})
      .finally(()=>{if(!controller.signal.aborted)setHostLoading(false)});
    return()=>controller.abort();
  },[host,snapshot]);
  const selectHost=async(value:string)=>{
    if(!snapshot||busy)return;
    if(value==='local'){
      const local=snapshot.connections.filter(connection=>connection.kind==='local'&&connection.available);
      if(local.length===1)await configure(local[0].id);
      else {await configure('');setHost('local')}
      return;
    }
    const existing=snapshot.connections.find(connection=>connection.id===value);
    if(existing){await configure(value);return;}
    const deviceId=value.replace(/^remote:/,'');
    const email=getRemoteUserEmail();
    const fingerprint=email?readVerifiedDeviceFingerprint(deviceId,JSON.stringify([email.trim().toLowerCase(),deviceId])):null;
    if(!remote||!fingerprint){setError('Open this employee and verify its connection before selecting it as a proxy.');return;}
    setBusy(true);setError('');
    try{
      const registered=await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.REGISTER_MODEL_ENDPOINT,{input:{device_id:deviceId,name:employees.find(value=>value.deviceId===deviceId)?.deviceName||deviceId,identity_fingerprint:fingerprint,expected_revision:snapshot.revision},transport:'http'});
      setSnapshot(registered);
      const preferred=await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.SET_MODEL_CONNECTION_PREFERENCE,{input:{connection_id:value,expected_revision:registered.revision},transport:'http'});
      setSnapshot(preferred);onSettingsChange?.();
    }catch{setError('Couldn’t select this employee. Enable model sharing on it first. If it requires a security code, register it with aglit models register, then Refresh.');}
    finally{setBusy(false)}
  };
  const remoteHosts=snapshot?.connections.filter(value=>value.kind==='remote')??[];
  const employeeOptions=[...remoteHosts.map(value=>({id:value.id,name:value.name,available:value.available})),
    ...employees.filter(value=>value.deviceId!==currentDeviceId&&!remoteHosts.some(host=>host.device_id===value.deviceId)).map(value=>({id:'remote:'+value.deviceId,name:value.deviceName,available:true}))];
  const selectedSnapshot=host==='local'?snapshot:hostSnapshot;
  const hostAccounts=selectedSnapshot?.connections.filter(value=>value.kind==='local'&&!value.id.startsWith('local:pool:'))??[];
  const hostName=host==='local'?(employees.find(value=>value.deviceId===currentDeviceId)?.deviceName||'this employee'):employeeOptions.find(value=>value.id===host)?.name||'the selected employee';
  const connections = snapshot?.connections.filter(connection=>connection.kind==='local'&&connection.available) ?? [];
  const proxySettingsSupported=typeof snapshot?.proxying_enabled==='boolean';
  const accounts = connections.filter(connection=>!connection.id.startsWith('local:pool:') && connection.models.some(model=>model.transport==='provider-credential'));
  return <section className={standalone ? 'space-y-4 text-neutral-950 [&_.text-slate-100]:text-neutral-950 [&_.text-slate-300]:text-neutral-600 [&_.text-slate-400]:text-neutral-500 [&_.border-slate-600]:border-neutral-200 [&_fieldset]:border-neutral-200' : 'space-y-3 border-t border-slate-700/60 pt-4'} aria-label="Model proxying">
    <div className="flex items-center justify-between gap-3">
      {!standalone && <h3 className="text-sm font-semibold text-slate-100">Model proxying</h3>}
      <button type="button" disabled={busy} onClick={()=>void load()} className="ml-auto text-xs text-slate-300 underline underline-offset-2 disabled:opacity-50">Refresh</button>
    </div>
    <p className="text-xs leading-5 text-slate-300">Choose the employee whose accounts will handle model requests. Accounts and credentials stay on that employee.</p>
    <label className="block space-y-1.5 text-xs font-medium">Proxy employee
      <select aria-label="Proxy employee" className="block w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-950" value={host} disabled={busy||!snapshot||!proxySettingsSupported} onChange={event=>void selectHost(event.target.value)}>
        <option value="local">{employees.find(value=>value.deviceId===currentDeviceId)?.deviceName||'Current employee'}</option>
        {employeeOptions.map(value=><option key={value.id} value={value.id} disabled={!value.available}>{value.name}{!value.available?' (unavailable)':''}</option>)}
      </select>
    </label>
    <div className="space-y-2 rounded-lg border border-neutral-200 p-3">
      <h4 className="text-sm font-medium">Accounts on {hostName}</h4>
      {hostLoading&&<p role="status" className="text-xs">Loading accounts…</p>}
      {hostError&&<p role="alert" className="text-xs text-red-700">{hostError}</p>}
      {!hostLoading&&!hostError&&selectedSnapshot&&!hostAccounts.length&&<p className="text-xs text-neutral-500">No connected accounts or custom endpoints.</p>}
      <ul className="space-y-2">{hostAccounts.map(value=><li key={value.id} className="flex items-center justify-between gap-3 text-xs"><span>{value.name}<span className="block text-neutral-500">{value.models.length} models</span></span><span className={value.available?'text-emerald-700':'text-neutral-500'}>{value.available?'Connected':'Unavailable'}</span></li>)}</ul>
      <p className="text-xs text-neutral-500">To connect a new GitHub Copilot account, run on {hostName}:</p>
      <code className="block overflow-x-auto rounded bg-neutral-100 px-3 py-2 text-xs text-neutral-950">aglit models login copilot</code>
      <p className="text-xs text-neutral-500">For other providers, run <code>aglit init</code> on that employee. Refresh after connecting.</p>
    </div>
    {host==='local'&&<button type="button" disabled={busy||!proxySettingsSupported} onClick={()=>setConnectAccount('builtin')} className="rounded border border-slate-600 px-3 py-1.5 text-xs">Connect account</button>}
    {host==='local'&&<button type="button" disabled={busy||!proxySettingsSupported} onClick={()=>setConnectAccount('custom')} className="rounded border border-slate-600 px-3 py-1.5 text-xs">Add custom endpoint</button>}
    <ProviderSetupDialog accountSetupOnly zIndex={dialogZIndex} initialMode={connectAccount || 'builtin'} isOpen={Boolean(connectAccount)} onClose={()=>{setConnectAccount(false);void load();onSettingsChange?.()}} />
    {snapshot&&!proxySettingsSupported&&<p role="status" className="text-xs text-neutral-500">Update Aglit on the hosting computer to configure model proxying.</p>}
    {snapshot&&proxySettingsSupported&&<div className="space-y-3">
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" role="switch" checked={snapshot.proxying_enabled} disabled={busy}
        onChange={event=>void configure(event.target.checked)} />Enable model proxying</label>
      {host==='local'&&<label className="block space-y-1 text-xs">Account or account pool
        <select aria-label="Model proxy connection" disabled={busy} value={snapshot.preferred_connection_id??''} onChange={event=>void configure(event.target.value)}
          className="block w-full rounded border border-slate-600 bg-transparent px-2 py-1.5">
          <option value="">Choose a connection or account pool</option>{snapshot.connections.filter(value=>value.kind==='local'&&value.available).map(value=><option key={value.id} value={value.id}>{value.name}</option>)}
        </select>
      </label>}
    </div>}
    {access && <div className="space-y-1 text-xs leading-5">
      <p className={access.connected?(standalone?'text-emerald-700':'text-emerald-300'):(standalone?'text-amber-800':'text-amber-200')}>{access.connected?'Anywhere Access connected':access.enabled?'Anywhere Access is enabled, but not connected yet.':'Enable Anywhere Access in this computer’s settings to share models.'}</p>
      <p className="text-slate-400">End-to-end encrypted · Security code {access.require_two_factor?'required by Anywhere Access':'off in Anywhere Access settings'}</p>
    </div>}
    {error && <p role="alert" className={standalone?'text-xs leading-5 text-red-700':'text-xs leading-5 text-amber-200'}>{error}</p>}
    {!snapshot && busy && <p className="text-xs text-slate-400">Loading connected models…</p>}
    {snapshot && !connections.length && <p className="text-xs text-slate-400">Connect a provider account or custom endpoint to set up model proxying.</p>}
    {host==='local' && proxySettingsSupported && accounts.length > 1 && <fieldset className="space-y-2 rounded-lg border border-slate-700/60 p-3">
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
    {host==='local' && !!connections.length && <div className="max-h-52 overflow-y-auto rounded-lg border border-slate-700/60 px-3">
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
