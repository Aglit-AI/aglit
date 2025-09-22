import { Request, Response } from 'express';
import { exec } from 'child_process';
import { promisify } from 'util';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { TerminalProfileService } from '../services/profile/terminal-profile-service';
import { TerminalService } from '../services/core/terminal-service';

const execAsync = promisify(exec);

export interface TerminalProfileRouterDependencies {
  terminalProfileService: TerminalProfileService;
  terminalService: TerminalService;
}

/**
 * Open a terminal window with the specified working directory and optional initial command
 */
async function openTerminalWindow(workingDirectory: string, initialCommand?: string): Promise<void> {
  let terminalCommand: string = '';

  if (process.platform === 'darwin') {
    // macOS: Use Terminal.app with AppleScript
    const cdCommand = `cd "${workingDirectory}"`;
    const fullCommand = initialCommand ? `${cdCommand} && ${initialCommand}` : cdCommand;

    // Escape quotes for AppleScript
    const escapedCommand = fullCommand.replace(/"/g, '\\"');
    terminalCommand = `osascript -e 'tell application "Terminal" to do script "${escapedCommand}"' -e 'tell application "Terminal" to activate'`;
  } else if (process.platform === 'win32') {
    // Windows: Use cmd
    const cdCommand = `cd /d "${workingDirectory}"`;
    const fullCommand = initialCommand ? `${cdCommand} && ${initialCommand}` : cdCommand;
    terminalCommand = `start cmd /k "${fullCommand}"`;
  } else {
    // Linux: Try common terminal emulators
    const terminals = ['gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm'];
    let foundTerminal = false;

    for (const terminal of terminals) {
      try {
        await execAsync(`which ${terminal}`);
        const cdCommand = `cd "${workingDirectory}"`;
        const fullCommand = initialCommand ? `${cdCommand} && ${initialCommand}` : cdCommand;
        terminalCommand = `${terminal} --working-directory="${workingDirectory}" -e "bash -c '${fullCommand}; exec bash'"`;
        foundTerminal = true;
        break;
      } catch {
        // Terminal not found, try next
      }
    }

    if (!foundTerminal) {
      throw new Error('No suitable terminal emulator found');
    }
  }

  if (!terminalCommand) {
    throw new Error('Failed to determine terminal command for platform');
  }

  console.log(`🖥️ [TerminalProfileRouter] Opening terminal window: ${terminalCommand}`);
  await execAsync(terminalCommand);
}

export function createTerminalProfileRouter(deps: TerminalProfileRouterDependencies, config?: BaseRouterConfig) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'terminals/profiles'
  });

  // List all terminal profiles
  const listProfilesHandler = async (req: Request, res: Response) => {
    try {
      const profiles = await deps.terminalProfileService.listProfiles();
      res.json({ profiles });
    } catch (error) {
      console.error('List terminal profiles error:', error);
      res.status(500).json({ error: 'Failed to list terminal profiles' });
    }
  };

  // Get a specific terminal profile
  const getProfileHandler = async (req: Request, res: Response) => {
    try {
      const { profileId } = req.params;
      const profile = await deps.terminalProfileService.getProfile(profileId);

      if (!profile) {
        return res.status(404).json({ error: 'Terminal profile not found' });
      }

      res.json({ profile });
    } catch (error) {
      console.error('Get terminal profile error:', error);
      res.status(500).json({ error: 'Failed to get terminal profile' });
    }
  };

  // Create a new terminal profile
  const createProfileHandler = async (req: Request, res: Response) => {
    try {
      const { name, description, settings } = req.body;

      if (!name || typeof name !== 'string' || name.trim() === '') {
        return res.status(400).json({ error: 'Terminal profile name is required' });
      }

      const profile = await deps.terminalProfileService.createProfile({
        name: name.trim(),
        description: description || '',
        settings: settings || {}
      });

      res.status(201).json({ profile });
    } catch (error) {
      console.error('Create terminal profile error:', error);
      res.status(500).json({ error: 'Failed to create terminal profile' });
    }
  };

  // Update an existing terminal profile
  const updateProfileHandler = async (req: Request, res: Response) => {
    try {
      const { profileId } = req.params;
      const { name, description, settings } = req.body;

      const updateData: any = {};
      if (name !== undefined) updateData.name = name;
      if (description !== undefined) updateData.description = description;
      if (settings !== undefined) updateData.settings = settings;

      const profile = await deps.terminalProfileService.updateProfile(profileId, updateData);
      res.json({ profile });
    } catch (error) {
      console.error('Update terminal profile error:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      if (errorMessage.includes('not found')) {
        res.status(404).json({ error: 'Terminal profile not found' });
      } else {
        res.status(500).json({ error: 'Failed to update terminal profile' });
      }
    }
  };

  // Delete a terminal profile
  const deleteProfileHandler = async (req: Request, res: Response) => {
    try {
      const { profileId } = req.params;
      await deps.terminalProfileService.deleteProfile(profileId);
      res.json({ success: true, message: 'Terminal profile deleted successfully' });
    } catch (error) {
      console.error('Delete terminal profile error:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      if (errorMessage.includes('not found')) {
        res.status(404).json({ error: 'Terminal profile not found' });
      } else {
        res.status(500).json({ error: 'Failed to delete terminal profile' });
      }
    }
  };

  // Stream terminal profile updates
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
      const profiles = await deps.terminalProfileService.listProfiles();
      res.write(`data: ${JSON.stringify({ type: 'profiles', profiles })}\n\n`);

      // Set up listener for profile updates
      const listener = (eventData: any) => {
        res.write(`data: ${JSON.stringify(eventData)}\n\n`);
      };

      deps.terminalProfileService.onProfileUpdate(listener);

      // Clean up on connection close
      req.on('close', () => {
        deps.terminalProfileService.removeProfileUpdateListener(listener);
      });

      // Keep connection open (don't call res.end())
    } catch (error) {
      console.error('Stream terminal profiles error:', error);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to stream terminal profiles' });
      } else {
        res.end();
      }
    }
  };

  // Launch terminal with specific profile
  const launchProfileHandler = async (req: Request, res: Response) => {
    try {
      const { profileId } = req.params;
      const { workingDirectory, command } = req.body;

      console.log(`🔍 [TerminalProfileRouter] Launch handler called with profileId: "${profileId}"`);
      console.log(`🔍 [TerminalProfileRouter] Request params:`, req.params);
      console.log(`🔍 [TerminalProfileRouter] Request body:`, req.body);

      // Load the terminal profile
      const profile = await deps.terminalProfileService.getProfile(profileId);
      if (!profile) {
        console.error(`❌ [TerminalProfileRouter] Profile not found for ID: "${profileId}"`);
        return res.status(404).json({ error: 'Terminal profile not found' });
      }

      console.log(`🚀 [TerminalProfileRouter] Launching terminal with profile: ${profile.name} (${profileId})`);

      // Mark profile as used
      await deps.terminalProfileService.markProfileAsUsed(profileId);

      // Extract security settings from profile
      const securitySettings = profile.settings?.securitySettings || {};

      // Prepare terminal options from profile settings
      const options = {
        allowedCommands: securitySettings.allowedCommands,
        blockedCommands: securitySettings.blockedCommands,
        allowedFolders: securitySettings.allowedDirectories,
        enableNetworking: true, // Default to true for terminal access
        workingDirectory: workingDirectory || securitySettings.workingDirectory || process.cwd(),
        environmentVariables: securitySettings.environmentVariables || {},
        profileMode: 'isolated' as const,
        timeoutMs: (securitySettings.timeoutSeconds || 30) * 1000
      };

      // Generate unique session ID while associating with profile
      const sessionId = `${profileId}-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
      const session = await deps.terminalService.getOrCreateSession(
        sessionId,
        options,
        'terminal-profile' // agentId for terminal profile sessions
      );

      // If command provided, execute it
      let executionResult;
      if (command && typeof command === 'string') {
        executionResult = await deps.terminalService.executeCommandInSession(sessionId, command, options);
      }

      // Open a visible terminal window for user interaction
      try {
        const terminalWorkingDir = workingDirectory || securitySettings.workingDirectory || process.cwd();
        const welcomeMessage = `echo "Terminal Profile: ${profile.name} | Session: ${sessionId}"`;
        await openTerminalWindow(terminalWorkingDir, welcomeMessage);
        console.log(`✅ [TerminalProfileRouter] Terminal window opened for profile: ${profile.name}`);
      } catch (terminalError) {
        console.warn(`⚠️ [TerminalProfileRouter] Failed to open terminal window: ${terminalError}`);
        // Don't fail the entire request if terminal window opening fails
      }

      const sessionStats = deps.terminalService.getSessionStats(sessionId);

      res.json({
        success: true,
        profile: {
          id: profile.id,
          name: profile.name,
          description: profile.description
        },
        session: {
          sessionId: session.sessionId,
          profileMode: session.profileMode,
          agentId: session.agentId,
          createdAt: session.createdAt,
          workingDirectory: session.workingDirectory,
          shell: session.shell
        },
        securitySettings: {
          allowedCommands: options.allowedCommands || null,
          blockedCommands: options.blockedCommands || null,
          allowedFolders: options.allowedFolders || null,
          environmentVariables: options.environmentVariables || {},
          hasRestrictions: Boolean(
            options.allowedCommands?.length ||
            options.blockedCommands?.length ||
            options.allowedFolders?.length
          )
        },
        execution: executionResult,
        stats: sessionStats
      });

    } catch (error) {
      console.error('Launch terminal profile error:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      res.status(500).json({
        error: 'Failed to launch terminal with profile',
        details: errorMessage
      });
    }
  };

  // Register routes
  baseRouter.registerRoutes([
    {
      path: '/',
      method: 'GET',
      handler: listProfilesHandler,
    },
    {
      path: '/stream',
      method: 'GET',
      handler: streamProfilesHandler,
      streaming: true
    },
    {
      path: '/',
      method: 'POST',
      handler: createProfileHandler,
    },
    {
      path: '/:profileId',
      method: 'GET',
      handler: getProfileHandler,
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
  ]);

  return baseRouter.getRouter();
}