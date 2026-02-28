import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

// All valid actions for terminal profile operations
type TerminalProfileAction =
  | 'list'
  | 'get'
  | 'create'
  | 'update'
  | 'delete'
  | 'launch'
  | 'list_sessions'
  | 'get_sessions'
  | 'get_resources'
  | 'close_resources'
  | 'close_session';

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

// Service interface (resolved at runtime)
interface TerminalProfileService {
  listProfiles(): Promise<any[]>;
  getProfile(id: string): Promise<any>;
  createProfile(config: any): Promise<any>;
  updateProfile(id: string, updates: any): Promise<any>;
  deleteProfile(id: string): Promise<void>;
  markProfileAsUsed(id: string): Promise<void>;
  registerResource(
    profileId: string,
    resource: {
      resourceId: string;
      sessionId: string;
      agentId: string;
      workingDirectory?: string;
      shell?: string;
      isActive?: boolean;
    }
  ): void;
  getActiveResources(profileId: string): any[];
  getResourcesForSession(sessionId: string): any[];
  refreshActiveResources(): void;
  unregisterResource(profileId: string, resourceId: string): void;
}

/**
 * Unified terminal profile tool that consolidates all terminal profile operations.
 * Actions: list, get, create, update, delete, launch, list_sessions, get_sessions,
 *          get_resources, close_resources, close_session
 */
export class TerminalProfileTool extends BaseAgentBuilderTool {
  private profileService?: TerminalProfileService;
  private terminalService?: TerminalService;

  get id(): string {
    return 'internal_profile_terminal';
  }

  get name(): string {
    return 'internal_profile_terminal';
  }

  get displayName(): string {
    return 'Terminal Profile';
  }

  get description(): string {
    return 'Unified terminal profile management. Use action to list, get, create, update, delete profiles, launch sessions, and manage resources.';
  }

  get inputSchema(): ExtendedJSONSchema {
    return { type: 'object', properties: {}, required: [] };
  }

  get outputSchema(): ExtendedJSONSchema | undefined {
    return undefined;
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const {
      action,
      profileId,
      sessionId,
      name,
      description,
      securitySettings,
      settings,
      cloneFrom,
      command,
      workingDirectory,
    } = args;

    if (!action) {
      return this.createErrorResult('action is required');
    }

    try {
      const typedAction = action as TerminalProfileAction;

      // Exhaustive switch ensures all actions are handled
      switch (typedAction) {
        case 'list':
          return await this.listProfiles();

        case 'get':
          if (!profileId) {
            return this.createErrorResult('profileId is required for get action');
          }
          return await this.getProfile(profileId);

        case 'create':
          if (!name) {
            return this.createErrorResult('name is required for create action');
          }
          return await this.createProfile({
            name,
            description,
            securitySettings,
            settings,
            cloneFrom,
          });

        case 'update':
          if (!profileId) {
            return this.createErrorResult('profileId is required for update action');
          }
          return await this.updateProfile(profileId, {
            name,
            description,
            securitySettings,
            settings,
          });

        case 'delete':
          if (!profileId) {
            return this.createErrorResult('profileId is required for delete action');
          }
          return await this.deleteProfile(profileId);

        case 'launch':
          if (!profileId) {
            return this.createErrorResult('profileId is required for launch action');
          }
          return await this.launchProfile(profileId, command, workingDirectory, context);

        case 'list_sessions':
          return await this.listSessions(profileId);

        case 'get_sessions':
          if (!profileId) {
            return this.createErrorResult('profileId is required for get_sessions action');
          }
          return await this.getProfileSessions(profileId);

        case 'get_resources':
          if (!profileId) {
            return this.createErrorResult('profileId is required for get_resources action');
          }
          return await this.getResources(profileId, sessionId);

        case 'close_resources':
          if (!profileId) {
            return this.createErrorResult('profileId is required for close_resources action');
          }
          return await this.closeResources(profileId, sessionId);

        case 'close_session':
          if (!sessionId) {
            return this.createErrorResult('sessionId is required for close_session action');
          }
          return await this.closeSession(sessionId);

        default:
          // TypeScript will error here if any TerminalProfileAction is not handled
          return assertNever(typedAction);
      }
    } catch (error) {
      return this.createErrorResult(`Terminal profile operation failed: ${error}`);
    }
  }

