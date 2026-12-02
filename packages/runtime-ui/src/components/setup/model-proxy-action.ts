import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { p1_systemTools } from '../../generated/tool-client';
import type { RuntimeApi, ToolInput } from '@aglit-ai/types';

type ModelProxyArgs = Omit<Extract<ToolInput<'p1_system'>, {action:'model_proxy'|'model_proxy_read'}>, 'action'>;

async function runModelProxyAction(args: ModelProxyArgs, deviceId?: string, employeeId = args.employee_id, signal?: AbortSignal) {
  const result = await p1_systemTools.system(
    {action:['list','credentials','catalog','discover','discover_local'].includes(args.model_action)?'model_proxy_read':'model_proxy',...args},
    'Manage model proxy settings',
    {employeeId,deviceId,signal,persistExecution:false});
  if (!result.success || result.isError || !result.data) throw Error(result.error || 'Model operation unavailable');
  return result.data as {action:'model_proxy';success?:boolean;saved_selection?:{provider:string;model:string;useModelProxy:boolean;connectionId:string|null};catalog_result:RuntimeApi.GetAgentModelCatalogOutput;snapshot:RuntimeApi.ModelConnectionSnapshot;anywhere_access?:{enabled:boolean;connected:boolean;require_two_factor:boolean;console_url:string};models:{id:string;displayName?:string}[];name:string;
    local_servers?:{url:string;name:string;added:boolean;models:{id:string;displayName?:string}[]}[]};
}


// Only simultaneous catalog reads share work, within the existing authenticated UI scope.
// Writes always reach the canonical tool and no completed account catalog is cached.
const catalogReads = new Map<string, ReturnType<typeof runModelProxyAction>>();
function catalogScope() {
  const state = useRemoteScopeStore.getState();
  return JSON.stringify([state.cacheEpoch,state.deviceId,state.apiBasePath,state.activeContext?.authenticatedEmail]);
}
export async function modelProxyAction(args: ModelProxyArgs, deviceId?: string, employeeId = args.employee_id, signal?: AbortSignal) {
  if (args.model_action !== 'catalog') return runModelProxyAction(args,deviceId,employeeId,signal);
  const scope = catalogScope();
  const key = JSON.stringify([scope,deviceId,employeeId,Object.entries(args).sort(([a],[b]) => a.localeCompare(b))]);
  let pending = signal ? undefined : catalogReads.get(key);
  if (!pending) {
    pending = runModelProxyAction(args,deviceId,employeeId,signal);
    if (!signal && catalogReads.size < 64) {
      catalogReads.set(key,pending);
      void pending.finally(() => { if (catalogReads.get(key) === pending) catalogReads.delete(key); }).catch(() => {});
    }
  }
  const result = await pending;
  if (catalogScope() !== scope) throw Error('Account or selected device changed while loading models.');
  return result;
}
