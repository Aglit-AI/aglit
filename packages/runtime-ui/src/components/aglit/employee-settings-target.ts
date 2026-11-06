import { p1_systemTools } from '../../generated/tool-client';

/** Discover the installed employee on that authenticated device. Mailboxes and labels are not ownership. */
export async function resolveEmployeeSettingsTarget(deviceId: string): Promise<{employeeId:string;deviceId:string}> {
  const result = await p1_systemTools.system({action:'get_device_metadata'},
    'Read selected employee identity',{deviceId,persistExecution:false});
  const identity = result.data as {deviceId?:unknown;employeeId?:unknown}|undefined;
  if (!result.success || result.isError || identity?.deviceId !== deviceId ||
      typeof identity.employeeId !== 'string' || !identity.employeeId.trim())
    throw Error(result.error || 'The selected computer could not identify its configured employee');
  return {deviceId,employeeId:identity.employeeId};
}
