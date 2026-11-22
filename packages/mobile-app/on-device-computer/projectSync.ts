import {mobileProjectFile} from './mobileSsh';
import { createMobilePublicApiClient } from '../lib/publicApiClient';
import { API_BASE_URL } from '../config/mobileRuntimeConfig';
import { recordNativeComputerSync, recordNativePeerInventory } from './nativeComputerDiagnostics';
import { createRuntimeApiClient, RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from '../utils/verifiedMobileDeviceRequest';
import type { MobileEmployeeExecutionMetadata } from './employeeTool';
import * as Crypto from 'expo-crypto';
import { nativeComputerIssuer } from './nativeGuestAdmission';

/** Closed adapters to the existing folder service, through native verified sessions.
 * No page-provided URL, credentials, account identity or arbitrary request is admitted. */
export function createMobileProjectSync(getContext: () => NativeDeviceAssetContext,
  roster: () => Array<{id:string}>, ensureSession: (id:string, signal?:AbortSignal, interactive?:boolean)=>Promise<void>,
  inspectInstalledEmployee?: (id:string,signal?:AbortSignal)=>Promise<{deviceId:string;employeeId:string}>) {
  let discoveryCursor = 0, discoveryAccount = '';
  const inventory = async (deviceId:string, teamId?:string, signal?:AbortSignal) => {
    let stage: 'session'|'agents'|'folders'|'bindings' = 'session';
    try {
    const original = getContext();
    let pinnedFingerprint: string | undefined;
    const current = () => {
      if (signal?.aborted) throw Error('Project request cancelled');
      const now = getContext();
      if (!original.accountId || now.accountId !== original.accountId || now.scopeId !== original.scopeId ||
          !now.deviceIds.includes(deviceId) || !roster().some(row=>row.id===deviceId) ||
          pinnedFingerprint !== undefined && now.sessions[deviceId]?.verifiedIdentityFingerprint !== pinnedFingerprint) throw Error('Project synchronization account changed');
    };
    current(); await ensureSession(deviceId,signal,false); current();
    pinnedFingerprint = getContext().sessions[deviceId]?.verifiedIdentityFingerprint;
    if (!pinnedFingerprint) throw Error('Verified project source unavailable');
    const client = createRuntimeApiClient({baseUrl:original.runtimeBaseUrl,context:'remote'});
    const read = async (endpoint:typeof RuntimeApiEndpoint.LIST_AGENTS | typeof RuntimeApiEndpoint.GET_AGENT_FOLDER_SYNC, employeeId?:string) => {
      current();
      const result = await performVerifiedMobileDeviceRequest(original.scopeId,deviceId,{method:'GET',
        path:client.url(endpoint,employeeId?{employeeId}:{},{query:{deviceId,...(teamId?{teamId}:{})}}),timeoutMs:15000},()=>({...getContext(),...(signal?{signal}:{})}));
      current(); return result;
    };
    recordNativePeerInventory('session'); stage = 'agents';
    const agents = await read(RuntimeApiEndpoint.LIST_AGENTS);
    if (!Array.isArray(agents.agents) || agents.agents.length > 100) throw Error('Original project source unavailable');
    let employeeId = agents.installedEmployeeId;
    if (typeof employeeId !== 'string' || !agents.agents.some(row=>row?.id===employeeId)) {
      // Reuse the native settings identity read when a peer's catalogue does not
      // identify its installed employee. Never guess from a name or list order.
      if (!inspectInstalledEmployee) throw Error('Original project source unavailable');
      const installed = await inspectInstalledEmployee(deviceId,signal); current();
      if (installed.deviceId !== deviceId || typeof installed.employeeId !== 'string' ||
          !agents.agents.some(row=>row?.id===installed.employeeId)) throw Error('Original project source unavailable');
      employeeId = installed.employeeId;
    }
    if (typeof employeeId !== 'string' || !employeeId || employeeId.length > 128) throw Error('Original project source unavailable');
    recordNativePeerInventory('agents'); stage = 'folders';
    const settings = await read(RuntimeApiEndpoint.GET_AGENT_FOLDER_SYNC,employeeId) as unknown as RuntimeApi.FolderSyncSettings;
    const fingerprint = getContext().sessions[deviceId]?.verifiedIdentityFingerprint;
    if (!fingerprint || !Array.isArray(settings.folders) || settings.folders.length > 128) throw Error('Verified project inventory unavailable');
    recordNativePeerInventory('folders'); stage = 'bindings';
    for (const folder of settings.folders) {
      if (!folder.connection || folder.connection.device_id !== deviceId || folder.connection.employee_id !== employeeId ||
          folder.connection.folder_id !== folder.id || folder.connection.identity_fingerprint !== fingerprint) throw Error('Project source identity changed');
    }
    recordNativePeerInventory('bindings', undefined, {folders:settings.folders.length,registered:settings.folders.filter(folder=>folder.account_group_id).length});
    return {settings,current,client,employeeId,scopeId:original.scopeId};
    } catch (error) { recordNativePeerInventory(stage,error); throw error; }
  };
  const portableName = (value: string) => {
    if (typeof value !== 'string' || value !== value.trim() || value !== value.normalize('NFC') || !value || value.length > 100 ||
        value.startsWith('.') || /[<>:"/\\|?*\u0000-\u001f\u007f]/.test(value) || /[. ]$/.test(value) ||
        /^(?:folder-sync|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) throw Error('Choose a portable project folder name');
    return value;
  };
  type Source = Awaited<ReturnType<typeof inventory>>;
  async function projectSource(groupId: string | undefined, teamId: string | undefined, signal?: AbortSignal, strictTeam=false, originalOnly=false) {
    const context = getContext();
    const current = () => {
      const now = getContext();
      if (!context.accountId || now.accountId !== context.accountId || now.scopeId !== context.scopeId) throw Error('Project synchronization account changed');
    };
    const devices = roster().filter(device => context.deviceIds.includes(device.id)).slice(0, 64)
      .sort((a, b) => Number(!!context.sessions[b.id]?.verifiedIdentityFingerprint) - Number(!!context.sessions[a.id]?.verifiedIdentityFingerprint));
    for (const device of devices) {
      current();
      if (signal?.aborted) throw Error('Project request cancelled');
      try {
        const source = await inventory(device.id, teamId, signal);
        current();
        let folder = groupId ? source.settings.folders.find(folder => folder.account_group_id === groupId && (!originalOnly || folder.role === 'share') && (!strictTeam || folder.team_id === teamId)) : undefined;
        if (groupId && !folder && teamId && !strictTeam) {
          const personal = await inventory(device.id, undefined, signal);
          current();
          folder = personal.settings.folders.find(folder => folder.account_group_id === groupId && (!originalOnly || folder.role === 'share'));
          if (folder) return {source: personal, folder, deviceId: device.id};
        }
        if (!groupId || folder) return {source, folder, deviceId: device.id};
      } catch { current(); if (signal?.aborted) throw Error('Project request cancelled'); }
    }
    throw Error('Connect to a verified computer to manage synced projects');
  }
  async function manage(source: Source, deviceId: string, args: {action: 'initialize_project' | 'rename_project' | 'remove_project'; name?: string; path?: string; project_id?:string; team_id?: string},
    execution?: MobileEmployeeExecutionMetadata, signal?: AbortSignal) {
    source.current();
    if (signal?.aborted) throw Error('Project request cancelled');
    const reply = await performVerifiedMobileDeviceRequest(source.scopeId, deviceId, {method: 'POST',
      path: source.client.url(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, {}, {query: {deviceId}}), timeoutMs: 60000,
      body: {jsonrpc: '2.0', id: 'native-project-' + Date.now(), method: 'tools/call', params: {name: 'p1_system', arguments: {
        ...args, employee_id: source.employeeId, x_aglit_ai_tool_reason: execution?.toolReason || 'Manage synced projects',
        ...(execution ? {x_aglit_ai_risk_score: execution.riskScore} : {__userInitiated: true}),
      }}, context: {employeeId: source.employeeId, userHidden: true}, _meta: {source: execution ? 'agent' : 'user', persistExecution: execution !== undefined}},
    }, () => ({...getContext(), ...(signal ? {signal} : {})}));
    source.current();
    const result = reply.result as {isError?: boolean; _meta?: {result?: Record<string, unknown>}; content?: {type: string; text?: string}[]} | undefined;
    const text = result?.content?.find(item => item.type === 'text')?.text;
    const data = result?._meta?.result ?? (text ? JSON.parse(text) : null);
    if (reply.error || !result || result.isError || !data || data.success !== true || typeof data.project_id !== 'string') throw Error('Project change could not be verified');
    return data as Record<string, unknown> & {project_id: string};
  }
  return {
    async file(groupId:string, teamId:string|undefined, operation:Parameters<typeof mobileProjectFile>[4], local:Parameters<typeof mobileProjectFile>[5], signal?:AbortSignal) {
      const {folder,deviceId,source} = await projectSource(groupId,teamId,signal,true,true);
      if (!folder?.enabled || folder.role !== 'share') throw Error('Original project source unavailable');
      source.current();
      const result = await mobileProjectFile(getContext,ensureSession,deviceId,groupId,operation,local,signal);
      source.current();
      return result;
    },
    async acquireOwner(accountNamespace: string): Promise<() => void> {
      if (!/^[0-9a-f]{64}$/.test(accountNamespace)) throw Error('Native computer account required');
      const original = getContext(), issuer = nativeComputerIssuer();
      const current = () => {
        const now = getContext();
        if (!original.accountId || original.accountId === 'native-device-local' || original.signal?.aborted || now.signal?.aborted ||
          now.accountId !== original.accountId || now.scopeId !== original.scopeId || now.accountScopeId !== original.accountScopeId ||
          now.runtimeBaseUrl !== original.runtimeBaseUrl || new URL(now.runtimeBaseUrl).origin !== issuer || nativeComputerIssuer() !== issuer) throw Error('Project synchronization account changed');
      };
      current();
      const namespace = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, original.accountId!);
      current();
      if (namespace !== accountNamespace) throw Error('This phone computer belongs to another account');
      return current;
    },
    async initialize(name: string, execution?: MobileEmployeeExecutionMetadata, signal?: AbortSignal, teamId?: string): Promise<RuntimeApi.FolderSyncFolderView> {
      portableName(name);
      const {source, deviceId} = await projectSource(undefined, teamId, signal);
      const matching = source.settings.folders.filter(folder => folder.name === name &&
        (teamId ? folder.team_id === teamId : !folder.team_id));
      const groups = new Set(matching.map(folder => folder.account_group_id).filter(Boolean));
      if (matching.length > 1 || groups.size > 1) throw Error('More than one shared project uses this name');
      if (matching.length) {
        const existing = matching[0]; source.current();
        if (!existing.enabled) throw Error('This project is paused; resume it before adding it to this phone');
        if (!existing.account_group_id || !existing.connection) throw Error('Wait for this project to finish connecting');
        return existing;
      }
      // A mutation is sent once. An uncertain response must not create another project on a different peer.
      const saved = await manage(source, deviceId, {action: 'initialize_project', name, ...(teamId ? {team_id: teamId} : {})}, execution, signal);
      const current = await inventory(deviceId, teamId, signal);
      const folder = current.settings.folders.find(folder => folder.account_group_id === saved.project_id);
      if (!folder?.enabled || folder.name !== name) throw Error('Project registration could not be verified');
      return folder;
    },
    async rename(groupId: string, name: string, execution?: MobileEmployeeExecutionMetadata, signal?: AbortSignal, teamId?: string): Promise<RuntimeApi.FolderSyncFolderView> {
      portableName(name);
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(groupId)) throw Error('Registered project required');
      const {source, folder, deviceId} = await projectSource(groupId, teamId, signal);
      if (!folder) throw Error('Registered project required');
      const saved = await manage(source, deviceId, {action: 'rename_project', name, path: folder.local_path, ...(folder.team_id ? {team_id: folder.team_id} : {})}, execution, signal);
      if (saved.project_id !== groupId) throw Error('Project identity changed');
      const current = await inventory(deviceId, folder.team_id, signal);
      const renamed = current.settings.folders.find(folder => folder.account_group_id === groupId);
      if (!renamed || renamed.name !== name) throw Error('Project rename could not be verified');
      return renamed;
    },
    async remove(groupId:string, execution?:MobileEmployeeExecutionMetadata, signal?:AbortSignal, teamId?:string){
      if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(groupId))throw Error('Registered project required');
      const {source,folder,deviceId}=await projectSource(groupId,teamId,signal,true);
      if(!folder||folder.team_id!==teamId)throw Error('Choose a registered project in this team');
      const saved=await manage(source,deviceId,{action:'remove_project',project_id:groupId,...(teamId?{team_id:teamId}:{})},execution,signal);
      if(saved.project_id!==groupId||saved.sync_enabled!==false)throw Error('Project removal was not confirmed');
      source.current();return {id:groupId,name:folder.name};
    },
    async list(employeeId:string, deviceId?:string, teamId?:string):Promise<RuntimeApi.FolderSyncSettings> {
      if (deviceId) {
        const source=await inventory(deviceId,teamId);
        if(source.employeeId!==employeeId) throw Error('Original project source employee required');
        return source.settings;
      }
      const account=getContext();
      recordNativeComputerSync('discovery-started');
      const folders:RuntimeApi.FolderSyncFolderView[]=[];
      let unavailable=false;
      // Only the authenticated account registry can prove project deletion.
      // Peer inventories may be incomplete while a computer is offline.
      const registryController = new AbortController(), registryTimer = setTimeout(()=>registryController.abort(),12000);
      const registryCurrent = () => {
        const now=getContext();
        if(!account.accountId || now.accountId!==account.accountId || now.scopeId!==account.scopeId ||
            now.accountScopeId!==account.accountScopeId || now.runtimeBaseUrl!==account.runtimeBaseUrl ||
            nativeComputerIssuer()!==new URL(API_BASE_URL).origin || new URL(account.runtimeBaseUrl).origin!==nativeComputerIssuer()) throw Error('Project synchronization account changed');
      };
      const registered = (async () => {
        registryCurrent();
        const registry=await createMobilePublicApiClient(API_BASE_URL,{headers:account.headers}).invoke('/users/me/folder-sync/groups',{}, {signal:registryController.signal});
        registryCurrent();
        if(!Array.isArray(registry.groups)||registry.groups.length>256)throw Error('Registered project catalog unavailable');
        type RegisteredGroup={id:string;deleted:boolean;team_id?:string};
        if(registry.groups.some((group:RegisteredGroup)=>!group||typeof group.id!=='string'||typeof group.deleted!=='boolean'||!(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(group.id))||group.team_id!==undefined&&typeof group.team_id!=='string'))throw Error('Registered project catalog unavailable');
        return (registry.groups as RegisteredGroup[]).filter(group=>!group.deleted&&group.team_id===teamId).map(group=>group.id).sort();
      })().catch(()=>undefined).finally(()=>clearTimeout(registryTimer));
      const controller = new AbortController(), timer = setTimeout(()=>controller.abort(),12000);
      const devices=roster().slice(0,64);
      const accountKey=JSON.stringify([account.accountId,account.scopeId]);
      if(discoveryAccount!==accountKey){discoveryAccount=accountKey;discoveryCursor=0;}
      const start=devices.length?discoveryCursor%devices.length:0;
      const rotated=[...devices.slice(start),...devices.slice(0,start)];
      const preferred=rotated.find(device=>account.sessions[device.id]?.verifiedIdentityFingerprint);
      const queue=[...(preferred?[{device:preferred,advance:false}]:[]),...rotated.filter(device=>device!==preferred).map(device=>({device,advance:true}))];
      let next=0;
      const discover=async()=>{
        while (!controller.signal.aborted && next<queue.length) {
          const {device,advance}=queue[next++];
          if(advance)discoveryCursor=(devices.findIndex(item=>item.id===device.id)+1)%devices.length;
          try { const settings=(await inventory(device.id,teamId,controller.signal)).settings; if(settings.account_error)unavailable=true; folders.push(...settings.folders.filter(folder=>folder.account_group_id)); }
          catch { unavailable=true; recordNativeComputerSync('source-failed'); }
        }
      };
      try { await Promise.all([discover(),discover(),discover()]); if(controller.signal.aborted||next<queue.length)unavailable=true; } finally { clearTimeout(timer); }
      const registeredProjectIds=await registered; registryCurrent();
      const current=getContext();
      if(!account.accountId || current.accountId!==account.accountId || current.scopeId!==account.scopeId) throw Error('Project synchronization account changed');
      const unique=new Map<string,RuntimeApi.FolderSyncFolderView>();
      for(const folder of folders) if(!unique.has(folder.account_group_id!) || folder.role==='share') unique.set(folder.account_group_id!,folder);
      recordNativeComputerSync(unique.size ? 'discovery-found' : 'discovery-empty');
      return {employee_id:employeeId,folders:[...unique.values()].sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id)),...(registeredProjectIds?{registered_project_ids:registeredProjectIds}:{}),...(unavailable?{account_error:'Some project source computers are unavailable. Existing copies are retained.'}:{})};
    },
  };
}
