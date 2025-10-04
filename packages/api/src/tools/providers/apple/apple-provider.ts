import { CallToolResult } from '@aglit-ai/types';
import { ProviderTool, ToolExecutionContext } from '../../../services/tool/tool-provider-types';
import { SetupConfig, SetupStatus, SetupResult, SetupContext, ManualSetupConfig } from '@aglit-ai/types';
import { injectable } from 'tsyringe';
import { AppleTool } from './types';
import { SendMessageTool } from './tools/send-message';
// import { MakeCallTool } from './tools/make-call'; // HIDDEN FOR NOW
import { ExecuteAppleScriptTool } from './tools/execute-applescript';
import { MailTool } from './tools/mail';
import { CalendarTool } from './tools/calendar';
import { PhotosTool } from './tools/photos';

// Modular Contacts Tools
import { SearchContactsTool } from './tools/search-contacts';
import { CreateContactTool } from './tools/create-contact';
import { GetContactDetailsTool } from './tools/get-contact-details';
import { ListContactsTool } from './tools/list-contacts';

// Modular Maps Tools
import { SearchMapsTool } from './tools/search-maps';
import { GetDirectionsTool } from './tools/get-directions';
import { OpenLocationTool } from './tools/open-location';
import { SearchNearbyTool } from './tools/search-nearby';

// Modular Notes Tools
import { ListNotesTool } from './tools/list-notes';
import { ReadNoteTool } from './tools/read-note';
import { CreateNoteTool } from './tools/create-note';
import { SearchNotesTool } from './tools/search-notes';
import { UpdateNoteTool } from './tools/update-note';
import { DeleteNoteTool } from './tools/delete-note';
import { ListNoteFoldersTool } from './tools/list-note-folders';

// Modular Reminders Tools
import { CreateReminderTool } from './tools/create-reminder';
import { ListRemindersTool } from './tools/list-reminders';
import { SearchRemindersTool } from './tools/search-reminders';
import { CompleteReminderTool } from './tools/complete-reminder';
import { DeleteReminderTool } from './tools/delete-reminder';
import { ListReminderListsTool } from './tools/list-reminder-lists';
import { CreateReminderListTool } from './tools/create-reminder-list';

// Modular Calendar Tools
import { CreateCalendarEventTool } from './tools/create-calendar-event';
import { ListCalendarEventsTool } from './tools/list-calendar-events';
import { SearchCalendarEventsTool } from './tools/search-calendar-events';
import { DeleteCalendarEventTool } from './tools/delete-calendar-event';
import { ListCalendarsTool } from './tools/list-calendars';

// Modular Mail Tools
import { SendEmailTool } from './tools/send-email';

import { ERROR_MESSAGES, REQUIRED_PERMISSIONS } from './constants';

@injectable()
export class AppleProvider {
  name = 'apple';
  requiresAuth = false;
  private tools: Map<string, AppleTool> = new Map();

  constructor() {
    // Register all Apple Script tools dynamically
    this.registerTools([
      SendMessageTool,
      // MakeCallTool, // HIDDEN FOR NOW
      ExecuteAppleScriptTool,
      PhotosTool,
      // Modular Maps Tools - HIDDEN FOR NOW
      // SearchMapsTool,
      // GetDirectionsTool,
      // OpenLocationTool,
      // SearchNearbyTool,
      // Modular Contacts Tools
      SearchContactsTool,
      CreateContactTool,
      GetContactDetailsTool,
      ListContactsTool,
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
      ListCalendarEventsTool,
      SearchCalendarEventsTool,
      DeleteCalendarEventTool,
      ListCalendarsTool,
      // Modular Mail Tools
      SendEmailTool
    ]);

    console.log(`🍎 [AppleProvider] Initialized with ${this.tools.size} Apple Script tools`);
  }

