import { DesktopAppProfileService } from '../services/profile/desktop-app-profile-service';
import { DesktopService } from '../services/core/desktop-automation-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { createTypedHandler } from '../utils/typed-handler';

export interface DesktopAppProfileRouterDependencies {
  desktopAppProfileService: DesktopAppProfileService;
  desktopService: DesktopService;
}

export function createDesktopAppProfileRouter(
  deps: DesktopAppProfileRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'desktop-app-profiles',
  });

  const listProfilesHandler = createTypedHandler<'/desktop-app-profiles', 'get'>(
    async (_req, res) => {
      try {
        const profiles = await deps.desktopAppProfileService.listProfiles();
        res.json({ profiles });
      } catch (error) {
        console.error('List desktop app profiles error:', error);
        res.status(500).json({ error: 'Failed to list desktop app profiles' });
      }
    }
  );

  const getProfileHandler = createTypedHandler<'/desktop-app-profiles/{profileId}', 'get'>(
    async (req, res) => {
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
    }
  );

  const createProfileHandler = createTypedHandler<'/desktop-app-profiles', 'post'>(
    async (req, res) => {
      try {
        const { name, description, allowedAppIds } = req.body || {};
        if (!name || typeof name !== 'string' || !name.trim()) {
          return res.status(400).json({ error: 'Profile name is required' });
        }
        if (!Array.isArray(allowedAppIds) || allowedAppIds.length === 0) {
          return res.status(400).json({ error: 'Provide at least one bundle ID or "*" wildcard' });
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
    }
  );

  const updateProfileHandler = createTypedHandler<'/desktop-app-profiles/{profileId}', 'put'>(
    async (req, res) => {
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
    }
  );

  const deleteProfileHandler = createTypedHandler<'/desktop-app-profiles/{profileId}', 'delete'>(
    async (req, res) => {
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
    }
  );

  // Get active resources for a profile
  const getProfileResourcesHandler = createTypedHandler<
    '/desktop-app-profiles/{profileId}/resources',
    'get'
  >(async (req, res) => {
    try {
      const { profileId } = req.params;
      const resources = deps.desktopAppProfileService.getActiveResources(profileId);
      res.json({ resources });
    } catch (error) {
      console.error('Get desktop app profile resources error:', error);
      res.status(500).json({ error: 'Failed to get profile resources' });
    }
  });

  // Get resources for a specific session
  const getSessionResourcesHandler = createTypedHandler<
    '/desktop-app-profiles/sessions/{sessionId}/resources',
    'get'
  >(async (req, res) => {
    try {
      const { sessionId } = req.params;
      const resources = deps.desktopAppProfileService.getResourcesForSession(sessionId);
      res.json({ resources });
    } catch (error) {
      console.error('Get session resources error:', error);
      res.status(500).json({ error: 'Failed to get session resources' });
    }
  });

  // Close all resources for a profile
  const closeProfileResourcesHandler = createTypedHandler<
    '/desktop-app-profiles/{profileId}/resources',
    'delete'
  >(async (req, res) => {
    try {
      const { profileId } = req.params;
      const resources = deps.desktopAppProfileService.getActiveResources(profileId);

      console.log(
        `🔧 [DesktopAppProfileRouter] Closing ${resources.length} resources for profile ${profileId}`
      );

      const closedResources: string[] = [];
      const failedResources: Array<{ resourceId: string; error: string }> = [];

      for (const resource of resources) {
        try {
          // Close by windowId if available, otherwise close entire app
          if (resource.windowId !== undefined) {
            await deps.desktopService.closeWindow(resource.appId, resource.windowId);
          } else {
            await deps.desktopService.closeApplication(resource.appId);
          }
          deps.desktopAppProfileService.unregisterResource(profileId, resource.resourceId);
          closedResources.push(resource.resourceId);
          console.log(`✅ [DesktopAppProfileRouter] Closed resource: ${resource.resourceId}`);
        } catch (error) {
          console.warn(
            `⚠️ [DesktopAppProfileRouter] Failed to close resource ${resource.resourceId}:`,
            error
          );
          failedResources.push({
            resourceId: resource.resourceId,
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      }

      res.json({
        success: failedResources.length === 0,
        closedCount: closedResources.length,
        closedResources,
        failedResources,
      });
    } catch (error) {
      console.error('Close desktop app profile resources error:', error);
      res.status(500).json({ error: 'Failed to close profile resources' });
    }
  });

  // Close resources for a specific chat session
  const closeSessionResourcesHandler = createTypedHandler<
    '/desktop-app-profiles/sessions/{sessionId}/resources',
    'delete'
  >(async (req, res) => {
    try {
      const { sessionId } = req.params;
      const resources = deps.desktopAppProfileService.getResourcesForSession(sessionId);

      console.log(
        `🔧 [DesktopAppProfileRouter] Closing ${resources.length} resources for session ${sessionId}`
      );

      const closedResources: string[] = [];
      const failedResources: Array<{ resourceId: string; error: string }> = [];

      for (const resource of resources) {
        try {
          // Close by windowId if available, otherwise close entire app
          if (resource.windowId !== undefined) {
            await deps.desktopService.closeWindow(resource.appId, resource.windowId);
          } else {
            await deps.desktopService.closeApplication(resource.appId);
          }
          // Find profileId to unregister
          const allProfiles = await deps.desktopAppProfileService.listProfiles();
          for (const profile of allProfiles) {
            deps.desktopAppProfileService.unregisterResource(profile.id, resource.resourceId);
          }
          closedResources.push(resource.resourceId);
          console.log(`✅ [DesktopAppProfileRouter] Closed resource: ${resource.resourceId}`);
        } catch (error) {
          console.warn(
            `⚠️ [DesktopAppProfileRouter] Failed to close resource ${resource.resourceId}:`,
            error
          );
          failedResources.push({
            resourceId: resource.resourceId,
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      }

      res.json({
        success: failedResources.length === 0,
        closedCount: closedResources.length,
        closedResources,
        failedResources,
      });
    } catch (error) {
      console.error('Close session resources error:', error);
      res.status(500).json({ error: 'Failed to close session resources' });
    }
  });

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
    {
      path: '/:profileId/resources',
      method: 'GET',
      handler: getProfileResourcesHandler,
    },
    {
      path: '/:profileId/resources',
      method: 'DELETE',
      handler: closeProfileResourcesHandler,
    },
    {
      path: '/sessions/:sessionId/resources',
      method: 'GET',
      handler: getSessionResourcesHandler,
    },
    {
      path: '/sessions/:sessionId/resources',
      method: 'DELETE',
      handler: closeSessionResourcesHandler,
    },
  ]);

  return baseRouter.getRouter();
}
