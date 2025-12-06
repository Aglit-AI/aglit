import { Request, Response } from 'express';

import { DesktopAppProfileService } from '../services/profile/desktop-app-profile-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

export interface DesktopAppProfileRouterDependencies {
  desktopAppProfileService: DesktopAppProfileService;
}

export function createDesktopAppProfileRouter(
  deps: DesktopAppProfileRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'desktop-app-profiles',
  });

  const listProfilesHandler = async (_req: Request, res: Response) => {
    try {
      const profiles = await deps.desktopAppProfileService.listProfiles();
      res.json({ profiles });
    } catch (error) {
      console.error('List desktop app profiles error:', error);
      res.status(500).json({ error: 'Failed to list desktop app profiles' });
    }
  };

  const getProfileHandler = async (req: Request, res: Response) => {
    try {
      const { profileId } = req.params;
      const profile = await deps.desktopAppProfileService.getProfile(profileId);
      if (!profile) {
        return res.status(404).json({ error: 'Desktop app profile not found' });
      }
      res.json({ profile });
    } catch (error) {
      console.error('Get desktop app profile error:', error);
      res.status(500).json({ error: 'Failed to get desktop app profile' });
    }
  };

  const createProfileHandler = async (req: Request, res: Response) => {
    try {
      const { name, description, allowedAppIds } = req.body || {};
      if (!name || typeof name !== 'string' || !name.trim()) {
        return res.status(400).json({ error: 'Profile name is required' });
      }
      if (!Array.isArray(allowedAppIds) || allowedAppIds.length === 0) {
        return res
          .status(400)
          .json({ error: 'Provide at least one bundle ID or "*" wildcard' });
      }

      const profile = await deps.desktopAppProfileService.createProfile({
        name,
        description,
        allowedAppIds,
      });
      res.status(201).json({ profile });
    } catch (error: any) {
      console.error('Create desktop app profile error:', error);
      res.status(500).json({ error: error?.message || 'Failed to create desktop app profile' });
    }
  };

  const updateProfileHandler = async (req: Request, res: Response) => {
    try {
      const { profileId } = req.params;
      const { name, description, allowedAppIds } = req.body || {};

      const payload: Record<string, unknown> = {};
      if (name !== undefined) {
        if (typeof name !== 'string') {
          return res.status(400).json({ error: 'name must be a string' });
        }
        payload.name = name;
      }

      if (description !== undefined) {
        if (typeof description !== 'string') {
          return res.status(400).json({ error: 'description must be a string' });
        }
        payload.description = description;
      }

      if (allowedAppIds !== undefined) {
        if (!Array.isArray(allowedAppIds)) {
          return res.status(400).json({ error: 'allowedAppIds must be an array of strings' });
        }
        payload.allowedAppIds = allowedAppIds;
      }

      if (Object.keys(payload).length === 0) {
        return res.status(400).json({ error: 'Provide at least one field to update' });
      }

      const profile = await deps.desktopAppProfileService.updateProfile(profileId, payload);
      res.json({ profile });
    } catch (error: any) {
      console.error('Update desktop app profile error:', error);
      const message = error?.message || 'Failed to update desktop app profile';
      if (message.includes('not found')) {
        res.status(404).json({ error: message });
      } else {
        res.status(500).json({ error: message });
      }
    }
  };

  const deleteProfileHandler = async (req: Request, res: Response) => {
    try {
      const { profileId } = req.params;
      await deps.desktopAppProfileService.deleteProfile(profileId);
      res.json({ success: true });
    } catch (error: any) {
      console.error('Delete desktop app profile error:', error);
      const message = error?.message || 'Failed to delete desktop app profile';
      if (message.includes('not found')) {
        res.status(404).json({ error: message });
      } else if (message.includes('Managed profiles')) {
        res.status(400).json({ error: message });
      } else {
        res.status(500).json({ error: message });
      }
    }
  };

  // Register routes using registerRoutes() so they're available via both REST and IPC
  baseRouter.registerRoutes([
    {
      path: '/',
      method: 'GET',
      handler: listProfilesHandler,
    },
    {
      path: '/:profileId',
      method: 'GET',
      handler: getProfileHandler,
    },
    {
      path: '/',
      method: 'POST',
      handler: createProfileHandler,
    },
    {
      path: '/:profileId',
      method: 'PUT',
      handler: updateProfileHandler,
    },
    {
      path: '/:profileId',
      method: 'DELETE',
      handler: deleteProfileHandler,
    },
  ]);

  return baseRouter.getRouter();
}
