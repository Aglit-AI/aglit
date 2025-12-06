import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ensureToolDirectory,
  resolveToolDirectory,
  sanitizeSessionId,
  touchToolIndexEntry,
  ToolDirectoryInfo,
} from '../../../shared/tool-filesystem';
import { commitToolVersion } from '../../../shared/tool-git';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

const DEFAULT_CUSTOM_CATEGORY = 'Desktop';

/**
 * Deep merge utility that:
 * - Merges objects recursively
 * - Uses null to explicitly remove/unset fields
 * - Overrides only the deepest level (leaf values)
 * - Arrays are replaced, not merged
 */
function deepMergeWithNull<T extends Record<string, any>>(
  base: T,
  updates: Record<string, any>
): T {
  const result = { ...base };

  for (const [key, value] of Object.entries(updates)) {
    if (value === null) {
      delete (result as any)[key];
    } else if (
      value !== undefined &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      value !== null &&
      typeof (result as any)[key] === 'object' &&
      !Array.isArray((result as any)[key]) &&
      (result as any)[key] !== null
    ) {
      (result as any)[key] = deepMergeWithNull((result as any)[key], value);
    } else if (value !== undefined) {
      (result as any)[key] = value;
    }
  }

  return result;
}

type WriteToolResult = {
  toolId: string;
  toolPath: string;
  entryPoint: string;
  createdFiles: string[];
  updatedFiles: string[];
  metadata: Record<string, unknown>;
  notes: string[];
  commitId?: string;
};

/**
 * Unified tool for creating or updating custom tools.
 *
 * - If `toolId` is provided and the tool exists, updates it
 * - If `toolId` is not provided, creates a new tool
 * - If `cloneFrom` is provided, clones from that tool and applies overrides
 * - Uses deep merge: nested objects are merged recursively, null removes fields
 */
