import {
  CallToolResult,
  ManualSetupConfig,
  SetupContext,
  SetupResult,
  SetupStatus,
  getToolSchema,
} from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import * as logger from '../../../../../utils/mcp-logger';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../../tool-provider-types';
import { AppleTool } from './types';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import { deriveDesktopStreamId } from '../../../../provider/support/tool-event-service';
import { formatAppStreamLabel } from '../../desktop/base-desktop-tool';
import { DesktopAppSecurityService } from '../../../../core/desktop/desktop-app-security-service';
// import { MakeCallTool } from './tools/make-call'; // HIDDEN FOR NOW
import { PhotosTool } from './tools/photos';

// Modular Messages Tools
import { ListMessagesTool, SendMessageTool } from './tools/messages';
import { GetMyNumberTool, ListPhoneCallsTool } from './tools/phone';

// Modular Contacts Tools
import { ContactsTool } from './tools/contacts/contacts';
import { CreateContactTool } from './tools/contacts/create-contact';
import { GetContactsDatabaseTool } from './tools/contacts/get-contacts-database';

// Modular Maps Tools

// Modular Notes Tools
import {
  CreateNoteTool,
  DeleteNoteTool,
  ListNoteFoldersTool,
  ListNotesTool,
  ReadNoteTool,
  SearchNotesTool,
  UpdateNoteTool,
} from './tools/notes';

// Modular Reminders Tools
import {
  CompleteReminderTool,
  CreateReminderListTool,
  CreateReminderTool,
  DeleteReminderTool,
  ListReminderListsTool,
  ListRemindersTool,
  SearchRemindersTool,
} from './tools/reminders';

// Modular Calendar Tools
import { CreateCalendarEventTool } from './tools/calendar/create-event';
import { DeleteCalendarEventTool } from './tools/calendar/delete-event';
import { ListCalendarsTool } from './tools/calendar/list-calendars';
import { ListUpcomingEventsTool } from './tools/calendar/list-upcoming-events';

// Modular Mail Tools
import { ListMailboxesTool } from './tools/mail/list-mailboxes';
import { ReadInboxTool } from './tools/mail/read-inbox';
import { ReadMessageTool } from './tools/mail/read-message';
import { SearchMessagesTool } from './tools/mail/search-messages';
import { SendEmailTool } from './tools/mail/send-email';

import { REQUIRED_PERMISSIONS } from './constants';
import { GlobalToolLock } from '../../desktop/utils/app-focus-lock';

const APPLE_BUNDLE_ALIAS_MAP: Record<string, string> = {
  notes: 'com.apple.Notes',
  reminders: 'com.apple.reminders',
  calendar: 'com.apple.iCal',
  mail: 'com.apple.mail',
  messages: 'com.apple.MobileSMS',
  facetime: 'com.apple.FaceTime',
  contacts: 'com.apple.AddressBook',
  photos: 'com.apple.Photos',
  maps: 'com.apple.Maps',
};

@singleton()
export class AppleProvider {
  name = 'apple';
  requiresAuth = false;
  private tools: Map<string, AppleTool> = new Map();
  private desktopService: DesktopService;

  constructor(
    @inject(DesktopService) desktopService: DesktopService,
    @inject('DesktopAppSecurityService')
    private readonly desktopAppSecurityService: DesktopAppSecurityService
  ) {
    this.desktopService = desktopService;

    // Register all Apple Script tools dynamically
    this.registerTools([
      SendMessageTool,
      ListMessagesTool,
      ListPhoneCallsTool,
      GetMyNumberTool,
      // MakeCallTool, // HIDDEN FOR NOW
      // ExecuteAppleScriptTool, // Not really useful. Terminal type is better.
      PhotosTool,
      // Modular Maps Tools - HIDDEN FOR NOW
      // SearchMapsTool,
      // GetDirectionsTool,
      // OpenLocationTool,
      // SearchNearbyTool,
      // Modular Contacts Tools
      ContactsTool,
      CreateContactTool,
      GetContactsDatabaseTool,
      // Modular Notes Tools
      ListNotesTool,
      ReadNoteTool,
      CreateNoteTool,
      SearchNotesTool,
      UpdateNoteTool,
      DeleteNoteTool,
      ListNoteFoldersTool,
      // Modular Reminders Tools
      CreateReminderTool,
      ListRemindersTool,
      SearchRemindersTool,
      CompleteReminderTool,
      DeleteReminderTool,
      ListReminderListsTool,
      CreateReminderListTool,
      // Modular Calendar Tools
      CreateCalendarEventTool,
      ListCalendarsTool,
      ListUpcomingEventsTool,
      DeleteCalendarEventTool,
      // Modular Mail Tools
      SendEmailTool,
      ReadInboxTool,
      SearchMessagesTool,
      ListMailboxesTool,
      ReadMessageTool,
    ]);

    logger.log(`🍎 [AppleProvider] Initialized with ${this.tools.size} Apple Script tools`);
  }

