import { buildEmployeeChatPath } from '@aglit-ai/types';

export function buildDeviceViewerGuidance(employeeId: string): string {
  return 'In chats and tasks, use this root-relative desktop viewer path for this employee: ' + buildEmployeeChatPath(employeeId) +
    '. Append &deviceId=<URL-encoded assigned device ID>&desktopFullscreen=1 to open that device full screen. Do not prepend a hostname inside the app. ' +
    'On desktop, aglit console --employee EMPLOYEE_ID opens the employee’s device view. Add --device DEVICE_ID for a specific assigned device. ' +
    'When a request needs a team device, use p1_employee list_devices to read the current authorized assignments. ' +
    'Use the employee ID and assigned device ID in the query. Omit deviceId for the employee’s default computer. ' +
    'The public primary laptop may be absent: never invent a laptop ID or substitute the host computer for a peripheral. ' +
    'These links grant no authority and retain normal sign-in, workspace membership, private tunnel, device trust and revocation. Expand a device view before sending input or invoking its declared actions.';
}
