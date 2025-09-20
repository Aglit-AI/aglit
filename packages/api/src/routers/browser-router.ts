import { Request, Response } from 'express';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { BrowserProfileService } from '../services/profile/browser-profile-service';

export interface BrowserRouterDependencies {
  browserProfileService: BrowserProfileService;
}

export function createBrowserRouter(deps: BrowserRouterDependencies, config?: BaseRouterConfig) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'browser'
  });

  // Get profile by ID
  const getProfileHandler = async (req: Request, res: Response) => {
    try {
      const { profileId } = req.params;
      const profile = await deps.browserProfileService.getProfile(profileId);

      if (!profile) {
        return res.status(404).json({ error: 'Profile not found' });
      }

      res.json(profile);
    } catch (error) {
      console.error('Get profile error:', error);
      res.status(500).json({ error: 'Failed to get browser profile' });
    }
  };

  // Create or update profile
  const createOrUpdateProfileHandler = async (req: Request, res: Response) => {
    try {
      const { profileId } = req.params;
      const { name, description, settings, credentials, networkControls } = req.body;

      // Check if profile exists
      const existingProfile = await deps.browserProfileService.getProfile(profileId);

      if (existingProfile) {
        // Update existing profile
        const updatedProfile = await deps.browserProfileService.updateProfile(profileId, {
          name,
          description,
          settings: {
            ...existingProfile.settings,
            ...(settings || {}),
            ...(credentials && { credentials }),
            ...(networkControls && { networkAccessControls: networkControls })
          }
        });
        res.json(updatedProfile);
      } else {
        // Create new profile with specific ID
        const profileData = {
          name: name || `Profile ${profileId}`,
          description: description || '',
          settings: {
            ...(settings || {}),
            ...(credentials && { credentials }),
            ...(networkControls && { networkAccessControls: networkControls })
          }
        };

        const newProfile = await deps.browserProfileService.createProfile(profileData);

        // If the generated ID doesn't match the requested one, we'll need to handle this
        // For now, return the created profile
        res.status(201).json(newProfile);
      }
    } catch (error) {
      console.error('Create/update profile error:', error);
      res.status(500).json({ error: 'Failed to create or update browser profile' });
    }
  };

  // Simple profile creation without specific ID
  const createProfileHandler = async (req: Request, res: Response) => {
    try {
      const { name, description, settings, credentials, networkControls } = req.body;

      if (!name || typeof name !== 'string' || name.trim() === '') {
        return res.status(400).json({ error: 'Profile name is required' });
      }

      const profileData = {
        name: name.trim(),
        description: description || '',
        settings: {
          ...(settings || {}),
          ...(credentials && { credentials }),
          ...(networkControls && { networkAccessControls: networkControls })
        }
      };

      const profile = await deps.browserProfileService.createProfile(profileData);
      res.status(201).json(profile);
    } catch (error) {
      console.error('Create profile error:', error);
      res.status(500).json({ error: 'Failed to create browser profile' });
    }
  };

  // Register routes
  baseRouter.registerRoutes([
    // GET /browser/profiles/<profile-id>
    {
      path: '/profiles/:profileId',
      method: 'GET',
      handler: getProfileHandler,
      ipcChannel: 'getBrowserProfile'
    },
    // POST /browser/profiles/<profile-id> (create or update)
    {
      path: '/profiles/:profileId',
      method: 'POST',
      handler: createOrUpdateProfileHandler,
      ipcChannel: 'createOrUpdateBrowserProfile'
    },
    // POST /browser/profiles (create with auto-generated ID)
    {
      path: '/profiles',
      method: 'POST',
      handler: createProfileHandler,
      ipcChannel: 'createBrowserProfile'
    }
  ]);

  return baseRouter.getRouter();
}