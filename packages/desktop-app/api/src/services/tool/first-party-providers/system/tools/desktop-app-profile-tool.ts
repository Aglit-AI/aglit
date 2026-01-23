import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

// All valid actions for desktop app profile operations
type DesktopAppProfileAction =
  | 'list'
  | 'get'
  | 'create'
  | 'update'
  | 'delete'
  | 'get_resources'
  | 'close_resources'
  | 'list_sessions'
  | 'close_session';

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

// Service interface (resolved at runtime)
interface DesktopAppProfileService {
  listProfiles(): Promise<any[]>;
  getProfile(id: string): Promise<any>;
  createProfile(config: {
    name: string;
    description?: string;
    allowedAppIds: string[];
  }): Promise<any>;
  updateProfile(
    id: string,
    updates: { name?: string; description?: string; allowedAppIds?: string[] }
  ): Promise<any>;
  deleteProfile(id: string): Promise<void>;
  getActiveResources(profileId: string): any[];
  getResourcesForSession(sessionId: string): any[];
  refreshActiveResources(): void;
  unregisterResource(profileId: string, resourceId: string): void;
}

/**
 * Unified desktop app profile tool that consolidates all desktop app profile operations.
 * Actions: list, get, create, update, delete, get_resources, close_resources, list_sessions, close_session
 */
export class DesktopAppProfileTool extends BaseAgentBuilderTool {
  private profileService?: DesktopAppProfileService;
  private desktopService?: DesktopService;

  get id(): string {
    return 'internal_profile_desktop';
  }

  get name(): string {
    return 'internal_profile_desktop';
  }

  get displayName(): string {
    return 'Desktop App Profile';
  }

  get description(): string {
    return 'Unified desktop app profile management. Use action to list, get, create, update, delete profiles, and manage resources.';
  }

  get inputSchema(): ExtendedJSONSchema {
    return { type: 'object', properties: {}, required: [] };
  }

  get outputSchema(): ExtendedJSONSchema | undefined {
    return undefined;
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
      allowedAppIds,
      settings,
      cloneFrom,
      resourceIds,
      appIds,
    } = args;

    if (!action) {
      return this.createErrorResult('action is required');
    }

