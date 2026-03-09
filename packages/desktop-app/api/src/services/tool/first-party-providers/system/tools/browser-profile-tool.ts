import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

// All valid actions for browser profile operations
type BrowserProfileAction =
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

// Service interfaces (resolved at runtime)
interface BrowserProfileService {
  listProfiles(): Promise<any[]>;
  getProfile(id: string): Promise<any>;
  createProfile(config: any): Promise<any>;
  updateProfile(id: string, updates: any): Promise<any>;
  deleteProfile(id: string): Promise<void>;
  markProfileAsUsed(id: string): Promise<void>;
  getResourcesForSession(sessionId: string): any[];
  getActiveResources(profileId: string): any[];
  refreshActiveResources(): void;
  unregisterResource(profileId: string, resourceId: string): void;
}

interface BrowserService {
  generateBrowserId(): string;
  getOrCreateSession(
    sessionId: string,
    options: any,
    source: string,
    windowId: string
  ): Promise<any>;
  navigateToUrl(
    sessionId: string,
    windowId: string,
    url: string,
    options: any,
    source: string
  ): Promise<any>;
  getSessionsForProfile(profileId: string): Promise<any[]>;
  getActiveWindowsForChatSession?(
    chatSessionId: string
  ): Array<{ sessionId: string; agentId: string; windowId: string }>;
  closeSession(
    sessionId: string,
    agentId?: string,
    windowId?: string
  ): Promise<{ recordingPath?: string; thumbnailPath?: string }>;
  closeByWindowId?(windowId: string): Promise<boolean>;
}

/**
 * Unified browser profile tool that consolidates all browser profile operations.
 * Actions: list, get, create, update, delete, launch, list_sessions, get_sessions,
 *          get_resources, close_resources, close_session
 */
export class BrowserProfileTool extends BaseAgentBuilderTool {
  private profileService?: BrowserProfileService;
  private browserService?: BrowserService;
  get id(): string {
    return 'internal_profile_browser';
  }

  get name(): string {
    return 'internal_profile_browser';
  }

  get displayName(): string {
    return 'Browser Profile';
  }

  get description(): string {
    return 'Unified browser profile management. Use action to list, get, create, update, delete profiles, launch sessions, and manage resources.';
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
      url,
      headless,
    } = args;

    if (!action) {
      return this.createErrorResult('action is required');
    }

