import { modelProxyAction } from './model-proxy-action';
import { loadRemoteDeviceInventory } from '../../stores/remoteDeviceInventory';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { readVerifiedDeviceFingerprint } from '../../api/verified-device-identity';
import { getRemoteUserEmail } from '../../config/api-auth-storage';
import { ProviderSetupDialog } from './ProviderSetupDialog';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { useCallback, useEffect, useState } from 'react';
import { type RuntimeApi } from '@aglit-ai/types';

type Snapshot = RuntimeApi.ModelConnectionSnapshot;
type Access = { enabled: boolean; connected: boolean; require_two_factor: boolean; console_url: string };

export function ModelProxySettings({ dialogZIndex, onSettingsChange }: { standalone?: boolean; dialogZIndex?: number; onSettingsChange?(): void }) {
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
  const load = useCallback(async (signal?: AbortSignal) => {
    setBusy(true);setError('');setSnapshot(undefined);
    try {
      const result = await modelProxyAction({model_action:'list'});
      if (!signal?.aborted) {setSnapshot(result.snapshot);setAccess(result.anywhere_access);}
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
      const {snapshot:next} = await modelProxyAction({model_action:'publish',connection_id,model_id,published,expected_revision:snapshot.revision});
      setSnapshot(next);onSettingsChange?.();
    } catch {setError('Unable to save model sharing. Refresh the list and try again.');}
    finally {setBusy(false);}
  };
  const configure = async (value:boolean|string) => {
    if(!snapshot||busy)return;setBusy(true);setError('');
    try {
      const {snapshot:next}=await modelProxyAction({model_action:'configure',expected_revision:snapshot.revision,
        ...(typeof value==='boolean'?{enabled:value}:{connection_id:value||null})});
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
    void modelProxyAction({model_action:'list'},target.device_id)
      .then(view=>{if(!controller.signal.aborted)setHostSnapshot(view.snapshot)})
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
      const {snapshot:registered}=await modelProxyAction({model_action:'register',device_id:deviceId,name:employees.find(value=>value.deviceId===deviceId)?.deviceName||deviceId,identity_fingerprint:fingerprint,expected_revision:snapshot.revision});
      setSnapshot(registered);
      const {snapshot:preferred}=await modelProxyAction({model_action:'configure',connection_id:value,expected_revision:registered.revision});
      setSnapshot(preferred);onSettingsChange?.();
    }catch{setError('Couldn’t select this employee. Enable model sharing on it first. If it requires a security code, register it with aglit models register, then Refresh.');}
    finally{setBusy(false)}
  };
  const remoteHosts=snapshot?.connections.filter(value=>value.kind==='remote')??[];
  const employeeOptions=remoteHosts.map(value=>({id:value.id,name:value.name,available:value.available}));
  const selectedSnapshot=host==='local'?snapshot:hostSnapshot;
  const hostAccounts=selectedSnapshot?.connections.filter(value=>value.kind==='local'&&!value.id.startsWith('local:pool:'))??[];
  const hostName=host==='local'?(employees.find(value=>value.deviceId===currentDeviceId)?.deviceName||'this employee'):employeeOptions.find(value=>value.id===host)?.name||'the selected employee';
  const connections = snapshot?.connections.filter(connection=>connection.kind==='local'&&connection.available) ?? [];
  const proxySettingsSupported=typeof snapshot?.proxying_enabled==='boolean';
  const customEndpoints = hostAccounts.filter(value => value.id.startsWith('local:custom:'));
  const sharedModels = new Map<string, { connection: Snapshot['connections'][number]; model: Snapshot['connections'][number]['models'][number] }>();
  for (const connection of connections) for (const model of connection.models) {
    const published = snapshot?.published_models.some(value => value.connection_id === connection.id && value.model_id === model.id);
    if (!sharedModels.has(model.id) || published) sharedModels.set(model.id, { connection, model });
  }
  const removeModel = async (connectionId: string, modelId: string) => {
    if (!snapshot || busy) return;
    setBusy(true); setError('');
    try {
      await modelProxyAction({model_action:'delete',connection_id:connectionId,model_id:modelId,expected_revision:snapshot.revision});
      onSettingsChange?.(); await load();
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not delete model. Refresh and retry.'); }
    finally { setBusy(false); }
  };
  return <section className="space-y-4 text-neutral-950" aria-label="Model proxying">
    <p className="text-sm leading-6 text-neutral-600">Use a registered computer to handle model requests. Custom endpoints run locally on that computer and handle their own authentication.</p>
    <label className="block space-y-2 text-sm font-medium">Proxy computer
      <select aria-label="Proxy employee" className="block w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-black" value={host} disabled={busy || !snapshot || !proxySettingsSupported} onChange={event => void selectHost(event.target.value)}>
        <option value="local">{hostName === 'this employee' ? 'This computer' : hostName}</option>
        {employeeOptions.map(value => <option key={value.id} value={value.id} disabled={!value.available}>{value.name}{!value.available ? ' (unavailable)' : ''}</option>)}
      </select>
    </label>
    {snapshot && proxySettingsSupported && <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" role="switch" checked={snapshot.proxying_enabled} disabled={busy} onChange={event => void configure(event.target.checked)} className="accent-black" />Enable model proxying
    </label>}
    <div className="space-y-3 border-t border-neutral-200 pt-4">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-medium">Custom models</h4>
        {host === 'local' && <button type="button" disabled={busy || !proxySettingsSupported} onClick={() => setConnectAccount('custom')} className="rounded-lg bg-black px-3 py-2 text-xs font-medium text-white disabled:opacity-40">Add endpoint</button>}
      </div>
      {hostLoading && <p role="status" className="text-sm text-neutral-500">Loading models…</p>}
      {hostError && <p role="alert" className="text-sm">{hostError}</p>}
      {!hostLoading && !customEndpoints.length && <p className="text-sm text-neutral-500">No custom models registered on this computer.</p>}
      {customEndpoints.map(endpoint => <div key={endpoint.id} className="rounded-lg border border-neutral-200 px-3">
        <p className="pt-3 text-xs text-neutral-500">{endpoint.name}</p>
        {endpoint.models.map(model => <div key={model.id} className="flex items-center justify-between gap-3 py-3">
          <span className="min-w-0 break-all text-sm">{model.name || model.id}</span>
          {host === 'local' && <button type="button" disabled={busy} aria-label={'Delete ' + model.id} onClick={() => void removeModel(endpoint.id, model.id)} className="shrink-0 rounded px-2 py-1 text-xs text-neutral-600 hover:bg-neutral-100 hover:text-black disabled:opacity-40">Delete</button>}
        </div>)}
      </div>)}
    </div>
    <ProviderSetupDialog accountSetupOnly zIndex={dialogZIndex} initialMode={connectAccount || 'builtin'} isOpen={Boolean(connectAccount)} onClose={() => { setConnectAccount(false); void load(); onSettingsChange?.(); }} />
    {error && <p role="alert" className="text-sm text-black">{error}</p>}
    {access && <p className="text-xs text-neutral-500">{access.connected ? 'Anywhere Access connected.' : access.enabled ? 'Remote sharing is waiting for Anywhere Access to connect.' : 'Enable Anywhere Access to share models with your other devices.'}</p>}
    {connections.length > 0 && <details className="border-t border-neutral-200 pt-3">
      <summary className="cursor-pointer text-sm text-neutral-600">Shared models</summary>
      <div className="mt-3 space-y-3">{[...sharedModels.values()].map(({ connection, model }) => <label key={model.id} className="flex items-center gap-2 text-sm">
        <input type="checkbox" disabled={busy || (!remote && !access?.enabled)} checked={Boolean(snapshot?.published_models.some(value => value.connection_id === connection.id && value.model_id === model.id))} onChange={event => void change(connection.id, model.id, event.target.checked)} className="accent-black" />
        <span>{model.name || model.id}</span>
      </label>)}</div>
    </details>}
    <button type="button" disabled={busy} onClick={() => void load()} className="text-xs text-neutral-500 underline disabled:opacity-40">Refresh</button>
  </section>;
}
