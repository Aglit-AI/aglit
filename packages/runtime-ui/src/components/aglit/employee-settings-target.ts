import { p1_systemTools } from '../../generated/tool-client';

/** Discover the installed employee on that authenticated device. Mailboxes and labels are not ownership. */
export async function resolveEmployeeSettingsTarget(deviceId: string): Promise<{employeeId:string;deviceId:string;local?:true}> {
  // A native selector can include this computer before it is remotely paired.
  // Discover its identity through the same canonical tool on the original IPC
  // transport, and use that result only for an exact requested-device match.
  if (typeof window !== 'undefined' && window.electronAPI?.invoke) {
    const local = await p1_systemTools.system({action:'get_device_metadata'},
      'Read original desktop identity',{persistExecution:false});
    const identity = local.data as {deviceId?:unknown;employeeId?:unknown}|undefined;
    if (!local.success || local.isError || typeof identity?.deviceId !== 'string' ||
        typeof identity.employeeId !== 'string' || !identity.employeeId.trim())
      throw Error(local.error || 'Original desktop identity unavailable');
    // The native header also presents this exact installed employee as agent:<id>.
    // Resolve that presentation alias from the tool result, never from a label.
    if (identity.deviceId === deviceId || deviceId === `agent:${identity.employeeId}`)
      return {deviceId:identity.deviceId,employeeId:identity.employeeId,local:true};
  }
  const result = await p1_systemTools.system({action:'get_device_metadata'},
    'Read selected employee identity',{deviceId,persistExecution:false});
  const identity = result.data as {deviceId?:unknown;employeeId?:unknown}|undefined;
  if (!result.success || result.isError || identity?.deviceId !== deviceId ||
      typeof identity.employeeId !== 'string' || !identity.employeeId.trim())
    throw Error(result.error || 'The selected computer could not identify its configured employee');
  return {deviceId,employeeId:identity.employeeId};
}
