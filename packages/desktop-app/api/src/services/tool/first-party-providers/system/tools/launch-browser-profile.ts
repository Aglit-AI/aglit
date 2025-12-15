import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserProfileBuilderTool } from '../base-browser-profile-builder-tool';

export class LaunchBrowserProfileTool extends BaseBrowserProfileBuilderTool {
  get id(): string {
    return 'p1_system_launch_browser_profile';
  }

  get name(): string {
    return 'p1_launch_browser_profile';
  }

  get description(): string {
    return 'Launch a browser session using a specific profile. Applies the profile\'s security settings and optionally navigates to a URL.';
  }

  get shortDescription(): string {
    return 'Launch browser with profile';
  }

  get categories(): string[] {
    return ['Profiles', 'Browser'];
  }

  get providerId(): string {
    return 'browser-profile-builder';
  }

  get inputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profileId: {
          type: 'string',
          description: 'ID of the browser profile to use',
        },
        url: {
          type: 'string',
          description: 'Optional URL to navigate to after launching',
        },
        headless: {
          type: 'boolean',
          description: 'Run browser in headless mode',
          default: false,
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
            browserProfileId: { type: 'string' },
            agentId: { type: 'string' },
            windowId: { type: 'string' },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        securitySettings: {
          type: 'object',
          properties: {
            allowedOrigins: { type: 'array', items: { type: 'string' }, nullable: true },
            hasRestrictions: { type: 'boolean' },
          },
        },
        navigation: { type: 'object', nullable: true },
      },
      required: ['success'],
    };
    return schema;
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { profileId, url, headless = false } = args;

    if (!profileId || typeof profileId !== 'string') {
      return this.createErrorResult('profileId is required to launch a browser profile.');
    }

    try {
      this.logExecution('Launching browser profile', { profileId, url, headless });

      const profileService = this.ensureService();
      const browserService = this.ensureBrowserService();

      // Load the browser profile
      const profile = await profileService.getProfile(profileId);
      if (!profile) {
        return this.createErrorResult(`Browser profile not found: ${profileId}`);
      }

      // Mark profile as used
      await profileService.markProfileAsUsed(profileId);

      // Create browser session with profile's security settings
      const securitySettings = profile.settings?.securitySettings;
      const allowedOrigins = securitySettings?.allowedOrigins;

      const options = {
        headless: Boolean(headless),
        allowedOrigins,
        browserProfileId: profileId,
        timeoutMs: 30000,
        forkProfile: false,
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
      let navigationResult;
      if (url && typeof url === 'string') {
        navigationResult = await browserService.navigateToUrl(
          sessionId,
          windowId,
          url,
          options,
          'browser-profile-manager'
        );
      }

      const result = {
        success: true,
        profile: {
          id: profile.id,
          name: profile.name,
          description: profile.description,
        },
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
        navigation: navigationResult || null,
      };

      return this.createSuccessResult(
        result,
        windowId,
        `Browser launched with profile "${profile.name}"${url ? ` and navigated to ${url}` : ''}.`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to launch browser profile: ${message}`);
    }
  }
}
