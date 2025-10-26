import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { sanitizeSessionId } from '../../../../../utils/tool-filesystem';
import { commitToolVersion } from '../../../../../utils/tool-git';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

type UpdateResult = {
  toolId: string;
  toolPath: string;
  updatedFields: string[];
  metadata: Record<string, unknown>;
  notes: string[];
  commitId?: string;
  bundleId: string;
};

/**
 * Tool for updating existing app automation tools
 * Supports modifying action sequences, bundle IDs, AppleScript support, and authentication requirements
 */
export class UpdateAppToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_update_app_tool';
  }

  get name(): string {
    return '1p_agent_builder_update_app_tool';
  }

  get description(): string {
    return 'Update an existing macOS app automation tool. Modify action sequences, bundle ID, AppleScript support, authentication requirements, or schemas. Maintains git versioning.';
  }

  get shortDescription(): string {
    return 'Update app automation tools';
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
        toolId: {
          type: 'string',
          description: 'ID of the tool to update (from list_app_tools).',
        },
        name: {
          type: 'string',
          description: 'Updated display name for the tool (optional).',
        },
        description: {
          type: 'string',
          description: 'Updated explanation of what the tool does (optional).',
        },
        bundleId: {
          type: 'string',
          description: 'Updated bundle ID of the target app (optional).',
        },
        categories: {
          type: 'array',
          description:
            'Updated tool categories (optional). Prefer domain or app names (for example "slack.com", "Calendar") and reuse the same label for related tools whenever possible.',
          items: {
            type: 'string',
          },
        },
        requiresAuth: {
          type: 'boolean',
          description: 'Updated authentication requirement (optional).',
        },
        applescriptSupport: {
          type: 'object',
          description: 'Updated AppleScript support information (optional).',
          properties: {
            available: {
              type: 'boolean',
            },
            commands: {
              type: 'array',
              items: {
                type: 'string',
              },
            },
          },
        },
        actions: {
          type: 'array',
          description: 'Updated sequence of desktop/app actions (optional).',
          items: {
            type: 'object',
            properties: {
              tool: {
                type: 'string',
                description: 'Tool ID (e.g., "1p_desktop_click", "1p_apple_execute_applescript")',
              },
              arguments: {
                type: 'object',
                description: 'Arguments for the tool',
              },
              note: {
                type: 'string',
                description: 'Optional note explaining the action',
              },
            },
            required: ['tool', 'arguments'],
          },
        },
        inputSchema: {
          type: 'object',
          description: 'Updated JSON schema for tool inputs (optional).',
        },
        outputSchema: {
          type: 'object',
          description: 'Updated JSON schema for tool outputs (optional).',
        },
      },
      required: ['toolId'],
    } as unknown as ExtendedJSONSchema;
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        toolId: { type: 'string', description: 'ID of the updated tool' },
        toolPath: { type: 'string', description: 'Path to the tool directory' },
        updatedFields: {
          type: 'array',
          items: { type: 'string' },
          description: 'Fields that were updated',
        },
        metadata: { type: 'object', description: 'Updated tool metadata' },
        bundleId: { type: 'string', description: 'Updated bundle ID' },
        notes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Update notes and recommendations',
        },
        commitId: { type: 'string', description: 'Git commit ID for this version' },
      },
      required: ['toolId', 'toolPath', 'updatedFields', 'metadata', 'bundleId'],
    };
  }

  async execute(
    rawArgs: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const {
        toolId,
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

      if (!toolId || typeof toolId !== 'string') {
        return this.createErrorResult('toolId is required and must be a string.');
      }

      // Validate that at least one field is being updated
      const hasUpdates =
        name ||
        description ||
        bundleId ||
        categories ||
        requiresAuth !== undefined ||
        applescriptSupport ||
        actions ||
        inputSchema ||
        outputSchema;
      if (!hasUpdates) {
        return this.createErrorResult('At least one field must be provided for update.');
      }

      // Validate actions structure if provided
      if (actions) {
        if (!Array.isArray(actions) || actions.length === 0) {
          return this.createErrorResult('actions must be a non-empty array when provided.');
        }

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
      }

      // Validate categories if provided
      if (categories && (!Array.isArray(categories) || categories.length === 0)) {
        return this.createErrorResult('categories must be a non-empty array when provided.');
      }

      const updateResult = await this.updateToolFiles({
        toolId,
        name,
        description,
        bundleId,
        categories,
        requiresAuth,
        applescriptSupport,
        actions,
        inputSchema,
        outputSchema,
        sessionId: context?.sessionId,
      });

      // Update in database
      if (this.userToolsService) {
        try {
          const existingTool = await this.userToolsService.getCustomTool('default-user', toolId);
          if (existingTool) {
            await this.userToolsService.saveCustomTool('default-user', {
              tool: {
                id: toolId,
                name: name || existingTool.tool.name,
                description: description || existingTool.tool.description,
                categories: categories || existingTool.tool.categories,
                type: 'actions',
                inputSchema: inputSchema || existingTool.tool.inputSchema,
                outputSchema: outputSchema || existingTool.tool.outputSchema,
              },
            });
            console.log(`💾 [UpdateAppToolTool] Tool updated in database: ${toolId}`);
          }
        } catch (error) {
          console.error(`[UpdateAppToolTool] Failed to update tool in database:`, error);
        }
      }

      const messageParts = [
        `App automation tool "${toolId}" updated successfully`,
        `Updated fields: ${updateResult.updatedFields.join(', ')}`,
        `Location: ${updateResult.toolPath}`,
        `Bundle ID: ${updateResult.bundleId}`,
      ];

      if (actions) {
        messageParts.push(`Actions: ${actions.length} steps`);
      }

      if (updateResult.notes.length > 0) {
        messageParts.push('\nNotes:');
        updateResult.notes.forEach(note => messageParts.push(`  • ${note}`));
      }

      return this.createSuccessResult(updateResult, messageParts.join('\n'));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to update app tool: ${message}`);
    }
  }

  private async updateToolFiles(params: {
    toolId: string;
    name?: string;
    description?: string;
    bundleId?: string;
    categories?: string[];
    requiresAuth?: boolean;
    applescriptSupport?: { available: boolean; commands?: string[] };
    actions?: any[];
    inputSchema?: Record<string, unknown>;
    outputSchema?: Record<string, unknown>;
    sessionId?: string;
  }): Promise<UpdateResult> {
    const homeDir = os.homedir();
    const toolsRoot = path.join(homeDir, '.aglit-ai', 'tools');

    // Find the tool directory
    let toolPath = '';
    if (params.sessionId) {
      const sessionPath = path.join(toolsRoot, sanitizeSessionId(params.sessionId), params.toolId);
      if (fs.existsSync(sessionPath)) {
        toolPath = sessionPath;
      }
    }

    if (!toolPath) {
      const rootPath = path.join(toolsRoot, params.toolId);
      if (fs.existsSync(rootPath)) {
        toolPath = rootPath;
      }
    }

    if (!toolPath) {
      throw new Error(`Tool not found: ${params.toolId}`);
    }

    const metadataPath = path.join(toolPath, 'metadata.json');
    const actionsPath = path.join(toolPath, 'main.actions');

    if (!fs.existsSync(metadataPath)) {
      throw new Error(`Tool metadata not found at ${metadataPath}`);
    }

    // Read existing metadata
    const existingMetadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));

    // Verify this is an app automation tool
    if (existingMetadata.type !== 'actions') {
      throw new Error(
        `Tool ${params.toolId} is not an app automation tool (type: ${existingMetadata.type})`
      );
    }

    const updatedFields: string[] = [];
    const notes: string[] = [];

    // Update metadata.json
    const updatedMetadata = { ...existingMetadata };

    if (params.name) {
      updatedMetadata.name = params.name;
      updatedFields.push('name');
    }

    if (params.description) {
      updatedMetadata.description = params.description;
      updatedFields.push('description');
    }

    if (params.bundleId) {
      updatedMetadata.bundleId = params.bundleId;
      updatedFields.push('bundleId');
      notes.push(`Bundle ID changed to: ${params.bundleId}`);
    }

    if (params.categories) {
      updatedMetadata.categories = params.categories;
      updatedFields.push('categories');
    }

    if (params.requiresAuth !== undefined) {
      updatedMetadata.requiresAuth = params.requiresAuth;
      updatedFields.push('requiresAuth');
    }

    if (params.applescriptSupport) {
      updatedMetadata.applescriptSupport = params.applescriptSupport;
      updatedFields.push('applescriptSupport');
      if (params.applescriptSupport.available) {
        notes.push('AppleScript support enabled - tool can use direct app control.');
      }
    }

    if (params.inputSchema) {
      updatedMetadata.inputSchema = params.inputSchema;
      updatedFields.push('inputSchema');
    }

    if (params.outputSchema) {
      updatedMetadata.outputSchema = params.outputSchema;
      updatedFields.push('outputSchema');
    }

    fs.writeFileSync(metadataPath, JSON.stringify(updatedMetadata, null, 2), 'utf-8');

    // Update main.actions if actions provided
    if (params.actions) {
      const actionsContent = fs.existsSync(actionsPath)
        ? JSON.parse(fs.readFileSync(actionsPath, 'utf-8'))
        : { version: 1 };

      actionsContent.actions = params.actions;

      if (params.description) {
        actionsContent.description = params.description;
      }

      if (params.bundleId) {
        actionsContent.bundleId = params.bundleId;
      }

      if (params.requiresAuth !== undefined) {
        actionsContent.requiresAuth = params.requiresAuth;
      }

      if (params.applescriptSupport) {
        actionsContent.applescriptSupport = params.applescriptSupport;
      }

      fs.writeFileSync(actionsPath, JSON.stringify(actionsContent, null, 2), 'utf-8');
      updatedFields.push('actions');
      notes.push(`Updated action sequence with ${params.actions.length} steps`);
    }

    // Get current version from git
    let currentVersion = 0;
    try {
      const git = require('isomorphic-git');
      const commits = await git.log({ fs, dir: toolPath, depth: 1 });
      if (commits.length > 0) {
        const commitMsg = commits[0].commit.message;
        const versionMatch = commitMsg.match(/^v(\d+)/);
        if (versionMatch) {
          currentVersion = parseInt(versionMatch[1], 10);
        }
      }
    } catch (error) {
      console.warn('[UpdateAppToolTool] Could not determine current version:', error);
    }

    // Create git commit
    let commitId: string | undefined;
    try {
      const nextVersion = currentVersion + 1;
      const commitResult = await commitToolVersion(
        toolPath,
        nextVersion,
        `Update ${updatedFields.join(', ')}`
      );
      commitId = commitResult.oid;
      console.log(`📝 [UpdateAppToolTool] Created git commit: ${commitId}`);
    } catch (error) {
      console.error(`[UpdateAppToolTool] Failed to create git commit:`, error);
    }

    notes.push('Test the updated tool with execute_tool or test_tool.');
    if (params.requiresAuth) {
      notes.push('Authentication is required - ensure login actions are properly configured.');
    }

    return {
      toolId: params.toolId,
      toolPath,
      updatedFields,
      metadata: updatedMetadata,
      bundleId: updatedMetadata.bundleId || '',
      notes,
      commitId,
    };
  }
}
