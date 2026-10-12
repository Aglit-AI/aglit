import { CallToolResult, ExtendedJSONSchema, DEFAULT_BROWSER_PROFILE_IDS } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import { CodexBrowserRegistryService } from '../../../../core/browser/codex-browser-registry-service';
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

}

/**
 * Unified browser profile tool that consolidates all browser profile operations.
 * Actions: list, get, create, update, delete, launch, list_sessions, get_sessions,
 *          get_resources, close_resources, close_session
 */
export class BrowserProfileTool extends BaseAgentBuilderTool {
  private profileService?: BrowserProfileService;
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
          return await this.launchProfile(profileId, url, headless, context);

        case 'list_sessions':
          return await this.listSessions(profileId, context);

        case 'get_sessions':
          if (!profileId) {
            return this.createErrorResult('profileId is required for get_sessions action');
          }
          return await this.listSessions(profileId, context, 'get_sessions');

        case 'get_resources':
          if (!profileId) {
            return this.createErrorResult('profileId is required for get_resources action');
          }
          return await this.getResources(profileId, sessionId, context);

        case 'close_resources':
          if (!profileId) {
            return this.createErrorResult('profileId is required for close_resources action');
          }
          return await this.closeResources(profileId, sessionId, context);

        case 'close_session':
          if (!sessionId) {
            return this.createErrorResult('sessionId is required for close_session action');
          }
          return await this.closeSession(sessionId, context);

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

  private async nativeContext(profileId: string | undefined, context?: ToolExecutionContext): Promise<ToolExecutionContext> {
    if (!context?.agentId || !context.sessionId) throw new Error('Browser controls require an authenticated chat context.');
    const agent = await container.resolve(AgentManagementService).getAgent(context.agentId);
    if (!agent?.toolIds?.includes('p1_codex_browser' as any)) throw new Error('Native browser tool access denied.');
    const security = agent.securityConfig ?? (agent as any).security;
    const actualProfile = security?.browserProfileId ?? DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX;
    if (profileId && profileId !== actualProfile) throw new Error('Browser controls use the authoritative agent profile; selecting another profile is unsupported.');
    return context;
  }

  private async launchProfile(profileId: string, url?: string, headless?: boolean, context?: ToolExecutionContext): Promise<CallToolResult> {
    const scoped = await this.nativeContext(profileId, context);
    const profile = await this.ensureService().getProfile(profileId);
    if (!profile) throw new Error(`Profile not found: ${profileId}`);
    if (headless) throw new Error('Native browser profiles use the installed visible Chrome extension.');
    const { result, value } = await container.resolve(CodexBrowserRegistryService).open(url ?? 'about:blank', scoped);
    await this.ensureService().markProfileAsUsed(profileId);
    return { ...result, structuredContent: { ...result.structuredContent, success: true, action: 'launch',
      profile: this.serializeProfile(profile), session: { sessionId: scoped.sessionId, agentId: scoped.agentId,
        browserProfileId: profileId, ...value }, navigation: value } };
  }

  private async listSessions(profileId?: string, context?: ToolExecutionContext, action = 'list_sessions'): Promise<CallToolResult> {
    const scoped = await this.nativeContext(profileId, context);
    const tabs = await container.resolve(CodexBrowserRegistryService).listTabs(scoped);
    const sessions = tabs.map(tab => ({ ...tab, tabId: tab.id, windowId: tab.id,
      sessionId: scoped.sessionId, agentId: scoped.agentId, browserProfileId: profileId }));
    return this.createSuccessResult({ success: true, action, sessions, total: sessions.length });
  }

  private async getResources(profileId: string, sessionId?: string, context?: ToolExecutionContext): Promise<CallToolResult> {
    const scoped = await this.nativeContext(profileId, context);
    if (sessionId && sessionId !== scoped.sessionId) throw new Error('Browser resource scope must match the authenticated chat.');
    const tabs = await container.resolve(CodexBrowserRegistryService).listTabs(scoped);
    const resources = tabs.map(tab => ({ ...tab, resourceId: tab.id, tabId: tab.id,
      sessionId: scoped.sessionId, agentId: scoped.agentId, profileId }));
    return this.createSuccessResult({ success: true, action: 'get_resources', resources, total: resources.length });
  }

  private async closeResources(profileId: string, sessionId?: string, context?: ToolExecutionContext): Promise<CallToolResult> {
    const scoped = await this.nativeContext(profileId, context);
    if (sessionId && sessionId !== scoped.sessionId) throw new Error('Browser resource scope must match the authenticated chat.');
    // Native tabs are explicitly selected; there is no legacy ownership lookup or process kill.
    const service = container.resolve(CodexBrowserRegistryService);
    const tabs = await service.listTabs(scoped);
    const closedResources: string[] = [], failedResources: Array<{resourceId:string;error:string}> = [];
    for (const tab of tabs) {
      try { await service.closeTab(String(tab.id), scoped); closedResources.push(String(tab.id)); }
      catch (error) { failedResources.push({ resourceId: String(tab.id), error: error instanceof Error ? error.message : 'Native tab close failed.' }); }
    }
    return this.createSuccessResult({ success: failedResources.length === 0, action: 'close_resources',
      closedCount: closedResources.length, closedResources, failedResources });
  }

  private async closeSession(sessionId: string, context?: ToolExecutionContext): Promise<CallToolResult> {
    const scoped = await this.nativeContext(undefined, context);
    if (sessionId !== scoped.sessionId) throw new Error('Browser session scope must match the authenticated chat.');
    const agent = await container.resolve(AgentManagementService).getAgent(scoped.agentId!);
    const security = agent!.securityConfig ?? (agent as any).security;
    return this.closeResources(security?.browserProfileId ?? DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX, sessionId, scoped);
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