export class CreateOrUpdateToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_create_or_update_tool';
  }

  get name(): string {
    return 'p1_system_create_or_update_tool';
  }

  get description(): string {
    return 'Create a new custom tool or update an existing one. If toolId is provided and exists, updates that tool. If cloneFrom is provided, creates a new tool based on the source tool. Custom tools are main.sh scripts under ~/.aglit-ai/tools/ that can invoke other tools via the execute API.';
  }

  get shortDescription(): string {
    return 'Create or update custom tools';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      additionalProperties: false,
      properties: {
        toolId: {
          type: 'string',
          description: 'ID of an existing tool to update. If omitted, creates a new tool.',
        },
        cloneFrom: {
          type: 'string',
          description: 'ID of a tool to clone from. The new tool will inherit settings from this tool with your overrides applied.',
        },
        name: {
          type: 'string',
          description: 'Display name for the tool (required for new tools).',
        },
        description: {
          type: 'string',
          description: 'Detailed explanation of tool behaviour (required for new tools).',
        },
        categories: {
          type: 'array',
          description: 'Tool categories.',
          items: { type: 'string' },
          minItems: 1,
        },
        inputSchema: {
          type: 'object',
          description: 'JSON schema describing the tool inputs (required for new tools).',
        },
        outputSchema: {
          type: 'object',
          description: 'JSON schema describing the tool outputs (required for new tools).',
        },
      },
      required: [],
    } as unknown as ExtendedJSONSchema;
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: { type: 'boolean', description: 'Operation success status' },
        operation: { type: 'string', description: 'Operation performed: "created", "updated", or "cloned"' },
        toolId: { type: 'string', description: 'Tool ID' },
        toolPath: { type: 'string', description: 'Absolute path where the tool files are' },
        entryPoint: { type: 'string', description: 'Primary script (main.sh)' },
        commitId: { type: 'string', description: 'Git commit ID for this version' },
      },
      required: ['success', 'operation', 'toolId'],
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { toolId, cloneFrom, ...configFields } = args;

      if (toolId) {
        // Update existing tool
        return await this.updateTool(toolId, configFields, context);
      } else if (cloneFrom) {
        // Clone from existing tool
        return await this.cloneTool(cloneFrom, configFields, context);
      } else {
        // Create new tool
        return await this.createTool(configFields, context);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to create/update tool: ${message}`);
    }
  }

  private async createTool(
    config: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { name, description, categories, inputSchema, outputSchema } = config;

    if (!name || !description) {
      return this.createErrorResult('name and description are required for creating a new tool.');
    }

    if (
      !Array.isArray(categories) ||
      categories.length === 0 ||
      !categories.every(cat => typeof cat === 'string' && cat.trim().length > 0)
    ) {
      return this.createErrorResult('categories must be a non-empty array of strings.');
    }

    if (!inputSchema || typeof inputSchema !== 'object') {
      return this.createErrorResult('inputSchema is required for new tools.');
    }

    if (!outputSchema || typeof outputSchema !== 'object') {
      return this.createErrorResult('outputSchema is required for new tools.');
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
      inputSchema,
      outputSchema,
      sessionId: context?.sessionId,
      existingToolIds: existingToolSummary.ids,
      isUpdate: false,
    });

    // Persist to database
    if (this.userToolsService) {
      try {
        await this.userToolsService.saveCustomTool('default-user', {
          tool: { id: creation.toolId, name, description, categories, inputSchema, outputSchema },
        });
      } catch (error) {
        console.error(`[CreateOrUpdateToolTool] Failed to persist tool:`, error);
      }
    }

    return this.createSuccessResult(
      {
        success: true,
        operation: 'created',
        toolId: creation.toolId,
        toolPath: creation.toolPath,
        entryPoint: creation.entryPoint,
        commitId: creation.commitId,
      },
      `Tool "${name}" created successfully\n\nID: ${creation.toolId}\nLocation: ${creation.toolPath}\n\nNext: Edit main.sh to implement your tool logic.`
    );
  }

  private async updateTool(
    toolId: string,
    updates: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const toolPath = resolveToolDirectory(toolId, context?.sessionId);
    if (!toolPath) {
      return this.createErrorResult(`Tool not found: ${toolId}`);
    }

    const metadataPath = path.join(toolPath, 'metadata.json');
    let metadata: Record<string, any> = {};
    if (fs.existsSync(metadataPath)) {
      try {
        metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
      } catch {
        metadata = {};
      }
    }

    // Deep merge updates
    metadata = deepMergeWithNull(metadata, updates);
    metadata.entryPoint = 'main.sh';

    const updatedFiles: string[] = [];

    // Ensure main.sh exists
    const mainShPath = path.join(toolPath, 'main.sh');
    if (!fs.existsSync(mainShPath)) {
      const defaultContent = '#!/bin/bash\n\n# TODO: implement your tool logic here.\n';
      fs.writeFileSync(mainShPath, defaultContent, { encoding: 'utf-8', mode: 0o755 });
      updatedFiles.push('main.sh');
    }

    // Write updated metadata
    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
    updatedFiles.push('metadata.json');

    // Sync with database
    if (this.userToolsService?.updateCustomTool) {
      try {
        const existingRecord = await this.userToolsService.getCustomTool?.('default-user', toolId);
        if (existingRecord?.tool) {
          const updatePayload = {
            tool: deepMergeWithNull({ ...existingRecord.tool }, {
              name: updates.name,
              description: updates.description,
              categories: updates.categories,
              inputSchema: updates.inputSchema,
              outputSchema: updates.outputSchema,
            }),
            testCases: existingRecord.testCases || [],
          };
          await this.userToolsService.updateCustomTool('default-user', toolId, updatePayload);
        }
      } catch (syncError) {
        console.warn('[CreateOrUpdateToolTool] Failed to sync:', syncError);
      }
    }

    // Git commit
    let version = 0;
    let commitId: string | undefined;
    if (this.userToolsService?.getCustomToolMetadata) {
      try {
        const toolMetadata = await this.userToolsService.getCustomToolMetadata('default-user', toolId);
        version = toolMetadata?.latestVersion ?? 0;
      } catch {}
    }

    try {
      const commitResult = await commitToolVersion(
        toolPath,
        version,
        `Version ${version} of ${metadata.name || toolId}`
      );
      commitId = commitResult.oid;
    } catch {}

    touchToolIndexEntry(toolId);

    return this.createSuccessResult(
      {
        success: true,
        operation: 'updated',
        toolId,
        toolPath,
        updatedFiles,
        commitId,
      },
      `Tool "${toolId}" updated successfully\n\nLocation: ${toolPath}${commitId ? `\nCommit: ${commitId}` : ''}`
    );
  }

  private async cloneTool(
    sourceToolId: string,
    overrides: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const sourcePath = resolveToolDirectory(sourceToolId, context?.sessionId);
    if (!sourcePath) {
      return this.createErrorResult(`Source tool not found: ${sourceToolId}`);
    }

    const sourceMetadataPath = path.join(sourcePath, 'metadata.json');
    let sourceMetadata: Record<string, any> = {};
    if (fs.existsSync(sourceMetadataPath)) {
      try {
        sourceMetadata = JSON.parse(fs.readFileSync(sourceMetadataPath, 'utf-8'));
      } catch {}
    }

    // Deep merge source with overrides
    const mergedConfig = deepMergeWithNull(sourceMetadata, overrides);
    mergedConfig.name = overrides.name ?? `${sourceMetadata.name || sourceToolId} (Copy)`;

    const existingToolSummary = await this.getExistingToolSummary();

    const creation = await this.writeToolFiles({
      name: mergedConfig.name,
      description: mergedConfig.description || '',
      categories: mergedConfig.categories || [DEFAULT_CUSTOM_CATEGORY],
      inputSchema: mergedConfig.inputSchema || {},
      outputSchema: mergedConfig.outputSchema || {},
      sessionId: context?.sessionId,
      existingToolIds: existingToolSummary.ids,
      isUpdate: false,
    });

    // Copy main.sh content from source
    const sourceMainSh = path.join(sourcePath, 'main.sh');
    const destMainSh = path.join(creation.toolPath, 'main.sh');
    if (fs.existsSync(sourceMainSh)) {
      fs.copyFileSync(sourceMainSh, destMainSh);
      fs.chmodSync(destMainSh, 0o755);
    }

    // Persist to database
    if (this.userToolsService) {
      try {
        await this.userToolsService.saveCustomTool('default-user', {
          tool: {
            id: creation.toolId,
            name: mergedConfig.name,
            description: mergedConfig.description,
            categories: mergedConfig.categories,
            inputSchema: mergedConfig.inputSchema,
            outputSchema: mergedConfig.outputSchema,
          },
        });
      } catch {}
    }

    return this.createSuccessResult(
      {
        success: true,
        operation: 'cloned',
        toolId: creation.toolId,
        toolPath: creation.toolPath,
        entryPoint: creation.entryPoint,
        clonedFrom: sourceToolId,
        commitId: creation.commitId,
      },
      `Tool cloned successfully\n\nNew ID: ${creation.toolId}\nCloned from: ${sourceToolId}\nLocation: ${creation.toolPath}`
    );
  }

  private async writeToolFiles(params: {
    name: string;
    description: string;
    categories: string[];
    inputSchema: Record<string, unknown>;
    outputSchema: Record<string, unknown>;
    sessionId?: string;
    existingToolIds: Set<string>;
    isUpdate: boolean;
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
    const updatedFiles: string[] = [];
    const notes: string[] = [];

    // Create main.sh with template
    const mainShPath = path.join(toolPath, 'main.sh');
    const defaultContent = `#!/bin/bash

# Custom tool: ${params.name}
# ${params.description}
#
# Environment variables available:
#   AGLIT_AGENT_ID    - Agent ID for API calls
#   AGLIT_SESSION_ID  - Session ID for tracking
#   AGLIT_SERVER_PORT - Server port (default 49152)
#   AGLIT_API_URL     - Full API URL
#   AGLIT_TOOL_ID     - This tool's ID
#   AGLIT_TOOL_DIR    - This tool's directory

# TODO: implement your tool logic here
echo "Tool not yet implemented"
exit 1
`;
    fs.writeFileSync(mainShPath, defaultContent, { encoding: 'utf-8', mode: 0o755 });
    createdFiles.push('main.sh');

    const metadata: Record<string, unknown> = {
      name: params.name,
      description: params.description,
      categories: params.categories,
      sessionId,
      storagePath: `${sessionId}/${toolId}`,
      inputSchema: params.inputSchema,
      outputSchema: params.outputSchema,
      entryPoint: 'main.sh',
    };

    const metadataPath = path.join(toolPath, 'metadata.json');
    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
    createdFiles.push('metadata.json');

    notes.push('Edit main.sh to implement your tool logic.');

    // Create git commit
    let commitId: string | undefined;
    try {
      const commitResult = await commitToolVersion(
        toolPath,
        0,
        `Initial version of ${params.name}`
      );
      commitId = commitResult.oid;
    } catch {}

    return {
      toolId,
      toolPath,
      entryPoint: 'main.sh',
      createdFiles,
      updatedFiles,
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

    if (!this.userToolsService?.getCustomTools) {
      return { ids, names };
    }

    try {
      const tools = await this.userToolsService.getCustomTools('default-user');
      for (const tool of tools) {
        if (tool?.id) ids.add(tool.id);
        const toolName = tool?.tool?.name;
        if (toolName && typeof toolName === 'string') {
          names.add(toolName.trim().toLowerCase());
        }
      }
    } catch {}

    return { ids, names };
  }
}
