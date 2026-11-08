import { p1_systemTools } from '../../generated/tool-client';
import type { RuntimeApi, ToolInput } from '@aglit-ai/types';

type ModelProxyArgs = Omit<Extract<ToolInput<'p1_system'>, {action:'model_proxy'|'model_proxy_read'}>, 'action'>;

export async function modelProxyAction(args: ModelProxyArgs, deviceId?: string, employeeId = args.employee_id) {
  const result = await p1_systemTools.system(
    {action:['list','credentials','catalog','discover'].includes(args.model_action)?'model_proxy_read':'model_proxy',...args},
    'Manage model proxy settings',
    {employeeId,deviceId,persistExecution:false});
  if (!result.success || result.isError || !result.data) throw Error(result.error || 'Model operation unavailable');
  return result.data as {action:'model_proxy';success?:boolean;catalog_result:RuntimeApi.GetAgentModelCatalogOutput;snapshot:RuntimeApi.ModelConnectionSnapshot;anywhere_access?:{enabled:boolean;connected:boolean;require_two_factor:boolean;console_url:string};models:{id:string;displayName?:string}[];name:string};
}
