// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// What a delegator or viewer may open on another person's computer.
import type { RestrictedTeamRole } from '@aglit-ai/types';

// The encrypted generic tool route is admitted here and checked by the device.
const TOOL_EXECUTION = /^\/(?:agents\/[^/]+\/)?tools\/execute$/;
const DESKTOP_VIEW_START = /^\/chats\/[^/]+\/live-streams\/desktop\/start$/;
const WEBRTC_CREATE = /^\/chats\/(?:remote-desktop\/webrtc\/connect|[^/]+\/remote-desktop\/webrtc\/sessions)$/;
// Older devices only issue regular session IDs. Allowing watch-only signaling
// by ID keeps the relay closed to control peers during a mixed-version rollout.
const WATCH_SESSION = /^\/chats\/[^/]+\/remote-desktop\/webrtc\/sessions\/rdw-watch-[a-z0-9]+-[a-z0-9]+(\/(?:offer|ice|events))?$/;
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
  if (method === 'POST' && (DESKTOP_VIEW_START.test(path) || WEBRTC_CREATE.test(path))) return true;
  const stream = WATCH_SESSION.exec(path);
  if (stream) {
    const operation = stream[1];
    return (method === 'POST' && (operation === '/offer' || operation === '/ice')) ||
      (method === 'GET' && (!operation || operation === '/events')) ||
      (method === 'DELETE' && !operation);
  }
  if (method === 'POST') return TOOL_EXECUTION.test(path) || path === '/assets/read' ||
    (role === 'delegator' && (path === '/chats/init' || path === '/chats/stream'));
  return (method === 'GET' || method === 'HEAD') && READ_ROUTES.some(pattern => pattern.test(path));
}
