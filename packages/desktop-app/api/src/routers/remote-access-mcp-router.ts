import { Router } from 'express';
import { mcpSecurity } from '../middleware/remote-api-access-security-middleware';

/** Retired remote endpoints retain their existing authorization boundary. */
export function createRemoteAccessMcpRouter(): Router {
  const router = Router();
  router.use((req, res, next) => {
    const path = req.path.replace(/^\/oauth(?=\/|$)/, '') || '/';
    const retired = /^(?:\/(?:mcp|tools|resources|prompts|authorize|token|register|revoke)(?:\/|$)|\/\.well-known\/oauth-(?:authorization-server|protected-resource)(?:\/|$))/.test(path) ||
      (path === '/' && req.method === 'POST');
    if (!retired) return next();
    mcpSecurity(req, res, error => {
      if (error) return next(error);
      res.status(410).json({ error: 'Remote MCP access is retired.' });
    });
  });
  return router;
}
