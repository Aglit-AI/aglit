import * as fs from 'fs';
import * as path from 'path';

import { CallToolResult } from '@aglit-ai/types';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { resolveTerminalIdSelection } from '../terminal-history-service';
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

  private normalizeWindowId(value: unknown): string | undefined {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(Math.trunc(value));
    }
    return undefined;
  }

  private getShellFlavor(
    terminalService: TerminalService,
    resolvedWindowId?: string
  ): 'powershell' | 'cmd' | 'sh' {
    if (!resolvedWindowId) {
      return process.platform === 'win32' ? 'cmd' : 'sh';
    }
    const shell = terminalService.getSession(resolvedWindowId)?.shell?.toLowerCase() || '';
    if (shell.includes('powershell') || shell.includes('pwsh')) {
      return 'powershell';
    }
    if (shell.includes('bash') || shell.includes('zsh') || shell.includes('/bin/')) {
      return 'sh';
    }
    if (shell.includes('cmd')) {
      return 'cmd';
    }
    if (process.platform === 'win32') {
      return 'cmd';
    }
    return 'sh';
  }

  private buildChangeDirectoryCommand(
    targetPath: string,
    shell: 'powershell' | 'cmd' | 'sh'
  ): string {
    if (shell === 'powershell') {
      const escaped = targetPath.replace(/'/g, "''");
      return `Set-Location -LiteralPath '${escaped}'`;
    }
    if (shell === 'cmd') {
      // Windows paths cannot include a double quote character, so simple escaping is enough here.
      const escaped = targetPath.replace(/"/g, '""');
      return `cd /d "${escaped}"`;
    }
    const escaped = targetPath.replace(/'/g, "'\\''");
    return `cd -- '${escaped}'`;
  }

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

    const requestedWindowId = this.normalizeWindowId(args.windowId);
    const contextWindowId = this.normalizeWindowId(context?.windowId);
    const conversationSessionId = context?.sessionId?.trim();
    const resolvedWindowId =
      resolveTerminalIdSelection(terminalService, {
        requestedId: requestedWindowId,
        contextTerminalId: contextWindowId,
        conversationSessionId,
      }) ||
      requestedWindowId ||
      contextWindowId;
    const shellFlavor = this.getShellFlavor(terminalService, resolvedWindowId);
    const command = this.buildChangeDirectoryCommand(targetPath, shellFlavor);

    // Run cd via the type tool
    const typeResult = await this.typeTool.execute(
      terminalService,
      {
        text: command,
        submit_command: true,
        interpret_escape_sequences: false,
        windowId: resolvedWindowId ?? args.windowId,
      },
      context
    );

    // Search for context files
    const sessionWorkingDirectory = resolvedWindowId
      ? terminalService.getSession(resolvedWindowId)?.workingDirectory
      : undefined;
    const resolvedPath = path.isAbsolute(targetPath)
      ? path.resolve(targetPath)
      : path.resolve(sessionWorkingDirectory || process.cwd(), targetPath);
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
