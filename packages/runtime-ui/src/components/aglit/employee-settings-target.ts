import { executeTool } from '../../hooks/useToolsAPI';

/** Discover the installed employee on that authenticated device. Mailboxes and labels are not ownership. */
export async function resolveEmployeeSettingsTarget(deviceId: string): Promise<{employeeId:string;deviceId:string}> {
  const result = await executeTool({toolName:'p1_system',deviceId,persistExecution:false,
    args:{action:'get_device_metadata'},x_aglit_ai_tool_reason:'Read selected employee identity'});
  const identity = result.data as {deviceId?:unknown;employeeId?:unknown}|undefined;
  if (!result.success || result.isError || identity?.deviceId !== deviceId ||
      typeof identity.employeeId !== 'string' || !identity.employeeId.trim())
    throw Error(result.error || 'The selected computer could not identify its configured employee');
  return {deviceId,employeeId:identity.employeeId};
}
