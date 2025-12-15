import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { randomUUID } from 'crypto';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTerminalProfileBuilderTool } from '../base-terminal-profile-builder-tool';

export class LaunchTerminalProfileTool extends BaseTerminalProfileBuilderTool {
  get id(): string {
    return 'p1_system_launch_terminal_profile';
  }

  get name(): string {
    return 'p1_launch_terminal_profile';
  }

  get description(): string {
    return 'Launch a terminal session using a specific profile. Applies the profile\'s security settings and optionally executes a command.';
  }

  get shortDescription(): string {
    return 'Launch terminal with profile';
  }

  get categories(): string[] {
    return ['Profiles', 'Terminal'];
  }

  get providerId(): string {
    return 'terminal-profile-builder';
  }

  get inputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profileId: {
          type: 'string',
          description: 'ID of the terminal profile to use',
        },
        command: {
          type: 'string',
          description: 'Optional command to execute after launching',
        },
        workingDirectory: {
          type: 'string',
          description: 'Working directory override',
        },
      },
      required: ['profileId'],
    };
    return schema;
  }

  get outputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        profile: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string' },
          },
        },
        session: {
          type: 'object',
          properties: {
            sessionId: { type: 'string' },
            windowId: { type: 'string' },
            profileId: { type: 'string' },
            agentId: { type: 'string' },
            workingDirectory: { type: 'string' },
            shell: { type: 'string' },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        securitySettings: {
          type: 'object',
          properties: {
            executionMode: { type: 'string', enum: ['container', 'unrestricted'] },
            allowedCommands: { type: 'array', items: { type: 'string' }, nullable: true },
            hasRestrictions: { type: 'boolean' },
          },
        },
        message: { type: 'string' },
      },
      required: ['success'],
    };
    return schema;
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { profileId, command, workingDirectory: workingDirOverride } = args;

    if (!profileId || typeof profileId !== 'string') {
      return this.createErrorResult('profileId is required to launch a terminal profile.');
    }

    try {
      this.logExecution('Launching terminal profile', { profileId, command, workingDirOverride });

      const profileService = this.ensureService();
      const terminalService = this.ensureTerminalService();

      // Load the terminal profile
      const profile = await profileService.getProfile(profileId);
      if (!profile) {
        return this.createErrorResult(`Terminal profile not found: ${profileId}`);
      }

      // Mark profile as used
      await profileService.markProfileAsUsed(profileId);

      // Get security settings from profile
      const securitySettings = profile.settings?.securitySettings;

      // Determine working directory: override > profile > home
      const workingDirectory = workingDirOverride
        || securitySettings?.workingDirectory
        || process.env.HOME
        || '/';

      // Determine execution mode from profile
      const executionMode = securitySettings?.containerRuntime ? 'container' : 'unrestricted';

      // Generate unique IDs
      const sessionId = `${profileId}-${Date.now()}-${randomUUID().slice(0, 6)}`;
      const windowId = `terminal-${randomUUID().slice(0, 8)}`;

      // Create terminal session with profile's security settings
      const terminalSession = await terminalService.getOrCreateSession(
        sessionId,
        {
          windowId,
          profileId,
          workingDirectory,
          executionMode,
          allowedReadDirectories: securitySettings?.allowedReadDirectories,
          allowedWriteDirectories: securitySettings?.allowedWriteDirectories,
          allowedCommands: securitySettings?.allowedCommands,
          containerRuntime: securitySettings?.containerRuntime,
          shell: securitySettings?.shell,
          environmentVariables: securitySettings?.environmentVariables,
          portMappings: securitySettings?.portMappings,
          networkAccess: securitySettings?.networkAccess,
          autoRunCommand: command,
        },
        'terminal-profile-manager'
      );

      // Register resource with profile service
      profileService.registerResource(profileId, {
        sessionId: terminalSession.sessionId,
        resourceId: terminalSession.windowId,
        agentId: terminalSession.agentId || 'terminal-profile-manager',
        workingDirectory: terminalSession.workingDirectory,
        shell: terminalSession.shell,
        isActive: terminalSession.isActive,
      });

      const result = {
        success: true,
        profile: {
          id: profile.id,
          name: profile.name,
          description: profile.description,
        },
        session: {
          sessionId: terminalSession.sessionId,
          windowId: terminalSession.windowId,
          profileId: terminalSession.profileId,
          agentId: terminalSession.agentId,
          workingDirectory: terminalSession.workingDirectory,
          shell: terminalSession.shell,
          createdAt: terminalSession.createdAt.toISOString(),
        },
        securitySettings: {
          executionMode: terminalSession.executionMode,
          allowedCommands: securitySettings?.allowedCommands || null,
          hasRestrictions: Boolean(
            securitySettings?.allowedCommands?.length ||
            securitySettings?.allowedReadDirectories?.length ||
            securitySettings?.allowedWriteDirectories?.length
          ),
        },
        message: `Terminal launched with profile "${profile.name}"${command ? ` and executing: ${command}` : ''}.`,
      };

      return this.createSuccessResult(
        result,
        windowId,
        result.message
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to launch terminal profile: ${message}`);
    }
  }
}
