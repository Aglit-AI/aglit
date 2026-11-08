import { createRuntimeApiClient, RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from '../utils/verifiedMobileDeviceRequest';

/** Closed adapters to the existing folder service, through native verified sessions.
 * No page-provided URL, credentials, account identity or arbitrary request is admitted. */
export function createMobileProjectSync(getContext: () => NativeDeviceAssetContext,
  roster: () => Array<{id:string}>, ensureSession: (id:string, signal?:AbortSignal, interactive?:boolean)=>Promise<void>) {
  const inventory = async (deviceId:string, teamId?:string, signal?:AbortSignal) => {
    const original = getContext();
    const current = () => {
      const now = getContext();
      if (!original.accountId || now.accountId !== original.accountId || now.scopeId !== original.scopeId ||
          !now.deviceIds.includes(deviceId) || !roster().some(row=>row.id===deviceId)) throw Error('Project synchronization account changed');
    };
    current(); await ensureSession(deviceId,signal,false); current();
    const client = createRuntimeApiClient({baseUrl:original.runtimeBaseUrl,context:'remote'});
    const read = async (endpoint:typeof RuntimeApiEndpoint.LIST_AGENTS | typeof RuntimeApiEndpoint.GET_AGENT_FOLDER_SYNC, employeeId?:string) => {
      current();
      const result = await performVerifiedMobileDeviceRequest(original.scopeId,deviceId,{method:'GET',
        path:client.url(endpoint,employeeId?{employeeId}:{},{query:{deviceId,...(teamId?{teamId}:{})}}),timeoutMs:15000},()=>({...getContext(),...(signal?{signal}:{})}));
      current(); return result;
    };
    const agents = await read(RuntimeApiEndpoint.LIST_AGENTS);
    const employeeId = agents.installedEmployeeId;
    if (typeof employeeId !== 'string' || !Array.isArray(agents.agents) || !agents.agents.some(row=>row?.id===employeeId)) throw Error('Original project source unavailable');
    const settings = await read(RuntimeApiEndpoint.GET_AGENT_FOLDER_SYNC,employeeId) as unknown as RuntimeApi.FolderSyncSettings;
    const fingerprint = getContext().sessions[deviceId]?.verifiedIdentityFingerprint;
    if (!fingerprint || !Array.isArray(settings.folders) || settings.folders.length > 128) throw Error('Verified project inventory unavailable');
    for (const folder of settings.folders) {
      if (!folder.connection || folder.connection.device_id !== deviceId || folder.connection.employee_id !== employeeId ||
          folder.connection.folder_id !== folder.id || folder.connection.identity_fingerprint !== fingerprint) throw Error('Project source identity changed');
    }
    return {settings,current,client,employeeId,scopeId:original.scopeId};
  };
  return {
    async list(employeeId:string, deviceId?:string, teamId?:string):Promise<RuntimeApi.FolderSyncSettings> {
      if (deviceId) {
        const source=await inventory(deviceId,teamId);
        if(source.employeeId!==employeeId) throw Error('Original project source employee required');
        return source.settings;
      }
      const account=getContext();
      const folders:RuntimeApi.FolderSyncFolderView[]=[];
      let unavailable=false;
      const controller = new AbortController(), timer = setTimeout(()=>controller.abort(),12000);
      const devices=roster().slice(0,64); let next=0;
      const discover=async()=>{
        while (!controller.signal.aborted && next<devices.length) {
          const device=devices[next++];
          try { folders.push(...(await inventory(device.id,teamId,controller.signal)).settings.folders.filter(folder=>folder.account_group_id)); }
          catch { unavailable=true; }
        }
      };
      try { await Promise.all([discover(),discover(),discover()]); } finally { clearTimeout(timer); }
      const current=getContext();
      if(!account.accountId || current.accountId!==account.accountId || current.scopeId!==account.scopeId) throw Error('Project synchronization account changed');
      const unique=new Map<string,RuntimeApi.FolderSyncFolderView>();
      for(const folder of folders) if(!unique.has(folder.account_group_id!) || folder.role==='share') unique.set(folder.account_group_id!,folder);
      return {employee_id:employeeId,folders:[...unique.values()].sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id)),...(unavailable?{account_error:'Some project source computers are unavailable. Existing copies are retained.'}:{})};
    },
    async exchange(deviceId:string, employeeId:string, input:RuntimeApi.FolderSyncExchangeInput, teamId?:string) {
      const source=await inventory(deviceId,teamId);
      if (source.employeeId!==employeeId || !source.settings.folders.some(folder=>folder.id===input.folder_id&&folder.enabled&&folder.account_group_id)) throw Error('Project source is no longer shared');
      source.current();
      const result=await performVerifiedMobileDeviceRequest(source.scopeId,deviceId,{method:'POST',
        path:source.client.url(RuntimeApiEndpoint.EXCHANGE_FOLDER_SYNC,{employeeId},{query:{deviceId}}),body:input,timeoutMs:60000},getContext);
      source.current(); return result;
    },
  };
}
