import type { RestrictedTeamRole } from '@aglit-ai/types';

// The encrypted generic tool route is admitted here and checked by the device.
const TOOL_EXECUTION = /^\/(?:agents\/[^/]+\/)?tools\/execute$/;
const READ_ROUTES = [
  /^\/agents(?:\/[^/]+(?:\/(?:chat-config|tasks|devices|model-catalog))?)?$/,
  /^\/chats(?:\/(?:active|[^/]+(?:\/(?:events\/stream|live-streams(?:\/devices)?|notification-presentation\/[^/]+|viewed-update|approval-oversight|queue))?))?$/,
  /^\/(?:session-assets|agents\/[^/]+\/session-assets)\//,
  /^\/(?:tasks|projects)(?:\/[^/]+)?$/,
  /^\/(?:capabilities|health)$/,
];

export function allowsRestrictedTeamRoute(role: RestrictedTeamRole, method: string, pathname: string): boolean {
  const path = pathname.replace(/^\/remote-access\/api(?=\/|$)/, '').replace(/\/$/, '');
  if (method === 'GET' && path === '/auth/session') return true;
  if (method === 'POST') return TOOL_EXECUTION.test(path) || path === '/assets/read' ||
    (role === 'delegator' && (path === '/chats/init' || path === '/chats/stream'));
  return (method === 'GET' || method === 'HEAD') && READ_ROUTES.some(pattern => pattern.test(path));
}
