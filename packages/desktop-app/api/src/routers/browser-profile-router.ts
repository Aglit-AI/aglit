import { BrowserService } from '../services/core/browser/browser-automation-service';
import { BrowserProfileService } from '../services/profile/browser-profile-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { createTypedHandler } from '../utils/typed-handler';

export interface BrowserProfileRouterDependencies {
  browserProfileService: BrowserProfileService;
  browserService: BrowserService;
}

export function createBrowserProfileRouter(
  deps: BrowserProfileRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'browser-profiles',
  });

  // List all browser profiles
  const listProfilesHandler = createTypedHandler<'/browser-profiles', 'get'>(async (_req, res) => {
    try {
      const profiles = await deps.browserProfileService.listProfiles();
      res.json({ profiles });
    } catch (error) {
      console.error('List profiles error:', error);
      res.status(500).json({ error: 'Failed to list browser profiles' });
    }
  });

  // Get a specific browser profile
  const getProfileHandler = createTypedHandler<'/browser-profiles/{profileId}', 'get'>(
    async (req, res) => {
      try {
        const { profileId } = req.params;
        const profile = await deps.browserProfileService.getProfile(profileId);

        if (!profile) {
          return res.status(404).json({ error: 'Profile not found' });
        }

        res.json({ profile });
      } catch (error) {
        console.error('Get profile error:', error);
        res.status(500).json({ error: 'Failed to get browser profile' });
      }
    }
  );

  // Create a new browser profile
  const createProfileHandler = createTypedHandler<'/browser-profiles', 'post'>(async (req, res) => {
    try {
      const { name, description, settings } = req.body;

      if (!name || typeof name !== 'string' || name.trim() === '') {
        return res.status(400).json({ error: 'Profile name is required' });
      }

      const profile = await deps.browserProfileService.createProfile({
        name: name.trim(),
        description: description || '',
        settings: settings || {},
      });

      res.status(201).json({ profile });
    } catch (error) {
      console.error('Create profile error:', error);
      res.status(500).json({ error: 'Failed to create browser profile' });
    }
  });

  // Update an existing browser profile
  const updateProfileHandler = createTypedHandler<'/browser-profiles/{profileId}', 'put'>(
    async (req, res) => {
      try {
        const { profileId } = req.params;
        const { name, description, settings } = req.body;

        const updateData: any = {};
        if (name !== undefined) updateData.name = name;
        if (description !== undefined) updateData.description = description;
        if (settings !== undefined) updateData.settings = settings;

        const profile = await deps.browserProfileService.updateProfile(profileId, updateData);
        res.json({ profile });
      } catch (error) {
        console.error('Update profile error:', error);
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        if (errorMessage.includes('not found')) {
          res.status(404).json({ error: 'Profile not found' });
        } else {
          res.status(500).json({ error: 'Failed to update browser profile' });
        }
      }
    }
  );

  // Delete a browser profile
  const deleteProfileHandler = createTypedHandler<'/browser-profiles/{profileId}', 'delete'>(
    async (req, res) => {
      try {
        const { profileId } = req.params;
        await deps.browserProfileService.deleteProfile(profileId);
        res.json({ success: true, message: 'Profile deleted successfully' });
      } catch (error) {
        console.error('Delete profile error:', error);
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        if (errorMessage.includes('not found')) {
          res.status(404).json({ error: 'Profile not found' });
        } else {
          res.status(500).json({ error: 'Failed to delete browser profile' });
        }
      }
    }
  );

  // Launch browser with specific profile
  const launchProfileHandler = createTypedHandler<'/browser-profiles/{profileId}/launch', 'post'>(
    async (req, res) => {
      try {
        const { profileId } = req.params;
        const { headless = false, url, forkProfile } = req.body;

        console.log(
          `🔍 [BrowserProfileRouter] Launch handler called with profileId: "${profileId}"`
        );
        console.log(`🔍 [BrowserProfileRouter] Request params:`, req.params);
        console.log(`🔍 [BrowserProfileRouter] Request body:`, req.body);

        // Load the browser profile
        const profile = await deps.browserProfileService.getProfile(profileId);
        if (!profile) {
          console.error(`❌ [BrowserProfileRouter] Profile not found for ID: "${profileId}"`);
          return res.status(404).json({ error: 'Browser profile not found' });
        }

        const mode =
          typeof forkProfile === 'boolean'
            ? forkProfile
              ? 'forked (isolated instance)'
              : 'shared (single instance)'
            : 'profile default';
        console.log(
          `🚀 [BrowserProfileRouter] Launching browser with profile ${mode}: ${profile.name} (${profileId})`
        );

        // Mark profile as used
        await deps.browserProfileService.markProfileAsUsed(profileId);

        // Create browser session with profile's security settings
        const securitySettings = profile.settings?.securitySettings;

        const allowedOrigins = securitySettings?.allowedOrigins;

        const options = {
          headless: Boolean(headless),
          allowedOrigins,
          browserProfileId: profileId,
          timeoutMs: 30000,
          forkProfile: false,
        };

        // Generate unique session ID while associating with profile
        const sessionId = `${profileId}-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
        const windowId = deps.browserService.generateBrowserId();
        const session = await deps.browserService.getOrCreateSession(
          sessionId,
          options,
          'browser-profile-manager', // Default agent ID for standalone browser profiles
          windowId
        );

        // If URL provided, navigate to it
        let navigationResult;
        if (url && typeof url === 'string') {
          navigationResult = await deps.browserService.navigateToUrl(
            sessionId,
            windowId,
            url,
            options,
            'browser-profile-manager'
          );
        }

        const sessionStats = deps.browserService.getSessionStats(sessionId);

        res.json({
          success: true,
          profile: {
            id: profile.id,
            name: profile.name,
            description: profile.description,
          },
          session: {
            sessionId: session.sessionId,
            browserProfileId: session.browserProfileId,
            agentId: session.agentId,
            windowId,
            createdAt: session.createdAt,
          },
          securitySettings: {
            allowedOrigins: allowedOrigins || null,
            hasRestrictions: Boolean(allowedOrigins?.length),
          },
          navigation: navigationResult,
          stats: sessionStats,
        });
      } catch (error) {
        console.error('Launch profile error:', error);
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        res.status(500).json({
          error: 'Failed to launch browser with profile',
          details: errorMessage,
        });
      }
    }
  );

  // Get browser sessions for a specific profile
  const getProfileSessionsHandler = createTypedHandler<
    '/browser-profiles/{profileId}/sessions',
    'get'
  >(async (req, res) => {
    try {
      const { profileId } = req.params;

      // Get the profile to ensure it exists
      const profile = await deps.browserProfileService.getProfile(profileId);
      if (!profile) {
        return res.status(404).json({ error: 'Profile not found' });
      }

      // Get sessions for this profile from browser service
      const sessions = await deps.browserService.getSessionsForProfile(profileId);

      res.json({ sessions });
    } catch (error) {
      console.error('Get profile sessions error:', error);
      res.status(500).json({ error: 'Failed to get profile sessions' });
    }
  });

  // Stream browser profile updates (similar to chat updates)
  const streamProfilesHandler = createTypedHandler<'/browser-profiles/stream', 'get'>(
    async (req, res) => {
      try {
        // Set up SSE headers
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Cache-Control',
        });

        // Send initial profile list
        const profiles = await deps.browserProfileService.listProfiles();
        res.write(`data: ${JSON.stringify({ type: 'profiles', profiles })}\n\n`);

        // Set up listener for profile updates
        const listener = (eventData: any) => {
          res.write(`data: ${JSON.stringify(eventData)}\n\n`);
        };

        deps.browserProfileService.onProfileUpdate(listener);

        // Clean up on connection close
        req.on('close', () => {
          deps.browserProfileService.removeProfileUpdateListener(listener);
        });

        // Keep connection open (don't call res.end())
      } catch (error) {
        console.error('Stream profiles error:', error);
        if (!res.headersSent) {
          res.status(500).json({ error: 'Failed to stream profiles' });
        } else {
          res.end();
        }
      }
    }
  );

  // Register standard CRUD routes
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
      path: '/:profileId/launch',
      method: 'POST',
      handler: launchProfileHandler,
    },
    {
      path: '/:profileId/sessions',
      method: 'GET',
      handler: getProfileSessionsHandler,
    },
  ]);

  // Register custom streaming route separately
  baseRouter.registerRoutes([
    {
      path: '/stream',
      method: 'GET',
      handler: streamProfilesHandler,
      streaming: true,
    },
  ]);

  // Get active resources for a profile
  const getProfileResourcesHandler = createTypedHandler<
    '/browser-profiles/{profileId}/resources',
    'get'
  >(async (req, res) => {
    try {
      const { profileId } = req.params;
      const resources = deps.browserProfileService.getActiveResources(profileId);
      res.json({ resources });
    } catch (error) {
      console.error('Get profile resources error:', error);
      res.status(500).json({ error: 'Failed to get profile resources' });
    }
  });

  // Get resources for a specific session
  const getSessionResourcesHandler = createTypedHandler<
    '/browser-profiles/sessions/{sessionId}/resources',
    'get'
  >(async (req, res) => {
    try {
      const { sessionId } = req.params;
      const resources = deps.browserProfileService.getResourcesForSession(sessionId);
      res.json({ resources });
    } catch (error) {
      console.error('Get session resources error:', error);
      res.status(500).json({ error: 'Failed to get session resources' });
    }
  });

  // Close all resources for a profile
  const closeProfileResourcesHandler = createTypedHandler<
    '/browser-profiles/{profileId}/resources',
    'delete'
  >(async (req, res) => {
    try {
      const { profileId } = req.params;
      const resources = deps.browserProfileService.getActiveResources(profileId);

      const closedResources: string[] = [];
      const failedResources: Array<{ resourceId: string; error: string }> = [];

      for (const resource of resources) {
        try {
          // Close browser session via browser service
          await deps.browserService.closeSession(resource.sessionId, resource.resourceId);
          deps.browserProfileService.unregisterResource(profileId, resource.resourceId);
          closedResources.push(resource.resourceId);
        } catch (error) {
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
      console.error('Close profile resources error:', error);
      res.status(500).json({ error: 'Failed to close profile resources' });
    }
  });

  // Close resources for a specific session
  const closeSessionResourcesHandler = createTypedHandler<
    '/browser-profiles/sessions/{sessionId}/resources',
    'delete'
  >(async (req, res) => {
    try {
      const { sessionId } = req.params;
      const resources = deps.browserProfileService.getResourcesForSession(sessionId);

      const closedResources: string[] = [];
      const failedResources: Array<{ resourceId: string; error: string }> = [];

      for (const resource of resources) {
        try {
          await deps.browserService.closeSession(resource.sessionId, resource.resourceId);
          // Find profileId to unregister
          const allProfiles = await deps.browserProfileService.listProfiles();
          for (const profile of allProfiles) {
            deps.browserProfileService.unregisterResource(profile.id, resource.resourceId);
          }
          closedResources.push(resource.resourceId);
        } catch (error) {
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

  // Register resource management routes
  baseRouter.registerRoutes([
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
