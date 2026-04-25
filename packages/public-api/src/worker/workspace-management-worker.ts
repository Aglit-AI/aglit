import type { Context, MiddlewareHandler } from 'hono';
import { Hono } from 'hono';

export type WorkspaceManagementWorkerDependencies = {
  requireAuth: MiddlewareHandler;
  getEffectiveAglitsHandler: (c: Context) => Promise<Response>;
  forwardWorkspaceRequest: (c: Context, workspacePath: string) => Promise<Response>;
};

export const createWorkspaceManagementWorker = (deps: WorkspaceManagementWorkerDependencies) => {
  const app = new Hono();
  app.get('/me/workspaces', deps.requireAuth, c => deps.getEffectiveAglitsHandler(c));
  app.post('/me/workspaces', c => deps.forwardWorkspaceRequest(c, '/me/workspaces'));
  app.get('/me/workspaces/persistent-device', c =>
    deps.forwardWorkspaceRequest(c, '/me/workspaces/persistent-device')
  );
  app.post('/me/workspaces/persistent-device/ensure', c =>
    deps.forwardWorkspaceRequest(c, '/me/workspaces/persistent-device/ensure')
  );
  app.get('/me/workspaces/persistent-device/connection', c =>
    deps.forwardWorkspaceRequest(c, '/me/workspaces/persistent-device/connection')
  );
  app.get('/me/workspaces/company-allowlist', c =>
    deps.forwardWorkspaceRequest(c, '/me/workspaces/company-allowlist')
  );
  app.post('/me/workspaces/company-allowlist', c =>
    deps.forwardWorkspaceRequest(c, '/me/workspaces/company-allowlist')
  );
  app.put('/me/workspaces/:workspaceId', c =>
    deps.forwardWorkspaceRequest(
      c,
      `/me/workspaces/${encodeURIComponent(c.req.param('workspaceId'))}`
    )
  );
  app.delete('/me/workspaces/:workspaceId', c =>
    deps.forwardWorkspaceRequest(
      c,
      `/me/workspaces/${encodeURIComponent(c.req.param('workspaceId'))}`
    )
  );
  app.post('/me/workspaces/:workspaceId/refresh', c =>
    deps.forwardWorkspaceRequest(
      c,
      `/me/workspaces/${encodeURIComponent(c.req.param('workspaceId'))}/refresh`
    )
  );
  app.put('/me/workspaces/:workspaceId/artifact', c =>
    deps.forwardWorkspaceRequest(
      c,
      `/me/workspaces/${encodeURIComponent(c.req.param('workspaceId'))}/artifact`
    )
  );
  app.get('/me/workspaces/:workspaceId/artifact', c =>
    deps.forwardWorkspaceRequest(
      c,
      `/me/workspaces/${encodeURIComponent(c.req.param('workspaceId'))}/artifact`
    )
  );
  app.get('/me/workspaces/:workspaceId/history', c =>
    deps.forwardWorkspaceRequest(
      c,
      `/me/workspaces/${encodeURIComponent(c.req.param('workspaceId'))}/history`
    )
  );
  return app;
};
