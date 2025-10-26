import {
  CallToolResult,
  ExtendedJSONSchema,
  ToolBuilderRequest,
  UPDATE_TOOL_INPUT_SCHEMA,
} from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import {
  resolveEntryPoint,
  resolveToolDirectory,
  touchToolIndexEntry,
} from '../../../../../utils/tool-filesystem';
import { commitToolVersion } from '../../../../../utils/tool-git';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

const DEFAULT_CUSTOM_CATEGORY = 'Desktop';

/**
 * Tool for updating existing custom tools in ~/.aglit-ai/tools/<tool-id>/
 * Supports updating the entry script and additional assets with backup support.
 */
export class UpdateToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_update_tool';
  }

  get name(): string {
    return '1p_agent_builder_update_tool';
  }

  get description(): string {
    return 'Update an existing custom tool at ~/.aglit-ai/tools/<tool-id>/. Can update the entry script and supporting files. Include commitId parameter to specify which git commit version to use when executing. Commit changes after updating to create new versions tracked via git.';
  }

  get shortDescription(): string {
    return 'Update existing custom tools';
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
    return UPDATE_TOOL_INPUT_SCHEMA as unknown as ExtendedJSONSchema;
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: { type: 'boolean', description: 'Update operation success status' },
        toolId: { type: 'string', description: 'Updated tool ID' },
        updatedFiles: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of updated files',
        },
        backupPath: { type: 'string', description: 'Backup directory path' },
        commitId: { type: 'string', description: 'Git commit ID for this version' },
      },
      required: ['success', 'toolId', 'updatedFiles'],
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const request = args as ToolBuilderRequest;
      const { toolId, name, description, categories, type, inputSchema, outputSchema } = request;

      if (!toolId) {
        return this.createErrorResult('toolId is required');
      }

      const toolPath = resolveToolDirectory(toolId, context?.sessionId);
      if (!toolPath) {
        return this.createErrorResult(
          `Tool not found: ${toolId}. Looked for session-specific directory but could not resolve it.`
        );
      }

      const metadataPath = path.join(toolPath, 'metadata.json');
      let metadata: Record<string, any> = {};
      if (fs.existsSync(metadataPath)) {
        try {
          metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
        } catch (error) {
          this.logExecution(`Warning: Could not parse existing metadata.json: ${error}`);
          metadata = {};
        }
      }

      const updatedFiles: string[] = [];
      const metadataUpdates: Record<string, any> = {};

      const assignString = (key: string, value?: string) => {
        if (typeof value === 'string' && value.trim().length > 0) {
          metadataUpdates[key] = value.trim();
        }
      };

      assignString('name', name);
      assignString('description', description);
      if (Array.isArray(categories) && categories.length > 0) {
        metadataUpdates.categories = categories.filter(
          cat => typeof cat === 'string' && cat.trim().length > 0
        );
      }

      if (inputSchema && typeof inputSchema === 'object') {
        metadataUpdates.inputSchema = inputSchema;
      }

      if (outputSchema && typeof outputSchema === 'object') {
        metadataUpdates.outputSchema = outputSchema;
      }

      const ensureFile = (relative: string, content: string, mode?: number) => {
        const targetPath = path.join(toolPath, relative);
        if (!fs.existsSync(targetPath)) {
          fs.mkdirSync(path.dirname(targetPath), { recursive: true });
          fs.writeFileSync(targetPath, content, mode ? { encoding: 'utf-8', mode } : 'utf-8');
          updatedFiles.push(relative);
          this.logExecution(`Created ${relative} for ${toolId}`);
        }
      };

      if (typeof type !== 'undefined') {
        if (type !== 'script' && type !== 'actions') {
          return this.createErrorResult('type must be "script" or "actions" when provided.');
        }
        metadataUpdates.type = type;

        if (type === 'script') {
          ensureFile('main.sh', '#!/bin/bash\n\n# TODO: implement your tool logic here.\n', 0o755);
          metadataUpdates.entryPoint = 'main.sh';
          metadataUpdates.language = metadata.language || 'bash';
        } else {
          ensureFile('main.actions', JSON.stringify({ version: 1, actions: [] }, null, 2) + '\n');
          metadataUpdates.entryPoint = 'main.actions';
        }
      } else if (!metadata.entryPoint) {
        const detected = resolveEntryPoint(toolPath);
        if (detected) {
          metadataUpdates.entryPoint = detected.relativePath;
        }
      }

      metadata = { ...metadata, ...metadataUpdates };

      // Persist updated metadata
      fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2), 'utf-8');
      updatedFiles.push('metadata.json');
      this.logExecution(`Updated metadata.json for ${toolId}`);

      // Sync changes with stored user tool definitions when available
      if (this.userToolsService && typeof this.userToolsService.updateCustomTool === 'function') {
        try {
          const existingRecord = await this.userToolsService.getCustomTool?.(
            'default-user',
            toolId
          );
          if (existingRecord?.tool) {
            const existingCategories = Array.isArray(existingRecord.tool.categories)
              ? existingRecord.tool.categories
              : typeof (existingRecord.tool as any).category === 'string'
                ? [(existingRecord.tool as any).category]
                : [];

            const normalizedCategories =
              Array.isArray(categories) && categories.length > 0
                ? categories.filter(cat => typeof cat === 'string' && cat.trim().length > 0)
                : existingCategories;

            const categoriesToPersist = this.ensureDefaultCategories(
              normalizedCategories.length > 0 ? normalizedCategories : existingCategories
            );

            const updatePayload = {
              tool: {
                ...existingRecord.tool,
                name: name?.trim() || existingRecord.tool.name,
                description: description?.trim() || existingRecord.tool.description,
                categories: categoriesToPersist,
                inputSchema: inputSchema || existingRecord.tool.inputSchema,
                outputSchema: outputSchema || existingRecord.tool.outputSchema,
              },
              testCases: existingRecord.testCases || [],
            };

            delete (updatePayload.tool as any).category;

            await this.userToolsService.updateCustomTool('default-user', toolId, updatePayload);
            this.logExecution(`Synchronized custom tool record for ${toolId}`);
          }
        } catch (syncError) {
          this.logExecution(`Warning: Failed to synchronize custom tool record: ${syncError}`);
        }
      }

      // Get version number for git commit
      let version = 0;
      let commitId: string | undefined;

      if (
        this.userToolsService &&
        typeof this.userToolsService.getCustomToolMetadata === 'function'
      ) {
        try {
          const toolMetadata = await this.userToolsService.getCustomToolMetadata(
            'default-user',
            toolId
          );
          version = toolMetadata?.latestVersion ?? 0;
        } catch (error) {
          console.warn('[UpdateToolTool] Could not get version from metadata:', error);
        }
      }

      // Create git commit
      try {
        const commitResult = await commitToolVersion(
          toolPath,
          version,
          `Version ${version} of ${metadata.name || toolId}`
        );
        commitId = commitResult.oid;
        console.log(`📝 [UpdateToolTool] Created git commit: ${commitId}`);
      } catch (error) {
        console.error(`[UpdateToolTool] Failed to create git commit:`, error);
      }

      const result = {
        success: true,
        toolId,
        updatedFiles,
        commitId,
      };

      touchToolIndexEntry(toolId);

      this.logExecution('Tool updated successfully', {
        toolId,
        filesUpdated: updatedFiles.length,
        commitId,
      });

      return this.createSuccessResult(
        result,
        `Tool "${toolId}" updated successfully!\n\n` +
          `Updated files:\n${updatedFiles.map(f => `  - ${f}`).join('\n')}\n\n` +
          `Tool location: ${toolPath}` +
          (commitId ? `\nCommit ID: ${commitId}` : '')
      );
    } catch (error) {
      return this.createErrorResult(`Failed to update tool: ${error}`);
    }
  }

  private ensureDefaultCategories(categories: string[]): string[] {
    const sanitized = (categories || [])
      .map(value => (typeof value === 'string' ? value.trim() : ''))
      .filter((value): value is string => value.length > 0)
      .map(value => {
        const lower = value.toLowerCase();
        if (lower === 'custom' || lower === DEFAULT_CUSTOM_CATEGORY.toLowerCase()) {
          return DEFAULT_CUSTOM_CATEGORY;
        }
        return value;
      });

    if (!sanitized.some(value => value.toLowerCase() === DEFAULT_CUSTOM_CATEGORY.toLowerCase())) {
      sanitized.unshift(DEFAULT_CUSTOM_CATEGORY);
    }

    return Array.from(new Set(sanitized));
  }
}
