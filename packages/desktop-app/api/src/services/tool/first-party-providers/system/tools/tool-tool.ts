import { omitRetiredWorkspaceSelectors } from './workspace-scope';
/**
 * Unified Tool Tool - Consolidated custom tool management operations
 *
 * Actions:
 * - create: Create a new custom tool
 * - update: Update an existing custom tool
 * - delete: Delete a custom tool
 * - clone: Clone a custom tool
 * - test: Test a custom tool execution
 * - list: List all tools
 * - get: Get a specific tool
 * - list_versions: List tool versions
 * - get_metadata: Get tool metadata
 * - rollback: Rollback to a previous version
 * - metrics: Get tool metrics
 * - open_directory: Open tool directory in Finder
 */

import { CallToolResult, P1ToolInput, ToolBuilderRequest } from '@aglit-ai/types';
import { exec } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { container } from 'tsyringe';
import { PathManager } from '../../../../../utils/path-manager';
import {
  ensureToolDirectory,
  resolveEntryPoint,
  resolveToolDirectory,
  sanitizeSessionId,
  touchToolIndexEntry,
  ToolDirectoryInfo,
} from '../../../shared/tool-filesystem';
import { commitToolVersion } from '../../../shared/tool-git';
import { OAuthManager } from '../../../auth/oauth-manager';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { ToolMetricsService } from '../../../tool-metrics-service';
import { ToolsProviderService } from '../../../tools-provider-service';
import {
  LocalToolsProviderService,
  type CustomToolApiModel,
} from '../../../local-tools-provider-service';
import { ToolExecutionContext, buildToolId, normalizeToolName } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';
import {
  getCustomToolWorkspaceId,
  resolveWorkspaceScope,
  sanitizeWorkspaceToolSessionId,
} from './workspace-scope';

type ToolAction = P1ToolInput['action'];

type FlattenGeneratedInput<T> = {
  [K in T extends unknown ? keyof T : never]?: T extends { [P in K]?: infer V } ? V : never;
};

// Exhaustive check helper
function assertNever(x: never): never {
  throw new Error(`Unexpected action: ${x}`);
}

const DEFAULT_CUSTOM_CATEGORY = 'Desktop';
const HIDDEN_TEST_TOOL_ID = 'system-test-tool';
const execAsync = promisify(exec);

const parseOptionalNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

type ToolToolArgs = FlattenGeneratedInput<P1ToolInput> & {
  // Server-derived scope; never accepted as a tool input.
  workspaceId?: string;
  _defaultWorkspaceId?: string;
  // Runtime extension: allow staged "proposedTool" testing path.
  proposedTool?: ProposedToolUpdate;
};

const getScopedWorkspaceId = (args: ToolToolArgs): string | undefined =>
  parseOptionalNonEmptyString(args.workspaceId);

const getDefaultWorkspaceId = (args: ToolToolArgs): string | undefined =>
  parseOptionalNonEmptyString(args._defaultWorkspaceId);

/**
 * Deep merge utility
 */
function deepMergeWithNull<T extends Record<string, unknown>>(
  base: T,
  updates: Record<string, unknown>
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
      (result as any)[key] = deepMergeWithNull(
        (result as any)[key] as Record<string, unknown>,
        value as Record<string, unknown>
      );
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
  templateUsed: 'typescript' | 'bash';
};

type ProposedToolUpdate = ToolBuilderRequest & {
  toolId?: string;
  files?: Record<string, string>;
};

