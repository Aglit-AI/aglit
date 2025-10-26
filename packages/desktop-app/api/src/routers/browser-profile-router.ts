import { Request, Response } from 'express';
import { BrowserService } from '../services/core/browser-service';
import { BrowserProfileService } from '../services/profile/browser-profile-service';
import {
  BrowserCredentialService,
  CreateBrowserCredentialRequest,
  UpdateBrowserCredentialRequest,
} from '../services/profile/browser-credential-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

export interface BrowserProfileRouterDependencies {
  browserProfileService: BrowserProfileService;
  browserService: BrowserService;
  browserCredentialService: BrowserCredentialService;
}

export function createBrowserProfileRouter(deps: BrowserProfileRouterDependencies, config?: BaseRouterConfig) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'browser-profiles'
  });

  // List all browser profiles
  const listProfilesHandler = async (req: Request, res: Response) => {
    try {
      const profiles = await deps.browserProfileService.listProfiles();
      res.json({ profiles });
    } catch (error) {
      console.error('List profiles error:', error);
      res.status(500).json({ error: 'Failed to list browser profiles' });
    }
  };

  // Get a specific browser profile
  const getProfileHandler = async (req: Request, res: Response) => {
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
  };

  // Create a new browser profile
  const createProfileHandler = async (req: Request, res: Response) => {
    try {
      const { name, description, settings } = req.body;

      if (!name || typeof name !== 'string' || name.trim() === '') {
        return res.status(400).json({ error: 'Profile name is required' });
      }

      const profile = await deps.browserProfileService.createProfile({
        name: name.trim(),
        description: description || '',
        settings: settings || {}
      });

      res.status(201).json({ profile });
    } catch (error) {
      console.error('Create profile error:', error);
      res.status(500).json({ error: 'Failed to create browser profile' });
    }
  };

  // Update an existing browser profile
  const updateProfileHandler = async (req: Request, res: Response) => {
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
  };

  // Delete a browser profile
  const deleteProfileHandler = async (req: Request, res: Response) => {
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
  };

  // Launch browser with specific profile
  const launchProfileHandler = async (req: Request, res: Response) => {
    try {
      const { profileId } = req.params;
      const { headless = false, url, forkProfile } = req.body;

      console.log(`🔍 [BrowserProfileRouter] Launch handler called with profileId: "${profileId}"`);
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
      console.log(`🚀 [BrowserProfileRouter] Launching browser with profile ${mode}: ${profile.name} (${profileId})`);

      // Mark profile as used
      await deps.browserProfileService.markProfileAsUsed(profileId);

      // Create browser session with profile's security settings
      // Handle both new securitySettings format and legacy networkAccessControls format
      const securitySettings = profile.settings?.securitySettings;
      const networkAccessControls = profile.settings?.networkAccessControls;

      let allowedOrigins: string[] | undefined;

      if (securitySettings) {
        // New format
        allowedOrigins = securitySettings.allowedOrigins;
      } else if (networkAccessControls) {
        // Legacy format - convert to new format
        if (!networkAccessControls.allowAllByDefault && networkAccessControls.allowedDomains?.length) {
          // Convert domain patterns to origin patterns
          allowedOrigins = networkAccessControls.allowedDomains.map((domain: string) => {
            if (domain.includes(':')) return domain; // Already has protocol
            return `http://${domain}:*`; // Add protocol and port wildcard
          });
          // Add HTTPS variants
          const httpsOrigins = networkAccessControls.allowedDomains.map((domain: string) => {
            if (domain.includes(':')) return domain.replace('http://', 'https://');
            return `https://${domain}:*`;
          });
          allowedOrigins = [...(allowedOrigins || []), ...httpsOrigins];
        }
      }

      const options = {
        headless: Boolean(headless),
        allowedOrigins,
        browserProfileId: profileId,
        timeoutMs: 30000,
        forkProfile: typeof forkProfile === 'boolean' ? forkProfile : undefined,
      };

      // Generate unique session ID while associating with profile
      const sessionId = `${profileId}-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
      const session = await deps.browserService.getOrCreateSession(
        sessionId,
        options,
        'browser-profile-manager' // Default agent ID for standalone browser profiles
      );

      // If URL provided, navigate to it
      let navigationResult;
      if (url && typeof url === 'string') {
        navigationResult = await deps.browserService.navigateToUrl(sessionId, url, options, 'browser-profile-manager');
      }

      const sessionStats = deps.browserService.getSessionStats(sessionId);

      res.json({
        success: true,
        profile: {
          id: profile.id,
          name: profile.name,
          description: profile.description
        },
        session: {
          sessionId: session.sessionId,
          browserProfileId: session.browserProfileId,
          agentId: session.agentId,
          createdAt: session.createdAt
        },
        securitySettings: {
          allowedOrigins: allowedOrigins || null,
          hasRestrictions: Boolean(allowedOrigins?.length)
        },
        navigation: navigationResult,
        stats: sessionStats
      });

    } catch (error) {
      console.error('Launch profile error:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      res.status(500).json({
        error: 'Failed to launch browser with profile',
        details: errorMessage
      });
    }
  };

  const listCredentialsHandler = async (req: Request, res: Response) => {
    try {
      const { profileId } = req.params;
      const profile = await deps.browserProfileService.getProfile(profileId);
      if (!profile) {
        return res.status(404).json({ error: 'Profile not found' });
      }

      const credentials = await deps.browserCredentialService.listCredentials(profileId);
      res.json({ credentials });
    } catch (error) {
      console.error('List browser credentials error:', error);
      res.status(500).json({ error: 'Failed to list credentials for browser profile' });
    }
  };

  const createCredentialHandler = async (req: Request, res: Response) => {
    try {
      const { profileId } = req.params;
      const profile = await deps.browserProfileService.getProfile(profileId);
      if (!profile) {
        return res.status(404).json({ error: 'Profile not found' });
      }

      const payload = req.body as CreateBrowserCredentialRequest;
      if (!payload || typeof payload !== 'object') {
        return res.status(400).json({ error: 'Invalid credential payload' });
      }

      const credential = await deps.browserCredentialService.createCredential(profileId, payload);
      res.status(201).json({ credential });
    } catch (error) {
      console.error('Create browser credential error:', error);
      const message = error instanceof Error ? error.message : 'Failed to create credential';
      const lower = message.toLowerCase();
      const status =
        lower.includes('required') ||
        lower.includes('empty') ||
        lower.includes('website') ||
        lower.includes('username') ||
        lower.includes('password') ||
        lower.includes('duplicate') ||
        lower.includes('invalid')
          ? 400
          : 500;
      res.status(status).json({ error: message });
    }
  };

  const updateCredentialHandler = async (req: Request, res: Response) => {
    try {
      const { profileId, credentialId } = req.params;
      const profile = await deps.browserProfileService.getProfile(profileId);
      if (!profile) {
        return res.status(404).json({ error: 'Profile not found' });
      }

      const payload = req.body as UpdateBrowserCredentialRequest;
      if (!payload || typeof payload !== 'object') {
        return res.status(400).json({ error: 'Invalid credential payload' });
      }

      const credential = await deps.browserCredentialService.updateCredential(
        profileId,
        credentialId,
        payload
      );
      res.json({ credential });
    } catch (error) {
      console.error('Update browser credential error:', error);
      const message = error instanceof Error ? error.message : 'Failed to update credential';
      let status = 500;
      if (message.includes('Credential not found')) {
        status = 404;
      } else {
        const lower = message.toLowerCase();
        if (
          lower.includes('required') ||
          lower.includes('empty') ||
          lower.includes('website') ||
          lower.includes('username') ||
          lower.includes('password') ||
          lower.includes('duplicate') ||
          lower.includes('invalid')
        ) {
          status = 400;
        }
      }
      res.status(status).json({ error: message });
    }
  };

  const deleteCredentialHandler = async (req: Request, res: Response) => {
    try {
      const { profileId, credentialId } = req.params;
      const profile = await deps.browserProfileService.getProfile(profileId);
      if (!profile) {
        return res.status(404).json({ error: 'Profile not found' });
      }

      await deps.browserCredentialService.deleteCredential(profileId, credentialId);
      res.json({ success: true });
    } catch (error) {
      console.error('Delete browser credential error:', error);
      const message = error instanceof Error ? error.message : 'Failed to delete credential';
      const status = message.includes('Credential not found') ? 404 : 500;
      res.status(status).json({ error: message });
    }
  };

  // Get browser sessions for a specific profile
  const getProfileSessionsHandler = async (req: Request, res: Response) => {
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
  };

  // Stream browser profile updates (similar to chat updates)
  const streamProfilesHandler = async (req: Request, res: Response) => {
    try {
      // Set up SSE headers
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Cache-Control'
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
  };

  // Register standard CRUD routes
  baseRouter.registerRoutes([
    {
      path: '/',
      method: 'GET',
      handler: listProfilesHandler
    },
    {
      path: '/:profileId',
      method: 'GET',
      handler: getProfileHandler
    },
    {
      path: '/',
      method: 'POST',
      handler: createProfileHandler
    },
    {
      path: '/:profileId',
      method: 'PUT',
      handler: updateProfileHandler
    },
    {
      path: '/:profileId',
      method: 'DELETE',
      handler: deleteProfileHandler
    },
    {
      path: '/:profileId/launch',
      method: 'POST',
      handler: launchProfileHandler
    },
    {
      path: '/:profileId/credentials',
      method: 'GET',
      handler: listCredentialsHandler
    },
    {
      path: '/:profileId/credentials',
      method: 'POST',
      handler: createCredentialHandler
    },
    {
      path: '/:profileId/credentials/:credentialId',
      method: 'PUT',
      handler: updateCredentialHandler
    },
    {
      path: '/:profileId/credentials/:credentialId',
      method: 'DELETE',
      handler: deleteCredentialHandler
    },
    {
      path: '/:profileId/sessions',
      method: 'GET',
      handler: getProfileSessionsHandler
    }
  ]);

  // Register custom streaming route separately
  baseRouter.registerRoutes([{
    path: '/stream',
    method: 'GET',
    handler: streamProfilesHandler,
    streaming: true
  }]);

  return baseRouter.getRouter();
}
