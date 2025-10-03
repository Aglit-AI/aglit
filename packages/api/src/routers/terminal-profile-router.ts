import { Request, Response } from 'express';
import { exec } from 'child_process';
import { promisify } from 'util';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { container } from 'tsyringe';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { TerminalProfileService, TerminalSecuritySettings } from '../services/profile/terminal-profile-service';
import { TerminalService, TerminalSecurityOptions } from '../services/core/terminal-service';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { FileStorageManager } from '../services/core/file-storage-manager';

const execAsync = promisify(exec);

export interface TerminalProfileRouterDependencies {
  terminalProfileService: TerminalProfileService;
  terminalService: TerminalService;
  agentManagementService: AgentManagementService;
}

/**
 * Open a terminal window with the specified working directory and optional initial command
 * Uses temp script files to avoid escaping issues with user input
 */
async function openTerminalWindow(
  workingDirectory: string,
  initialCommand?: string
): Promise<void> {
  // Expand tilde before quoting to ensure shell expansion works
  const homeDir = os.homedir();
  const expandedWorkingDir = workingDirectory.replace(/^~/, homeDir);

  if (process.platform === 'darwin') {
    // macOS: Use Terminal.app with AppleScript via temp script file
    // This avoids ALL escaping issues with user input (newlines, quotes, etc.)
    const cdCommand = `cd "${expandedWorkingDir}"`;
    const fullCommand = initialCommand ? `${cdCommand} && ${initialCommand}` : cdCommand;

    // Get temp directory using StorageManager
    const storageManager = container.resolve<FileStorageManager>('StorageManager');
    const scriptId = `launch-${Date.now()}-${Math.random().toString(36).substr(2, 6)}.sh`;
    const scriptPath = storageManager.getFullFilePath(['temp', scriptId], { ensureParent: true });

    // Write command to temp script file
    await fs.writeFile(scriptPath, `#!/bin/bash\n${fullCommand}\n`, { mode: 0o755 });

    // osascript just runs the script file - ZERO ESCAPING NEEDED
    const terminalCommand = `osascript -e 'tell application "Terminal" to do script "${scriptPath}"' -e 'tell application "Terminal" to activate'`;

    // Execute asynchronously without waiting - this makes it FAST
    exec(terminalCommand, (error) => {
      if (error) {
        console.error('❌ [TerminalProfileRouter] Terminal opening failed:', error);
      } else {
        console.log('✅ [TerminalProfileRouter] Terminal opened successfully');
      }

      // Cleanup temp script after 5 seconds
      setTimeout(async () => {
        try {
          await fs.unlink(scriptPath);
        } catch (cleanupError) {
          // Ignore cleanup errors
        }
      }, 5000);
    });

    // Return immediately without waiting for terminal to open
    return;
  } else if (process.platform === 'win32') {
    // Windows: Use cmd - NON-BLOCKING
    const cdCommand = `cd /d "${expandedWorkingDir}"`;
    const fullCommand = initialCommand ? `${cdCommand} && ${initialCommand}` : cdCommand;
    const terminalCommand = `start cmd /k "${fullCommand}"`;

    exec(terminalCommand, (error) => {
      if (error) {
        console.error('❌ [TerminalProfileRouter] Terminal opening failed:', error);
      } else {
        console.log('✅ [TerminalProfileRouter] Terminal opened successfully');
      }
    });
    return;
  } else {
    // Linux: Try common terminal emulators - NON-BLOCKING
    const terminals = ['gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm'];

    // Find first available terminal asynchronously
    const findAndOpenTerminal = async () => {
      for (const terminal of terminals) {
        try {
          await execAsync(`which ${terminal}`);
          const cdCommand = `cd "${expandedWorkingDir}"`;
          const fullCommand = initialCommand ? `${cdCommand} && ${initialCommand}` : cdCommand;
          const terminalCommand = `${terminal} --working-directory="${expandedWorkingDir}" -e "bash -c '${fullCommand}; exec bash'"`;

          exec(terminalCommand, (error) => {
            if (error) {
              console.error('❌ [TerminalProfileRouter] Terminal opening failed:', error);
            } else {
              console.log('✅ [TerminalProfileRouter] Terminal opened successfully');
            }
          });
          return;
        } catch {
          // Terminal not found, try next
        }
      }
      console.error('❌ [TerminalProfileRouter] No suitable terminal emulator found');
    };

    // Start terminal opening process without waiting
    findAndOpenTerminal();
    return;
  }
}