  /**
   * Register Apple Script tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const ToolClass of toolClasses) {
      try {
        console.log(`🍎 [AppleProvider] Attempting to register tool class:`, ToolClass?.name || 'undefined');
        if (!ToolClass) {
          throw new Error('Tool class is undefined');
        }
        const tool = new ToolClass();

        // Validate that tool implements the AppleTool interface properly
        if (!tool.id || !tool.name || !tool.description || !tool.inputSchema || typeof tool.execute !== 'function') {
          throw new Error(`Tool ${ToolClass.name} does not implement AppleTool interface properly. Missing: ${[
            !tool.id && 'id',
            !tool.name && 'name',
            !tool.description && 'description',
            !tool.inputSchema && 'inputSchema',
            typeof tool.execute !== 'function' && 'execute method'
          ].filter(Boolean).join(', ')
            }`);
        }

        this.tools.set(tool.id, tool);
        console.log(`✅ [AppleProvider] Registered tool: ${tool.name} (id: ${tool.id})`);
      } catch (error) {
        console.error(`❌ [AppleProvider] Failed to register tool ${ToolClass.name}:`, error);
        throw error; // Fail fast - don't allow improperly implemented tools
      }
    }
  }

  async callTool(toolName: string, args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      // Check macOS compatibility at the provider level
      if (process.platform !== 'darwin') {
        return {
          content: [{
            type: 'text',
            text: '❌ **Error**: Apple Script tools are only available on macOS systems.'
          }],
          isError: true
        };
      }

      // Dynamic tool lookup and execution
      const tool = this.tools.get(toolName);
      if (!tool) {
        throw new Error(`Unknown Apple Script tool: ${toolName}`);
      }

      // Validate arguments using tool's validation method
      tool.validateArgs?.(args);

      console.log(`🍎 [AppleProvider] Executing tool: ${tool.name}`);

      // Execute the tool
      return await tool.execute(args);

    } catch (error) {
      console.error(`❌ [AppleProvider] Error in ${toolName}:`, error);
      return {
        content: [{
          type: 'text',
          text: `❌ **Error executing ${toolName}**: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }

  // ToolProvider interface implementation
  getTools(): ProviderTool[] {
    return Array.from(this.tools.values()).map(tool => ({
      name: tool.id,
      displayName: tool.name,
      description: tool.description,
      shortDescription: tool.description.length > 100 ? `${tool.description.substring(0, 97)}...` : tool.description,
      categories: tool.categories || ['Apple'],
      providerId: 'apple',
      requiresAuth: this.requiresAuth,
      inputSchema: tool.inputSchema as any
    }));
  }

  async executeTool(toolName: string, args: Record<string, any>, userConnection?: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    return await this.callTool(toolName, args, context);
  }

  // Setup system implementation
  getSetupConfig(): ManualSetupConfig {
    return {
      type: 'manual',
      name: 'Apple Script Integration',
      description: 'Apple Script tools for macOS system integration including messaging and calling',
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
          optional: false
        },
        {
          title: 'Check App Availability',
          description: 'Verify that Messages and FaceTime apps are installed and configured',
          optional: false
        },
        {
          title: 'Grant Permissions (if prompted)',
          description: 'Allow automation permissions when prompted by macOS System Preferences',
          optional: false
        },
        {
          title: 'Test Basic Functionality',
          description: 'Try executing a simple Apple Script to verify system integration',
          optional: false
        },
        {
          title: 'Configure Messages and FaceTime',
          description: 'Ensure you are signed in to your Apple ID in Messages and FaceTime apps',
          optional: true
        }
      ],
      verificationSteps: [
        'Test Apple Script execution with a simple system command',
        'Verify Messages app can be automated (may require permission)',
        'Check FaceTime app availability and permissions',
        'Confirm contact lookup functionality works',
        'Validate security restrictions are working properly'
      ],
      troubleshootingSteps: [
        'Check if running on macOS (Apple Script only works on macOS)',
        'Verify Messages and FaceTime apps are installed',
        'Grant automation permissions in System Preferences > Privacy & Security > Automation',
        'Check if Apple ID is signed in to Messages and FaceTime',
        'Restart apps if they become unresponsive',
        'Clear any permission dialogs that may be blocking execution',
        'Check Console app for Apple Script execution errors'
      ]
    };
  }

  async checkSetupStatus(context?: SetupContext): Promise<SetupStatus> {
    try {
      // Check if running on macOS
      const isMacOS = process.platform === 'darwin';
      if (!isMacOS) {
        return {
          isConfigured: false,
          isAuthenticated: false,
          lastChecked: new Date(),
          errors: ['Apple Script tools are only available on macOS']
        };
      }

      // Basic capability check
      const capabilities = [
        'Apple Script Execution',
        'Messages App Integration',
        'FaceTime App Integration',
        'Contact Lookup',
        'Security Validation',
        'Custom Script Execution'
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
          permissionsRequired: Object.keys(REQUIRED_PERMISSIONS).length
        }
      };
    } catch (error) {
      return {
        isConfigured: false,
        isAuthenticated: false,
        lastChecked: new Date(),
        errors: [error instanceof Error ? error.message : 'Unknown Apple Script setup error']
      };
    }
  }

  async initiateSetup(params?: Record<string, any>, context?: SetupContext): Promise<SetupResult> {
    try {
      const status = await this.checkSetupStatus(context);

      if (!status.isConfigured) {
        return {
          success: false,
          message: 'Apple Script tools require macOS to function',
          errors: status.errors,
          status
        };
      }

      return {
        success: true,
        message: 'Apple Script tools are ready to use! No additional setup required.',
        nextSteps: [
          'Try sending a test message using the send_message tool',
          'Test calling functionality with the make_call tool',
          'Execute a simple Apple Script with the execute_applescript tool',
          'Grant any permissions when prompted by macOS'
        ],
        status
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown setup error';
      return {
        success: false,
        message: `Failed to verify Apple Script setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context)
      };
    }
  }

  async completeSetup(params: Record<string, any>, context?: SetupContext): Promise<SetupResult> {
    try {
      // Test Apple Script execution with a simple system info command
      const testTool = this.tools.get('execute_applescript');
      if (!testTool) {
        throw new Error('Apple Script execution tool not available');
      }

      const testResult = await testTool.execute({
        script: 'tell application "System Events" to return (system version of (system info))',
        returnType: 'string',
        timeout: 5000
      });

      if (testResult.isError) {
        return {
          success: false,
          message: 'Apple Script execution test failed',
          errors: ['Could not execute basic Apple Script commands'],
          status: await this.checkSetupStatus(context)
        };
      }

      const status = await this.checkSetupStatus(context);

      return {
        success: true,
        message: 'Apple Script integration setup verified successfully! All tools are ready for use.',
        status
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown completion error';
      return {
        success: false,
        message: `Failed to complete Apple Script setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context)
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
        status
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown reset error';
      return {
        success: false,
        message: `Failed to reset Apple Script setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context)
      };
    }
  }
}
