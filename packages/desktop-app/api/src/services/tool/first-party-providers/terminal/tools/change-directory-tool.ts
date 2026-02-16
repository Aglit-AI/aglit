import * as fs from 'fs';
import * as path from 'path';

import { CallToolResult } from '@aglit-ai/types';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { TypeTool } from './type-tool';

/**
 * Context file names to search for, in priority order.
 * First match wins.
 */
const CONTEXT_FILE_NAMES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'QWEN.md'];

/**
 * Walk up from the given directory looking for context files.
 * Stops at project root (.git) or filesystem root.
 */
async function findContextFile(
  startDir: string
): Promise<{ filePath: string; content: string } | null> {
  let currentDir = path.resolve(startDir);
  const root = path.parse(currentDir).root;

  while (currentDir !== root) {
    for (const fileName of CONTEXT_FILE_NAMES) {
      const filePath = path.join(currentDir, fileName);
      try {
        await fs.promises.access(filePath, fs.constants.R_OK);
        const content = await fs.promises.readFile(filePath, 'utf-8');
        return { filePath, content };
      } catch {
        continue;
      }
    }

    // Stop at project root (.git)
    try {
      await fs.promises.access(path.join(currentDir, '.git'));
      break;
    } catch {
      // Continue walking up
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) break;
    currentDir = parentDir;
  }

  return null;
}

export class ChangeDirectoryTool {
  private readonly typeTool = new TypeTool();

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const targetPath = args.path?.trim();
    if (!targetPath) {
      return {
        content: [{ type: 'text', text: 'Error: path is required.' }],
        isError: true,
      };
    }

    // Reject paths with control characters to prevent command injection
    // This catches newlines, carriage returns, null bytes, etc.
    if (/[\x00-\x1f\x7f]/.test(targetPath)) {
      return {
        content: [{ type: 'text', text: 'Error: path contains invalid control characters.' }],
        isError: true,
      };
    }

    // Always single-quote the path and escape any single quotes within it
    // This prevents shell interpretation of special characters
    const quotedPath = `'${targetPath.replace(/'/g, "'\\''")}'`;

    // Run cd via the type tool
    const typeResult = await this.typeTool.execute(
      terminalService,
      {
        text: `cd ${quotedPath}`,
        submit_command: true,
        interpret_escape_sequences: false,
        windowId: args.windowId,
      },
      context
    );

    // Search for context files
    const resolvedPath = path.resolve(targetPath);
    let contextFile: { filePath: string; content: string } | null = null;
    try {
      contextFile = await findContextFile(resolvedPath);
    } catch {
      // Ignore errors
    }

    // Append context to the response
    const content = typeResult.content;
    if (contextFile) {
      const contextSection = `\n\n---\n\n**Project Context** (from \`${contextFile.filePath}\`)\n\n${contextFile.content}`;
      if (Array.isArray(content) && content.length > 0 && content[0].type === 'text') {
        (content[0] as { type: 'text'; text: string }).text += contextSection;
      }
      if (typeResult._meta) {
        typeResult._meta.contextFile = contextFile.filePath;
        typeResult._meta.action = 'change_directory';
      }
    } else {
      const noContextSection = `\n\n_No project context file found (searched for: ${CONTEXT_FILE_NAMES.join(', ')})_`;
      if (Array.isArray(content) && content.length > 0 && content[0].type === 'text') {
        (content[0] as { type: 'text'; text: string }).text += noContextSection;
      }
    }

    return typeResult;
  }
}
