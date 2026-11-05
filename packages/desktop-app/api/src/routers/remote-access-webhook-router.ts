import express, { Response, NextFunction } from 'express';
import { container } from 'tsyringe';

import { TaskSchedulerService } from '../services/task/task-scheduler-service';
import { TaskWebhookService } from '../services/task/task-webhook-service';

const sanitizeWebhookHeaders = (
  headers: Record<string, unknown> | undefined
): Record<string, string> => {
  const blocked = new Set(['authorization', 'x-api-key', 'cookie']);
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (blocked.has(key.toLowerCase())) {
      continue;
    }
    if (Array.isArray(value)) {
      sanitized[key] = value.join(', ');
      continue;
    }
    if (typeof value === 'string') {
      sanitized[key] = value;
    }
  }
  return sanitized;
};

export function createRemoteAccessWebhookRouter(): express.Router {
  const router = express.Router();
  const taskSchedulerService = container.resolve(TaskSchedulerService);
  const taskWebhookService = container.resolve(TaskWebhookService);

  // An old integration URL must never process plaintext under the remote-access namespace.
  router.use('/remote-access/webhooks', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(410).json({ error: 'webhook_url_retired' });
  });

  const requireWebhookApiKey = async (req: any, res: Response, next: NextFunction) => {
    const config = await taskWebhookService.getConfig();
    if (!config.enabled) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Webhook endpoint not available.',
      });
    }

    const headerApiKey = req.headers['x-api-key'] as string | undefined;
    const bearer = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const bearerMatch = bearer.match(/^Bearer\s+(.+)$/i);
    const apiKey = headerApiKey ?? bearerMatch?.[1];

    if (!apiKey) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'API key is required for webhook access.',
      });
    }

    try {
      const key = await taskWebhookService.validateApiKey(apiKey);
      if (!key) {
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Invalid API key',
        });
      }
    } catch (error) {
      console.error('❌ [RemoteAccess] Webhook API key validation error:', error);
      return res.status(500).json({
        error: 'Webhook auth failed',
        message: 'Unable to verify API key. Please retry shortly.',
      });
    }

    return next();
  };

  router.post('/integrations/webhooks/:eventType', requireWebhookApiKey, async (req, res) => {
    const eventType = typeof req.params.eventType === 'string' ? req.params.eventType.trim() : '';
    if (!eventType) {
      return res.status(400).json({
        success: false,
        error: 'invalid_event_type',
        message: 'eventType is required in the webhook path.',
      });
    }

    const receivedAt = new Date().toISOString();
    const headers = sanitizeWebhookHeaders(req.headers as Record<string, unknown>);
    const payload = req.body ?? null;

    try {
      const result = await taskSchedulerService.triggerWebhookEvent({
        eventType,
        payload,
        headers,
        receivedAt,
      });

      res.json({
        success: true,
        receivedAt,
        eventType,
        matchedTaskIds: result.matchedTaskIds,
        matchedCount: result.matchedTaskIds.length,
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to handle webhook event:', error);
      res.status(500).json({
        success: false,
        error: 'webhook_processing_failed',
        message: 'Failed to process webhook event.',
      });
    }
  });

  return router;
}
