import type { Env, Hono } from 'hono';
import { registerRemoteAccessWorkerApp } from './remote-access/worker-app';

export {
  buildWorkspaceBootstrapAuthFallback,
  materializeWorkspaceAccessPayloadForPublicRequest,
} from './remote-access/worker-app';
export type { RemoteAccessApiVariables } from './remote-access/worker-app';

/**
 * Stable proxy facade. The internal registrar installs the scoped service
 * middleware before any remote route and terminates unmatched requests with
 * the standalone deny-by-default 404 boundary.
 */
export function applyRemoteAccessApiRoutes<E extends Env>(
  targetApp: Hono<E>,
  options: { standalone?: boolean } = {}
): void {
  registerRemoteAccessWorkerApp(targetApp, options);
}
