import { Router, type RequestHandler } from 'express';

/** Exact, terminating bootstrap methods, mounted before protected content admission. */
export function createRemoteAccessBootstrapRouter(handlers: {
  resolveContext: RequestHandler;
  decryptBody: RequestHandler;
  createSession: RequestHandler;
  getState: RequestHandler;
}): Router {
  const router = Router();
  router.post('/auth/bootstrap', handlers.resolveContext, handlers.decryptBody, handlers.createSession);
  router.all('/auth/bootstrap', (_req, res) => res.status(405).json({ error: 'method_not_allowed' }));
  router.head('/auth', (_req, res) => res.status(405).end());
  router.get('/auth', handlers.resolveContext, handlers.getState);
  router.all('/auth', (_req, res) => res.status(405).json({ error: 'method_not_allowed' }));
  router.all('/chats/auth', (_req, res) => res.status(410).json({ error: 'route_gone' }));
  return router;
}
