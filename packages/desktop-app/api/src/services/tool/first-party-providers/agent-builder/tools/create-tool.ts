import {
  CallToolResult,
  CREATE_TOOL_INPUT_SCHEMA,
  ExtendedJSONSchema,
  ToolBuilderRequest,
} from '@aglit-ai/types';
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
  type: 'script' | 'actions';
  createdFiles: string[];
  metadata: Record<string, unknown>;
  notes: string[];
  commitId?: string;
};

/**
 * Tool for creating runnable custom tools under ~/.aglit-ai/tools/<session-id>/<tool-id>/
 * Supports script-based tools (Node.js) and web automation workflows.
 */
export class CreateToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_create_tool';
  }

  get name(): string {
    return '1p_agent_builder_create_tool';
  }

  get description(): string {
    return 'Create a new tool under ~/.aglit-ai/tools/<session-id>/<tool-id>/. For scripts supply bash code for main.sh; for browser automations provide recorded browser tool actions in main.actions. Include commitId parameter to specify which git commit version to use when executing. Initialize git repo and commit changes to track versions.';
  }

  get shortDescription(): string {
    return 'Create runnable custom tools on disk';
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
    return CREATE_TOOL_INPUT_SCHEMA as unknown as ExtendedJSONSchema;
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
        entryPoint: {
          type: 'string',
          description: 'Primary script that should be executed to run the tool',
        },
        type: { type: 'string', enum: ['script', 'actions'], description: 'Created tool type' },
        createdFiles: {
          type: 'array',
          items: { type: 'string' },
          description: 'Files generated on disk',
        },
        metadata: {
          type: 'object',
          description: 'Captured metadata about the new tool (schemas, configuration)',
        },
        notes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Helpful follow-up instructions for the user',
        },
        commitId: { type: 'string', description: 'Git commit ID for this version' },
      },
      required: ['toolId', 'toolPath', 'entryPoint', 'type'],
    };
  }

  async execute(
    rawArgs: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const args = rawArgs as ToolBuilderRequest;
      const { name, description, categories, type, inputSchema, outputSchema } = args;

      if (!name || !description || !type) {
        return this.createErrorResult('name, description, and type are required fields.');
      }

      if (
        !Array.isArray(categories) ||
        categories.length === 0 ||
        !categories.every(cat => typeof cat === 'string' && cat.trim().length > 0)
      ) {
        return this.createErrorResult('categories must be a non-empty array of strings.');
      }

      if (!inputSchema || typeof inputSchema !== 'object') {
        return this.createErrorResult('inputSchema is required.');
      }

      if (!outputSchema || typeof outputSchema !== 'object') {
        return this.createErrorResult('outputSchema is required.');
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
        categories,
        type,
        inputSchema,
        outputSchema,
        sessionId: context?.sessionId,
        existingToolIds: existingToolSummary.ids,
      });

      // Persist the tool to the database so it's discoverable via list_tool_names and other tools
      if (this.userToolsService) {
        try {
          await this.userToolsService.saveCustomTool('default-user', {
            tool: {
              id: creation.toolId,
              name,
              description,
              categories,
              type,
              inputSchema,
              outputSchema,
            },
          });
          console.log(`💾 [CreateToolTool] Tool persisted to database: ${creation.toolId}`);
        } catch (error) {
          console.error(`[CreateToolTool] Failed to persist tool to database:`, error);
          // Continue execution - tool files are still created
        }
      }

      const messageParts = [
        `Tool "${name}" created successfully`,
        `Tool ID: ${creation.toolId}`,
        `Type: ${creation.type}`,
        `Entry point: ${creation.entryPoint}`,
        `Location: ${creation.toolPath}`,
      ];

      if (creation.createdFiles.length) {
        messageParts.push('Files created:');
        creation.createdFiles.forEach(file => messageParts.push(`  - ${file}`));
      }

      if (creation.notes.length) {
        messageParts.push('\nNext steps:');
        creation.notes.forEach(note => messageParts.push(`  • ${note}`));
      }

      return this.createSuccessResult(creation, messageParts.join('\n'));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to create tool: ${message}`);
    }
  }

  private async writeToolFiles(params: {
    name: string;
    description: string;
    categories: string[];
    type: string;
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

    let entryPoint = '';
    let metadata: Record<string, unknown> = {
      name: params.name,
      description: params.description,
      categories: params.categories,
      type: params.type,
      sessionId,
      storagePath: `${sessionId}/${toolId}`,
      inputSchema: params.inputSchema,
      outputSchema: params.outputSchema,
    };

    if (params.type === 'script') {
      const mainShPath = path.join(toolPath, 'main.sh');
      const defaultContent = '#!/bin/bash\n\n# TODO: implement your tool logic here.\n';
      fs.writeFileSync(mainShPath, defaultContent, { encoding: 'utf-8', mode: 0o755 });
      createdFiles.push('main.sh');
      entryPoint = 'main.sh';

      metadata = {
        ...metadata,
        entryPoint,
      };

      notes.push(
        'Edit main.sh to customize behaviour. It is executable and runs directly from the tool directory.'
      );
    } else {
      const actionsPath = path.join(toolPath, 'main.actions');
      const actionsPayload = {
        version: 1,
        description: params.description,
        actions: [],
        notes: [
          'Each action receives (inputs, history). Reference previous results via history[index].output.*',
          'Populate the actions array with browser tool invocations and provide required inputs.',
        ],
      };
      fs.writeFileSync(actionsPath, JSON.stringify(actionsPayload, null, 2), 'utf-8');
      createdFiles.push('main.actions');
      entryPoint = 'main.actions';

      metadata = {
        ...metadata,
        entryPoint,
      };

      notes.push(
        'Populate main.actions with browser tool calls. Each action can reference prior outputs via the history object.'
      );
    }

    const metadataPath = path.join(toolPath, 'metadata.json');
    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
    createdFiles.push('metadata.json');

    notes.push(
      'Use update_tool to iterate on the entry script or supporting assets within this folder.'
    );

    // Create git commit
    let commitId: string | undefined;
    try {
      const commitResult = await commitToolVersion(
        toolPath,
        0,
        `Initial version of ${params.name}`
      );
      commitId = commitResult.oid;
      console.log(`📝 [CreateToolTool] Created git commit: ${commitId}`);
    } catch (error) {
      console.error(`[CreateToolTool] Failed to create git commit:`, error);
    }

    return {
      toolId,
      toolPath,
      entryPoint,
      type: params.type as 'script' | 'actions',
      createdFiles,
      metadata,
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
      console.warn('[CreateToolTool] Failed to load existing tool summary:', error);
    }

    return { ids, names };
  }
}