  private async listProfiles(): Promise<CallToolResult> {
    const service = this.ensureService();
    const profiles = await service.listProfiles();
    const serializedProfiles = profiles.map(profile => this.serializeProfile(profile));
    return this.createSuccessResult({
      success: true,
      action: 'list',
      profiles: serializedProfiles,
      total: serializedProfiles.length,
    });
  }

  private async getProfile(profileId: string): Promise<CallToolResult> {
    const service = this.ensureService();
    const profile = await service.getProfile(profileId);
    if (!profile) {
      return this.createErrorResult(`Profile not found: ${profileId}`);
    }
    return this.createSuccessResult({
      success: true,
      action: 'get',
      profile: this.serializeProfile(profile),
    });
  }

  private async createProfile(config: {
    name: string;
    description?: string;
    securitySettings?: any;
    settings?: any;
    cloneFrom?: string;
  }): Promise<CallToolResult> {
    const service = this.ensureService();

    let baseSettings = {};
    if (config.cloneFrom) {
      const sourceProfile = await service.getProfile(config.cloneFrom);
      if (sourceProfile) {
        baseSettings = { ...sourceProfile.settings };
      }
    }

    const profileSettings = {
      ...baseSettings,
      ...config.settings,
      securitySettings: config.securitySettings || config.settings?.securitySettings,
    };

    const profile = await service.createProfile({
      name: config.name,
      description: config.description,
      settings: profileSettings,
    });

    return this.createSuccessResult({
      success: true,
      action: 'create',
      profile: this.serializeProfile(profile),
    });
  }

  private async updateProfile(
    profileId: string,
    updates: { name?: string; description?: string; securitySettings?: any; settings?: any }
  ): Promise<CallToolResult> {
    const service = this.ensureService();
    const existing = await service.getProfile(profileId);
    if (!existing) {
      return this.createErrorResult(`Profile not found: ${profileId}`);
    }

    const updatedSettings = {
      ...existing.settings,
      ...updates.settings,
      securitySettings:
        updates.securitySettings ||
        updates.settings?.securitySettings ||
        existing.settings?.securitySettings,
    };

    const profile = await service.updateProfile(profileId, {
      name: updates.name,
      description: updates.description,
      settings: updatedSettings,
    });

    return this.createSuccessResult({
      success: true,
      action: 'update',
      profile: this.serializeProfile(profile),
    });
  }

  private async deleteProfile(profileId: string): Promise<CallToolResult> {
    const service = this.ensureService();
    await service.deleteProfile(profileId);
    return this.createSuccessResult({
      success: true,
      action: 'delete',
      message: `Profile ${profileId} deleted`,
    });
  }

