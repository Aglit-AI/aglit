import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { TerminalProfileService } from '../services/profile/terminal-profile-service';
import { ContainerRuntime } from '../services/core/container-service';
import {
  TerminalService,
  TerminalSecurityOptions,
} from '../services/core/terminal/terminal-automation-service';
import { AgentManagementService } from '../services/agent/agent-management-service';
import type { TerminalProfileLaunchResponse } from '@aglit-ai/types';
import { createTypedHandler } from '../utils/typed-handler';

export interface TerminalProfileRouterDependencies {
  terminalProfileService: TerminalProfileService;
  terminalService: TerminalService;
  agentManagementService: AgentManagementService;
}

export function createTerminalProfileRouter(
  deps: TerminalProfileRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'terminals/profiles',
  });

  // List all terminal profiles
  const listProfilesHandler = createTypedHandler<'/terminals/profiles', 'get'>(
    async (_req, res) => {
      try {
        const profiles = await deps.terminalProfileService.listProfiles();
        res.json({ profiles });
      } catch (error) {
        console.error('List terminal profiles error:', error);
        res.status(500).json({ error: 'Failed to list terminal profiles' });
      }
    }
  );

  // Get a specific terminal profile
  const getProfileHandler = createTypedHandler<'/terminals/profiles/{profileId}', 'get'>(
    async (req, res) => {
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
    }
  );

  // Create a new terminal profile
  const createProfileHandler = createTypedHandler<'/terminals/profiles', 'post'>(
    async (req, res) => {
      try {
        const { name, description, settings, defaultWorkingDirectory } = req.body;

        if (!name || typeof name !== 'string' || name.trim() === '') {
          return res.status(400).json({ error: 'Terminal profile name is required' });
        }

        const normalizedSettings = settings ? { ...settings } : {};
        if (typeof defaultWorkingDirectory === 'string' && defaultWorkingDirectory.trim()) {
          const trimmedDir = defaultWorkingDirectory.trim();
          normalizedSettings.securitySettings = {
            ...(normalizedSettings.securitySettings || {}),
            workingDirectory: trimmedDir,
          };
        }

        const profile = await deps.terminalProfileService.createProfile({
          name: name.trim(),
          description: description || '',
          settings: normalizedSettings,
        });

        res.status(201).json({ profile });
      } catch (error) {
        console.error('Create terminal profile error:', error);
        res.status(500).json({ error: 'Failed to create terminal profile' });
      }
    }
  );

  // Update an existing terminal profile
  const updateProfileHandler = createTypedHandler<'/terminals/profiles/{profileId}', 'put'>(
    async (req, res) => {
      try {
        const { profileId } = req.params;
        const { name, description, settings, defaultWorkingDirectory } = req.body;

        const updateData: any = {};
        if (name !== undefined) updateData.name = name;
        if (description !== undefined) updateData.description = description;
        let normalizedSettings = settings !== undefined ? { ...settings } : undefined;

        if (defaultWorkingDirectory !== undefined) {
          const trimmedDir =
            typeof defaultWorkingDirectory === 'string' ? defaultWorkingDirectory.trim() : '';
          const workingDirValue = trimmedDir || undefined;

          if (!normalizedSettings) {
            normalizedSettings = {};
          }

          normalizedSettings.securitySettings = {
            ...(normalizedSettings.securitySettings || {}),
            workingDirectory: workingDirValue,
          };
        }

        if (normalizedSettings !== undefined) {
          updateData.settings = normalizedSettings;
        }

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
    }
  );

  // Delete a terminal profile
  const deleteProfileHandler = createTypedHandler<'/terminals/profiles/{profileId}', 'delete'>(
    async (req, res) => {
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
    }
  );

  // Stream terminal profile updates
  const streamProfilesHandler = createTypedHandler<'/terminals/profiles/stream', 'get'>(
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
    }
  );

  // Get sessions for a specific terminal profile
  const getProfileSessionsHandler = createTypedHandler<
    '/terminals/profiles/{profileId}/sessions',
    'get'
  >(async (req, res) => {
    try {
      const { profileId } = req.params;

      // Get the profile to ensure it exists
      const profile = await deps.terminalProfileService.getProfile(profileId);
      if (!profile) {
        return res.status(404).json({ error: 'Terminal profile not found' });
      }

      // Get all sessions from the terminal service
      const allSessions = deps.terminalService.listSessions();

      // Filter sessions that belong to this profile
      // Sessions created for profiles have sessionId format: profileId-timestamp-random
      const profileSessions = allSessions.filter(session => {
        if (session.profileId) {
          return session.profileId === profileId;
        }

        return session.sessionId.startsWith(`${profileId}-`);
      });

      // Transform sessions for the response
      const sessions = profileSessions.map(session => ({
        sessionId: session.sessionId,
        agentId: session.agentId,
        profileId: session.profileId,
        createdAt: session.createdAt,
        lastActivity: session.lastActivity,
        isActive: session.isActive,
        workingDirectory: session.workingDirectory,
        shell: session.shell,
        executionMode: session.executionMode,
        commandHistory: session.commandHistory,
      }));

      res.json({ sessions });
    } catch (error) {
      console.error('Get profile sessions error:', error);
      res.status(500).json({ error: 'Failed to get profile sessions' });
    }
  });

  // Launch terminal with specific profile
  const launchProfileHandler = createTypedHandler<'/terminals/profiles/{profileId}/launch', 'post'>(
    async (req, res) => {
      try {
        const { profileId } = req.params;
        const { workingDirectory, executionMode, autoRunCommand, agentId, containerRuntime } =
          req.body;
        const deprecatedCommand =
          typeof req.body.command === 'string' ? req.body.command : undefined;
        const launchCommandRaw =
          typeof autoRunCommand === 'string' ? autoRunCommand : deprecatedCommand;
        const launchCommand =
          launchCommandRaw && typeof launchCommandRaw === 'string'
            ? launchCommandRaw.trim()
            : undefined;

        if (deprecatedCommand && !autoRunCommand) {
          console.warn(
            '⚠️ [TerminalProfileRouter] Deprecated launch parameter "command" detected. Please migrate to "autoRunCommand".'
          );
        }

        console.log(
          `🔍 [TerminalProfileRouter] Launch handler called with profileId: "${profileId}"`
        );
        console.log(`🔍 [TerminalProfileRouter] Request params:`, req.params);
        console.log(`🔍 [TerminalProfileRouter] Request body:`, req.body);

        const launchStartedAt = Date.now();
        let lastCheckpoint = launchStartedAt;
        const logCheckpoint = (stage: string) => {
          const now = Date.now();
          const delta = now - lastCheckpoint;
          const total = now - launchStartedAt;
          console.log(`⏱️ [TerminalProfileRouter] ${stage} (+${delta}ms | total ${total}ms)`);
          lastCheckpoint = now;
        };

        logCheckpoint('handler-start');

        // Load the terminal profile
        const profile = await deps.terminalProfileService.getProfile(profileId);
        if (!profile) {
          console.error(`❌ [TerminalProfileRouter] Profile not found for ID: "${profileId}"`);
          return res.status(404).json({ error: 'Terminal profile not found' });
        }

        console.log(
          `🚀 [TerminalProfileRouter] Launching terminal with profile: ${profile.name} (${profileId})`
        );
        logCheckpoint('profile-loaded');

        // Mark profile as used
        await deps.terminalProfileService.markProfileAsUsed(profileId);
        logCheckpoint('profile-marked-active');

        // Extract security settings from profile
        const securitySettings = profile.settings?.securitySettings || {};

        if (!agentId || typeof agentId !== 'string') {
          console.error(
            '❌ [TerminalProfileRouter] agentId is required to launch terminal profile'
          );
          return res.status(400).json({
            error: 'agentId is required',
            message: 'Please provide the agentId associated with this terminal session.',
          });
        }

        console.log(`🧭 [TerminalProfileRouter] Session owner agent: ${agentId}`);

        let agentStartDirectory: string | undefined;
        try {
          const agentConfig = await deps.agentManagementService.getAgent(agentId);
          agentStartDirectory = agentConfig?.startDirectory;
          if (agentStartDirectory) {
            console.log(`📁 [TerminalProfileRouter] Agent start directory: ${agentStartDirectory}`);
          }
        } catch (agentError) {
          const message = agentError instanceof Error ? agentError.message : String(agentError);
          console.warn(
            `⚠️ [TerminalProfileRouter] Unable to fetch agent start directory for ${agentId}: ${message}`
          );
        }

        const rawAllowedCommands = Array.isArray(securitySettings.allowedCommands)
          ? securitySettings.allowedCommands
          : [];
        const rawReadDirectories = Array.isArray(securitySettings.allowedReadDirectories)
          ? securitySettings.allowedReadDirectories
          : [];
        const rawWriteDirectories = Array.isArray(securitySettings.allowedWriteDirectories)
          ? securitySettings.allowedWriteDirectories
          : [];

        const hasCommandRestrictions =
          rawAllowedCommands.length > 0 && !rawAllowedCommands.includes('*');
        const hasReadRestrictions =
          rawReadDirectories.length > 0 && !rawReadDirectories.includes('*');
        const hasWriteRestrictions =
          rawWriteDirectories.length > 0 && !rawWriteDirectories.includes('*');
        const hasDirectoryRestrictions = hasReadRestrictions || hasWriteRestrictions;

        // Determine execution mode: prefer profile setting, then request body, then infer from restrictions
        const profileExecutionMode = securitySettings.executionMode as
          | 'container'
          | 'unrestricted'
          | undefined;
        const requestExecutionMode = executionMode as 'container' | 'unrestricted' | undefined;

        let selectedExecutionMode: 'container' | 'unrestricted';
        if (profileExecutionMode) {
          // Profile explicitly specifies execution mode - use it
          selectedExecutionMode = profileExecutionMode;
          console.log(
            `🔐 [TerminalProfileRouter] Using execution mode from profile: ${selectedExecutionMode}`
          );
        } else if (hasCommandRestrictions || hasDirectoryRestrictions) {
          // Profile has restrictions but no explicit mode - require container
          if (requestExecutionMode === 'unrestricted') {
            console.warn(
              '⚠️ [TerminalProfileRouter] Ignoring explicit unrestricted execution mode because profile has security restrictions.'
            );
          }
          selectedExecutionMode = 'container';
        } else if (requestExecutionMode === 'container') {
          // Request explicitly asks for container mode
          selectedExecutionMode = 'container';
        } else {
          // Default to unrestricted
          selectedExecutionMode = 'unrestricted';
        }

        console.log(`🔐 [TerminalProfileRouter] Execution mode: ${selectedExecutionMode}`);

        const profileRuntime = securitySettings.containerRuntime as ContainerRuntime | undefined;
        const normalizedRequestRuntime =
          typeof containerRuntime === 'string' ? containerRuntime.toLowerCase() : undefined;
        const requestRuntime =
          normalizedRequestRuntime === 'docker' || normalizedRequestRuntime === 'podman'
            ? (normalizedRequestRuntime as ContainerRuntime)
            : undefined;

        let selectedRuntime: ContainerRuntime | undefined;
        if (selectedExecutionMode === 'container') {
          selectedRuntime = requestRuntime || profileRuntime || 'podman';
        } else {
          selectedRuntime = requestRuntime || profileRuntime;
        }

        if (selectedRuntime) {
          console.log(
            `${selectedRuntime === 'docker' ? '🐋' : '🫙'} [TerminalProfileRouter] Requested container runtime: ${selectedRuntime}`
          );
        }

        // FAIL FAST: Check container availability BEFORE doing anything else
        if (selectedExecutionMode === 'container') {
          try {
            const backend = await deps.terminalService
              .getContainerManager()
              .getBackend(selectedRuntime);
            console.log(
              `${backend.name === 'docker' ? '🐋' : '🫙'} [TerminalProfileRouter] Container backend available for profile: ${profile.name}`
            );
          } catch (containerError) {
            const errorMessage =
              containerError instanceof Error ? containerError.message : String(containerError);
            const runtimeLabel = selectedRuntime === 'docker' ? 'Docker' : 'Podman';
            const emoji = selectedRuntime === 'docker' ? '🐋' : '🫙';
            console.error(
              `${emoji} [TerminalProfileRouter] ${runtimeLabel.toUpperCase()} BACKEND UNAVAILABLE: ${errorMessage}`
            );
            res.status(503).json({
              error: 'Container backend unavailable',
              message: `Container isolation requested but the ${runtimeLabel} backend is unavailable. Please start ${runtimeLabel} and try again.`,
              details: errorMessage,
              requiresContainerSetup: true,
            });
            return;
          }
        }
        logCheckpoint('execution-mode-ready');

        // Prepare terminal options from profile settings
        const normalizedRequestDir =
          typeof workingDirectory === 'string' && workingDirectory.trim().length > 0
            ? workingDirectory
            : undefined;
        const profileWorkingDirectory =
          typeof securitySettings.workingDirectory === 'string' &&
          securitySettings.workingDirectory.trim().length > 0
            ? securitySettings.workingDirectory
            : undefined;
        const effectiveWorkingDirectory =
          normalizedRequestDir || profileWorkingDirectory || agentStartDirectory || process.cwd();

        const options: TerminalSecurityOptions = {
          allowedCommands: rawAllowedCommands,
          allowedReadDirectories: rawReadDirectories,
          allowedWriteDirectories: rawWriteDirectories,
          enableNetworking: true, // Default to true for terminal access
          workingDirectory: effectiveWorkingDirectory,
          environmentVariables: securitySettings.environmentVariables || {},
          executionMode: selectedExecutionMode,
          containerRuntime: selectedRuntime,
          autoRunCommand: launchCommand, // Pass the command to run in the terminal
          profileId: profileId, // Pass profile ID for security enforcement
        };

        console.log(
          `🔍 [TerminalProfileRouter] Launching profile: ${profile.name} (ID: ${profileId})`
        );
        console.log(
          `🔍 [TerminalProfileRouter] Working directory in options: ${options.workingDirectory}`
        );

        if (!options.allowedReadDirectories || options.allowedReadDirectories.length === 0) {
          options.allowedReadDirectories = [options.workingDirectory || process.cwd()];
        }

        if (!options.allowedWriteDirectories || options.allowedWriteDirectories.length === 0) {
          options.allowedWriteDirectories = [options.workingDirectory || process.cwd()];
        }

        // Generate unique session ID while associating with profile
        const sessionId = `${profileId}-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;

        const session = await deps.terminalService.getOrCreateSession(sessionId, options, agentId);
        const resolvedWorkingDirectory = session.workingDirectory;
        logCheckpoint('session-ready');

        try {
          // Determine security mode based on execution mode
          const isContainerMode = selectedExecutionMode === 'container';
          const runtimeLabel = session.containerSession?.runtime || selectedRuntime;

          // If there's a launch command, execute it through the terminal service
          if (launchCommand) {
            console.log(`🚀 [TerminalProfileRouter] Executing launch command: ${launchCommand}`);
            // Non-blocking command execution
            deps.terminalService
              .executeCommandInSession(session.windowId, launchCommand, options)
              .then(() => console.log(`✅ [TerminalProfileRouter] Launch command executed`))
              .catch(cmdError =>
                console.warn(`⚠️ [TerminalProfileRouter] Launch command failed: ${cmdError}`)
              );
          }

          console.log(
            `✅ [TerminalProfileRouter] Headless terminal stream ready for profile: ${profile.name}`
          );
          logCheckpoint('terminal-window-opened');

          // Send welcome message via terminal service showing the actual execution mode
          const executionModeInfo = isContainerMode
            ? `Container isolation enabled${runtimeLabel ? ` (${runtimeLabel})` : ''}`
            : 'Unrestricted access';
          const welcomeCommand = `echo "🔒 Terminal Profile: ${profile.name}" && echo "📁 Working directory: ${resolvedWorkingDirectory}" && echo "⚡ Session: ${sessionId}" && echo "🛡️ ${executionModeInfo}" && echo \"✨ Live stream available in the Aglit app. Visible terminals have been deprecated.\"`;

          // Non-blocking welcome message
          deps.terminalService
            .executeCommandInSession(session.windowId, welcomeCommand, options)
            .then(() => console.log(`📝 [TerminalProfileRouter] Welcome message sent`))
            .catch(welcomeError =>
              console.warn(
                `⚠️ [TerminalProfileRouter] Failed to send welcome message: ${welcomeError}`
              )
            );
        } catch (terminalError) {
          const errorMessage =
            terminalError instanceof Error ? terminalError.message : String(terminalError);

          // If it's a security-related error, fail the entire request
          if (errorMessage.includes('Security requirements not met')) {
            console.error(`🚨 [TerminalProfileRouter] SECURITY FAILURE: ${errorMessage}`);
            res.status(400).json({
              error: 'Security requirements not met',
              message: errorMessage,
              requiresManualSetup: true,
            });
            return;
          }

          // If it's a container backend error and container mode is required, fail the entire request
          if (
            selectedExecutionMode === 'container' &&
            (errorMessage.includes('No container backend available') ||
              errorMessage.includes('Container execution failed') ||
              errorMessage.includes('Command failed: which container') ||
              errorMessage.includes('Podman'))
          ) {
            console.error(`🫙 [TerminalProfileRouter] CONTAINER FAILURE: ${errorMessage}`);
            res.status(503).json({
              error: 'Container backend unavailable',
              message:
                'Container isolation requested but no container backend (Apple Container CLI or Podman) is available. Please install Podman or Apple Container Framework.',
              details: errorMessage,
              requiresContainerSetup: true,
            });
            return;
          }

          // For other terminal window opening failures, log but continue
          console.warn(
            `⚠️ [TerminalProfileRouter] Failed to open terminal window: ${errorMessage}`
          );
          // Continue execution - PTY session still works for API commands
        }

        const sessionStats = deps.terminalService.getSessionStats(sessionId);
        logCheckpoint('session-stats-ready');

        const streamId = session.windowId; // Terminal IDs are already safe

        const responsePayload: TerminalProfileLaunchResponse = {
          success: true,
          profile: {
            id: profile.id,
            name: profile.name,
            description: profile.description,
          },
          session: {
            sessionId: session.sessionId,
            agentId: session.agentId,
            createdAt: session.createdAt?.toISOString?.() ?? session.createdAt,
            workingDirectory: session.workingDirectory,
            shell: session.shell,
            windowId: session.windowId,
            streamId,
          },
          securitySettings: {
            executionMode: selectedExecutionMode,
            allowedCommands: options.allowedCommands || null,
            allowedReadDirectories: options.allowedReadDirectories || null,
            allowedWriteDirectories: options.allowedWriteDirectories || null,
            environmentVariables: options.environmentVariables || {},
            hasRestrictions: Boolean(
              options.allowedCommands?.length ||
                options.allowedReadDirectories?.length ||
                options.allowedWriteDirectories?.length
            ),
          },
          execution: launchCommand
            ? {
                command: launchCommand,
                scheduled: true,
                mode: selectedExecutionMode,
              }
            : undefined,
          stats: sessionStats ?? undefined,
          stream: {
            sessionId: session.sessionId,
            streamId,
            windowId: session.windowId,
          },
        };

        res.json(responsePayload);
        logCheckpoint('response-sent');
      } catch (error) {
        console.error('Launch terminal profile error:', error);
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        res.status(500).json({
          error: 'Failed to launch terminal with profile',
          details: errorMessage,
        });
        console.log('⏱️ [TerminalProfileRouter] handler failed');
      }
    }
  );

  // Get active resources for a profile
  const getProfileResourcesHandler = createTypedHandler<
    '/terminals/profiles/{profileId}/resources',
    'get'
  >(async (req, res) => {
    try {
      const { profileId } = req.params;
      const resources = deps.terminalProfileService.getActiveResources(profileId);
      res.json({ resources });
    } catch (error) {
      console.error('Get terminal profile resources error:', error);
      res.status(500).json({ error: 'Failed to get profile resources' });
    }
  });

  // Get resources for a specific session
  const getSessionResourcesHandler = createTypedHandler<
    '/terminals/profiles/sessions/{sessionId}/resources',
    'get'
  >(async (req, res) => {
    try {
      const { sessionId } = req.params;
      const resources = deps.terminalProfileService.getResourcesForSession(sessionId);
      res.json({ resources });
    } catch (error) {
      console.error('Get session resources error:', error);
      res.status(500).json({ error: 'Failed to get session resources' });
    }
  });

  // Close all resources for a profile
  const closeProfileResourcesHandler = createTypedHandler<
    '/terminals/profiles/{profileId}/resources',
    'delete'
  >(async (req, res) => {
    try {
      const { profileId } = req.params;
      const resources = deps.terminalProfileService.getActiveResources(profileId);

      const closedResources: string[] = [];
      const failedResources: Array<{ resourceId: string; error: string }> = [];

      for (const resource of resources) {
        try {
          // Close terminal session via terminal service
          await deps.terminalService.closeSession(resource.resourceId);
          deps.terminalProfileService.unregisterResource(profileId, resource.resourceId);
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
      console.error('Close terminal profile resources error:', error);
      res.status(500).json({ error: 'Failed to close profile resources' });
    }
  });

  // Close resources for a specific session
  const closeSessionResourcesHandler = createTypedHandler<
    '/terminals/profiles/sessions/{sessionId}/resources',
    'delete'
  >(async (req, res) => {
    try {
      const { sessionId } = req.params;
      const resources = deps.terminalProfileService.getResourcesForSession(sessionId);

      const closedResources: string[] = [];
      const failedResources: Array<{ resourceId: string; error: string }> = [];

      for (const resource of resources) {
        try {
          await deps.terminalService.closeSession(resource.resourceId);
          // Find profileId to unregister
          const allProfiles = await deps.terminalProfileService.listProfiles();
          for (const profile of allProfiles) {
            deps.terminalProfileService.unregisterResource(profile.id, resource.resourceId);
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
      streaming: true,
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
      path: '/:profileId/sessions',
      method: 'GET',
      handler: getProfileSessionsHandler,
    },
    {
      path: '/:profileId/launch',
      method: 'POST',
      handler: launchProfileHandler,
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
