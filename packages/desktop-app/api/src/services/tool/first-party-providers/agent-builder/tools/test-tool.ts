import { CallToolResult, ToolBuilderRequest } from '@aglit-ai/types';
import { exec } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { resolveEntryPoint, resolveToolDirectory } from '../../../../../utils/tool-filesystem';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

type ProposedToolUpdate = ToolBuilderRequest & {
  files?: Record<string, string>;
};

const execAsync = promisify(exec);

/**
 * Tool for testing custom tools in ~/.aglit-ai/tools/<session-id>/<tool-id>/
 * Executes the tool's entry script (main.sh) with provided arguments and captures output.
 * Declarative main.actions flows are surfaced for manual replay instead of direct execution.
 */
export class TestToolTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_test_tool';
  }

  get name(): string {
    return '1p_agent_builder_test_tool';
  }

  get description(): string {
    return 'Test a custom tool by executing its entry script. Supports four modes: (1) Test specific git commit version using toolId + commitId (uses worktree at versions/v<commit-id>/), (2) Test raw tool definition immediately after creation, (3) Test current version with just toolId, (4) Stage a proposed update (metadata + file overrides) before publishing. Captures stdout, stderr, and exit code.';
  }

  get shortDescription(): string {
    return 'Test custom tools';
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
      properties: {
        toolId: {
          type: 'string',
          description: 'Tool ID (folder name under ~/.aglit-ai/tools/<session-id>/)',
        },
        commitId: {
          type: 'string',
          description:
            'Git commit ID to test. If provided, creates/uses a worktree at versions/v<commit-id>/',
        },
        toolDefinition: {
          type: 'object',
          description:
            'Raw tool definition from create_tool for immediate testing (alternative to toolId+commitId)',
          properties: {
            toolPath: { type: 'string', description: 'Path to tool directory' },
            entryPoint: { type: 'string', description: 'Entry script filename (e.g., main.sh)' },
            type: { type: 'string', enum: ['script', 'actions'] },
          },
        },
        action: {
          type: 'string',
          description: 'Action/command to pass to the tool (e.g., "add", "view", "search")',
        },
        args: {
          type: 'object',
          description: 'Arguments to pass to the tool (will be converted to command-line flags)',
          additionalProperties: true,
        },
        timeout: {
          type: 'number',
          description: 'Execution timeout in milliseconds (default: 30000)',
          default: 30000,
        },
        proposedTool: {
          type: 'object',
          description:
            'Proposed tool update payload to evaluate before calling update_tool. Accepts metadata changes and optional file overrides.',
          properties: {
            toolId: { type: 'string', description: 'Identifier of the tool to stage for testing' },
            name: { type: 'string' },
            description: { type: 'string' },
            categories: { type: 'array', items: { type: 'string' } },
            type: { type: 'string', enum: ['script', 'actions'] },
            inputSchema: { type: 'object' },
            outputSchema: { type: 'object' },
            files: {
              type: 'object',
              description: 'Map of relative file paths to their proposed contents',
              // Codex CLI expects additionalProperties to be boolean.
              additionalProperties: true,
            },
          },
          required: [],
        },
      },
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: { type: 'boolean', description: 'Test execution success status' },
        toolId: { type: 'string', description: 'Tested tool ID' },
        exitCode: { type: 'number', description: 'Process exit code' },
        stdout: { type: 'string', description: 'Standard output' },
        stderr: { type: 'string', description: 'Standard error' },
        executionTime: { type: 'number', description: 'Execution time in milliseconds' },
      },
      required: ['success', 'toolId', 'exitCode', 'stdout', 'stderr'],
    };
  }

  async execute(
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
        action,
        args: toolArgs,
        timeout = 30000,
      } = args;

      let toolPath: string;
      let entryPoint: any;
      let identifier = toolId || (toolDefinition ? 'inline-definition' : undefined);
      const resolvedCommitId = commitId as string | undefined;

      // Handle raw tool definition (immediate testing after create_tool)
      if (toolDefinition) {
        toolPath = toolDefinition.toolPath;
        if (!toolPath) {
          return this.createErrorResult('toolDefinition.toolPath is required');
        }
        entryPoint = {
          type: toolDefinition.type === 'script' ? 'main-sh' : 'main-actions',
          relativePath: toolDefinition.entryPoint || 'main.sh',
          absolutePath: `${toolPath}/${toolDefinition.entryPoint || 'main.sh'}`,
        };
        identifier = 'inline-definition';
      } else if (proposedTool) {
        const preparation = await this.prepareProposedTool(proposedTool, context?.sessionId);
        toolPath = preparation.toolPath;
        entryPoint = resolveEntryPoint(toolPath);
        if (!entryPoint) {
          await preparation.cleanup();
          return this.createErrorResult(
            `Entry point not found while staging proposed update for ${proposedTool.toolId}. Ensure main.sh or main.actions exists.`
          );
        }
        cleanupTempDir = preparation.cleanup;
        identifier = `${proposedTool.toolId}@proposed`;
      } else {
        // Handle toolId with optional commitId (worktree-based testing)
        if (!toolId) {
          return this.createErrorResult(
            'Either toolId, toolDefinition, or proposedTool is required'
          );
        }

        const baseToolPath = resolveToolDirectory(toolId, context?.sessionId);
        if (!baseToolPath) {
          return this.createErrorResult(
            `Tool not found: ${toolId}. Could not resolve session-scoped directory.`
          );
        }

        // If commitId provided, use worktree path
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
            `Entry point not found for tool: ${toolId}${resolvedCommitId ? ` at commit ${resolvedCommitId}` : ''}. Expected main.sh or main.actions within ${toolPath}.`
          );
        }
      }

      if (entryPoint.type === 'main-actions') {
        if (cleanupTempDir) {
          try {
            await cleanupTempDir();
          } catch (cleanupError) {
            console.warn(
              '[TestToolTool] Failed to remove staged proposed tool directory:',
              cleanupError
            );
          }
          cleanupTempDir = undefined;
        }
        return this.createErrorResult(
          'main.actions workflows are declarative and not directly executable. Use the browser tool suite to replay these actions instead of test_tool.'
        );
      }

      // Build command
      let command = `cd "${toolPath}" && `;
      if (entryPoint.type === 'main-sh') {
        command += `./${entryPoint.relativePath}`;
      } else if (entryPoint.type === 'main-js') {
        command += `node ${entryPoint.relativePath}`;
      } else {
        command += `./${entryPoint.relativePath}`;
      }

      if (action) {
        command += ` ${action}`;
      }

      // Convert args object to command-line flags
      if (toolArgs && typeof toolArgs === 'object') {
        for (const [key, value] of Object.entries(toolArgs)) {
          if (value !== null && value !== undefined) {
            const flag = key.length === 1 ? `-${key}` : `--${key}`;
            // Quote values that contain spaces
            const quotedValue =
              typeof value === 'string' && value.includes(' ') ? `"${value}"` : value;
            command += ` ${flag} ${quotedValue}`;
          }
        }
      }

      const resolvedIdentifier = identifier || toolId || 'unknown';

      this.logExecution(`Testing tool: ${resolvedIdentifier}`, { command });

      // Execute the tool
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
          console.warn(
            '[TestToolTool] Failed to remove staged proposed tool directory:',
            cleanupError
          );
        }
        cleanupTempDir = undefined;
      }
    }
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
        console.warn('[TestToolTool] Failed to parse metadata.json during staging:', error);
      }
    }

    const stagedMetadata: Record<string, any> = {
      ...metadata,
      ...(proposed.name ? { name: proposed.name } : {}),
      ...(proposed.description ? { description: proposed.description } : {}),
      ...(Array.isArray(proposed.categories) ? { categories: proposed.categories } : {}),
      ...(proposed.inputSchema ? { inputSchema: proposed.inputSchema } : {}),
      ...(proposed.outputSchema ? { outputSchema: proposed.outputSchema } : {}),
    };

    if (proposed.type) {
      stagedMetadata.type = proposed.type;
      if (proposed.type === 'script') {
        stagedMetadata.entryPoint = stagedMetadata.entryPoint || 'main.sh';
      } else if (proposed.type === 'actions') {
        stagedMetadata.entryPoint = stagedMetadata.entryPoint || 'main.actions';
      }
    }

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
