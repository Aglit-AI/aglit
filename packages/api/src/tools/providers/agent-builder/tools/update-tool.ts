import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-registry';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Tool for updating existing custom tools in ~/.aglit-ai/tools/<tool-id>/
 * Supports updating main.sh and implementation files with backup
 */
export class UpdateToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'update_tool';
  }

  get name(): string {
    return 'Update Tool';
  }

  get description(): string {
    return 'Update an existing custom tool at ~/.aglit-ai/tools/<tool-id>/. Can update main.sh script and implementation files. Automatically creates backups before updating. Perfect for iterating on Doordash tools, fixing bugs, or adding new features.';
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
    return {
      type: 'object' as const,
      properties: {
        toolId: {
          type: 'string',
          description: 'Tool ID (directory name in ~/.aglit-ai/tools/)'
        },
        mainScript: {
          type: 'string',
          description: 'Updated main.sh script content (optional)'
        },
        implementationFiles: {
          type: 'array',
          description: 'Implementation files to update or create',
          items: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Relative path within implementation/ (e.g. utils.ts)'
              },
              content: {
                type: 'string',
                description: 'File contents'
              }
            },
            required: ['path', 'content']
          }
        },
        createBackup: {
          type: 'boolean',
          description: 'Create backup before updating (default: true)',
          default: true
        }
      },
      required: ['toolId']
    };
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
      const { toolId, mainScript, implementationFiles, createBackup = true } = args;

      if (!toolId) {
        return this.createErrorResult('toolId is required');
      }

      const homeDir = process.env.HOME || process.env.USERPROFILE || '';
      const toolsDir = path.join(homeDir, '.aglit-ai', 'tools');
      const toolPath = path.join(toolsDir, toolId);

      // Verify tool exists
      if (!fs.existsSync(toolPath)) {
        return this.createErrorResult(`Tool not found: ${toolId}. Path: ${toolPath}`);
      }

      const updatedFiles: string[] = [];
      let backupPath = '';

      // Create backup if requested
      if (createBackup) {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        backupPath = path.join(toolPath, `backup-${timestamp}`);
        fs.mkdirSync(backupPath, { recursive: true });

        // Backup main.sh
        const mainShPath = path.join(toolPath, 'main.sh');
        if (fs.existsSync(mainShPath)) {
          fs.copyFileSync(mainShPath, path.join(backupPath, 'main.sh'));
        }

        // Backup implementation directory
        const implDir = path.join(toolPath, 'implementation');
        if (fs.existsSync(implDir)) {
          const backupImplDir = path.join(backupPath, 'implementation');
          fs.mkdirSync(backupImplDir, { recursive: true });
          const files = fs.readdirSync(implDir);
          for (const file of files) {
            fs.copyFileSync(
              path.join(implDir, file),
              path.join(backupImplDir, file)
            );
          }
        }

        this.logExecution(`Created backup at ${backupPath}`);
      }

      // Update main.sh if provided
      if (mainScript) {
        const mainShPath = path.join(toolPath, 'main.sh');
        fs.writeFileSync(mainShPath, mainScript, { mode: 0o755 });
        updatedFiles.push('main.sh');
        this.logExecution(`Updated main.sh for ${toolId}`);
      }

      // Update implementation files if provided
      if (Array.isArray(implementationFiles) && implementationFiles.length > 0) {
        const implDir = path.join(toolPath, 'implementation');
        fs.mkdirSync(implDir, { recursive: true });

        for (const file of implementationFiles) {
          if (!file || typeof file.path !== 'string') {
            continue;
          }

          const sanitizedPath = file.path.replace(/\\/g, '/').replace(/^\/+/, '');
          const filePath = path.join(implDir, sanitizedPath);
          fs.mkdirSync(path.dirname(filePath), { recursive: true });
          fs.writeFileSync(filePath, typeof file.content === 'string' ? file.content : '', { mode: 0o644 });
          updatedFiles.push(`implementation/${sanitizedPath}`);
          this.logExecution(`Updated implementation/${sanitizedPath}`);
        }
      }

      const result = {
        success: true,
        toolId,
        updatedFiles,
        backupPath: backupPath || undefined
      };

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
