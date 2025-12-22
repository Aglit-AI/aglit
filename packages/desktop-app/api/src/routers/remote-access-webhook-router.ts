import express, { Response, NextFunction } from 'express';
import { container } from 'tsyringe';

import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware.js';
import { ApiKeyService } from '../services/auth/api-key-service.js';
import { TaskSchedulerService } from '../services/task/task-scheduler-service.js';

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
  const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');
  const taskSchedulerService = container.resolve(TaskSchedulerService);

  const requireWebhookApiKey = async (req: any, res: Response, next: NextFunction) => {
    const resolvedAgentId = req.resolvedAgent?.agentId;
    const agentIdFromQuery =
      typeof req.query?.agentId === 'string' ? String(req.query.agentId) : null;
    const agentId = resolvedAgentId ?? agentIdFromQuery;

    if (!agentId) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'Agent ID could not be determined for webhook request.',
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
      const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
      if (!isValid) {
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

    (req as RemoteAccessRequest).webhookAgentId = agentId;
    return next();
  };

  router.post('/remote-access/webhooks/:eventType', requireWebhookApiKey, async (req, res) => {
    const eventType = typeof req.params.eventType === 'string' ? req.params.eventType.trim() : '';
    if (!eventType) {
      return res.status(400).json({
        success: false,
        error: 'invalid_event_type',
        message: 'eventType is required in the webhook path.',
      });
    }

    const agentId = (req as RemoteAccessRequest).webhookAgentId;
    if (!agentId) {
      return res.status(400).json({
        success: false,
        error: 'missing_agent_id',
        message: 'Agent ID could not be resolved for webhook request.',
      });
    }

    const receivedAt = new Date().toISOString();
    const headers = sanitizeWebhookHeaders(req.headers as Record<string, unknown>);
    const payload = req.body ?? null;

    try {
      const result = await taskSchedulerService.triggerWebhookEvent({
        agentId,
        eventType,
        payload,
        headers,
        receivedAt,
      });

      res.json({
        success: true,
        receivedAt,
        agentId,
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
