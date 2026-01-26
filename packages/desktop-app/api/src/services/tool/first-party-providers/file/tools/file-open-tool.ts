import { shell } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { CallToolResult } from '@aglit-ai/types';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';

/**
 * Opens a file with the system's default application.
 *
 * SECURITY NOTE: This action requires user approval because opening files
 * can execute arbitrary code (e.g., .app, .exe, .sh, .command files).
 * Only open files from trusted sources.
 */
export class FileOpenTool {
  async execute(
    _terminalService: TerminalService,
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { file_path: filePath } = args;

    if (!filePath || typeof filePath !== 'string') {
      return this.createErrorResult('file_path is required');
    }

    // Resolve to absolute path
    const absolutePath = path.isAbsolute(filePath) ? filePath : path.resolve(filePath);

    // Check if file exists
    if (!fs.existsSync(absolutePath)) {
      return this.createErrorResult(`File not found: ${absolutePath}`);
    }

    try {
      // shell.openPath opens the file with the default application
      const errorMessage = await shell.openPath(absolutePath);

      if (errorMessage) {
        return this.createErrorResult(`Failed to open file: ${errorMessage}`);
      }

      // Get file extension to provide context about what was opened
      const ext = path.extname(absolutePath).toLowerCase();

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                success: true,
                action: 'open',
                filePath: absolutePath,
                openedWith: 'system default',
                extension: ext || '(none)',
              },
              null,
              2
            ),
          },
        ],
        isError: false,
      };
    } catch (error) {
      return this.createErrorResult(`Failed to open file: ${error}`);
    }
  }

  private createErrorResult(message: string): CallToolResult {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ success: false, action: 'open', error: message }, null, 2),
        },
      ],
      isError: true,
    };
  }
}