  /**
   * Register Apple Script tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const ToolClass of toolClasses) {
      try {
        if (!ToolClass) {
          throw new Error('Tool class is undefined');
        }
        const tool = new ToolClass();

        // Validate that tool implements the AppleTool interface properly
        if (
          !tool.id ||
          !tool.name ||
          !tool.description ||
          !tool.inputSchema ||
          typeof tool.execute !== 'function'
        ) {
          throw new Error(
            `Tool ${ToolClass.name} does not implement AppleTool interface properly. Missing: ${[
              !tool.id && 'id',
              !tool.name && 'name',
              !tool.description && 'description',
              !tool.inputSchema && 'inputSchema',
              typeof tool.execute !== 'function' && 'execute method',
            ]
              .filter(Boolean)
              .join(', ')}`
          );
        }

        this.tools.set(tool.id, tool);
        // logger.log(`✅ [AppleProvider] Registered tool: ${tool.name} (id: ${tool.id})`);
      } catch (error) {
        console.error(`❌ [AppleProvider] Failed to register tool ${ToolClass.name}:`, error);
        throw error; // Fail fast - don't allow improperly implemented tools
      }
    }
  }

  async callTool(
    toolName: string,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Check macOS compatibility at the provider level
      if (process.platform !== 'darwin') {
        return {
          content: [
            {
              type: 'text',
              text: '❌ **Error**: Apple Script tools are only available on macOS systems.',
            },
          ],
          isError: true,
        };
      }

      // Dynamic tool lookup and execution
      const tool = this.tools.get(toolName);
      if (!tool) {
        throw new Error(`Unknown Apple Script tool: ${toolName}`);
      }

      // Validate arguments using tool's validation method
      tool.validateArgs?.(args);

      const securityBundleId = this.resolveSecurityBundleId(tool, args);
      if (securityBundleId && context?.agentId) {
        await this.desktopAppSecurityService.ensureBundleAccess(
          context.agentId,
          securityBundleId,
          tool.displayName || tool.name
        );
      }

      logger.log(`🍎 [AppleProvider] Executing tool: ${tool.name}`);

      // Automatically ensure required app is running before executing tool
      if (tool.requiredAppleBundleId && tool.ensureAppIsRunning) {
        await tool.ensureAppIsRunning(tool.requiredAppleBundleId);
      }

      // Execute the tool with global lock to prevent concurrent agent interference
      const result = await GlobalToolLock.runWithLock(`AppleProvider:${toolName}`, async () => {
        return await tool.execute(args);
      });

      // Add desktopAppleBundleId to result metadata if the tool defines it
      let finalResult = result;
      if (tool.desktopAppleBundleId) {
        finalResult = {
          ...result,
          _meta: {
            ...result._meta,
            desktopAppleBundleId: tool.desktopAppleBundleId,
          },
        };
      }

      // Annotate the app stream for live streaming
      await this.annotateAppStream(toolName, finalResult, args, context, tool);

      return finalResult;
    } catch (error) {
      console.error(`❌ [AppleProvider] Error in ${toolName}:`, error);
      return {
        content: [
          {
            type: 'text',
            text: `❌ **Error executing ${toolName}**: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
      };
    }
  }

  // ToolProvider interface implementation
  getTools(): ProviderTool[] {
    // Don't show Apple tools on non-macOS platforms
    if (process.platform !== 'darwin') {
      return [];
    }

    return Array.from(this.tools.values()).map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      const spec = getToolSchema(tool.id);
      const description = spec?.description || tool.description || '';
      const shortDescription =
        description
          .split(/\r?\n/g)
          .map(line => line.trim())
          .filter(Boolean)[0] || '';

      return {
        id: tool.id,
        name: tool.name,
        displayName: spec?.displayName || tool.displayName,
        description,
        shortDescription,
        categories: tool.categories || ['Apple'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        autoExecute: tool.autoExecute,
        inputSchema: (spec?.inputSchema ?? tool.inputSchema) as any,
        outputSchema: (spec?.outputSchema ?? tool.outputSchema) as any,
        desktopAppleBundleId: tool.desktopAppleBundleId,
      };
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    return await this.callTool(toolName, args, context);
  }

  // Setup system implementation
  getSetupConfig(): ManualSetupConfig {
    return {
      type: 'manual',
      name: 'Apple Script Integration',
      description:
        'Apple Script tools for macOS system integration including messaging and calling',
      guide: `Apple Script integration provides native macOS automation capabilities with no external dependencies!

**What's included:**
- **Send Messages**: Send iMessages and SMS through the Messages app
- **Make Calls**: Initiate phone calls and FaceTime calls
- **Custom Scripts**: Execute custom Apple Script code with security validation

**macOS Integration Features:**
- Native Messages app integration for iMessage and SMS
- Phone and FaceTime app integration for calls
- Contact lookup and validation
- Automatic service detection (iMessage vs SMS)
- Security validation for custom scripts

**No external accounts needed:**
- All tools work with your existing macOS apps
- Uses your signed-in iMessage and FaceTime accounts
- No API keys or third-party services required
- Full offline functionality

**Security Features:**
- Script validation prevents dangerous operations
- Restricted access to system-level commands
- Input sanitization for all parameters
- Execution timeouts and error handling

**Permission Requirements:**
Some tools may require user permissions on first use:
- Messages app automation
- FaceTime app automation
- Contacts access (for contact lookup)
- System Events access (for system integration)

**Compatibility:**
- macOS only (Apple Script is not available on other platforms)
- Works with all modern macOS versions
- Integrates with existing Apple ID and app configurations`,
      steps: [
        {
          title: 'Verify macOS System',
          description: 'Ensure you are running on a macOS system with Apple Script support',
          optional: false,
        },
        {
          title: 'Check App Availability',
          description: 'Verify that Messages and FaceTime apps are installed and configured',
          optional: false,
        },
        {
          title: 'Grant Permissions (if prompted)',
          description: 'Allow automation permissions when prompted by macOS System Preferences',
          optional: false,
        },
        {
          title: 'Test Basic Functionality',
          description: 'Try executing a simple Apple Script to verify system integration',
          optional: false,
        },
        {
          title: 'Configure Messages and FaceTime',
          description: 'Ensure you are signed in to your Apple ID in Messages and FaceTime apps',
          optional: true,
        },
      ],
      verificationSteps: [
        'Test Apple Script execution with a simple system command',
        'Verify Messages app can be automated (may require permission)',
        'Check FaceTime app availability and permissions',
        'Confirm contact lookup functionality works',
        'Validate security restrictions are working properly',
      ],
      troubleshootingSteps: [
        'Check if running on macOS (Apple Script only works on macOS)',
        'Verify Messages and FaceTime apps are installed',
        'Grant automation permissions in System Preferences > Privacy & Security > Automation',
        'Check if Apple ID is signed in to Messages and FaceTime',
        'Restart apps if they become unresponsive',
        'Clear any permission dialogs that may be blocking execution',
        'Check Console app for Apple Script execution errors',
      ],
    };
  }

  async checkSetupStatus(_context?: SetupContext): Promise<SetupStatus> {
    try {
      // Check if running on macOS
      const isMacOS = process.platform === 'darwin';
      if (!isMacOS) {
        return {
          isConfigured: false,
          isAuthenticated: false,
          lastChecked: new Date(),
          errors: ['Apple Script tools are only available on macOS'],
        };
      }

      // Basic capability check
      const capabilities = [
        'Apple Script Execution',
        'Messages App Integration',
        'FaceTime App Integration',
        'Contact Lookup',
        'Security Validation',
        'Custom Script Execution',
      ];

      return {
        isConfigured: true,
        isAuthenticated: true, // No external authentication required
        lastChecked: new Date(),
        capabilities,
        connectionInfo: {
          platform: process.platform,
          availableTools: this.tools.size,
          securityValidation: true,
          permissionsRequired: Object.keys(REQUIRED_PERMISSIONS).length,
        },
      };
    } catch (error) {
      return {
        isConfigured: false,
        isAuthenticated: false,
        lastChecked: new Date(),
        errors: [error instanceof Error ? error.message : 'Unknown Apple Script setup error'],
      };
    }
  }

  async initiateSetup(context?: SetupContext): Promise<SetupResult> {
    try {
      const status = await this.checkSetupStatus(context);

      if (!status.isConfigured) {
        return {
          success: false,
          message: 'Apple Script tools require macOS to function',
          errors: status.errors,
          status,
        };
      }

      return {
        success: true,
        message: 'Apple Script tools are ready to use! No additional setup required.',
        nextSteps: [
          'Try sending a test message using the send_message tool',
          'Test calling functionality with the make_call tool',
          'Execute a simple Apple Script with the execute_applescript tool',
          'Grant any permissions when prompted by macOS',
        ],
        status,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown setup error';
      return {
        success: false,
        message: `Failed to verify Apple Script setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }

  async completeSetup(context?: SetupContext): Promise<SetupResult> {
    try {
      // Test Apple Script execution with a simple system info command
      const testTool = this.tools.get('execute_applescript');
      if (!testTool) {
        throw new Error('Apple Script execution tool not available');
      }

      const testResult = await testTool.execute({
        script: 'tell application "System Events" to return (system version of (system info))',
        returnType: 'string',
        timeout: 5000,
      });

      if (testResult.isError) {
        return {
          success: false,
          message: 'Apple Script execution test failed',
          errors: ['Could not execute basic Apple Script commands'],
          status: await this.checkSetupStatus(context),
        };
      }

      const status = await this.checkSetupStatus(context);

      return {
        success: true,
        message:
          'Apple Script integration setup verified successfully! All tools are ready for use.',
        status,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown completion error';
      return {
        success: false,
        message: `Failed to complete Apple Script setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }

  async resetSetup(context?: SetupContext): Promise<SetupResult> {
    try {
      // For Apple Script tools, reset just means clearing any cached state
      // There's no persistent state to clear since tools work directly with system apps

      const status = await this.checkSetupStatus(context);

      return {
        success: true,
        message: 'Apple Script tools have been reset. All tools are ready for use.',
        status,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown reset error';
      return {
        success: false,
        message: `Failed to reset Apple Script setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }

  /**
   * Annotate an app stream for Apple tool execution, enabling live streaming preview
   */
  private async annotateAppStream(
    toolId: string,
    result: CallToolResult,
    args: Record<string, any>,
    context?: ToolExecutionContext,
    tool?: AppleTool
  ): Promise<void> {
    try {
      const sessionId = context?.sessionId;
      const agentId = context?.agentId;
      if (!sessionId || !agentId) {
        return;
      }

      // Get the bundle ID from the tool or result metadata
      const appId =
        tool?.desktopAppleBundleId ||
        (result._meta as any)?.desktopAppleBundleId ||
        (result._meta as any)?.appId;

      const normalizedBundleId = this.normalizeBundleId(appId);
      if (!normalizedBundleId) {
        // No bundle ID means no app stream to annotate
        return;
      }

      const metadata: Record<string, unknown> = {
        ...(result._meta as Record<string, unknown> | undefined),
        action: toolId,
        toolId,
        appId: normalizedBundleId,
        desktopAppleBundleId: normalizedBundleId,
      };

      // Try to resolve window ID for the app
      const resolvedWindowId = await this.resolveAppWindowId(normalizedBundleId, metadata, args);
      if (resolvedWindowId === null) {
        logger.warn(
          `⚠️ [AppleProvider] Unable to resolve windowId for bundle ${normalizedBundleId} while annotating ${toolId}; skipping stream annotation.`
        );
        return;
      }
      metadata.windowId = resolvedWindowId;

      const streamId = deriveDesktopStreamId(sessionId, {
        metadata,
        appId: normalizedBundleId,
        windowId: resolvedWindowId,
      });

      // Get app name from the tool's required bundle ID name or derive from bundle ID
      const appNameValue = this.getAppNameFromBundleId(normalizedBundleId);
      const windowTitleValue =
        typeof metadata.windowTitle === 'string' && metadata.windowTitle.trim().length > 0
          ? metadata.windowTitle.trim()
          : null;
      const streamLabel = formatAppStreamLabel(appNameValue, windowTitleValue, normalizedBundleId);

      // Ensure the desktop stream is started for this app
      await this.desktopService.ensureDesktopStreamStarted({
        agentId,
        sessionId,
        streamId,
        label: streamLabel,
        streamType: 'app',
        captureTarget: {
          type: 'app',
          appId: normalizedBundleId,
          windowId: resolvedWindowId,
          appName: appNameValue || windowTitleValue || normalizedBundleId || 'App',
        },
      });

      // Use existing toolReason if tool already set one, otherwise resolve from metadata
      const existingToolReason = (result._meta as any)?.toolReason;
      const toolReason =
        existingToolReason ||
        (metadata.x_aglit_ai_tool_reason as string) ||
        (metadata.reason as string) ||
        '';
      if (toolReason) {
        metadata.toolReason = toolReason;
      }

      const annotatedResult: CallToolResult = {
        ...result,
        _meta: metadata,
      };

      // Annotate the stream action
      const streamControllerService = container.resolve(LiveStreamControllerService);
      await streamControllerService.annotateStreamAction({
        agentId,
        sessionId,
        streamId,
        streamType: 'app',
        toolResult: annotatedResult,
      });

      logger.log(`🍎 [AppleProvider] Annotated app stream for ${toolId} (${normalizedBundleId})`);
    } catch (error) {
      logger.warn('⚠️ [AppleProvider] Failed to annotate app stream:', error);
    }
  }

