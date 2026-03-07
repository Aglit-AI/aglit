import {
  CallToolResult,
  ManualSetupConfig,
  SetupContext,
  SetupResult,
  SetupStatus,
} from '@aglit-ai/types';
import { singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { WindowsPhotosTool } from './tools/photos';

type WindowsToolCtor = new () => BaseTool;
type LazyToolSpec = {
  modulePath: string;
  exportName: string;
};

@singleton()
export class WindowsProvider {
  name = 'windows';
  requiresAuth = false;
  private tools: Map<string, BaseTool> = new Map();
  private readonly lazyToolSpecs: Record<string, LazyToolSpec> = {
    office_app_mail: { modulePath: './tools/mail', exportName: 'WindowsMailTool' },
    office_app_calendar: { modulePath: './tools/calendar', exportName: 'WindowsCalendarTool' },
    office_app_contacts: { modulePath: './tools/contacts', exportName: 'WindowsContactsTool' },
    office_app_notes: { modulePath: './tools/notes', exportName: 'WindowsNotesTool' },
    office_app_reminders: {
      modulePath: './tools/reminders',
      exportName: 'WindowsRemindersTool',
    },
  };

  constructor() {
    // Keep Photos available even if optional tools fail to load in this environment.
    this.registerTools([WindowsPhotosTool], true);
  }

  hasTool(toolId: string): boolean {
    return this.tools.has(toolId);
  }

  private registerTools(toolClasses: WindowsToolCtor[], throwOnError: boolean) {
    for (const ToolClass of toolClasses) {
      try {
        const tool = new ToolClass();
        if (!tool.id || !tool.name || typeof tool.execute !== 'function') {
          throw new Error(
            `Tool ${ToolClass.name} does not implement required interface (id/name/execute)`
          );
        }
        this.tools.set(tool.id, tool);
      } catch (error) {
        console.error(`[WindowsProvider] Failed to register tool ${ToolClass.name}:`, error);
        if (throwOnError) {
          throw error;
        }
      }
    }
  }

  private tryLazyLoadTool(toolName: string): void {
    const spec = this.lazyToolSpecs[toolName];
    if (!spec || this.tools.has(toolName)) {
      return;
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const moduleExports = require(spec.modulePath) as Record<string, unknown>;
      const ToolClass = moduleExports[spec.exportName] as WindowsToolCtor | undefined;
      if (!ToolClass) {
        throw new Error(`Missing export ${spec.exportName}`);
      }
      this.registerTools([ToolClass], false);
    } catch (error) {
      console.warn(`[WindowsProvider] Optional tool "${toolName}" unavailable:`, error);
    }
  }

  async callTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (process.platform !== 'win32') {
      return {
        content: [
          {
            type: 'text',
            text: 'Error: Windows tools are only available on Windows systems.',
          },
        ],
        isError: true,
      };
    }

    if (!this.tools.has(toolName)) {
      this.tryLazyLoadTool(toolName);
    }

    const tool = this.tools.get(toolName);
    if (!tool) {
      return {
        content: [
          {
            type: 'text',
            text: `Error: Unknown Windows tool: ${toolName}`,
          },
        ],
        isError: true,
      };
    }

    tool.validateArgs?.(args);
    return tool.execute(args, context);
  }

  // ToolProvider interface implementation
  getTools() {
    return [];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    return this.callTool(toolName, args, context);
  }

  getSetupConfig(): ManualSetupConfig {
    return {
      type: 'manual',
      name: 'Windows App Integration',
      description: 'Windows-native tools for Photos and Mail.',
      guide:
        'Windows app tools provide basic integration with the Photos library and the default Mail client.',
      steps: [
        {
          title: 'Ensure Windows environment',
          description: 'Run on a Windows machine with access to the Pictures folder.',
          optional: false,
        },
        {
          title: 'Verify default mail client',
          description: 'Confirm a default mail app is configured to handle mailto links.',
          optional: true,
        },
      ],
    };
  }

  async checkSetupStatus(_context?: SetupContext): Promise<SetupStatus> {
    const isWindows = process.platform === 'win32';
    return {
      isConfigured: isWindows,
      isAuthenticated: isWindows,
      lastChecked: new Date(),
      capabilities: isWindows ? Array.from(this.tools.keys()) : [],
      errors: isWindows ? undefined : ['Windows tools are only available on Windows'],
    };
  }

  async initiateSetup(context?: SetupContext): Promise<SetupResult> {
    const status = await this.checkSetupStatus(context);
    if (!status.isConfigured) {
      return {
        success: false,
        message: 'Windows app tools require a Windows system to function.',
        errors: status.errors,
        status,
      };
    }

    return {
      success: true,
      message: 'Windows app tools are ready to use.',
      status,
    };
  }
}