    try {
      const typedAction = action as DesktopAppProfileAction;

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
            allowedAppIds: allowedAppIds || settings?.securitySettings?.allowedAppIds || [],
            cloneFrom,
          });

        case 'update':
          if (!profileId) {
            return this.createErrorResult('profileId is required for update action');
          }
          return await this.updateProfile(profileId, {
            name,
            description,
            allowedAppIds: allowedAppIds || settings?.securitySettings?.allowedAppIds,
          });

        case 'delete':
          if (!profileId) {
            return this.createErrorResult('profileId is required for delete action');
          }
          return await this.deleteProfile(profileId);

        case 'get_resources':
          if (!profileId) {
            return this.createErrorResult('profileId is required for get_resources action');
          }
          return await this.getResources(profileId, sessionId);

        case 'close_resources':
          if (!profileId) {
            return this.createErrorResult('profileId is required for close_resources action');
          }
          return await this.closeResources(profileId, resourceIds, sessionId);

        case 'list_sessions':
          return await this.listSessions(profileId, appIds);

        case 'close_session':
          if (!sessionId) {
            return this.createErrorResult('sessionId is required for close_session action');
          }
          return await this.closeSession(sessionId);

        default:
          // TypeScript will error here if any DesktopAppProfileAction is not handled
          return assertNever(typedAction);
      }
    } catch (error) {
      return this.createErrorResult(`Desktop app profile operation failed: ${error}`);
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
    allowedAppIds: string[];
    cloneFrom?: string;
  }): Promise<CallToolResult> {
    const service = this.ensureService();

    let finalAllowedAppIds = config.allowedAppIds;

    // If cloning, get allowed app IDs from source profile
    if (config.cloneFrom) {
      const sourceProfile = await service.getProfile(config.cloneFrom);
      if (sourceProfile) {
        finalAllowedAppIds =
          config.allowedAppIds.length > 0
            ? config.allowedAppIds
            : sourceProfile.settings?.securitySettings?.allowedAppIds || [];
      }
    }

    const profile = await service.createProfile({
      name: config.name,
      description: config.description,
      allowedAppIds: finalAllowedAppIds,
    });

    return this.createSuccessResult({
      success: true,
      action: 'create',
      profile: this.serializeProfile(profile),
    });
  }

  private async updateProfile(
    profileId: string,
    updates: { name?: string; description?: string; allowedAppIds?: string[] }
  ): Promise<CallToolResult> {
    const service = this.ensureService();
    const existing = await service.getProfile(profileId);
    if (!existing) {
      return this.createErrorResult(`Profile not found: ${profileId}`);
    }

    const profile = await service.updateProfile(profileId, updates);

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

  private async closeResources(
    profileId: string,
    resourceIds?: string[],
    sessionId?: string
  ): Promise<CallToolResult> {
    const service = this.ensureService();
    const desktopService = this.ensureDesktopService();
    service.refreshActiveResources();
    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    let resources = service.getActiveResources(profileId);

    if (normalizedSessionId) {
      resources = resources.filter(resource => resource.sessionId === normalizedSessionId);
    }

    const toClose = resourceIds
      ? resources.filter(r => resourceIds.includes(r.resourceId))
      : resources;

    const closedResources: string[] = [];
    const failedResources: Array<{ resourceId: string; error: string }> = [];

    for (const resource of toClose) {
      try {
        if (resource.appId && resource.windowId !== undefined) {
          await desktopService.closeWindow(resource.appId, resource.windowId);
        } else if (resource.appId) {
          await desktopService.closeApplication(resource.appId);
        }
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

  private async listSessions(profileId?: string, _appIds?: string[]): Promise<CallToolResult> {
    // Desktop sessions are managed differently than browser sessions.
    // For now, return resources as a proxy for sessions.
    const service = this.ensureService();

    if (profileId) {
      const resources = service.getActiveResources(profileId);
      const sessions = resources.map(r => ({
        sessionId: r.sessionId,
        profileId: r.profileId,
        appId: r.appId,
        windowId: r.windowId,
        appName: r.appName,
        createdAt: r.createdAt,
      }));

      return this.createSuccessResult({
        success: true,
        action: 'list_sessions',
        sessions,
        total: sessions.length,
      });
    }

    // Without profileId, return empty list
    return this.createSuccessResult({
      success: true,
      action: 'list_sessions',
      sessions: [],
      total: 0,
      message: 'Provide profileId to list sessions for a specific profile',
    });
  }

  private async closeSession(sessionId: string): Promise<CallToolResult> {
    const service = this.ensureService();
    const desktopService = this.ensureDesktopService();
    service.refreshActiveResources();

    // Find and unregister all resources for this session
    const profiles = await service.listProfiles();
    let found = false;

    const normalizedSessionId = sessionId.trim();

    for (const profile of profiles) {
      const resources = service
        .getActiveResources(profile.id)
        .filter(resource => resource.sessionId === normalizedSessionId);
      for (const resource of resources) {
        try {
          if (resource.appId && resource.windowId !== undefined) {
            await desktopService.closeWindow(resource.appId, resource.windowId);
          } else if (resource.appId) {
            await desktopService.closeApplication(resource.appId);
          }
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

  private ensureService(): DesktopAppProfileService {
    if (!this.profileService) {
      try {
        this.profileService = container.resolve<DesktopAppProfileService>(
          'DesktopAppProfileService'
        );
      } catch {
        throw new Error('DesktopAppProfileService not available');
      }
    }
    return this.profileService;
  }

  private ensureDesktopService(): DesktopService {
    if (!this.desktopService) {
      try {
        this.desktopService = container.resolve<DesktopService>('DesktopService');
      } catch {
        this.desktopService = container.resolve<DesktopService>(DesktopService);
      }
    }
    return this.desktopService;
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
