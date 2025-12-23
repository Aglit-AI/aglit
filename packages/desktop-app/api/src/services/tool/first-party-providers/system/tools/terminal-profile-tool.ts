import { CallToolResult, getToolSchema, ExtendedJSONSchema } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

// All valid actions for p1_system_terminal_profile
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
  getActiveResources(profileId: string): any[];
  getResourcesForSession(sessionId: string): any[];
  unregisterResource(profileId: string, resourceId: string): void;
}

/**
 * Unified terminal profile tool that consolidates all terminal profile operations.
 * Actions: list, get, create, update, delete, launch, list_sessions, get_sessions,
 *          get_resources, close_resources, close_session
 */
export class TerminalProfileTool extends BaseAgentBuilderTool {
  private profileService?: TerminalProfileService;

  get id(): string {
    return 'p1_terminal_profile';
  }

  get name(): string {
    return 'p1_terminal_profile';
  }

  get displayName(): string {
    return 'Terminal Profile';
  }

  get description(): string {
    return 'Unified terminal profile management. Use action parameter to list, get, create, update, delete profiles, launch sessions, and manage resources.';
  }

  get inputSchema(): ExtendedJSONSchema {
    const schema = getToolSchema('p1_terminal_profile')?.inputSchema;
    return schema ?? { type: 'object', properties: {}, required: [] };
  }

  get outputSchema(): ExtendedJSONSchema | undefined {
    return getToolSchema('p1_terminal_profile')?.outputSchema ?? undefined;
  }

  get autoExecute(): string[] {
    return ['list', 'get', 'list_sessions', 'get_sessions', 'get_resources'];
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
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
          return await this.launchProfile(profileId, command, workingDirectory);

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
    _command?: string,
    _workingDirectory?: string
  ): Promise<CallToolResult> {
    const service = this.ensureService();

    const profile = await service.getProfile(profileId);
    if (!profile) {
      return this.createErrorResult(`Profile not found: ${profileId}`);
    }

    // Mark profile as used
    await service.markProfileAsUsed(profileId);

    // Note: Actual terminal session launching is handled by the terminal provider.
    // This tool just prepares the profile for use.
    return this.createSuccessResult({
      success: true,
      action: 'launch',
      profile: { id: profile.id, name: profile.name, description: profile.description },
      message: 'Profile marked as ready. Use terminal session tools to create a terminal.',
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

    let resources;
    if (sessionId) {
      resources = service.getResourcesForSession(sessionId);
    } else {
      resources = service.getActiveResources(profileId);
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

    let resources;
    if (sessionId) {
      resources = service.getResourcesForSession(sessionId);
    } else {
      resources = service.getActiveResources(profileId);
    }

    const closedResources: string[] = [];
    const failedResources: Array<{ resourceId: string; error: string }> = [];

    for (const resource of resources) {
      try {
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

    // Find and unregister all resources for this session
    const profiles = await service.listProfiles();
    let found = false;

    for (const profile of profiles) {
      const resources = service.getResourcesForSession(sessionId);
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
