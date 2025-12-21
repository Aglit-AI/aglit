/**
 * Unified Tool Tool - Consolidated custom tool management operations
 * Combines: create_or_update_tool, test_tool
 *
 * Actions:
 * - create: Create a new custom tool
 * - update: Update an existing custom tool
 * - delete: Delete a custom tool
 * - clone: Clone a custom tool
 * - test: Test a custom tool execution
 */

import { CallToolResult, ToolBuilderRequest } from '@aglit-ai/types';
import { exec } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import {
  ensureToolDirectory,
  resolveEntryPoint,
  resolveToolDirectory,
  sanitizeSessionId,
  touchToolIndexEntry,
  ToolDirectoryInfo,
} from '../../../shared/tool-filesystem';
import { commitToolVersion } from '../../../shared/tool-git';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

type ToolAction = 'create' | 'update' | 'delete' | 'clone' | 'test';

const DEFAULT_CUSTOM_CATEGORY = 'Desktop';
const HIDDEN_TEST_TOOL_ID = 'system-test-tool';
const execAsync = promisify(exec);

/**
 * Deep merge utility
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
  scriptIncluded: boolean;
};

type ProposedToolUpdate = ToolBuilderRequest & {
  toolId?: string;
  files?: Record<string, string>;
};

export class ToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_tool';
  }

  get name(): string {
    return 'p1_system_tool';
  }

  get displayName(): string {
    return 'Tool';
  }

  get description(): string {
    return 'Unified custom tool management. Actions: create, update, delete, clone, test.';
  }

  get shortDescription(): string {
    return 'Manage custom tools (CRUD, test)';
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

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { action } = args;

    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: create, update, delete, clone, test'
      );
    }

    try {
      switch (action as ToolAction) {
        case 'create':
          return await this.createTool(args, context);
        case 'update':
          return await this.updateTool(args, context);
        case 'delete':
          return await this.deleteTool(args, context);
        case 'clone':
          return await this.cloneTool(args, context);
        case 'test':
          return await this.testTool(args, context);
        default:
          return this.createErrorResult(
            `Invalid action: ${action}. Valid actions: create, update, delete, clone, test`
          );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to execute tool ${action}: ${message}`);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // CREATE
  // ─────────────────────────────────────────────────────────────

  private async createTool(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { name, description, categories, inputSchema, outputSchema, script } = args;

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
      script: typeof script === 'string' ? script : undefined,
      sessionId: context?.sessionId,
      existingToolIds: existingToolSummary.ids,
      isUpdate: false,
    });

    if (this.userToolsService) {
      try {
        await this.userToolsService.saveCustomTool('default-user', {
          tool: { id: creation.toolId, name, description, categories, inputSchema, outputSchema },
        });
      } catch (error) {
        console.error(`[ToolTool] Failed to persist tool:`, error);
      }
    }

    const hasScript = typeof script === 'string' && script.trim().length > 0;
    const nextStep = hasScript
      ? 'The tool implementation is ready to use.'
      : 'Next: Edit main.sh to implement your tool logic.';

    return this.createSuccessResult(
      {
        success: true,
        operation: 'created',
        toolId: creation.toolId,
        toolPath: creation.toolPath,
        entryPoint: creation.entryPoint,
        commitId: creation.commitId,
        scriptIncluded: creation.scriptIncluded,
      },
      `Tool "${name}" created successfully\n\nID: ${creation.toolId}\nLocation: ${creation.toolPath}\n\n${nextStep}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // UPDATE
  // ─────────────────────────────────────────────────────────────

  private async updateTool(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { toolId, ...updates } = args;

    if (!toolId) {
      return this.createErrorResult('toolId is required for update action');
    }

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

    // Filter out action from updates
    const { action: _, ...cleanUpdates } = updates;
    metadata = deepMergeWithNull(metadata, cleanUpdates);
    metadata.entryPoint = 'main.sh';

    const updatedFiles: string[] = [];

    const mainShPath = path.join(toolPath, 'main.sh');
    if (!fs.existsSync(mainShPath)) {
      const defaultContent = '#!/bin/bash\n\n# TODO: implement your tool logic here.\n';
      fs.writeFileSync(mainShPath, defaultContent, { encoding: 'utf-8', mode: 0o755 });
      updatedFiles.push('main.sh');
    }

    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
    updatedFiles.push('metadata.json');

    if (this.userToolsService?.updateCustomTool) {
      try {
        const existingRecord = await this.userToolsService.getCustomTool?.('default-user', toolId);
        if (existingRecord?.tool) {
          const updatePayload = {
            tool: deepMergeWithNull(
              { ...existingRecord.tool },
              {
                name: cleanUpdates.name,
                description: cleanUpdates.description,
                categories: cleanUpdates.categories,
                inputSchema: cleanUpdates.inputSchema,
                outputSchema: cleanUpdates.outputSchema,
              }
            ),
            testCases: existingRecord.testCases || [],
          };
          await this.userToolsService.updateCustomTool('default-user', toolId, updatePayload);
        }
      } catch (syncError) {
        console.warn('[ToolTool] Failed to sync:', syncError);
      }
    }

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

  // ─────────────────────────────────────────────────────────────
  // DELETE
  // ─────────────────────────────────────────────────────────────

  private async deleteTool(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { toolId } = args;

    if (!toolId) {
      return this.createErrorResult('toolId is required for delete action');
    }

    const toolPath = resolveToolDirectory(toolId, context?.sessionId);
    if (!toolPath) {
      return this.createErrorResult(`Tool not found: ${toolId}`);
    }

    let toolName = toolId;
    const metadataPath = path.join(toolPath, 'metadata.json');
    if (fs.existsSync(metadataPath)) {
      try {
        const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
        toolName = metadata.name || toolId;
      } catch {}
    }

    if (this.userToolsService?.deleteCustomTool) {
      try {
        await this.userToolsService.deleteCustomTool('default-user', toolId);
      } catch (error) {
        console.warn('[ToolTool] Failed to delete from database:', error);
      }
    }

    try {
      fs.rmSync(toolPath, { recursive: true, force: true });
    } catch (error) {
      console.warn('[ToolTool] Failed to delete tool directory:', error);
    }

    return this.createSuccessResult(
      {
        success: true,
        operation: 'deleted',
        toolId,
      },
      `Tool "${toolName}" deleted successfully`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // CLONE
  // ─────────────────────────────────────────────────────────────

  private async cloneTool(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { cloneFrom, ...overrides } = args;

    if (!cloneFrom) {
      return this.createErrorResult('cloneFrom is required for clone action');
    }

    const sourcePath = resolveToolDirectory(cloneFrom, context?.sessionId);
    if (!sourcePath) {
      return this.createErrorResult(`Source tool not found: ${cloneFrom}`);
    }

    const sourceMetadataPath = path.join(sourcePath, 'metadata.json');
    let sourceMetadata: Record<string, any> = {};
    if (fs.existsSync(sourceMetadataPath)) {
      try {
        sourceMetadata = JSON.parse(fs.readFileSync(sourceMetadataPath, 'utf-8'));
      } catch {}
    }

    const { action: _, ...cleanOverrides } = overrides;
    const mergedConfig = deepMergeWithNull(sourceMetadata, cleanOverrides);
    mergedConfig.name = cleanOverrides.name ?? `${sourceMetadata.name || cloneFrom} (Copy)`;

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

    const sourceMainSh = path.join(sourcePath, 'main.sh');
    const destMainSh = path.join(creation.toolPath, 'main.sh');
    if (fs.existsSync(sourceMainSh)) {
      fs.copyFileSync(sourceMainSh, destMainSh);
      fs.chmodSync(destMainSh, 0o755);
    }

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
        clonedFrom: cloneFrom,
        commitId: creation.commitId,
        scriptIncluded: true,
      },
      `Tool cloned successfully\n\nNew ID: ${creation.toolId}\nCloned from: ${cloneFrom}\nLocation: ${creation.toolPath}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // TEST
  // ─────────────────────────────────────────────────────────────

  private async testTool(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    let cleanupTempDir: (() => Promise<void>) | undefined;
    try {
      const {
        toolId,
        commitId,
        toolDefinition,
        proposedTool,
        testAction,
        args: toolArgs,
        timeout = 30000,
      } = args;

      let toolPath: string;
      let entryPoint: any;
      let identifier = toolId || (toolDefinition ? HIDDEN_TEST_TOOL_ID : undefined);
      const resolvedCommitId = commitId as string | undefined;

      if (toolDefinition) {
        toolPath = toolDefinition.toolPath;
        if (!toolPath) {
          return this.createErrorResult('toolDefinition.toolPath is required');
        }
        entryPoint = {
          relativePath: 'main.sh',
          absolutePath: `${toolPath}/main.sh`,
        };
        identifier = 'inline-definition';
      } else if (proposedTool) {
        const preparation = await this.prepareProposedTool(proposedTool, context?.sessionId);
        toolPath = preparation.toolPath;
        entryPoint = resolveEntryPoint(toolPath);
        if (!entryPoint) {
          await preparation.cleanup();
          return this.createErrorResult(
            `Entry point not found while staging proposed update for ${proposedTool.toolId}. Ensure main.sh exists.`
          );
        }
        cleanupTempDir = preparation.cleanup;
        identifier = `${proposedTool.toolId}@proposed`;
      } else {
        if (!toolId) {
          return this.createErrorResult(
            'Either toolId, toolDefinition, or proposedTool is required for test action'
          );
        }

        const baseToolPath = resolveToolDirectory(toolId, context?.sessionId);
        if (!baseToolPath) {
          return this.createErrorResult(
            `Tool not found: ${toolId}. Could not resolve session-scoped directory.`
          );
        }

        if (resolvedCommitId) {
          const worktreePath = `${baseToolPath}/versions/v${resolvedCommitId}`;
          toolPath = worktreePath;
          this.logExecution(`Testing from worktree: ${worktreePath}`);
        } else {
          toolPath = baseToolPath;
        }

        entryPoint = resolveEntryPoint(toolPath);
        if (!entryPoint) {
          return this.createErrorResult(
            `Entry point not found for tool: ${toolId}${resolvedCommitId ? ` at commit ${resolvedCommitId}` : ''}. Expected main.sh within ${toolPath}.`
          );
        }
      }

      let command = `cd "${toolPath}" && ./main.sh`;

      if (testAction) {
        command += ` ${testAction}`;
      }

      if (toolArgs && typeof toolArgs === 'object') {
        for (const [key, value] of Object.entries(toolArgs)) {
          if (value !== null && value !== undefined) {
            const flag = key.length === 1 ? `-${key}` : `--${key}`;
            const quotedValue =
              typeof value === 'string' && value.includes(' ') ? `"${value}"` : value;
            command += ` ${flag} ${quotedValue}`;
          }
        }
      }

      const resolvedIdentifier = identifier || toolId || HIDDEN_TEST_TOOL_ID;

      this.logExecution(`Testing tool: ${resolvedIdentifier}`, { command });

      const startTime = Date.now();
      let stdout = '';
      let stderr = '';
      let exitCode = 0;

      try {
        const result = await execAsync(command, {
          timeout,
          cwd: toolPath,
          shell: '/bin/bash',
        });
        stdout = result.stdout;
        stderr = result.stderr;
      } catch (error: any) {
        stdout = error.stdout || '';
        stderr = error.stderr || '';
        exitCode = error.code || 1;
      }

      const executionTime = Date.now() - startTime;
      const versionInfo = resolvedCommitId ? ` (commit: ${resolvedCommitId})` : '';

      const result = {
        success: exitCode === 0,
        toolId: resolvedIdentifier,
        commitId: resolvedCommitId || null,
        exitCode,
        stdout,
        stderr,
        executionTime,
      };

      this.logExecution('Tool test completed', {
        toolId: resolvedIdentifier,
        commitId: resolvedCommitId,
        exitCode,
        executionTime,
        outputLength: stdout.length,
      });

      return this.createSuccessResult(
        result,
        `Test results for "${resolvedIdentifier}"${versionInfo}:\n\n` +
          `Exit Code: ${exitCode}\n` +
          `Execution Time: ${executionTime}ms\n\n` +
          `=== STDOUT ===\n${stdout}\n\n` +
          (stderr ? `=== STDERR ===\n${stderr}\n\n` : '') +
          `Status: ${exitCode === 0 ? '✅ Success' : '❌ Failed'}`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to test tool: ${error}`);
    } finally {
      if (cleanupTempDir) {
        try {
          await cleanupTempDir();
        } catch (cleanupError) {
          console.warn('[ToolTool] Failed to remove staged proposed tool directory:', cleanupError);
        }
      }
    }
  }

  // ─────────────────────────────────────────────────────────────
  // HELPERS
  // ─────────────────────────────────────────────────────────────

  private async writeToolFiles(params: {
    name: string;
    description: string;
    categories: string[];
    inputSchema: Record<string, unknown>;
    outputSchema: Record<string, unknown>;
    script?: string;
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

    const mainShPath = path.join(toolPath, 'main.sh');
    const scriptContent = params.script?.trim();
    const hasScript = typeof scriptContent === 'string' && scriptContent.length > 0;

    let mainShContent: string;
    if (hasScript && scriptContent) {
      mainShContent = scriptContent.startsWith('#!')
        ? scriptContent
        : `#!/bin/bash\n\n${scriptContent}`;
    } else {
      mainShContent = `#!/bin/bash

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
    }
    fs.writeFileSync(mainShPath, mainShContent, { encoding: 'utf-8', mode: 0o755 });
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

    if (hasScript) {
      notes.push('Tool implementation included. Ready to use.');
    } else {
      notes.push('Edit main.sh to implement your tool logic.');
    }

    let commitId: string | undefined;
    try {
      const commitResult = await commitToolVersion(toolPath, 0, `Initial version of ${params.name}`);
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
      scriptIncluded: hasScript,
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

  private async prepareProposedTool(
    proposed: ProposedToolUpdate,
    sessionId?: string
  ): Promise<{ toolPath: string; cleanup: () => Promise<void> }> {
    const { toolId } = proposed;
    if (!toolId) {
      throw new Error('proposedTool.toolId is required');
    }

    const baseToolPath = resolveToolDirectory(toolId, sessionId);
    if (!baseToolPath) {
      throw new Error(`Tool not found: ${toolId}. Could not stage proposed update.`);
    }

    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), `aglit-tool-proposed-${toolId.replace(/[^a-z0-9_-]/gi, '-')}-`)
    );
    await this.copyDirectoryRecursive(baseToolPath, tempDir);

    const metadataPath = path.join(tempDir, 'metadata.json');
    let metadata: Record<string, any> = {};
    if (fs.existsSync(metadataPath)) {
      try {
        metadata = JSON.parse(await fs.promises.readFile(metadataPath, 'utf-8'));
      } catch (error) {
        console.warn('[ToolTool] Failed to parse metadata.json during staging:', error);
      }
    }

    const stagedMetadata: Record<string, any> = {
      ...metadata,
      ...(proposed.name ? { name: proposed.name } : {}),
      ...(proposed.description ? { description: proposed.description } : {}),
      ...(Array.isArray(proposed.categories) ? { categories: proposed.categories } : {}),
      ...(proposed.inputSchema ? { inputSchema: proposed.inputSchema } : {}),
      ...(proposed.outputSchema ? { outputSchema: proposed.outputSchema } : {}),
      entryPoint: 'main.sh',
    };

    await fs.promises.writeFile(metadataPath, JSON.stringify(stagedMetadata, null, 2), 'utf-8');

    if (proposed.files) {
      for (const [relativePath, fileContent] of Object.entries(proposed.files)) {
        const destination = path.join(tempDir, relativePath);
        await fs.promises.mkdir(path.dirname(destination), { recursive: true });
        await fs.promises.writeFile(destination, fileContent, 'utf-8');
        if (relativePath === 'main.sh') {
          await fs.promises.chmod(destination, 0o755).catch(() => undefined);
        }
      }
    }

    return {
      toolPath: tempDir,
      cleanup: async () => {
        await fs.promises.rm(tempDir, { recursive: true, force: true });
      },
    };
  }

  private async copyDirectoryRecursive(source: string, destination: string): Promise<void> {
    const entries = await fs.promises.readdir(source, { withFileTypes: true });
    await fs.promises.mkdir(destination, { recursive: true });

    for (const entry of entries) {
      const srcPath = path.join(source, entry.name);
      const destPath = path.join(destination, entry.name);

      if (entry.isDirectory()) {
        await this.copyDirectoryRecursive(srcPath, destPath);
      } else if (entry.isSymbolicLink()) {
        const link = await fs.promises.readlink(srcPath);
        await fs.promises.symlink(link, destPath);
      } else {
        await fs.promises.copyFile(srcPath, destPath);
      }
    }
  }
}