  private resolveSecurityBundleId(
    tool?: AppleTool,
    args?: Record<string, any>
  ): string | null {
    const candidates = [
      tool?.desktopAppleBundleId,
      args?.bundleId,
      args?.appBundleId,
      args?.appId,
      tool?.requiredAppleBundleId,
    ];

    for (const candidate of candidates) {
      const normalized = this.normalizeBundleId(candidate);
      if (!normalized) {
        continue;
      }
      const lower = normalized.toLowerCase();
      if (lower === 'desktop') {
        return 'desktop';
      }
      if (normalized.includes('.')) {
        return normalized;
      }
      const aliasMatch = APPLE_BUNDLE_ALIAS_MAP[lower];
      if (aliasMatch) {
        return aliasMatch;
      }
    }

    return null;
  }

  private normalizeBundleId(value?: string): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private normalizeWindowIdentifier(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Math.trunc(value);
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        return null;
      }
      const directNumber = Number.parseInt(trimmed, 10);
      if (Number.isFinite(directNumber)) {
        return directNumber;
      }
      const match = trimmed.match(/window:(\d+)/i);
      if (match) {
        const parsed = Number.parseInt(match[1], 10);
        return Number.isFinite(parsed) ? parsed : null;
      }
    }
    return null;
  }

  private async resolveAppWindowId(
    appId: string,
    metadata: Record<string, unknown>,
    args?: Record<string, any>
  ): Promise<number | null> {
    const candidateSources: unknown[] = [
      metadata.windowId,
      metadata.windowIdentifier,
      metadata.windowSessionId,
      metadata.window && typeof metadata.window === 'object'
        ? (metadata.window as Record<string, unknown>).id
        : undefined,
      args?.windowId,
    ];

    for (const candidate of candidateSources) {
      const normalized = this.normalizeWindowIdentifier(candidate);
      if (normalized !== null) {
        return normalized;
      }
    }

    try {
      const windows = await this.desktopService.getWindows(appId);
      const frontmost = windows.find(w => w.isFrontmost) ?? windows[0];
      if (frontmost && typeof frontmost.id === 'number') {
        metadata.windowTitle =
          typeof frontmost.title === 'string' && frontmost.title.trim().length > 0
            ? frontmost.title
            : metadata.windowTitle;
        return frontmost.id;
      }
    } catch (error) {
      logger.warn(
        `⚠️ [AppleProvider] Failed to enumerate windows for bundle ${appId}:`,
        error instanceof Error ? error.message : error
      );
    }

    return null;
  }

  /**
   * Get a human-readable app name from a bundle ID
   */
  private getAppNameFromBundleId(appId: string): string {
    const bundleToNameMap: Record<string, string> = {
      'com.apple.Notes': 'Notes',
      'com.apple.reminders': 'Reminders',
      'com.apple.iCal': 'Calendar',
      'com.apple.mail': 'Mail',
      'com.apple.MobileSMS': 'Messages',
      'com.apple.FaceTime': 'FaceTime',
      'com.apple.AddressBook': 'Contacts',
      'com.apple.Photos': 'Photos',
      'com.apple.Maps': 'Maps',
    };
    return bundleToNameMap[appId] || appId.split('.').pop() || appId;
  }
}
