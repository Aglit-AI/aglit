import { CallToolResult, ExtendedJSONSchema, ToolBuilderRequest, UPDATE_TOOL_INPUT_SCHEMA } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-registry';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';
import * as fs from 'fs';
import * as path from 'path';
import {
  resolveEntryPoint,
  resolveToolDirectory,
  touchToolIndexEntry
} from '../../../../utils/tool-filesystem';

/**
 * Tool for updating existing custom tools in ~/.aglit-ai/tools/<session-id>/<tool-id>/
 * Supports updating the entry script and additional assets with backup support.
 */
export class UpdateToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'update_tool';
  }

  get name(): string {
    return 'Update Tool';
  }

  get description(): string {
    return 'Update an existing custom tool at ~/.aglit-ai/tools/<session-id>/<tool-id>/. Can update the entry script and supporting files. Automatically creates backups before updating. Perfect for iterating on Doordash tools, fixing bugs, or adding new features.';
  }

  get shortDescription(): string {
    return 'Update existing custom tools';
  }

  get categories(): string[] {
    return ['Agent', 'Development', 'AI Tools'];
  }

  get providerId(): string {
    return 'agent-builder';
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
        updatedFiles: { type: 'array', items: { type: 'string' }, description: 'List of updated files' },
        backupPath: { type: 'string', description: 'Backup directory path' }
      },
      required: ['success', 'toolId', 'updatedFiles']
    };
  }

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      const { toolId, mainScript, implementationFiles, createBackup = true } = args as ToolBuilderRequest;

      if (!toolId) {
        return this.createErrorResult('toolId is required');
      }

      const toolPath = resolveToolDirectory(toolId, context?.sessionId);

      if (!toolPath) {
        return this.createErrorResult(`Tool not found: ${toolId}. Looked for session-specific directory but could not resolve it.`);
      }

      const updatedFiles: string[] = [];
      let backupPath = '';

      // Create backup if requested
      if (createBackup) {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        backupPath = path.join(toolPath, `backup-${timestamp}`);
        fs.mkdirSync(backupPath, { recursive: true });

        // Backup primary entry point (main.js, main.sh, or main.actions)
        const entryPoint = resolveEntryPoint(toolPath);
        if (entryPoint && fs.existsSync(entryPoint.absolutePath)) {
          const backupEntryPath = path.join(backupPath, entryPoint.relativePath);
          fs.mkdirSync(path.dirname(backupEntryPath), { recursive: true });
          fs.copyFileSync(entryPoint.absolutePath, backupEntryPath);
        }

        // Backup remaining files (shallow copy of directory structure)
        const entries = fs.readdirSync(toolPath, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name === path.basename(backupPath)) {
            continue;
          }
          const source = path.join(toolPath, entry.name);
          const destination = path.join(backupPath, entry.name);

          if (entry.isDirectory()) {
            fs.cpSync(source, destination, { recursive: true });
          } else if (entry.isFile()) {
            fs.mkdirSync(path.dirname(destination), { recursive: true });
            fs.copyFileSync(source, destination);
          }
        }

        this.logExecution(`Created backup at ${backupPath}`);
      }

      // Update primary entry script if provided
      if (mainScript) {
        const entryPoint = resolveEntryPoint(toolPath);

        if (!entryPoint) {
          const trimmed = mainScript.trim();
          let defaultFile = 'main.js';
          if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            defaultFile = 'main.actions';
          } else if (trimmed.startsWith('#!') || trimmed.includes('bash')) {
            defaultFile = 'main.sh';
          }

          const defaultPath = path.join(toolPath, defaultFile);
          if (defaultFile.endsWith('.sh')) {
            fs.writeFileSync(defaultPath, mainScript, { mode: 0o755, encoding: 'utf-8' });
          } else {
            fs.writeFileSync(defaultPath, mainScript, { encoding: 'utf-8' });
          }
          updatedFiles.push(defaultFile);
          this.logExecution(`Created default ${defaultFile} for ${toolId}`);
        } else {
          const isShell = entryPoint.type === 'main-sh';
          if (isShell) {
            fs.writeFileSync(entryPoint.absolutePath, mainScript, { mode: 0o755, encoding: 'utf-8' });
          } else {
            fs.writeFileSync(entryPoint.absolutePath, mainScript, 'utf-8');
          }
          updatedFiles.push(entryPoint.relativePath);
          this.logExecution(`Updated ${entryPoint.relativePath} for ${toolId}`);
        }
      }

      // Update implementation files if provided
      if (Array.isArray(implementationFiles) && implementationFiles.length > 0) {
        for (const file of implementationFiles) {
          if (!file || typeof file.path !== 'string') {
            continue;
          }

          const sanitizedPath = file.path.replace(/\\/g, '/').replace(/^\.+\/+/, '').replace(/^\/+/, '');
          if (!sanitizedPath) {
            continue;
          }

          const targetPath = path.join(toolPath, sanitizedPath);
          const normalized = path.normalize(targetPath);
          const isInsideTool = normalized === toolPath || normalized.startsWith(`${toolPath}${path.sep}`);
          if (!isInsideTool) {
            this.logExecution(`Skipped unsafe path outside tool directory: ${sanitizedPath}`);
            continue;
          }

          fs.mkdirSync(path.dirname(normalized), { recursive: true });
          fs.writeFileSync(normalized, typeof file.content === 'string' ? file.content : '', { mode: 0o644, encoding: 'utf-8' });
          updatedFiles.push(sanitizedPath);
          this.logExecution(`Updated ${sanitizedPath}`);
        }
      }

      const result = {
        success: true,
        toolId,
        updatedFiles,
        backupPath: backupPath || undefined
      };

      touchToolIndexEntry(toolId);

      this.logExecution('Tool updated successfully', {
        toolId,
        filesUpdated: updatedFiles.length,
        hasBackup: !!backupPath
      });

      return this.createSuccessResult(
        result,
        `Tool "${toolId}" updated successfully!\n\n` +
        `Updated files:\n${updatedFiles.map(f => `  - ${f}`).join('\n')}\n\n` +
        (backupPath ? `Backup created at: ${backupPath}\n\n` : '') +
        `Tool location: ${toolPath}`
      );
    } catch (error) {
      return this.createErrorResult(`Failed to update tool: ${error}`);
    }
  }
}
