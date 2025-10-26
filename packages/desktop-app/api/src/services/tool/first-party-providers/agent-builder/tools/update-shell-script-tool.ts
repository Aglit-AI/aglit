import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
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
 * Tool for updating existing shell script tools in ~/.aglit-ai/tools/<tool-id>/
 * Supports updating the entry script and additional assets with backup support.
 * Only handles shell script tools (no browser automation).
 */
export class UpdateShellScriptToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_update_shell_script_tool';
  }

  get name(): string {
    return '1p_agent_builder_update_shell_script_tool';
  }

  get description(): string {
    return 'Update an existing shell script tool at ~/.aglit-ai/tools/<tool-id>/. Can update the entry script and supporting files. Include commitId parameter to specify which git commit version to use when executing. Commit changes after updating to create new versions tracked via git.';
  }

  get shortDescription(): string {
    return 'Update existing shell script tools';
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
          description: 'Existing tool identifier (required).',
        },
        name: {
          type: 'string',
          description: 'Display name for the tool.',
        },
        description: {
          type: 'string',
          description: 'Detailed explanation of tool behaviour.',
        },
        categories: {
          type: 'array',
          description:
            'Tool categories. Prefer domain or app names (for example "github.com", "Slack", "finance") and reuse the same label for related tools whenever possible.',
          items: {
            type: 'string',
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
          description:
            'Git commit ID to use when executing this tool. Each tool version is associated with a commit. Use git worktrees to manage versions.',
        },
      },
      required: ['toolId', 'name', 'description', 'inputSchema', 'outputSchema'],
    } as unknown as ExtendedJSONSchema;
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
      const { toolId, name, description, categories, inputSchema, outputSchema } = args;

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

      // Ensure main.sh exists
      const mainShPath = path.join(toolPath, 'main.sh');
      if (!fs.existsSync(mainShPath)) {
        fs.mkdirSync(path.dirname(mainShPath), { recursive: true });
        fs.writeFileSync(mainShPath, '#!/bin/bash\n\n# TODO: implement your tool logic here.\n', {
          encoding: 'utf-8',
          mode: 0o755,
        });
        updatedFiles.push('main.sh');
        this.logExecution(`Created main.sh for ${toolId}`);
      }

      // Always set type to script and entryPoint to main.sh
      metadataUpdates.type = 'script';
      metadataUpdates.entryPoint = 'main.sh';

      if (!metadata.entryPoint && !metadataUpdates.entryPoint) {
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
                type: 'script',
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
          console.warn('[UpdateShellScriptToolTool] Could not get version from metadata:', error);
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
        console.log(`📝 [UpdateShellScriptToolTool] Created git commit: ${commitId}`);
      } catch (error) {
        console.error(`[UpdateShellScriptToolTool] Failed to create git commit:`, error);
      }

      const result = {
        success: true,
        toolId,
        updatedFiles,
        commitId,
      };

      touchToolIndexEntry(toolId);

      this.logExecution('Shell script tool updated successfully', {
        toolId,
        filesUpdated: updatedFiles.length,
        commitId,
      });

      return this.createSuccessResult(
        result,
        `Shell script tool "${toolId}" updated successfully!\n\n` +
          `Updated files:\n${updatedFiles.map(f => `  - ${f}`).join('\n')}\n\n` +
          `Tool location: ${toolPath}` +
          (commitId ? `\nCommit ID: ${commitId}` : '')
      );
    } catch (error) {
      return this.createErrorResult(`Failed to update shell script tool: ${error}`);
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
