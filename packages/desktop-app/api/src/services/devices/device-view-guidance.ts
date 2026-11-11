import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { getAppBaseUrl } from '../../config/remote-config';

/** Presentation links use the configured console and the existing native runtime identity. */
export function buildDeviceViewerGuidance(employeeId: string): string {
  const view = new URL('/devices/' + encodeURIComponent(getLocalSessionDeviceId()) + '/chats', getAppBaseUrl());
  view.searchParams.set('employeeId', employeeId);
  return 'Aglit device viewer for this runtime and agent: ' + view.href +
    '. Add &registeredDeviceId=<URL-encoded registered device ID>&desktopFullscreen=1 to open that assigned device full screen. ' +
    'Use the configured console origin in this link; never substitute a production domain or local API port. ' +
    'When a request needs a team device, use p1_employee list_devices to read the current authorized assignments. ' +
    'The /devices/ path parameter is the native runtime ID, not workspace employee_id. For another laptop-backed employee, list_devices device_id supplies its route ID; otherwise retain its existing authenticated runtime URL or backend control link. ' +
    'The public primary laptop may be absent: never invent a laptop ID or substitute the host computer for a peripheral. ' +
    'These links grant no authority and retain normal sign-in, workspace membership, private tunnel, device trust and revocation. Expand a device view before sending input or invoking its declared actions.';
}
