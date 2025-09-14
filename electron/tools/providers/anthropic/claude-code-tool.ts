/**
 * Claude Code Tool Provider
 * Provides access to Claude Code CLI functionality through the claude-code-mcp interface
 */

import { ToolProvider, Tool, ToolExecutionContext } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import { spawn } from 'child_process';
import * as path from 'path';
import * as os from 'os';

export class ClaudeCodeToolProvider implements ToolProvider {
  name = 'Anthropic';
  requiresAuth = false;

  constructor() {}

  getTools(): Tool[] {
    return [
      {
        id: 'claude_code',
        name: 'claude_code',
        description: 'Execute complex coding tasks using Claude Code CLI with automated permissions. This tool can perform file operations, git commands, code generation, refactoring, and multi-step development workflows in one-shot mode.',
        category: 'anthropic',
        inputSchema: {
          type: 'object',
          properties: {
            prompt: {
              type: 'string',
              description: 'The prompt/instruction for Claude Code to execute. Be specific about what you want to accomplish.'
            },
            workingDirectory: {
              type: 'string',
              description: 'The directory to run Claude Code in. Defaults to current working directory.',
              default: process.cwd()
            },
            tools: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional list of specific tools to make available to Claude Code',
              default: []
            }
          },
          required: ['prompt']
        },
        outputSchema: {
          type: 'object',
          properties: {
            output: { type: 'string', description: 'The output from Claude Code execution' },
            success: { type: 'boolean', description: 'Whether the execution was successful' },
            workingDirectory: { type: 'string', description: 'The directory where the command was executed' }
          }
        }
      }
    ];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    switch (toolName) {
      case 'claude_code':
        return this.executeClaudeCode(args, context);

      default:
        throw new Error(`Unknown Anthropic tool: ${toolName}`);
    }
  }

  private async executeClaudeCode(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { prompt, workingDirectory = process.cwd(), tools = [] } = args;

      if (!prompt) {
        return {
          content: [{
            type: 'text',
            text: 'Error: prompt is required for claude_code tool'
          }],
          isError: true
        };
      }

      // Check if claude CLI is available
      const claudeCliName = process.env.CLAUDE_CLI_NAME || 'claude';

      console.log(`🤖 [CLAUDE-CODE] Executing prompt in ${workingDirectory}: "${prompt.substring(0, 100)}${prompt.length > 100 ? '...' : ''}"`);

      // Execute Claude Code with automated permissions
      const result = await this.runClaudeCode(claudeCliName, prompt, workingDirectory, tools);

      return {
        content: [{
          type: 'text',
          text: `**Claude Code Execution Results:**

**Working Directory:** ${workingDirectory}

**Prompt:** ${prompt}

**Output:**
\`\`\`
${result.output}
\`\`\`

**Status:** ${result.success ? '✅ Success' : '❌ Failed'}
${result.error ? `\n**Error:** ${result.error}` : ''}`
        }],
        isError: !result.success,
        _meta: {
          toolName: 'claude_code',
          workingDirectory,
          success: result.success,
          outputLength: result.output.length
        }
      };

    } catch (error) {
      console.error('❌ [CLAUDE-CODE] Execution error:', error);

      return {
        content: [{
          type: 'text',
          text: `Failed to execute Claude Code: ${error instanceof Error ? error.message : String(error)}`
        }],
        isError: true
      };
    }
  }

  private async runClaudeCode(
    claudeCliName: string,
    prompt: string,
    workingDirectory: string,
    tools: string[] = []
  ): Promise<{ output: string; success: boolean; error?: string }> {
    return new Promise((resolve) => {
      const args = ['--dangerously-skip-permissions'];

      // Add tools specification if provided
      if (tools.length > 0) {
        args.push('--tools', tools.join(','));
      }

      // Add the prompt
      args.push(prompt);

      const child = spawn(claudeCliName, args, {
        cwd: workingDirectory,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          MCP_CLAUDE_DEBUG: process.env.MCP_CLAUDE_DEBUG || 'false'
        }
      });

      let output = '';
      let error = '';

      child.stdout?.on('data', (data) => {
        output += data.toString();
      });

      child.stderr?.on('data', (data) => {
        error += data.toString();
      });

      child.on('close', (code) => {
        const success = code === 0;

        console.log(`🤖 [CLAUDE-CODE] Process completed with exit code ${code}`);
        console.log(`🤖 [CLAUDE-CODE] Output length: ${output.length} chars`);

        if (error && !success) {
          console.error(`🤖 [CLAUDE-CODE] Error output:`, error);
        }

        resolve({
          output: output || (error && !success ? error : 'No output generated'),
          success,
          error: !success ? error : undefined
        });
      });

      child.on('error', (err) => {
        console.error(`🤖 [CLAUDE-CODE] Failed to start process:`, err);
        resolve({
          output: '',
          success: false,
          error: `Failed to start Claude Code CLI: ${err.message}. Make sure 'claude' CLI is installed and in PATH.`
        });
      });

      // Close stdin to indicate end of input
      child.stdin?.end();
    });
  }
}