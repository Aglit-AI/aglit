import { isValidChatModeParam } from '@aglit-ai/types';
import { matchRemoteRoute } from '../config/remote-route-paths';

/** Route identity only: never forward auth tokens, follow-up text or approval data. */
export function nativeAppRouteLink(address: string): string | null {
  try {
    const source = new URL(address);
    if (!['http:', 'https:'].includes(source.protocol) || source.username || source.password) return null;
    const route = matchRemoteRoute(source.pathname);
    const id = (value: string | null) => value && value.length <= 256 && !/[\/\\?#\s]/.test(value) ? value : null;
    const deviceId = id(route.deviceId);
    if (!route.matched || !deviceId) return null;
    let target: URL;
    if (route.page === 'chat' || route.page === 'new-chat') {
      const sessionId = id(route.sessionId);
      if (route.page === 'chat' && !sessionId) return null;
      target = new URL('aglit-ai://devices/' + encodeURIComponent(deviceId) + '/chats' +
        (sessionId ? '/' + encodeURIComponent(sessionId) : ''));
    } else if (route.page === 'tasks' && source.searchParams.getAll('taskId').length === 1 && id(source.searchParams.get('taskId'))) {
      target = new URL('aglit-ai://dashboard');
      target.searchParams.set('deviceId', deviceId);
      target.searchParams.set('taskId', source.searchParams.get('taskId')!);
    } else return null;
    const employeeId = id(source.searchParams.get('employeeId'));
    if (employeeId && source.searchParams.getAll('employeeId').length === 1) target.searchParams.set('employeeId', employeeId);
    const mode = source.searchParams.get('mode');
    if (isValidChatModeParam(mode) && source.searchParams.getAll('mode').length === 1) target.searchParams.set('mode', mode);
    return target.href;
  } catch { return null; }
}
