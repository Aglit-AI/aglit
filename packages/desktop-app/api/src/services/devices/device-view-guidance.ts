import { buildEmployeeChatPath } from '@aglit-ai/types';
import { getAppBaseUrl } from '../../config/remote-config';

/** Presentation links use the configured console and the existing native runtime identity. */
export function buildDeviceViewerGuidance(employeeId: string): string {
  const view = new URL(buildEmployeeChatPath(employeeId), getAppBaseUrl());
  return 'Aglit device viewer for this runtime and agent: ' + view.href +
    '. Add ?deviceId=<URL-encoded assigned device ID>&desktopFullscreen=1 to open that device full screen. ' +
    'When aglit web opens an authenticated Console on an environment alias, use that command’s returned origin and the same verified tab with this path and query. ' +
    'When a request needs a team device, use p1_employee list_devices to read the current authorized assignments. ' +
    'Use the employee_id in the path and the assigned device ID in the query. Omit deviceId for the employee’s default computer. ' +
    'The public primary laptop may be absent: never invent a laptop ID or substitute the host computer for a peripheral. ' +
    'These links grant no authority and retain normal sign-in, workspace membership, private tunnel, device trust and revocation. Expand a device view before sending input or invoking its declared actions.';
}
