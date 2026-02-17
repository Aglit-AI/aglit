import { Request, Response, Router } from 'express';

import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import {
  createGlobalSkill,
  deleteGlobalSkill,
  getGlobalSkill,
  GLOBAL_SKILL_LIMITS,
  listGlobalSkills,
  listGlobalSkillsForAgent,
  replaceGlobalSkillsForAgent,
  updateGlobalSkill,
} from '../services/skills/global-skills-service';

type SkillsRouterConfig = Partial<BaseRouterConfig>;

const sendError = (res: Response, status: number, message: string): Response =>
  res.status(status).json({ success: false, error: message });

export function createSkillsRouter(config: SkillsRouterConfig = {}): Router {
  const baseRouter = new BaseRouter({
    mode: config.mode ?? 'both',
    prefix: config.prefix ?? 'skills',
    enableCSRF: config.enableCSRF ?? false,
  });

  baseRouter.registerRoutes([
    {
      path: '/',
      method: 'GET',
      handler: async (_req: Request, res: Response) => {
        const skills = await listGlobalSkills();
        res.json({
          success: true,
          limits: GLOBAL_SKILL_LIMITS,
          skills,
        });
      },
    },
    {
      path: '/',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const name = typeof req.body?.name === 'string' ? req.body.name : '';
        if (!name.trim()) {
          return sendError(res, 400, 'name is required');
        }

        try {
          const skill = await createGlobalSkill({
            name,
            description: req.body?.description,
            kind: req.body?.kind,
            website: req.body?.website,
            appId: req.body?.appId,
            tags: req.body?.tags,
            content: req.body?.content,
            actions: req.body?.actions,
            agentIds: req.body?.agentIds,
          });
          return res.status(201).json({ success: true, skill });
        } catch (error) {
          return sendError(
            res,
            400,
            error instanceof Error ? error.message : 'Failed to create skill'
          );
        }
      },
    },
    {
      path: '/:skillId',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const skill = await getGlobalSkill(req.params.skillId);
        if (!skill) {
          return sendError(res, 404, 'Skill not found');
        }
        return res.json({ success: true, skill });
      },
    },
    {
      path: '/:skillId',
      method: 'PUT',
      handler: async (req: Request, res: Response) => {
        try {
          const skill = await updateGlobalSkill(req.params.skillId, {
            name: req.body?.name,
            description: req.body?.description,
            kind: req.body?.kind,
            website: req.body?.website,
            appId: req.body?.appId,
            tags: req.body?.tags,
            content: req.body?.content,
            actions: req.body?.actions,
            agentIds: req.body?.agentIds,
          });
          if (!skill) {
            return sendError(res, 404, 'Skill not found');
          }
          return res.json({ success: true, skill });
        } catch (error) {
          return sendError(
            res,
            400,
            error instanceof Error ? error.message : 'Failed to update skill'
          );
        }
      },
    },
    {
      path: '/:skillId',
      method: 'DELETE',
      handler: async (req: Request, res: Response) => {
        const deleted = await deleteGlobalSkill(req.params.skillId);
        if (!deleted) {
          return sendError(res, 404, 'Skill not found');
        }
        return res.json({ success: true });
      },
    },
    {
      path: '/agent/:agentId',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const { agentId } = req.params;
        const skills = await listGlobalSkillsForAgent(agentId);
        return res.json({ success: true, agentId, skills });
      },
    },
    {
      path: '/agent/:agentId',
      method: 'PUT',
      handler: async (req: Request, res: Response) => {
        const { agentId } = req.params;
        const skillIds = Array.isArray(req.body?.skillIds) ? req.body.skillIds : null;
        if (!skillIds) {
          return sendError(res, 400, 'skillIds array is required');
        }
        const skills = await replaceGlobalSkillsForAgent(agentId, skillIds);
        return res.json({ success: true, agentId, skills });
      },
    },
  ]);

  return baseRouter.getRouter();
}
