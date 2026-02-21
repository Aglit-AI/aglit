import * as fs from 'fs';
import * as os from 'os';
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
const CONTEXT_FILE_NAMES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'QWEN.md', 'CODEX.md'];
const CONTEXT_FILE_NAME_SET = new Set(CONTEXT_FILE_NAMES.map(name => name.toLowerCase()));
const CONTEXT_FILE_PRIORITIES = new Map(
  CONTEXT_FILE_NAMES.map((name, index) => [name.toLowerCase(), index])
);

/**
 * Find the highest-priority context file in a directory.
 */
async function findContextFileInDirectory(
  directory: string
): Promise<{ filePath: string; fileName: string } | null> {
  try {
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    const files = entries
      .filter(entry => entry.isFile() && CONTEXT_FILE_NAME_SET.has(entry.name.toLowerCase()))
      .map(entry => entry.name)
      .sort((a, b) => {
        const aPriority = CONTEXT_FILE_PRIORITIES.get(a.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
        const bPriority = CONTEXT_FILE_PRIORITIES.get(b.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
        return aPriority - bPriority;
      });

    if (files.length === 0) {
      return null;
    }

    const fileName = files[0];
    return {
      fileName,
      filePath: path.join(directory, fileName),
    };
  } catch {
    return null;
  }
}

/**
 * Walk up from the given directory looking for context files.
 * Stops at project root (.git) or filesystem root.
 */
async function findContextFile(
  startDir: string
): Promise<{ filePath: string; fileName: string } | null> {
  let currentDir = path.resolve(startDir);
  const root = path.parse(currentDir).root;

  while (currentDir !== root) {
    const contextFile = await findContextFileInDirectory(currentDir);
    if (contextFile) {
      return contextFile;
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

  private expandHomeShortcut(targetPath: string): string {
    if (targetPath === '~') {
      return os.homedir();
    }
    if (targetPath.startsWith('~/') || targetPath.startsWith('~\\')) {
      return path.join(os.homedir(), targetPath.slice(2));
    }
    return targetPath;
  }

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
    const rawTargetPath = args.path?.trim();
    if (!rawTargetPath) {
      return {
        content: [{ type: 'text', text: 'Error: path is required.' }],
        isError: true,
      };
    }

    // Reject paths with control characters to prevent command injection
    // This catches newlines, carriage returns, null bytes, etc.
    if (/[\x00-\x1f\x7f]/.test(rawTargetPath)) {
      return {
        content: [{ type: 'text', text: 'Error: path contains invalid control characters.' }],
        isError: true,
      };
    }
    const targetPath = this.expandHomeShortcut(rawTargetPath);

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
    let contextFile: { filePath: string; fileName: string } | null = null;
    try {
      contextFile = await findContextFile(resolvedPath);
    } catch {
      // Ignore errors
    }

    // Append concise context hints (do not include full instruction file contents).
    const content = typeResult.content;
    const appendText = (text: string): void => {
      if (Array.isArray(content) && content.length > 0 && content[0].type === 'text') {
        (content[0] as { type: 'text'; text: string }).text += text;
      }
    };

    if (contextFile) {
      const contextSection =
        '\n\n---\n\n' +
        `**Repo Instructions Detected:** \`${contextFile.fileName}\` at \`${contextFile.filePath}\`\n` +
        '**Hint:** This repo has agent instructions. For repository code changes, prefer `p1_code` and delegate implementation there so edits/tests follow the repo guidance.';
      appendText(contextSection);
      if (typeResult._meta) {
        typeResult._meta.contextFile = contextFile.filePath;
        typeResult._meta.contextFileName = contextFile.fileName;
        typeResult._meta.action = 'change_directory';
      }
    } else {
      const noContextSection = `\n\n_No project context file found (searched for: ${CONTEXT_FILE_NAMES.join(', ')})_`;
      appendText(noContextSection);
      if (typeResult._meta) {
        typeResult._meta.action = 'change_directory';
      }
    }

    return typeResult;
  }
}