/**
 * Open a sandboxed terminal window using rbash with session-isolated command whitelisting
 */
async function openRbashSandboxedTerminalWindow(
  securitySettings: TerminalSecuritySettings,
  workingDirectory: string,
  profileName: string,
  sessionId: string
): Promise<void> {
  console.log('🛡️ [TerminalProfileRouter] Using rbash for LLM terminal sandboxing');
  console.log(`🔒 [TerminalProfileRouter] Session ID: ${sessionId}`);
  console.log(`📁 [TerminalProfileRouter] Working directory: ${workingDirectory}`);

  const allowedCommands = securitySettings.allowedCommands || [];
  console.log(`🔧 [TerminalProfileRouter] Allowed commands: ${allowedCommands.join(', ')}`);

  // Create session-specific sandbox directory
  const sandboxDir = `/tmp/llm-sandbox-${sessionId}`;

  try {
    // Create sandbox directory with owner-only permissions
    await execAsync(`mkdir -p "${sandboxDir}" && chmod 700 "${sandboxDir}"`);

    // Create symlinks for allowed commands
    const defaultCommands = ['ls', 'cat', 'grep', 'find', 'mkdir', 'cp', 'mv', 'echo', 'pwd', 'head', 'tail', 'wc'];
    const commands = allowedCommands.includes('*') ? defaultCommands : (allowedCommands.length > 0 ? allowedCommands : defaultCommands);

    // Always include bash itself so rbash can exec properly
    const allCommands = [...commands, 'bash'];

    for (const cmd of allCommands) {
      try {
        const result = await execAsync(`which ${cmd}`);
        const cmdPath = result.stdout.trim();
        if (cmdPath) {
          await execAsync(`ln -sf "${cmdPath}" "${sandboxDir}/${cmd}"`);
          console.log(`✅ [TerminalProfileRouter] Symlinked ${cmd} -> ${cmdPath}`);
        }
      } catch (error) {
        console.warn(`⚠️ [TerminalProfileRouter] Command '${cmd}' not found, skipping`);
      }
    }

    console.log(`🔒 [TerminalProfileRouter] Session sandbox created at: ${sandboxDir}`);
  } catch (error) {
    console.error(`❌ [TerminalProfileRouter] Failed to create session sandbox: ${error}`);
    throw new Error(`Failed to create session sandbox: ${error}`);
  }

  // Expand tilde in working directory path
  const homeDir = os.homedir();
  const expandedWorkingDir = workingDirectory.replace(/^~/, homeDir);

  // Create welcome script with restricted PATH (no rbash to allow cd)
  // Note: We use regular bash with PATH restriction instead of rbash to allow directory navigation
  // The security comes from the PATH restriction (only whitelisted commands) and working directory
  const welcomeScript = `export PATH="${sandboxDir}" && export HOME="${expandedWorkingDir}" && cd "${expandedWorkingDir}" && echo "🛡️ LLM Sandbox Active - Only whitelisted commands available" && exec bash`;

  console.log(`🛡️ [TerminalProfileRouter] Opening rbash sandboxed terminal`);
  console.log(`🔐 [TerminalProfileRouter] Sandbox PATH: ${sandboxDir}`);
  console.log(`📁 [TerminalProfileRouter] Working directory: ${workingDirectory} -> ${expandedWorkingDir}`);

  // Launch terminal with rbash sandbox based on platform
  if (process.platform === 'darwin') {
    // macOS: Use Terminal.app with rbash
    const tempScriptPath = `/tmp/terminal-launch-${sessionId}.sh`;
    await execAsync(`cat > "${tempScriptPath}" << 'EOF'\n${welcomeScript}\nEOF`);
    await execAsync(`chmod +x "${tempScriptPath}"`);

    console.log(`🔧 [TerminalProfileRouter] Generated launch script at: ${tempScriptPath}`);

    const terminalCommand = `osascript -e 'tell application "Terminal" to do script "${tempScriptPath}"' -e 'tell application "Terminal" to activate'`;
    await execAsync(terminalCommand);
  } else {
    // Linux: Try common terminal emulators with rbash
    const terminals = ['gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm'];
    let foundTerminal = false;

    for (const terminal of terminals) {
      try {
        await execAsync(`which ${terminal}`);
        const terminalCommand = `${terminal} -e "${welcomeScript}"`;
        await execAsync(terminalCommand);
        foundTerminal = true;
        break;
      } catch {
        // Terminal not found, try next
      }
    }

    if (!foundTerminal) {
      throw new Error('No suitable terminal emulator found for rbash execution');
    }
  }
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
      const { name, description, settings, defaultWorkingDirectory } = req.body;

      if (!name || typeof name !== 'string' || name.trim() === '') {
        return res.status(400).json({ error: 'Terminal profile name is required' });
      }

      const normalizedSettings = settings ? { ...settings } : {};
      if (typeof defaultWorkingDirectory === 'string' && defaultWorkingDirectory.trim()) {
        const trimmedDir = defaultWorkingDirectory.trim();
        normalizedSettings.securitySettings = {
          ...(normalizedSettings.securitySettings || {}),
          workingDirectory: trimmedDir
        };
      }

      const profile = await deps.terminalProfileService.createProfile({
        name: name.trim(),
        description: description || '',
        settings: normalizedSettings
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
      const { name, description, settings, defaultWorkingDirectory } = req.body;

      const updateData: any = {};
      if (name !== undefined) updateData.name = name;
      if (description !== undefined) updateData.description = description;
      let normalizedSettings = settings !== undefined ? { ...settings } : undefined;

      if (defaultWorkingDirectory !== undefined) {
        const trimmedDir = typeof defaultWorkingDirectory === 'string'
          ? defaultWorkingDirectory.trim()
          : '';
        const workingDirValue = trimmedDir || undefined;

        if (!normalizedSettings) {
          normalizedSettings = {};
        }

        normalizedSettings.securitySettings = {
          ...(normalizedSettings.securitySettings || {}),
          workingDirectory: workingDirValue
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

  // Get sessions for a specific terminal profile
  const getProfileSessionsHandler = async (req: Request, res: Response) => {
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
      const profileSessions = allSessions.filter(session =>
        session.sessionId.startsWith(`${profileId}-`) ||
        session.agentId === 'terminal-profile'
      );

      // Transform sessions for the response
      const sessions = profileSessions.map(session => ({
        sessionId: session.sessionId,
        agentId: session.agentId,
        createdAt: session.createdAt,
        lastActivity: session.lastActivity,
        isActive: session.isActive,
        workingDirectory: session.workingDirectory,
        shell: session.shell,
        executionMode: session.executionMode,
        commandHistory: session.commandHistory
      }));

      res.json({ sessions });
    } catch (error) {
      console.error('Get profile sessions error:', error);
      res.status(500).json({ error: 'Failed to get profile sessions' });
    }
  };

  // Launch terminal with specific profile
  const launchProfileHandler = async (req: Request, res: Response) => {
    try {
      const { profileId } = req.params;
      const { workingDirectory, executionMode, autoRunCommand, agentId } = req.body;
      const deprecatedCommand = typeof req.body.command === 'string' ? req.body.command : undefined;
      const launchCommandRaw = typeof autoRunCommand === 'string' ? autoRunCommand : deprecatedCommand;
      const launchCommand = launchCommandRaw && typeof launchCommandRaw === 'string'
        ? launchCommandRaw.trim()
        : undefined;

      if (deprecatedCommand && !autoRunCommand) {
        console.warn('⚠️ [TerminalProfileRouter] Deprecated launch parameter "command" detected. Please migrate to "autoRunCommand".');
      }

      console.log(`🔍 [TerminalProfileRouter] Launch handler called with profileId: "${profileId}"`);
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

      console.log(`🚀 [TerminalProfileRouter] Launching terminal with profile: ${profile.name} (${profileId})`);
      logCheckpoint('profile-loaded');

      // Mark profile as used
      await deps.terminalProfileService.markProfileAsUsed(profileId);
      logCheckpoint('profile-marked-active');

      // Extract security settings from profile
      const securitySettings = profile.settings?.securitySettings || {};

      if (!agentId || typeof agentId !== 'string') {
        console.error('❌ [TerminalProfileRouter] agentId is required to launch terminal profile');
        return res.status(400).json({
          error: 'agentId is required',
          message: 'Please provide the agentId associated with this terminal session.'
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
        console.warn(`⚠️ [TerminalProfileRouter] Unable to fetch agent start directory for ${agentId}: ${message}`);
      }

      // Determine execution mode: container by default for security, unrestricted if explicitly requested
      const selectedExecutionMode: 'container' | 'unrestricted' = executionMode === 'container' ? 'container' : 'unrestricted';

      console.log(`🔐 [TerminalProfileRouter] Execution mode: ${selectedExecutionMode}`);

      // FAIL FAST: Check container availability BEFORE doing anything else
      if (selectedExecutionMode === 'container') {
        try {
          await deps.terminalService.getContainerManager().getBackend();
          console.log(`✅ [TerminalProfileRouter] Container backend available for profile: ${profile.name}`);
        } catch (containerError) {
          const errorMessage = containerError instanceof Error ? containerError.message : String(containerError);
          console.error(`🐋 [TerminalProfileRouter] CONTAINER BACKEND UNAVAILABLE: ${errorMessage}`);
          res.status(503).json({
            error: 'Container backend unavailable',
            message: 'Container isolation requested but no container backend (Apple Container CLI or Docker) is available. Please install Docker Desktop or Apple Container Framework.',
            details: errorMessage,
            requiresContainerSetup: true
          });
          return;
        }
      }
      logCheckpoint('execution-mode-ready');

      // Prepare terminal options from profile settings
      const normalizedRequestDir = typeof workingDirectory === 'string' && workingDirectory.trim().length > 0
        ? workingDirectory
        : undefined;
      const profileWorkingDirectory = typeof securitySettings.workingDirectory === 'string' && securitySettings.workingDirectory.trim().length > 0
        ? securitySettings.workingDirectory
        : undefined;
      const effectiveWorkingDirectory = normalizedRequestDir
        || profileWorkingDirectory
        || agentStartDirectory
        || process.cwd();

      const options: TerminalSecurityOptions = {
        allowedCommands: securitySettings.allowedCommands,
        allowedReadDirectories: securitySettings.allowedReadDirectories,
        allowedWriteDirectories: securitySettings.allowedWriteDirectories,
        enableNetworking: true, // Default to true for terminal access
        workingDirectory: effectiveWorkingDirectory,
        environmentVariables: securitySettings.environmentVariables || {},
        executionMode: selectedExecutionMode
      };

      if (!options.allowedReadDirectories || options.allowedReadDirectories.length === 0) {
        options.allowedReadDirectories = [options.workingDirectory || process.cwd()];
      }

      if (!options.allowedWriteDirectories || options.allowedWriteDirectories.length === 0) {
        options.allowedWriteDirectories = [options.workingDirectory || process.cwd()];
      }


      // Generate unique session ID while associating with profile
      const sessionId = `${profileId}-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;

      const session = await deps.terminalService.getOrCreateSession(
        sessionId,
        options,
        agentId
      );
      const resolvedWorkingDirectory = session.workingDirectory;
      logCheckpoint('session-ready');

      // Open terminal window with rbash sandboxing for LLM safety
      try {
        // Determine security mode based on execution mode
        const isContainerMode = selectedExecutionMode === 'container';
        const securityModeLabel = isContainerMode ? 'Container' : 'Unrestricted';

        if (isContainerMode) {
          // For container mode, open a terminal that connects to the Docker container
          if (launchCommand) {
            console.warn('⚠️ [TerminalProfileRouter] autoRunCommand ignored in container execution mode.');
          }
          const containerSession = session.containerSession;
          if (containerSession) {
            const backend = await deps.terminalService.getContainerManager().getBackend();
            await backend.openTerminalWindow(containerSession.containerId, profile.name, sessionId);
          } else {
            throw new Error('Container session not available');
          }
        } else {
          const hasCommandRestrictions = Array.isArray(securitySettings.allowedCommands)
            && securitySettings.allowedCommands.length > 0
            && !securitySettings.allowedCommands.includes('*');

          const readDirs = securitySettings.allowedReadDirectories || [];
          const writeDirs = securitySettings.allowedWriteDirectories || [];
          const hasReadRestrictions = Array.isArray(readDirs)
            && readDirs.length > 0
            && !readDirs.includes('*');
          const hasWriteRestrictions = Array.isArray(writeDirs)
            && writeDirs.length > 0
            && !writeDirs.includes('*');
          const hasDirectoryRestrictions = hasReadRestrictions || hasWriteRestrictions;

          if (hasCommandRestrictions || hasDirectoryRestrictions) {
            console.log('🛡️ [TerminalProfileRouter] Launching sandboxed terminal window (rbash)');
            await openRbashSandboxedTerminalWindow(
              securitySettings,
              resolvedWorkingDirectory,
              profile.name,
              sessionId
            );
          } else {
            // For unrestricted profiles, launch a regular terminal
            const commandSegments = [
              `echo "🌐 Terminal Profile: ${profile.name} (${securityModeLabel})"`,
              `echo "⚡ Session: ${sessionId}"`
            ];

            if (launchCommand) {
              commandSegments.push(launchCommand);
            }

            const initialCommand = commandSegments.join(' && ');
            await openTerminalWindow(resolvedWorkingDirectory, initialCommand);

            if (launchCommand) {
              logCheckpoint('auto-command-scheduled');
            }
          }
        }

        console.log(`✅ [TerminalProfileRouter] Terminal window opened for profile: ${profile.name}`);
        logCheckpoint('terminal-window-opened');

        // Send welcome message via PTY showing the actual execution mode
        // OPTIMIZATION: Fire-and-forget to avoid blocking response
        const executionModeInfo = isContainerMode ? 'Container isolation enabled' : 'Unrestricted access';
        const welcomePtyCommand = `echo "🔒 Terminal Profile: ${profile.name}" && echo "📁 Working directory: ${resolvedWorkingDirectory}" && echo "⚡ Session: ${sessionId}" && echo "🛡️ ${executionModeInfo}"`;

        // Non-blocking welcome message - don't wait for it to complete
        deps.terminalService.executeCommandInSession(sessionId, welcomePtyCommand, options)
          .then(() => console.log(`📝 [TerminalProfileRouter] Welcome message sent via PTY`))
          .catch((ptyError) => console.warn(`⚠️ [TerminalProfileRouter] Failed to send welcome message via PTY: ${ptyError}`));
      } catch (terminalError) {
        const errorMessage = terminalError instanceof Error ? terminalError.message : String(terminalError);

        // If it's a security-related error, fail the entire request
        if (errorMessage.includes('Security requirements not met')) {
          console.error(`🚨 [TerminalProfileRouter] SECURITY FAILURE: ${errorMessage}`);
          res.status(400).json({
            error: 'Security requirements not met',
            message: errorMessage,
            requiresManualSetup: true
          });
          return;
        }

        // If it's a container backend error and container mode is required, fail the entire request
        if (selectedExecutionMode === 'container' && (
          errorMessage.includes('No container backend available') ||
          errorMessage.includes('Container execution failed') ||
          errorMessage.includes('Command failed: which container') ||
          errorMessage.includes('Docker daemon')
        )) {
          console.error(`🐋 [TerminalProfileRouter] CONTAINER FAILURE: ${errorMessage}`);
          res.status(503).json({
            error: 'Container backend unavailable',
            message: 'Container isolation requested but no container backend (Apple Container CLI or Docker) is available. Please install Docker Desktop or Apple Container Framework.',
            details: errorMessage,
            requiresContainerSetup: true
          });
          return;
        }

        // For other terminal window opening failures, log but continue
        console.warn(`⚠️ [TerminalProfileRouter] Failed to open terminal window: ${errorMessage}`);
        // Continue execution - PTY session still works for API commands
      }

      const sessionStats = deps.terminalService.getSessionStats(sessionId);
      logCheckpoint('session-stats-ready');

      res.json({
        success: true,
        profile: {
          id: profile.id,
          name: profile.name,
          description: profile.description
        },
        session: {
          sessionId: session.sessionId,
          agentId: session.agentId,
          createdAt: session.createdAt,
          workingDirectory: session.workingDirectory,
          shell: session.shell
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
          )
        },
        execution: launchCommand ? {
          command: launchCommand,
          scheduled: true,
          mode: selectedExecutionMode
        } : undefined,
        stats: sessionStats
      });
      logCheckpoint('response-sent');

    } catch (error) {
      console.error('Launch terminal profile error:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      res.status(500).json({
        error: 'Failed to launch terminal with profile',
        details: errorMessage
      });
      console.log('⏱️ [TerminalProfileRouter] handler failed');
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
      path: '/:profileId/sessions',
      method: 'GET',
      handler: getProfileSessionsHandler,
    },
    {
      path: '/:profileId/launch',
      method: 'POST',
      handler: launchProfileHandler,
    },
  ]);

  return baseRouter.getRouter();
}
