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
    for (const value of Object.values(req.params)) if (!safeId(value))
      return res.status(400).json({ error: 'Invalid pipeline identifier' });
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const handle = (action: (req: RemoteAccessRequest, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response, next: NextFunction) => {
      Promise.resolve(action(req as RemoteAccessRequest, res)).catch(error => {
        if (error?.code === 'ENOENT') return res.status(404).json({ error: 'Pipeline record not found' });
        next(error);
      });
    };
  for (const parameter of ['pipelineId', 'runId', 'commandId']) router.param(parameter, (req, res, next, value) => {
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
    if (!exactBody(req.body, ['repositoryUrl', 'branch', 'name']) ||
        typeof req.body.repositoryUrl !== 'string' || req.body.repositoryUrl.length > 2048 ||
        (req.body.branch !== undefined && (typeof req.body.branch !== 'string' || req.body.branch.length > 256)) ||
        (req.body.name !== undefined && (typeof req.body.name !== 'string' || req.body.name.length > 120)))
      return res.status(400).json({ error: 'Expected repositoryUrl and optional branch/name' });
    const result = await pipelines().registerRepository({
      repositoryUrl: req.body.repositoryUrl, branch: req.body.branch as string | undefined,
      name: req.body.name as string | undefined,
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
      typeof req.query.attemptId === 'string' && safeId(req.query.attemptId) ? req.query.attemptId : undefined))));
  router.post('/:pipelineId/runs', handle(async (req, res) => {
    if (!exactBody(req.body, [])) return res.status(400).json({ error: 'Expected an empty run request' });
    return res.status(202).json(await pipelines().requestRun(req.params.pipelineId, {
      requestedBy: req.authorizedPipelineScope!.actorEmail,
    }));
  }));
  return router;
}