    try {
      const typedAction = action as BrowserProfileAction;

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
          return await this.launchProfile(profileId, url, headless);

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
          // TypeScript will error here if any BrowserProfileAction is not handled
          return assertNever(typedAction);
      }
    } catch (error) {
      return this.createErrorResult(`Browser profile operation failed: ${error}`);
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
    url?: string,
    headless?: boolean
  ): Promise<CallToolResult> {
    const profileService = this.ensureService();
    const browserService = this.ensureBrowserService();

    const profile = await profileService.getProfile(profileId);
    if (!profile) {
      return this.createErrorResult(`Profile not found: ${profileId}`);
    }

    // Mark profile as used
    await profileService.markProfileAsUsed(profileId);

    // Get security settings from profile
    const securitySettings = profile.settings?.securitySettings;
    const allowedOrigins = securitySettings?.allowedOrigins;

    const options = {
      headless: Boolean(headless),
      allowedOrigins,
      browserProfileId: profileId,
      timeoutMs: 30000,
      forkProfile:
        profile.settings?.sessionOptions?.mode === 'ephemeral-sandbox'
          ? true
          : profile.settings?.sessionOptions?.mode === 'reusable-sandbox'
            ? false
            : profile.settings?.sessionOptions?.mode === 'real'
              ? undefined
              : process.platform === 'win32',
    };

    // Generate unique session ID while associating with profile
    const sessionId = `${profileId}-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
    const windowId = browserService.generateBrowserId();
    const session = await browserService.getOrCreateSession(
      sessionId,
      options,
      'browser-profile-manager',
      windowId
    );

    // If URL provided, navigate to it
    let navigation;
    if (url && typeof url === 'string') {
      try {
        navigation = await browserService.navigateToUrl(
          sessionId,
          windowId,
          url,
          options,
          'browser-profile-manager'
        );
      } catch (navError) {
        navigation = { error: String(navError) };
      }
    }

    return this.createSuccessResult({
      success: true,
      action: 'launch',
      profile: { id: profile.id, name: profile.name, description: profile.description },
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
      navigation,
    });
  }

  private async listSessions(profileId?: string): Promise<CallToolResult> {
    const browserService = this.ensureBrowserService();

    // If profileId provided, get sessions for that profile
    if (profileId) {
      const sessions = await browserService.getSessionsForProfile(profileId);
      return this.createSuccessResult({
        success: true,
        action: 'list_sessions',
        sessions,
        total: sessions.length,
      });
    }

    // Otherwise, we don't have a getAllSessions method, so return empty
    return this.createSuccessResult({
      success: true,
      action: 'list_sessions',
      sessions: [],
      total: 0,
      message: 'Provide profileId to list sessions for a specific profile',
    });
  }

  private async getProfileSessions(profileId: string): Promise<CallToolResult> {
    const profileService = this.ensureService();
    const browserService = this.ensureBrowserService();

    // Verify profile exists
    const profile = await profileService.getProfile(profileId);
    if (!profile) {
      return this.createErrorResult(`Profile not found: ${profileId}`);
    }

    const sessions = await browserService.getSessionsForProfile(profileId);
    return this.createSuccessResult({
      success: true,
      action: 'get_sessions',
      sessions,
      total: sessions.length,
    });
  }

  private async getResources(profileId: string, sessionId?: string): Promise<CallToolResult> {
    const profileService = this.ensureService();
    profileService.refreshActiveResources();

    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    let resources = profileService.getActiveResources(profileId);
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
    const profileService = this.ensureService();
    const browserService = this.ensureBrowserService();
    profileService.refreshActiveResources();

    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    let resources = profileService.getActiveResources(profileId);
    if (normalizedSessionId) {
      resources = resources.filter(resource => resource.sessionId === normalizedSessionId);
    }

    const closedResources: string[] = [];
    const failedResources: Array<{ resourceId: string; error: string }> = [];

    if (
      resources.length === 0 &&
      normalizedSessionId &&
      browserService.getActiveWindowsForChatSession
    ) {
      const windows = browserService.getActiveWindowsForChatSession(normalizedSessionId);
      for (const window of windows) {
        try {
          let closed = false;
          if (browserService.closeByWindowId) {
            closed = await browserService.closeByWindowId(window.windowId);
            if (!closed) {
              await browserService.closeSession(window.sessionId, window.agentId, window.windowId);
              closed = true;
            }
          } else {
            await browserService.closeSession(window.sessionId, window.agentId, window.windowId);
            closed = true;
          }

          if (closed) {
            closedResources.push(window.windowId);
          } else {
            failedResources.push({
              resourceId: window.windowId,
              error: 'Browser window not found for close',
            });
          }
        } catch (error) {
          failedResources.push({
            resourceId: window.windowId,
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      }
    }

    for (const resource of resources) {
      try {
        const windowId =
          typeof resource.resourceId === 'string'
            ? resource.resourceId.trim()
            : String(resource.resourceId ?? '').trim();

        let closed = false;
        if (windowId) {
          if (browserService.closeByWindowId) {
            closed = await browserService.closeByWindowId(windowId);
            if (!closed) {
              await browserService.closeSession(resource.sessionId, resource.agentId, windowId);
              closed = true;
            }
          } else {
            await browserService.closeSession(resource.sessionId, resource.agentId, windowId);
            closed = true;
          }
        } else {
          await browserService.closeSession(resource.sessionId, resource.agentId);
          closed = true;
        }

        if (closed) {
          profileService.unregisterResource(profileId, resource.resourceId);
          closedResources.push(resource.resourceId);
        } else {
          failedResources.push({
            resourceId: resource.resourceId,
            error: 'Browser window not found for close',
          });
        }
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
      failedResources,
    });
  }

  private async closeSession(sessionId: string): Promise<CallToolResult> {
    const browserService = this.ensureBrowserService();
    const profileService = this.ensureService();
    profileService.refreshActiveResources();

    try {
      const profiles = await profileService.listProfiles();
      let found = false;

      for (const profile of profiles) {
        const resources = profileService
          .getActiveResources(profile.id)
          .filter(resource => resource.sessionId === sessionId);

        for (const resource of resources) {
          try {
            const windowId =
              typeof resource.resourceId === 'string'
                ? resource.resourceId.trim()
                : String(resource.resourceId ?? '').trim();

            let closed = false;
            if (windowId && browserService.closeByWindowId) {
              closed = await browserService.closeByWindowId(windowId);
              if (!closed) {
                await browserService.closeSession(resource.sessionId, resource.agentId, windowId);
                closed = true;
              }
            } else if (windowId) {
              await browserService.closeSession(resource.sessionId, resource.agentId, windowId);
              closed = true;
            } else {
              await browserService.closeSession(resource.sessionId, resource.agentId);
              closed = true;
            }

            if (closed) {
              profileService.unregisterResource(profile.id, resource.resourceId);
              found = true;
            }
          } catch {
            // Keep trying other resources.
          }
        }
      }

      const normalizedSessionId = sessionId.trim();
      if (!found && browserService.getActiveWindowsForChatSession) {
        const windows = browserService.getActiveWindowsForChatSession(normalizedSessionId);
        for (const window of windows) {
          try {
            if (browserService.closeByWindowId) {
              await browserService.closeByWindowId(window.windowId);
            } else {
              await browserService.closeSession(window.sessionId, window.agentId, window.windowId);
            }
            found = true;
          } catch {
            // Keep trying other windows.
          }
        }
      }

      if (!found) {
        await browserService.closeSession(sessionId);
      }

      return this.createSuccessResult({
        success: true,
        action: 'close_session',
        sessionId,
      });
    } catch (error) {
      return this.createErrorResult(`Failed to close session: ${error}`);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // HELPER METHODS
  // ─────────────────────────────────────────────────────────────

  private ensureService(): BrowserProfileService {
    if (!this.profileService) {
      try {
        this.profileService = container.resolve<BrowserProfileService>('BrowserProfileService');
      } catch {
        throw new Error('BrowserProfileService not available');
      }
    }
    return this.profileService;
  }

  private ensureBrowserService(): BrowserService {
    if (!this.browserService) {
      try {
        this.browserService = container.resolve<BrowserService>('BrowserService');
      } catch {
        throw new Error('BrowserService not available');
      }
    }
    return this.browserService;
  }

  private serializeProfile(profile: any): any {
    return {
      id: profile.id,
      name: profile.name,
      description: profile.description,
      createdAt: profile.createdAt,
      updatedAt: profile.updatedAt,
      lastUsedAt: profile.lastUsedAt,
      settings: profile.settings,
    };
  }
}
