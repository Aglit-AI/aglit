import { Router, Request, Response } from 'express';
import { ProxyService } from '../services/proxy-service.js';

export interface ProxyRouterDependencies {
  proxyService: ProxyService;
}

export function createProxyRouter(deps: ProxyRouterDependencies) {
  const router = Router();

  // Generic iframe preview proxy
  router.get('/preview/:provider/:resourceId', async (req: Request, res: Response) => {
    try {
      const { provider, resourceId } = req.params;
      const { access_token, user_id } = req.query;

      if (!provider || !resourceId) {
        return res.status(400).json({ error: 'Provider and resource ID are required' });
      }

      if (!access_token || !user_id) {
        return res.status(401).json({ error: 'Access token and user ID are required' });
      }

      const proxyResult = await deps.proxyService.generatePreviewProxy(
        provider as string,
        resourceId as string,
        {
          accessToken: access_token as string,
          userId: user_id as string,
          ...req.query
        }
      );

      if (!proxyResult.success) {
        return res.status(proxyResult.statusCode || 500).json({ 
          error: proxyResult.error || 'Proxy failed' 
        });
      }

      // Set appropriate headers
      Object.entries(proxyResult.headers || {}).forEach(([key, value]) => {
        res.setHeader(key, value as string);
      });

      // Return the content
      if (proxyResult.contentType === 'text/html') {
        res.setHeader('Content-Type', 'text/html');
        res.send(proxyResult.content);
      } else {
        res.setHeader('Content-Type', proxyResult.contentType || 'application/octet-stream');
        res.send(proxyResult.content);
      }

    } catch (error) {
      console.error('Proxy error:', error);
      res.status(500).json({ error: 'Proxy request failed' });
    }
  });

  // Direct content proxy (for files, images, etc.)
  router.get('/content/:provider/:resourceId', async (req: Request, res: Response) => {
    try {
      const { provider, resourceId } = req.params;
      const { access_token, user_id } = req.query;

      if (!provider || !resourceId) {
        return res.status(400).json({ error: 'Provider and resource ID are required' });
      }

      if (!access_token || !user_id) {
        return res.status(401).json({ error: 'Access token and user ID are required' });
      }

      const contentResult = await deps.proxyService.fetchContent(
        provider as string,
        resourceId as string,
        {
          accessToken: access_token as string,
          userId: user_id as string,
          ...req.query
        }
      );

      if (!contentResult.success) {
        return res.status(contentResult.statusCode || 500).json({ 
          error: contentResult.error || 'Content fetch failed' 
        });
      }

      // Set appropriate headers
      Object.entries(contentResult.headers || {}).forEach(([key, value]) => {
        res.setHeader(key, value as string);
      });

      res.setHeader('Content-Type', contentResult.contentType || 'application/octet-stream');
      
      // Handle different content types
      if (contentResult.isBuffer) {
        res.send(Buffer.from(contentResult.content));
      } else {
        res.send(contentResult.content);
      }

    } catch (error) {
      console.error('Content proxy error:', error);
      res.status(500).json({ error: 'Content fetch failed' });
    }
  });

  return router;
}