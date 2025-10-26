import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ensureToolDirectory,
  sanitizeSessionId,
  ToolDirectoryInfo,
} from '../../../../../utils/tool-filesystem';
import { commitToolVersion } from '../../../../../utils/tool-git';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

type WriteToolResult = {
  toolId: string;
  toolPath: string;
  entryPoint: string;
  createdFiles: string[];
  metadata: Record<string, unknown>;
  notes: string[];
  commitId?: string;
  bundleId: string;
};

/**
 * Tool for creating app automation tools with desktop action sequences
 * Supports bundle ID targeting, AppleScript discovery, and hybrid automation
 */
export class CreateAppToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_create_app_tool';
  }

  get name(): string {
    return '1p_agent_builder_create_app_tool';
  }

  get description(): string {
    return 'Create a new macOS app automation tool with desktop action sequences. Supports bundle ID targeting, AppleScript commands, and desktop primitives (click, type, scroll, drag). Actions are stored in main.actions file.';
  }

  get shortDescription(): string {
    return 'Create app automation tools';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      additionalProperties: false,
      properties: {
        name: {
          type: 'string',
          description: 'Display name for the tool.',
        },
        description: {
          type: 'string',
          description: 'Detailed explanation of what the tool does.',
        },
        bundleId: {
          type: 'string',
          description:
            'Bundle ID of the target macOS app (e.g., "com.apple.reminders", "com.apple.mail"). Required for window targeting and app launching.',
        },
        categories: {
          type: 'array',
          description:
            'Tool categories. Prefer domain or app names (for example "slack.com", "Calendar", "finance-dashboard") and reuse the same label for related tools whenever possible.',
          items: {
            type: 'string',
          },
          minItems: 1,
        },
        requiresAuth: {
          type: 'boolean',
          description: 'Whether this tool requires authentication/login.',
          default: false,
        },
        applescriptSupport: {
          type: 'object',
          description: 'AppleScript support information discovered during exploration.',
          properties: {
            available: {
              type: 'boolean',
              description: 'Whether the app supports AppleScript',
            },
            commands: {
              type: 'array',
              description: 'List of discovered AppleScript commands',
              items: {
                type: 'string',
              },
            },
          },
        },
        actions: {
          type: 'array',
          description:
            'Sequence of desktop/app actions to execute. Each action is a tool invocation with arguments.',
          items: {
            type: 'object',
            properties: {
              tool: {
                type: 'string',
                description:
                  'Tool ID (e.g., "1p_desktop_click", "1p_desktop_type", "1p_apple_execute_applescript")',
              },
              arguments: {
                type: 'object',
                description:
                  'Arguments for the tool. Can reference {{input.paramName}} or {{history[index].output.fieldName}}',
              },
              note: {
                type: 'string',
                description: 'Optional note explaining what this action does',
              },
            },
            required: ['tool', 'arguments'],
          },
          minItems: 1,
        },
        inputSchema: {
          type: 'object',
          description: 'JSON schema describing the tool inputs.',
        },
        outputSchema: {
          type: 'object',
          description: 'JSON schema describing the tool outputs.',
        },
        commitId: {
          type: 'string',
          description: 'Git commit ID to use when executing this tool.',
        },
      },
      required: [
        'name',
        'description',
        'bundleId',
        'categories',
        'actions',
        'inputSchema',
        'outputSchema',
      ],
    } as unknown as ExtendedJSONSchema;
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        toolId: { type: 'string', description: 'Directory name created for the tool' },
        toolPath: {
          type: 'string',
          description: 'Absolute path where the tool files were written',
        },
        entryPoint: { type: 'string', description: 'Entry file (main.actions)' },
        createdFiles: {
          type: 'array',
          items: { type: 'string' },
          description: 'Files generated on disk',
        },
        metadata: {
          type: 'object',
          description: 'Tool metadata including schemas and configuration',
        },
        bundleId: { type: 'string', description: 'Bundle ID of the target app' },
        notes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Helpful follow-up instructions',
        },
        commitId: { type: 'string', description: 'Git commit ID for this version' },
      },
      required: ['toolId', 'toolPath', 'entryPoint', 'bundleId'],
    };
  }

  async execute(
    rawArgs: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const {
        name,
        description,
        bundleId,
        categories,
        requiresAuth,
        applescriptSupport,
        actions,
        inputSchema,
        outputSchema,
      } = rawArgs;

      if (!name || !description) {
        return this.createErrorResult('name and description are required fields.');
      }

      if (!bundleId || typeof bundleId !== 'string') {
        return this.createErrorResult(
          'bundleId is required and must be a string (e.g., "com.apple.reminders").'
        );
      }

      if (!Array.isArray(categories) || categories.length === 0) {
        return this.createErrorResult('categories must be a non-empty array of strings.');
      }

      if (!Array.isArray(actions) || actions.length === 0) {
        return this.createErrorResult('actions must be a non-empty array of desktop actions.');
      }

      if (!inputSchema || typeof inputSchema !== 'object') {
        return this.createErrorResult('inputSchema is required.');
      }

      if (!outputSchema || typeof outputSchema !== 'object') {
        return this.createErrorResult('outputSchema is required.');
      }

      // Validate action structure
      for (let i = 0; i < actions.length; i++) {
        const action = actions[i];
        if (!action.tool || typeof action.tool !== 'string') {
          return this.createErrorResult(
            `Action ${i} missing required "tool" field (must be a string).`
          );
        }
        if (!action.arguments || typeof action.arguments !== 'object') {
          return this.createErrorResult(
            `Action ${i} missing required "arguments" field (must be an object).`
          );
        }
      }

      const existingToolSummary = await this.getExistingToolSummary();
      const normalizedName = name.trim().toLowerCase();
      if (existingToolSummary.names.has(normalizedName)) {
        return this.createErrorResult(
          `A custom tool named "${name}" already exists. Choose a different name.`
        );
      }

      const creation = await this.writeToolFiles({
        name,
        description,
        bundleId,
        categories,
        requiresAuth: requiresAuth || false,
        applescriptSupport: applescriptSupport || { available: false },
        actions,
        inputSchema,
        outputSchema,
        sessionId: context?.sessionId,
        existingToolIds: existingToolSummary.ids,
      });

      // Persist the tool to the database
      if (this.userToolsService) {
        try {
          await this.userToolsService.saveCustomTool('default-user', {
            tool: {
              id: creation.toolId,
              name,
              description,
              categories,
              type: 'actions',
              inputSchema,
              outputSchema,
            },
          });
          console.log(`💾 [CreateAppToolTool] Tool persisted to database: ${creation.toolId}`);
        } catch (error) {
          console.error(`[CreateAppToolTool] Failed to persist tool to database:`, error);
        }
      }

      const messageParts = [
        `App automation tool "${name}" created successfully`,
        `Tool ID: ${creation.toolId}`,
        `Type: App Automation (actions)`,
        `Entry point: ${creation.entryPoint}`,
        `Location: ${creation.toolPath}`,
        `Bundle ID: ${bundleId}`,
        `Actions: ${actions.length} steps`,
      ];

      if (applescriptSupport?.available) {
        messageParts.push(`AppleScript: Supported`);
        if (applescriptSupport.commands?.length > 0) {
          messageParts.push(`  Commands: ${applescriptSupport.commands.join(', ')}`);
        }
      }

      if (requiresAuth) {
        messageParts.push(`Authentication: Required`);
      }

      if (creation.createdFiles.length) {
        messageParts.push('\nFiles created:');
        creation.createdFiles.forEach(file => messageParts.push(`  - ${file}`));
      }

      if (creation.notes.length) {
        messageParts.push('\nNext steps:');
        creation.notes.forEach(note => messageParts.push(`  • ${note}`));
      }

      return this.createSuccessResult(creation, messageParts.join('\n'));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to create app tool: ${message}`);
    }
  }

  private async writeToolFiles(params: {
    name: string;
    description: string;
    bundleId: string;
    categories: string[];
    requiresAuth: boolean;
    applescriptSupport: { available: boolean; commands?: string[] };
    actions: any[];
    inputSchema: Record<string, unknown>;
    outputSchema: Record<string, unknown>;
    sessionId?: string;
    existingToolIds: Set<string>;
  }): Promise<WriteToolResult> {
    const homeDir = os.homedir();
    const toolsRoot = path.join(homeDir, '.aglit-ai', 'tools');
    fs.mkdirSync(toolsRoot, { recursive: true });

    const toolId = this.generateToolId(
      params.name,
      toolsRoot,
      params.sessionId,
      params.existingToolIds
    );
    params.existingToolIds.add(toolId);
    const preparedDir: ToolDirectoryInfo = ensureToolDirectory(toolId, params.sessionId);
    const { toolPath, sessionId } = preparedDir;

    const createdFiles: string[] = [];
    const notes: string[] = [];

    // Create main.actions file with action sequence
    const actionsContent = {
      version: 1,
      description: params.description,
      bundleId: params.bundleId,
      applescriptSupport: params.applescriptSupport,
      requiresAuth: params.requiresAuth,
      actions: params.actions,
      notes: [
        'Each action receives (inputs, history). Reference previous results via history[index].output.*',
        'Use {{input.paramName}} to reference tool input parameters',
        'Use {{history[0].output.fieldName}} to reference previous action outputs',
        'Desktop tools: 1p_desktop_click, 1p_desktop_type, 1p_desktop_scroll, 1p_desktop_drag',
        'AppleScript: 1p_apple_execute_applescript for direct app control',
      ],
    };

    const actionsPath = path.join(toolPath, 'main.actions');
    fs.writeFileSync(actionsPath, JSON.stringify(actionsContent, null, 2), 'utf-8');
    createdFiles.push('main.actions');
    const entryPoint = 'main.actions';

    // Create metadata.json
    const metadata: Record<string, unknown> = {
      name: params.name,
      description: params.description,
      categories: params.categories,
      type: 'actions',
      bundleId: params.bundleId,
      applescriptSupport: params.applescriptSupport,
      requiresAuth: params.requiresAuth,
      sessionId,
      storagePath: `${sessionId}/${toolId}`,
      inputSchema: params.inputSchema,
      outputSchema: params.outputSchema,
      entryPoint,
    };

    const metadataPath = path.join(toolPath, 'metadata.json');
    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
    createdFiles.push('metadata.json');

    notes.push(`Tool targets app with bundle ID: ${params.bundleId}`);
    if (params.applescriptSupport.available) {
      notes.push(
        'This tool uses AppleScript for direct app control - more reliable than UI automation.'
      );
      if (params.applescriptSupport.commands?.length) {
        notes.push(
          `Discovered AppleScript commands: ${params.applescriptSupport.commands.join(', ')}`
        );
      }
    } else {
      notes.push(
        'This tool uses desktop primitives (click, type, scroll) - consider exploring AppleScript support.'
      );
    }
    notes.push('Use update_app_tool to modify the action sequence or add new steps.');
    if (params.requiresAuth) {
      notes.push(
        'This tool requires authentication - ensure login actions are included in the sequence.'
      );
    }
    notes.push('Test the tool with execute_tool or test_tool to verify functionality.');

    // Create git commit
    let commitId: string | undefined;
    try {
      const commitResult = await commitToolVersion(
        toolPath,
        0,
        `Initial version of ${params.name}`
      );
      commitId = commitResult.oid;
      console.log(`📝 [CreateAppToolTool] Created git commit: ${commitId}`);
    } catch (error) {
      console.error(`[CreateAppToolTool] Failed to create git commit:`, error);
    }

    return {
      toolId,
      toolPath,
      entryPoint,
      createdFiles,
      metadata,
      bundleId: params.bundleId,
      notes,
      commitId,
    };
  }

  private generateToolId(
    name: string,
    toolsRoot: string,
    sessionId: string | undefined,
    existingToolIds: Set<string>
  ): string {
    const sanitizedName =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'tool';

    const namespace = sanitizedName ? `${sanitizedName}-` : '';
    const searchRoot = sessionId ? path.join(toolsRoot, sanitizeSessionId(sessionId)) : toolsRoot;
    fs.mkdirSync(searchRoot, { recursive: true });

    let candidate = '';
    do {
      candidate = `${namespace}${randomUUID()}`;
    } while (existingToolIds.has(candidate) || fs.existsSync(path.join(searchRoot, candidate)));

    return candidate;
  }

  private async getExistingToolSummary(): Promise<{ ids: Set<string>; names: Set<string> }> {
    const ids = new Set<string>();
    const names = new Set<string>();

    if (!this.userToolsService || typeof this.userToolsService.getCustomTools !== 'function') {
      return { ids, names };
    }

    try {
      const tools = await this.userToolsService.getCustomTools('default-user');
      for (const tool of tools) {
        if (tool?.id) {
          ids.add(tool.id);
        }
        const toolName = tool?.tool?.name;
        if (toolName && typeof toolName === 'string') {
          names.add(toolName.trim().toLowerCase());
        }
      }
    } catch (error) {
      console.warn('[CreateAppToolTool] Failed to load existing tool summary:', error);
    }

    return { ids, names };
  }
}