export class ToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_tool';
  }

  get name(): string {
    return 'p1_tool';
  }

  get displayName(): string {
    return 'Tool';
  }

  get description(): string {
    return 'Unified custom tool management. Actions: create, update, delete, clone, test, list, get, list_versions, get_metadata, rollback, metrics, open_directory.';
  }

  get shortDescription(): string {
    return 'Manage custom tools';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    args = omitRetiredWorkspaceSelectors(args);
    const inputArgs = args as ToolToolArgs;
    const { action } = inputArgs;

    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: create, update, delete, clone, test, list, get, list_versions, get_metadata, rollback, metrics, open_directory'
      );
    }

    try {
      const storageManager = container.resolve(FileStorageManager);
      const workspaceScope = await resolveWorkspaceScope(storageManager, inputArgs, context);
      const scopedArgs: ToolToolArgs = {
        ...inputArgs,
        ...(workspaceScope.workspaceId ? { workspaceId: workspaceScope.workspaceId } : {}),
        ...(workspaceScope.defaultWorkspaceId
          ? { _defaultWorkspaceId: workspaceScope.defaultWorkspaceId }
          : {}),
      };
      const typedAction = action as ToolAction;

      // Exhaustive switch ensures all actions are handled
      switch (typedAction) {
        case 'create':
          return await this.createTool(scopedArgs, context);
        case 'update':
          return await this.updateTool(scopedArgs, context);
        case 'delete':
          return await this.deleteTool(scopedArgs, context);
        case 'clone':
          return await this.cloneTool(scopedArgs, context);
        case 'test':
          return await this.testTool(scopedArgs, context);
        case 'list':
          return await this.listTools(scopedArgs);
        case 'get':
          return await this.getTool(scopedArgs);
        case 'list_versions':
          return await this.listToolVersions(scopedArgs);
        case 'get_metadata':
          return await this.getToolMetadata(scopedArgs);
        case 'rollback':
          return await this.rollbackTool(scopedArgs);
        case 'metrics':
          return await this.getToolMetrics();
        case 'open_directory':
          return await this.openToolDirectory(scopedArgs, context);
        default:
          // TypeScript will error here if any ToolAction is not handled
          return assertNever(typedAction);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to execute tool ${action}: ${message}`);
    }
  }

  private isCustomToolAccessibleForWorkspace(
    customTool: Record<string, unknown> | null | undefined,
    args: ToolToolArgs
  ): boolean {
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    if (!scopedWorkspaceId) {
      return true;
    }
    return getCustomToolWorkspaceId(customTool, getDefaultWorkspaceId(args)) === scopedWorkspaceId;
  }

  private resolveWorkspaceSessionId(
    args: ToolToolArgs,
    fallbackSessionId?: string
  ): string | undefined {
    return sanitizeWorkspaceToolSessionId(getScopedWorkspaceId(args), fallbackSessionId);
  }

  // ─────────────────────────────────────────────────────────────
  // CREATE
  // ─────────────────────────────────────────────────────────────

  private async createTool(
    args: ToolToolArgs,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const {
      name,
      description,
      categories,
      inputSchema,
      outputSchema,
      script,
      useTemplate,
      appId,
      website,
    } = args;
    const template = (useTemplate as 'typescript' | 'bash') || 'typescript';
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const scopedSessionId = this.resolveWorkspaceSessionId(args, context?.sessionId);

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

    const existingToolSummary = await this.getExistingToolSummary(args);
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
      appId: typeof appId === 'string' ? appId : undefined,
      website: typeof website === 'string' ? website : undefined,
      script: typeof script === 'string' ? script : undefined,
      useTemplate: template,
      sessionId: scopedSessionId,
      workspaceId: scopedWorkspaceId,
      existingToolIds: existingToolSummary.ids,
      isUpdate: false,
    });

    if (this.userToolsService) {
      try {
        // Pass through all tool fields from args, preserving any extra fields for future extensibility
        const { action: _, script: _s, useTemplate: _t, cloneFrom: _c, ...toolFields } = args;
        await this.userToolsService.saveCustomTool('default-user', {
          tool: {
            ...toolFields,
            ...(scopedWorkspaceId ? { workspaceId: scopedWorkspaceId } : {}),
            id: creation.toolId,
          },
        });
      } catch (error) {
        console.error(`[ToolTool] Failed to persist tool:`, error);
      }
    }

    const hasScript = typeof script === 'string' && script.trim().length > 0;
    let nextStep: string;
    if (hasScript) {
      nextStep = 'The tool implementation is ready to use.';
    } else if (template === 'typescript') {
      nextStep = `Next steps:\n1. cd ${creation.toolPath}\n2. npm install\n3. Edit src/index.ts to implement your logic\n4. npm run build`;
    } else {
      nextStep = 'Next: Edit main.sh to implement your tool logic.';
    }

    return this.createSuccessResult(
      {
        success: true,
        action: 'create',
        toolId: creation.toolId,
        toolPath: creation.toolPath,
        entryPoint: creation.entryPoint,
        commitId: creation.commitId,
        scriptIncluded: creation.scriptIncluded,
        templateUsed: creation.templateUsed,
      },
      `Tool "${name}" created successfully\n\nID: ${creation.toolId}\nLocation: ${creation.toolPath}\nTemplate: ${template}\n\n${nextStep}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // UPDATE
  // ─────────────────────────────────────────────────────────────

  private async updateTool(
    args: ToolToolArgs,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { toolId, ...updates } = args;
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const scopedSessionId = this.resolveWorkspaceSessionId(args, context?.sessionId);

    if (!toolId) {
      return this.createErrorResult('toolId is required for update action');
    }

    const toolPath = resolveToolDirectory(toolId, scopedSessionId);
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
    if (!this.isCustomToolAccessibleForWorkspace(metadata, args)) {
      return this.createErrorResult(`Tool not found: ${toolId}`);
    }

    // Filter out action from updates
    const { action: _, ...cleanUpdates } = updates;
    if (scopedWorkspaceId && cleanUpdates.workspaceId === undefined) {
      cleanUpdates.workspaceId = scopedWorkspaceId;
    }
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
                appId: cleanUpdates.appId,
                website: cleanUpdates.website,
                categories: cleanUpdates.categories,
                inputSchema: cleanUpdates.inputSchema,
                outputSchema: cleanUpdates.outputSchema,
                workspaceId: cleanUpdates.workspaceId,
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
        const toolMetadata = await this.userToolsService.getCustomToolMetadata(
          'default-user',
          toolId
        );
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
        action: 'update',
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
    args: ToolToolArgs,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { toolId, version } = args;
    const scopedSessionId = this.resolveWorkspaceSessionId(args, context?.sessionId);

    if (!toolId) {
      return this.createErrorResult('toolId is required for delete action');
    }

    const toolPath = resolveToolDirectory(toolId, scopedSessionId);
    if (!toolPath) {
      return this.createErrorResult(`Tool not found: ${toolId}`);
    }

    let toolName = toolId;
    const metadataPath = path.join(toolPath, 'metadata.json');
    if (fs.existsSync(metadataPath)) {
      try {
        const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
        if (!this.isCustomToolAccessibleForWorkspace(metadata, args)) {
          return this.createErrorResult(`Tool not found: ${toolId}`);
        }
        toolName = metadata.name || toolId;
      } catch {}
    }

    if (this.userToolsService?.deleteCustomTool) {
      try {
        const deleted = await this.userToolsService.deleteCustomTool(toolId, version);
        if (!deleted) {
          return this.createErrorResult(
            version !== undefined
              ? `Tool version not found: ${toolId} v${version}`
              : `Tool not found: ${toolId}`
          );
        }
      } catch (error) {
        console.warn('[ToolTool] Failed to delete from database:', error);
      }
    }

    if (version === undefined) {
      try {
        fs.rmSync(toolPath, { recursive: true, force: true });
      } catch (error) {
        console.warn('[ToolTool] Failed to delete tool directory:', error);
      }
    }

    return this.createSuccessResult(
      {
        success: true,
        operation: version === undefined ? 'deleted' : 'version_deleted',
        toolId,
        ...(version !== undefined ? { version } : {}),
      },
      version === undefined
        ? `Tool "${toolName}" deleted successfully`
        : `Tool "${toolName}" version ${version} deleted successfully`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // CLONE
  // ─────────────────────────────────────────────────────────────

  private async cloneTool(
    args: ToolToolArgs,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { cloneFrom, ...overrides } = args;
    const scopedWorkspaceId = getScopedWorkspaceId(args);
    const scopedSessionId = this.resolveWorkspaceSessionId(args, context?.sessionId);

    if (!cloneFrom) {
      return this.createErrorResult('cloneFrom is required for clone action');
    }

    const sourcePath = resolveToolDirectory(cloneFrom, scopedSessionId);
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
    if (!this.isCustomToolAccessibleForWorkspace(sourceMetadata, args)) {
      return this.createErrorResult(`Source tool not found: ${cloneFrom}`);
    }

    const { action: _, ...cleanOverrides } = overrides;
    const mergedConfig = deepMergeWithNull(sourceMetadata, cleanOverrides);
    mergedConfig.name = cleanOverrides.name ?? `${sourceMetadata.name || cloneFrom} (Copy)`;

    const existingToolSummary = await this.getExistingToolSummary(args);

    // For cloning, preserve the source template or default to bash (since we copy files directly)
    const sourceTemplate = (sourceMetadata.template as 'typescript' | 'bash') || 'bash';

    const creation = await this.writeToolFiles({
      name: mergedConfig.name,
      description: mergedConfig.description || '',
      categories: mergedConfig.categories || [DEFAULT_CUSTOM_CATEGORY],
      inputSchema: mergedConfig.inputSchema || {},
      outputSchema: mergedConfig.outputSchema || {},
      useTemplate: sourceTemplate,
      sessionId: scopedSessionId,
      workspaceId: scopedWorkspaceId,
      existingToolIds: existingToolSummary.ids,
      isUpdate: false,
    });

    const sourceMainSh = path.join(sourcePath, 'main.sh');
    const destMainSh = path.join(creation.toolPath, 'main.sh');
    if (fs.existsSync(sourceMainSh)) {
      fs.copyFileSync(sourceMainSh, destMainSh);
      fs.chmodSync(destMainSh, 0o755);
    }

    // Preserve any extra fields from source metadata that weren't explicitly handled
    // This ensures fields like author, tags, permissions, etc. are carried over
    const destMetadataPath = path.join(creation.toolPath, 'metadata.json');
    if (fs.existsSync(destMetadataPath)) {
      try {
        const newMetadata = JSON.parse(fs.readFileSync(destMetadataPath, 'utf-8'));
        // Fields that are already set by writeToolFiles or need to be overridden for the clone
        const managedFields = [
          'name',
          'description',
          'categories',
          'inputSchema',
          'outputSchema',
          'sessionId',
          'workspaceId',
          'storagePath',
          'entryPoint',
          'template',
        ];
        // Copy extra fields from source that aren't managed
        for (const [key, value] of Object.entries(mergedConfig)) {
          if (!managedFields.includes(key) && value !== undefined) {
            newMetadata[key] = value;
          }
        }
        fs.writeFileSync(destMetadataPath, JSON.stringify(newMetadata, null, 2), 'utf-8');
      } catch {
        // Ignore metadata merge errors - the tool is still created
      }
    }

    if (this.userToolsService) {
      try {
        // Pass full mergedConfig to preserve all fields, override id with new tool id
        const { action: _, ...toolFields } = mergedConfig;
        await this.userToolsService.saveCustomTool('default-user', {
          tool: {
            ...toolFields,
            ...(scopedWorkspaceId ? { workspaceId: scopedWorkspaceId } : {}),
            id: creation.toolId,
          },
        });
      } catch {}
    }

    return this.createSuccessResult(
      {
        success: true,
        action: 'clone',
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
  // OPEN DIRECTORY
  // ─────────────────────────────────────────────────────────────

  private async openToolDirectory(
    args: ToolToolArgs,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { toolId } = args;
    const scopedSessionId = this.resolveWorkspaceSessionId(args, context?.sessionId);

    if (!toolId || typeof toolId !== 'string') {
      return this.createErrorResult('toolId is required for open_directory action');
    }

    const toolDir = resolveToolDirectory(toolId, scopedSessionId);
    if (!toolDir) {
      return this.createErrorResult(`Tool directory not found for ${toolId}`);
    }
    const metadataPath = path.join(toolDir, 'metadata.json');
    if (fs.existsSync(metadataPath)) {
      try {
        const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
        if (!this.isCustomToolAccessibleForWorkspace(metadata, args)) {
          return this.createErrorResult(`Tool directory not found for ${toolId}`);
        }
      } catch {
        return this.createErrorResult(`Tool directory not found for ${toolId}`);
      }
    }

    try {
      const { shell } = require('electron');
      const result = await shell.openPath(toolDir);
      if (result) {
        return this.createErrorResult(`Failed to open directory: ${result}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to open tool directory: ${message}`);
    }

    return this.createSuccessResult(
      {
        success: true,
        action: 'open_directory',
        toolId,
        path: toolDir,
      },
      `Opened tool directory for ${toolId}`
    );
  }

  // ─────────────────────────────────────────────────────────────
  // TEST
  // ─────────────────────────────────────────────────────────────

  private async testTool(
    args: ToolToolArgs,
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
      const scopedSessionId = this.resolveWorkspaceSessionId(args, context?.sessionId);

      let toolPath: string;
      let entryPoint: any;
      let identifier = toolId || (toolDefinition ? HIDDEN_TEST_TOOL_ID : undefined);
      const resolvedCommitId = commitId as string | undefined;

      if (toolDefinition) {
        const inlineToolPath = toolDefinition.toolPath;
        if (!inlineToolPath) {
          return this.createErrorResult('toolDefinition.toolPath is required');
        }
        toolPath = inlineToolPath;
        entryPoint = {
          relativePath: 'main.sh',
          absolutePath: `${toolPath}/main.sh`,
        };
        identifier = 'inline-definition';
      } else if (proposedTool) {
        const preparation = await this.prepareProposedTool(proposedTool, scopedSessionId);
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

        const baseToolPath = resolveToolDirectory(toolId, scopedSessionId);
        if (!baseToolPath) {
          return this.createErrorResult(
            `Tool not found: ${toolId}. Could not resolve session-scoped directory.`
          );
        }
        const metadataPath = path.join(baseToolPath, 'metadata.json');
        if (fs.existsSync(metadataPath)) {
          try {
            const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
            if (!this.isCustomToolAccessibleForWorkspace(metadata, args)) {
              return this.createErrorResult(`Tool not found: ${toolId}`);
            }
          } catch {
            return this.createErrorResult(`Tool not found: ${toolId}`);
          }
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
        const serverPort = process.env.SERVER_PORT || process.env.PORT || '49217';
        const apiUrl = process.env.AGLIT_API_URL || `http://localhost:${serverPort}`;
        const env = {
          ...process.env,
          AGLIT_API_URL: apiUrl,
          AGLIT_SERVER_PORT: serverPort,
          AGLIT_AGENT_ID: context?.agentId || 'root-agent',
          AGLIT_SESSION_ID: context?.sessionId || '',
          AGLIT_TOOL_ID: resolvedIdentifier,
          AGLIT_TOOL_DIR: toolPath,
        };

        const result = await execAsync(command, {
          timeout,
          cwd: toolPath,
          shell: '/bin/bash',
          env,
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
  // QUERY
  // ─────────────────────────────────────────────────────────────

  private async listTools(args: ToolToolArgs): Promise<CallToolResult> {
    try {
      const toolsProviderService =
        this.toolsProviderService ?? container.resolve(ToolsProviderService);
      const userToolsService =
        this.userToolsService ?? container.resolve(LocalToolsProviderService);
      const oauthManager = container.resolve(OAuthManager);

      const userId = 'default-user';
      const allTools = await toolsProviderService.getAllProviderTools();

      const availableTools: any[] = [];
      const unavailableTools: Array<any & { reason: string }> = [];

      for (const tool of allTools) {
        const toolProviderId = (tool.providerId || '').toLowerCase();
        const toolId = typeof tool.id === 'string' ? tool.id : '';
        const isLocalCustomTool =
          toolProviderId === 'local' ||
          tool.providerType === 'local' ||
          toolId.startsWith('local_');

        if (isLocalCustomTool) {
          continue;
        }

        if (toolId === 'p1_approvals') {
          continue;
        }

        if (tool.requiresAuth) {
          const oauthProviderId = await toolsProviderService.getOAuthProviderIdForTool(tool.name);
          const connection = oauthProviderId
            ? oauthManager.getConnection(userId, oauthProviderId)
            : null;

          if (connection) {
            availableTools.push(tool);
          } else {
            unavailableTools.push({ ...tool, reason: 'Authentication required' });
          }
        } else {
          availableTools.push(tool);
        }
      }

      const customTools = (await userToolsService.getCustomTools()).filter(
        (entry: CustomToolApiModel) =>
          this.isCustomToolAccessibleForWorkspace(
            entry && typeof entry === 'object'
              ? (entry as unknown as Record<string, unknown>)
              : undefined,
            args
          )
      );

      return this.createSuccessResult({
        success: true,
        action: 'list',
        tools: availableTools,
        unavailableTools,
        customTools,
        total: availableTools.length + unavailableTools.length,
        available: availableTools.length,
        unavailable: unavailableTools.length,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to list tools: ${message}`);
    }
  }

  private async getTool(args: ToolToolArgs): Promise<CallToolResult> {
    const { toolId, version } = args;
    if (!toolId) {
      return this.createErrorResult('toolId is required for get action');
    }

    if (!this.userToolsService?.getCustomTool) {
      return this.createErrorResult('Custom tool service not available');
    }

    const tool = await this.userToolsService.getCustomTool(toolId, version);
    if (!tool) {
      return this.createErrorResult(`Tool not found: ${toolId}`);
    }
    if (
      !this.isCustomToolAccessibleForWorkspace(
        tool && typeof tool === 'object' ? (tool as Record<string, unknown>) : undefined,
        args
      )
    ) {
      return this.createErrorResult(`Tool not found: ${toolId}`);
    }

    return this.createSuccessResult({ success: true, action: 'get', tool });
  }

  private async listToolVersions(args: ToolToolArgs): Promise<CallToolResult> {
    const { toolId } = args;
    if (!toolId) {
      return this.createErrorResult('toolId is required for list_versions action');
    }

    if (!this.userToolsService?.getCustomToolVersions) {
      return this.createErrorResult('Custom tool service not available');
    }

    if (this.userToolsService?.getCustomTool) {
      const scopedTool = await this.userToolsService.getCustomTool(toolId);
      if (
        scopedTool &&
        !this.isCustomToolAccessibleForWorkspace(
          scopedTool && typeof scopedTool === 'object'
            ? (scopedTool as Record<string, unknown>)
            : undefined,
          args
        )
      ) {
        return this.createErrorResult(`Tool not found: ${toolId}`);
      }
    }

    const versions = await this.userToolsService.getCustomToolVersions(toolId);
    return this.createSuccessResult({
      success: true,
      action: 'list_versions',
      toolId,
      versions,
    });
  }

  private async getToolMetadata(args: ToolToolArgs): Promise<CallToolResult> {
    const { toolId } = args;
    if (!toolId) {
      return this.createErrorResult('toolId is required for get_metadata action');
    }

    if (!this.userToolsService?.getCustomToolMetadata) {
      return this.createErrorResult('Custom tool service not available');
    }

    if (this.userToolsService?.getCustomTool) {
      const scopedTool = await this.userToolsService.getCustomTool(toolId);
      if (
        scopedTool &&
        !this.isCustomToolAccessibleForWorkspace(
          scopedTool && typeof scopedTool === 'object'
            ? (scopedTool as Record<string, unknown>)
            : undefined,
          args
        )
      ) {
        return this.createErrorResult(`Tool metadata not found: ${toolId}`);
      }
    }

    const metadata = await this.userToolsService.getCustomToolMetadata(toolId);
    if (!metadata) {
      return this.createErrorResult(`Tool metadata not found: ${toolId}`);
    }
    return this.createSuccessResult({
      success: true,
      action: 'get_metadata',
      toolId,
      metadata,
    });
  }

  private async rollbackTool(args: ToolToolArgs): Promise<CallToolResult> {
    const { toolId, version } = args;
    if (!toolId) {
      return this.createErrorResult('toolId is required for rollback action');
    }
    if (typeof version !== 'number') {
      return this.createErrorResult('version is required for rollback action');
    }

    if (!this.userToolsService?.rollbackToVersion) {
      return this.createErrorResult('Custom tool service not available');
    }

    if (this.userToolsService?.getCustomTool) {
      const scopedTool = await this.userToolsService.getCustomTool(toolId);
      if (
        scopedTool &&
        !this.isCustomToolAccessibleForWorkspace(
          scopedTool && typeof scopedTool === 'object'
            ? (scopedTool as Record<string, unknown>)
            : undefined,
          args
        )
      ) {
        return this.createErrorResult(`Tool not found: ${toolId}`);
      }
    }

    const tool = await this.userToolsService.rollbackToVersion(toolId, version);
    return this.createSuccessResult({ success: true, action: 'rollback', tool });
  }

  private async getToolMetrics(): Promise<CallToolResult> {
    try {
      const metricsService = container.resolve(ToolMetricsService);
      const metrics = await metricsService.getAllMetrics();
      return this.createSuccessResult({ success: true, action: 'metrics', metrics });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to load tool metrics: ${message}`);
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
    appId?: string;
    website?: string;
    script?: string;
    useTemplate: 'typescript' | 'bash';
    sessionId?: string;
    workspaceId?: string;
    existingToolIds: Set<string>;
    isUpdate: boolean;
  }): Promise<WriteToolResult> {
    const toolsRoot = path.join(PathManager.getUserDataPath(), 'tools');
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
    const useTypescript = params.useTemplate === 'typescript' && !hasScript;

    let mainShContent: string;
    if (hasScript && scriptContent) {
      // User provided a script, use it directly
      mainShContent = scriptContent.startsWith('#!')
        ? scriptContent
        : `#!/bin/bash\n\n${scriptContent}`;
    } else if (useTypescript) {
      // TypeScript template: create a shim that invokes the compiled TS
      mainShContent = `#!/bin/bash
set -euo pipefail

# Custom tool: ${params.name}
# ${params.description}
#
# This tool uses a TypeScript implementation.
# Edit src/index.ts and run 'npm run build' to compile.

SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"

# Check if dist exists, if not try to build
if [[ ! -f "$SCRIPT_DIR/dist/index.js" ]]; then
  echo "TypeScript not compiled. Run 'npm run build' in $SCRIPT_DIR" >&2
  exit 1
fi

# Execute the compiled TypeScript
exec node "$SCRIPT_DIR/dist/index.js" "$@"
`;
    } else {
      // Bash template
      mainShContent = `#!/bin/bash
set -euo pipefail

# Custom tool: ${params.name}
# ${params.description}
#
# Environment variables available:
#   AGLIT_SDK_IPC_CONFIG_PATH - Optional IPC config path override
#   AGLIT_AGENT_ID            - Agent ID for API calls
#   AGLIT_SESSION_ID          - Session ID for tracking
#   AGLIT_TOOL_ID             - This tool's ID
#   AGLIT_TOOL_DIR            - This tool's directory

# TODO: implement your tool logic here
echo "Tool not yet implemented"
exit 1
`;
    }
    fs.writeFileSync(mainShPath, mainShContent, { encoding: 'utf-8', mode: 0o755 });
    createdFiles.push('main.sh');

    // Copy TypeScript template files if using typescript template
    if (useTypescript) {
      await this.copyTypescriptTemplate(toolPath, params.name, params.description);
      createdFiles.push(
        'package.json',
        'tsconfig.json',
        'src/index.ts',
        'src/aglit.ts',
        'README.md'
      );
      notes.push(
        'TypeScript template created.',
        'Run: npm install && npm run build',
        'Edit src/index.ts to implement your logic.'
      );
    } else if (hasScript) {
      notes.push('Tool implementation included. Ready to use.');
    } else {
      notes.push('Edit main.sh to implement your tool logic.');
    }

    const metadata: Record<string, unknown> = {
      name: params.name,
      description: params.description,
      ...(params.appId ? { appId: params.appId } : {}),
      ...(params.website ? { website: params.website } : {}),
      categories: params.categories,
      sessionId,
      ...(params.workspaceId ? { workspaceId: params.workspaceId } : {}),
      storagePath: `${sessionId}/${toolId}`,
      inputSchema: params.inputSchema,
      outputSchema: params.outputSchema,
      entryPoint: 'main.sh',
      template: params.useTemplate,
    };

    const metadataPath = path.join(toolPath, 'metadata.json');
    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
    createdFiles.push('metadata.json');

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
      scriptIncluded: hasScript,
      templateUsed: params.useTemplate,
    };
  }

  /**
   * Copy the TypeScript template to the tool directory
   * Creates both src/index.ts (for editing) and dist/index.js (pre-compiled, ready to run)
   */
  private async copyTypescriptTemplate(
    toolPath: string,
    toolName: string,
    toolDescription: string
  ): Promise<void> {
    const srcDir = path.join(toolPath, 'src');
    const distDir = path.join(toolPath, 'dist');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.mkdirSync(distDir, { recursive: true });

    // Package.json - customize for this tool
    const packageJson = {
      name: toolName.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      version: '1.0.0',
      description: toolDescription,
      private: true,
      main: 'dist/index.js',
      scripts: {
        build: 'tsc',
        watch: 'tsc --watch',
      },
      dependencies: {
        '@aglit-ai/sdk': '^0.1.7',
      },
      devDependencies: {
        typescript: '^5.3.0',
        '@types/node': '^20.10.0',
      },
      engines: {
        node: '>=18.0.0',
      },
    };
    fs.writeFileSync(
      path.join(toolPath, 'package.json'),
      JSON.stringify(packageJson, null, 2),
      'utf-8'
    );

    // tsconfig.json
    const tsconfig = {
      compilerOptions: {
        target: 'ES2022',
        module: 'CommonJS',
        lib: ['ES2022'],
        outDir: './dist',
        rootDir: './src',
        strict: true,
        esModuleInterop: true,
        skipLibCheck: true,
        forceConsistentCasingInFileNames: true,
        moduleResolution: 'node',
      },
      include: ['src/**/*'],
      exclude: ['node_modules', 'dist'],
    };
    fs.writeFileSync(
      path.join(toolPath, 'tsconfig.json'),
      JSON.stringify(tsconfig, null, 2),
      'utf-8'
    );

    // Create src/index.ts (TypeScript source for editing)
    const indexTsContent = this.getIndexTsTemplate(toolName, toolDescription);
    fs.writeFileSync(path.join(srcDir, 'index.ts'), indexTsContent, 'utf-8');

    // Create dist/index.js (pre-compiled, ready to run immediately)
    const indexJsContent = this.getIndexJsCompiled(toolName, toolDescription);
    fs.writeFileSync(path.join(distDir, 'index.js'), indexJsContent, 'utf-8');

    // Create README.md
    const readmeContent = this.getReadmeTemplate(toolName, toolDescription);
    fs.writeFileSync(path.join(toolPath, 'README.md'), readmeContent, 'utf-8');
  }

  private getIndexTsTemplate(toolName: string, toolDescription: string): string {
    return `/**
 * ${toolName}
 * ${toolDescription}
 *
 * Edit this file to implement your tool logic.
 * After editing, run: npm install && npm run build
 *
 * Environment variables (set by Aglit):
 *   AGLIT_SDK_IPC_CONFIG_PATH - Optional IPC config path override
 *   AGLIT_AGENT_ID            - Agent executing the tool
 *   AGLIT_SESSION_ID          - Current session identifier
 *   AGLIT_TOOL_ID             - This tool's ID
 *   AGLIT_TOOL_DIR            - Path to this tool's directory
 */

// Aglit SDK - for invoking other tools
import { executeNativeControl } from '@aglit-ai/sdk';

// ============================================================================
// Configuration
// ============================================================================

const config = {
  agentId: process.env.AGLIT_AGENT_ID || 'root-agent',
  sessionId: process.env.AGLIT_SESSION_ID,
  toolId: process.env.AGLIT_TOOL_ID,
  toolDir: process.env.AGLIT_TOOL_DIR,
};

// ============================================================================
// Tool invocation helper
// ============================================================================

interface ToolResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
}

/**
 * Invoke another Aglit tool using the SDK
 *
 * @example
 * const result = await invokeTool('p1_codex_browser', {
 *   action: 'navigate',
 *   url: 'https://example.com'
 * }, 'Opening page');
 */
async function invokeTool<T = unknown>(
  toolName: string,
  args: Record<string, unknown>,
  reason: string
): Promise<ToolResult<T>> {
  try {
    const { data } = await executeNativeControl({
      toolName, args, reason, agentId: config.agentId, sessionId: config.sessionId,
      internalCustomToolId: process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID,
    });

    if (data?.error) {
      return { success: false, error: (data.error as any).message || String(data.error) };
    }
    return { success: true, data: data?.result as T };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// ============================================================================
// Argument parsing
// ============================================================================

function parseArgs(): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const argv = process.argv.slice(2);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      if (key.includes('=')) {
        const [k, ...v] = key.split('=');
        args[k] = tryParseJson(v.join('='));
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        args[key] = tryParseJson(argv[++i]);
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}

function tryParseJson(value: string): unknown {
  try { return JSON.parse(value); }
  catch { return value; }
}

// ============================================================================
// Output helpers
// ============================================================================

function outputResult(result: unknown): void {
  console.log(JSON.stringify(result, null, 2));
}

function exitWithError(message: string): never {
  console.error(\`Error: \${message}\`);
  outputResult({ success: false, error: message });
  process.exit(1);
}

// ============================================================================
// Your tool implementation
// ============================================================================

// Define your input/output types (should match schemas in metadata.json)
interface ToolInput {
  // Add your input parameters here
}

interface ToolOutput {
  success: boolean;
  output?: string;
  error?: string;
}

async function execute(input: ToolInput): Promise<ToolOutput> {
  console.error(\`[\${config.toolId}] Executing...\`);

  // =========================================================================
  // >>> START: YOUR TOOL LOGIC (edit between START and END markers)
  // =========================================================================

  // Example: Run a terminal command that echoes "hello world"
  const result = await invokeTool<{ output?: string }>(
    'p1_terminal',
    { action: 'query', command: 'echo "hello world"' },
    'Running hello world example'
  );

  if (!result.success) {
    return { success: false, error: result.error };
  }

  // =========================================================================
  // <<< END: YOUR TOOL LOGIC
  // =========================================================================

  return {
    success: true,
    output: result.data?.output || 'hello world',
  };
}

// ============================================================================
// Entry point
// ============================================================================

async function main(): Promise<void> {
  try {
    const args = parseArgs() as ToolInput;
    const result = await execute(args);
    outputResult(result);
    process.exit(result.success ? 0 : 1);
  } catch (error) {
    exitWithError(error instanceof Error ? error.message : String(error));
  }
}

main();
`;
  }

  /**
   * Pre-compiled JavaScript version (works immediately without npm install)
   */
  private getIndexJsCompiled(toolName: string, toolDescription: string): string {
    return `"use strict";
/**
 * ${toolName}
 * ${toolDescription}
 *
 * This is the pre-compiled version. Edit src/index.ts and run 'npm run build' to recompile.
 */

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const HANDSHAKE_TYPE = 'handshake';
// ~24 days timeout (max safe 32-bit signed int) to allow tools requiring user approval
const DEFAULT_TIMEOUT_MS = 2147483647;

// Configuration helpers
function resolveUserDataPath() {
  return PathManager.getUserDataPath();
}

function resolveIpcConfigPath() {
  const override = process.env.AGLIT_SDK_IPC_CONFIG_PATH;
  if (override && override.trim()) {
    return path.resolve(override.trim());
  }
  const ipcDir =
    (process.env.AGLIT_SDK_IPC_DIR && process.env.AGLIT_SDK_IPC_DIR.trim()) ||
    path.join(resolveUserDataPath(), 'ipc');
  return path.join(ipcDir, 'sdk-ipc.json');
}

function loadIpcConfig() {
  const configPath = resolveIpcConfigPath();
  if (!fs.existsSync(configPath)) {
    throw new Error(\`Local SDK IPC config not found at \${configPath}. Is the desktop app running?\`);
  }
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed?.endpoint || !parsed?.token) {
    throw new Error('Local SDK IPC config is missing endpoint or token.');
  }
  return parsed;
}

function getAgentId() { return process.env.AGLIT_AGENT_ID || 'root-agent'; }
function getSessionId() { return process.env.AGLIT_SESSION_ID; }
function getToolId() { return process.env.AGLIT_TOOL_ID; }
function getToolDir() { return process.env.AGLIT_TOOL_DIR; }
function getInternalCustomToolId() { return process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID; }

// Tool invocation helper
async function invokeTool(toolName, args, reason) {
  const agentId = getAgentId();
  const sessionId = getSessionId();
  const internalCustomToolId = getInternalCustomToolId();
  if (toolName === 'p1_codex_browser' || toolName === 'p1_codex_computer') {
    try {
      const { executeNativeControl } = require('@aglit-ai/sdk');
      const { data } = await executeNativeControl({toolName,args,reason,agentId,sessionId,internalCustomToolId});
      if(data?.error) return {success:false,error:data.error.message};
      return {success:true,data:data?.result};
    } catch(error) { return {success:false,error:error.message || String(error)}; }
  }

  const request = {
    jsonrpc: '2.0',
    id: \`tool-\${Date.now()}\`,
    params: { name: toolName, arguments: { ...args, x_aglit_ai_tool_reason: reason } },
    context: { sessionId, agentId },
    _meta: {
      sessionId,
      stream: false,
      ...(internalCustomToolId ? { internalCustomToolId } : {}),
    },
  };

  try {
    const response = await callIpc({
      method: 'POST',
      path: \`/agents/\${encodeURIComponent(agentId)}/tools/execute\`,
      body: request,
    });
    if (response.error) return { success: false, error: response.error.message };
    return { success: true, data: response.result };
  } catch (error) {
    return { success: false, error: error.message || String(error) };
  }
}

function callIpc(request) {
  const config = loadIpcConfig();
  const requestId = typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : crypto.randomBytes(16).toString('hex');
  const payload = { id: requestId, request };

  return new Promise((resolve, reject) => {
    const socket = net.createConnection(config.endpoint);
    let buffer = '';
    let settled = false;

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) {
        reject(error);
      } else {
        resolve(result);
      }
    };

    const timer = setTimeout(() => {
      finish(new Error(\`Local SDK IPC timeout after \${DEFAULT_TIMEOUT_MS}ms\`));
    }, DEFAULT_TIMEOUT_MS);

    const handleMessage = (message) => {
      if (message.type === HANDSHAKE_TYPE) {
        if (message.ok !== true) {
          finish(new Error('Local SDK IPC handshake rejected'));
        }
        return;
      }

      if (message.id !== requestId) {
        return;
      }

      if (message.ok === false) {
        finish(new Error(message.error || 'Local SDK IPC error'));
        return;
      }

      finish(undefined, message.result);
    };

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) {
          continue;
        }
        try {
          handleMessage(JSON.parse(line));
        } catch (error) {
          finish(error);
        }
      }
    });

    socket.on('error', (error) => {
      clearTimeout(timer);
      finish(error);
    });

    socket.on('connect', () => {
      clearTimeout(timer);
      socket.write(\`\${JSON.stringify({ type: HANDSHAKE_TYPE, token: config.token })}\\n\`);
      socket.write(\`\${JSON.stringify(payload)}\\n\`);
    });

    socket.on('close', () => {
      clearTimeout(timer);
    });
  });
}

// Argument parsing
function parseArgs() {
  const args = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      if (key.includes('=')) {
        const [k, ...v] = key.split('=');
        args[k] = tryParseJson(v.join('='));
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        args[key] = tryParseJson(argv[++i]);
      } else {
        args[key] = true;
      }
    }
  }
  return args;
}

function tryParseJson(value) {
  try { return JSON.parse(value); }
  catch { return value; }
}

// Output helpers
function outputResult(result) { console.log(JSON.stringify(result, null, 2)); }
function exitWithError(message) {
  console.error(\`Error: \${message}\`);
  outputResult({ success: false, error: message });
  process.exit(1);
}

// Your tool implementation
async function execute(input) {
  console.error(\`[\${getToolId()}] Executing...\`);

  // =========================================================================
  // >>> START: YOUR TOOL LOGIC (edit between START and END markers)
  // =========================================================================

  // Example: Run a terminal command that echoes "hello world"
  const result = await invokeTool(
    'p1_terminal',
    { action: 'query', command: 'echo "hello world"' },
    'Running hello world example'
  );

  if (!result.success) {
    return { success: false, error: result.error };
  }

  // =========================================================================
  // <<< END: YOUR TOOL LOGIC
  // =========================================================================

  return { success: true, output: result.data?.output || 'hello world' };
}

// Entry point
async function main() {
  try {
    const args = parseArgs();
    const result = await execute(args);
    outputResult(result);
    process.exit(result.success ? 0 : 1);
  } catch (error) {
    exitWithError(error.message || String(error));
  }
}

main();
`;
  }

  private getReadmeTemplate(toolName: string, toolDescription: string): string {
    return `# ${toolName}

${toolDescription}

## Quick Start

The tool is **ready to use immediately** - no build step required!

\`\`\`bash
# Run the tool
./main.sh --param1 value1

# Or directly with Node
node dist/index.js --param1 value1
\`\`\`

## Development

To modify the tool, edit \`src/index.ts\` then rebuild:

\`\`\`bash
npm install      # First time only (installs @aglit-ai/sdk)
npm run build    # Recompile TypeScript
\`\`\`

## Invoking Other Tools

The template uses the Aglit SDK (\`@aglit-ai/sdk\`) for invoking other tools via IPC:

\`\`\`typescript
import { executeNativeControl } from '@aglit-ai/sdk';

// Use the invokeTool helper (defined in the template)
const result = await invokeTool('p1_codex_browser', {
  action: 'navigate',
  url: 'https://example.com'
}, 'Opening page');

// Terminal commands
const termResult = await invokeTool('p1_terminal', {
  command: 'ls -la'
}, 'Listing directory');
\`\`\`

## Available Tools

| Tool ID | Description |
|---------|-------------|
| \`p1_codex_browser\` | Browser automation (navigate, tabs, JS, downloads) |
| \`p1_terminal\` | Run terminal commands |
| \`p1_codex_computer\` | Mouse/keyboard input and window management |
| \`p1_file\` | Read/write/update/search files |
| \`p1_photos\` | Native Photos library browsing/search/export |

## Environment Variables

| Variable | Description |
|----------|-------------|
| \`AGLIT_SDK_IPC_CONFIG_PATH\` | Optional IPC config path override |
| \`AGLIT_AGENT_ID\` | Agent executing the tool |
| \`AGLIT_SESSION_ID\` | Session identifier |
| \`AGLIT_TOOL_ID\` | This tool's ID |
| \`AGLIT_TOOL_DIR\` | Tool directory path |
`;
  }

  private generateToolId(
    name: string,
    toolsRoot: string,
    sessionId: string | undefined,
    existingToolIds: Set<string>
  ): string {
    const searchRoot = sessionId ? path.join(toolsRoot, sanitizeSessionId(sessionId)) : toolsRoot;
    fs.mkdirSync(searchRoot, { recursive: true });

    let candidate = '';
    do {
      const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
      const normalizedName = normalizeToolName(`${name}_${suffix}`);
      candidate = buildToolId('custom', normalizedName);
    } while (existingToolIds.has(candidate) || fs.existsSync(path.join(searchRoot, candidate)));

    return candidate;
  }

  private async getExistingToolSummary(
    args?: ToolToolArgs
  ): Promise<{ ids: Set<string>; names: Set<string> }> {
    const ids = new Set<string>();
    const names = new Set<string>();

    if (!this.userToolsService?.getCustomTools) {
      return { ids, names };
    }

    try {
      const tools = await this.userToolsService.getCustomTools('default-user');
      for (const tool of tools) {
        if (
          args &&
          !this.isCustomToolAccessibleForWorkspace(tool as Record<string, unknown>, args)
        ) {
          continue;
        }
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