  private async launchProfile(
    profileId: string,
    command?: string,
    workingDirectory?: string,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const service = this.ensureService();
    const terminalService = this.ensureTerminalService();

    const profile = await service.getProfile(profileId);
    if (!profile) {
      return this.createErrorResult(`Profile not found: ${profileId}`);
    }

    // Mark profile as used
    await service.markProfileAsUsed(profileId);

    const securitySettings = profile.settings?.securitySettings || {};
    const launchCommand =
      typeof command === 'string' && command.trim().length > 0 ? command.trim() : undefined;
    const launchWorkingDirectory =
      typeof workingDirectory === 'string' && workingDirectory.trim().length > 0
        ? workingDirectory.trim()
        : securitySettings.workingDirectory;
    const fallbackAgentId = 'root-agent';
    const contextAgentId =
      typeof context?.agentId === 'string' && context.agentId.trim().length > 0
        ? context.agentId.trim()
        : fallbackAgentId;
    const contextSessionId =
      typeof context?.sessionId === 'string' && context.sessionId.trim().length > 0
        ? context.sessionId.trim()
        : '';
    const launchSessionId =
      contextSessionId && contextSessionId !== 'hidden'
        ? contextSessionId
        : terminalService.generateSessionId();

    const session = await terminalService.getOrCreateSession(
      launchSessionId,
      {
        profileId,
        executionMode: securitySettings.executionMode,
        containerRuntime: securitySettings.containerRuntime,
        workingDirectory: launchWorkingDirectory,
        allowedCommands: Array.isArray(securitySettings.allowedCommands)
          ? [...securitySettings.allowedCommands]
          : undefined,
        allowedReadDirectories: Array.isArray(securitySettings.allowedReadDirectories)
          ? [...securitySettings.allowedReadDirectories]
          : undefined,
        allowedWriteDirectories: Array.isArray(securitySettings.allowedWriteDirectories)
          ? [...securitySettings.allowedWriteDirectories]
          : undefined,
        environmentVariables:
          securitySettings.environmentVariables &&
          typeof securitySettings.environmentVariables === 'object'
            ? { ...securitySettings.environmentVariables }
            : undefined,
        portMappings: Array.isArray(securitySettings.portMappings)
          ? [...securitySettings.portMappings]
          : undefined,
        networkAccess: securitySettings.networkAccess,
      },
      contextAgentId
    );

    service.registerResource(profileId, {
      resourceId: session.windowId,
      sessionId: session.sessionId,
      agentId: contextAgentId,
      workingDirectory: session.workingDirectory,
      shell: session.shell,
      isActive: session.isActive,
    });

    let commandExecutionResult:
      | { success: boolean; exitCode?: number; output?: string; error?: string; duration?: number }
      | undefined;

    if (launchCommand) {
      const execution = await terminalService.executeCommandInTerminal(
        session.windowId,
        launchCommand,
        {
          workingDirectory: session.workingDirectory,
          executionMode: securitySettings.executionMode,
          containerRuntime: securitySettings.containerRuntime,
        },
        session.sessionId
      );

      commandExecutionResult = {
        success: execution.exitCode === 0,
        exitCode: execution.exitCode,
        output: execution.output,
        error: execution.error,
        duration: execution.duration,
      };
    }

    return this.createSuccessResult({
      success: true,
      action: 'launch',
      profile: { id: profile.id, name: profile.name, description: profile.description },
      message: launchCommand
        ? 'Terminal session launched and command executed successfully.'
        : 'Terminal session launched successfully.',
      session: {
        sessionId: session.sessionId,
        windowId: session.windowId,
        streamId: session.windowId,
        agentId: contextAgentId,
      },
      stream: {
        sessionId: session.sessionId,
        windowId: session.windowId,
        streamId: session.windowId,
      },
      commandExecution: commandExecutionResult,
    });
  }

  private async listSessions(profileId?: string): Promise<CallToolResult> {
    const service = this.ensureService();

    if (profileId) {
      const resources = service.getActiveResources(profileId);
      const sessions = resources.map(r => ({
        sessionId: r.sessionId,
        profileId: r.profileId,
        workingDirectory: r.workingDirectory,
        shell: r.shell,
        isActive: r.isActive,
        createdAt: r.createdAt,
      }));

      return this.createSuccessResult({
        success: true,
        action: 'list_sessions',
        sessions,
        total: sessions.length,
      });
    }

    return this.createSuccessResult({
      success: true,
      action: 'list_sessions',
      sessions: [],
      total: 0,
      message: 'Provide profileId to list sessions for a specific profile',
    });
  }

