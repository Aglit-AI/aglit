import { Router, type Request, type Response, type NextFunction } from 'express';
import { createDevicePipelineService } from '@aglit-ai/pipeline-app/device-service';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { getLocalSessionDeviceId } from '../services/chat/session-config-utils';

// One service per runtime; durable admission leases protect controller-generation overlaps.
let service: ReturnType<typeof createDevicePipelineService> | undefined;
const pipelines = () => service ??= createDevicePipelineService();
const safeId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9._:-]{1,200}$/.test(value);
const exactBody = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key)));

export function createRemotePipelinesRouter(): Router {
  const router = Router();
  router.use((request: Request, res: Response, next: NextFunction) => {
    const req = request as RemoteAccessRequest;
    const scope = req.authorizedPipelineScope;
    if (!scope || scope.deviceId !== getLocalSessionDeviceId())
      return res.status(403).json({ error: 'Authorized pipeline scope required' });
    if (!['GET', 'HEAD'].includes(req.method) && !scope.canManage)
      return res.status(403).json({ error: 'Pipeline management permission required' });
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use((req, res, next) => {
    const allowed = new Set(['deviceId', 'workspaceId',
      ...(req.method === 'GET' && /^\/[^/]+\/runs\/?$/.test(req.path) ? ['before'] : []),
      ...(req.method === 'GET' && req.path.endsWith('/logs') ? ['attemptId'] : [])]);
    if (Object.keys(req.query).some(key => !allowed.has(key)) ||
        Object.values(req.query).some(value => typeof value !== 'string') ||
        (req.query.attemptId !== undefined && !safeId(req.query.attemptId)))
      return res.status(400).json({ error: 'Invalid pipeline query' });
    next();
  });
  const handle = (action: (req: RemoteAccessRequest, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response, _next: NextFunction) => {
      Promise.resolve(action(req as RemoteAccessRequest, res)).catch(error => {
        if (error?.code === 'ENOENT' || /(?:Pipeline|Repository|run|attempt|command) (?:record )?not found/i.test(error?.message || ''))
          return res.status(404).json({ error: 'Pipeline record not found' });
        if (/^(?:Invalid |Repository must |Unknown history cursor|Unsupported pipeline)/.test(error?.message || ''))
          return res.status(400).json({ error: 'Invalid pipeline request' });
        if (/Another pipeline service owns/.test(error?.message || ''))
          return res.status(503).json({ error: 'Pipeline controller is unavailable' });
        console.error('[RemotePipelines] Operation failed', error);
        return res.status(502).json({ error: 'Pipeline operation could not be completed. Refresh to inspect its saved state.' });
      });
    };
  for (const parameter of ['pipelineId', 'runId', 'commandId']) router.param(parameter, (_req, res, next, value) => {
    if (parameter === 'commandId'
      ? typeof value !== 'string' || value.length > 1024 || !value.split('/').every(safeId)
      : !safeId(value)) return res.status(400).json({ error: 'Invalid pipeline identifier' });
    next();
  });
  router.get('/', handle(async (req, res) => res.json({
    ...await pipelines().listPipelines(), deviceId: req.authorizedPipelineScope!.deviceId,
    permissions: { manage: req.authorizedPipelineScope!.canManage },
  })));
  router.get('/repositories', handle(async (_req, res) => res.json(await pipelines().listRepositories())));
  router.post('/repositories', handle(async (req, res) => {
    const body = (req as RemoteAccessRequest & { decryptedBody?: unknown }).decryptedBody ?? req.body;
    if (!exactBody(body, ['repositoryUrl', 'branch', 'name']) ||
        typeof body.repositoryUrl !== 'string' || body.repositoryUrl.length > 2048 ||
        (body.branch !== undefined && (typeof body.branch !== 'string' || body.branch.length > 256)) ||
        (body.name !== undefined && (typeof body.name !== 'string' || body.name.length > 120)))
      return res.status(400).json({ error: 'Expected repositoryUrl and optional branch/name' });
    const result = await pipelines().registerRepository({
      repositoryUrl: body.repositoryUrl, branch: body.branch as string | undefined,
      name: body.name as string | undefined,
    });
    return res.status(201).json(result);
  }));
  router.get('/:pipelineId', handle(async (req, res) => res.json(await pipelines().getPipeline(req.params.pipelineId))));
  router.get('/:pipelineId/runs', handle(async (req, res) => {
    if (req.query.before !== undefined && !safeId(req.query.before))
      return res.status(400).json({ error: 'Invalid pipeline history cursor' });
    return res.json(await pipelines().listRuns(req.params.pipelineId, {
      limit: 20, ...(typeof req.query.before === 'string' ? { before: req.query.before } : {}),
    }));
  }));
  router.get('/:pipelineId/runs/:runId', handle(async (req, res) => res.json(await pipelines().getRun(req.params.pipelineId, req.params.runId))));
  router.get('/:pipelineId/runs/:runId/commands/:commandId/logs', handle(async (req, res) =>
    res.json(await pipelines().getCommandLog(req.params.pipelineId, req.params.runId, req.params.commandId,
      typeof req.query.attemptId === 'string' ? req.query.attemptId : undefined))));
  router.post('/:pipelineId/runs', handle(async (req, res) => {
    if (!exactBody((req as RemoteAccessRequest & { decryptedBody?: unknown }).decryptedBody ?? req.body, [])) return res.status(400).json({ error: 'Expected an empty run request' });
    return res.status(202).json(await pipelines().requestRun(req.params.pipelineId, {
      requestedBy: req.authorizedPipelineScope!.actorEmail,
    }));
  }));
  return router;
}