  private async getProfileSessions(profileId: string): Promise<CallToolResult> {
    const service = this.ensureService();

    const profile = await service.getProfile(profileId);
    if (!profile) {
      return this.createErrorResult(`Profile not found: ${profileId}`);
    }

    const resources = service.getActiveResources(profileId);
    const sessions = resources.map(r => ({
      sessionId: r.sessionId,
      profileId: r.profileId,
      workingDirectory: r.workingDirectory,
      shell: r.shell,
      isActive: r.isActive,
      createdAt: r.createdAt,
    }));

    return this.createSuccessResult({
      success: true,
      action: 'get_sessions',
      sessions,
      total: sessions.length,
    });
  }

  private async getResources(profileId: string, sessionId?: string): Promise<CallToolResult> {
    const service = this.ensureService();
    service.refreshActiveResources();

    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    let resources = service.getActiveResources(profileId);
    if (normalizedSessionId) {
      resources = resources.filter(resource => resource.sessionId === normalizedSessionId);
    }

    return this.createSuccessResult({
      success: true,
      action: 'get_resources',
      resources,
      total: resources.length,
    });
  }

  private async closeResources(profileId: string, sessionId?: string): Promise<CallToolResult> {
    const service = this.ensureService();
    const terminalService = this.ensureTerminalService();
    service.refreshActiveResources();

    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    let resources = service.getActiveResources(profileId);
    if (normalizedSessionId) {
      resources = resources.filter(resource => resource.sessionId === normalizedSessionId);
    }

    const closedResources: string[] = [];
    const failedResources: Array<{ resourceId: string; error: string }> = [];

    for (const resource of resources) {
      try {
        await terminalService.closeTerminal(resource.resourceId);
        service.unregisterResource(profileId, resource.resourceId);
        closedResources.push(resource.resourceId);
      } catch (error) {
        failedResources.push({
          resourceId: resource.resourceId,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    return this.createSuccessResult({
      success: failedResources.length === 0,
      action: 'close_resources',
      closedCount: closedResources.length,
      closedResources,
      failedResources: failedResources.length > 0 ? failedResources : undefined,
    });
  }

  private async closeSession(sessionId: string): Promise<CallToolResult> {
    const service = this.ensureService();
    const terminalService = this.ensureTerminalService();
    service.refreshActiveResources();

    // Find and unregister all resources for this session
    const profiles = await service.listProfiles();
    let found = false;

    await terminalService.closeSession(sessionId);

    for (const profile of profiles) {
      const resources = service
        .getActiveResources(profile.id)
        .filter(resource => resource.sessionId === sessionId);
      for (const resource of resources) {
        try {
          service.unregisterResource(profile.id, resource.resourceId);
          found = true;
        } catch {
          // Resource may not belong to this profile
        }
      }
    }

    if (!found) {
      return this.createErrorResult(`Session not found: ${sessionId}`);
    }

    return this.createSuccessResult({
      success: true,
      action: 'close_session',
      sessionId,
    });
  }

  // ─────────────────────────────────────────────────────────────
  // HELPER METHODS
  // ─────────────────────────────────────────────────────────────

  private ensureService(): TerminalProfileService {
    if (!this.profileService) {
      try {
        this.profileService = container.resolve<TerminalProfileService>('TerminalProfileService');
      } catch {
        throw new Error('TerminalProfileService not available');
      }
    }
    return this.profileService;
  }

  private ensureTerminalService(): TerminalService {
    if (!this.terminalService) {
      try {
        this.terminalService = container.resolve<TerminalService>('TerminalService');
      } catch {
        this.terminalService = container.resolve<TerminalService>(TerminalService);
      }
    }
    return this.terminalService;
  }

  private serializeProfile(profile: any): any {
    return {
      id: profile.id,
      name: profile.name,
      description: profile.description,
      createdAt: profile.createdAt,
      updatedAt: profile.updatedAt,
      lastUsed: profile.lastUsed,
      isActive: profile.isActive,
      isDefault: profile.isDefault,
      settings: profile.settings,
    };
  }
}
