import { shell } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { CallToolResult } from '@aglit-ai/types';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { assertPathAllowedForRead, ensureTerminalSessionForFileOps, normalizeInputPath, resolveAbsoluteFilePath } from '../file-tool-service';
import { FileEditorUIService } from '../file-editor-ui-service';

/**
 * Opens a file with the system's default application.
 *
 * SECURITY NOTE: This action requires user approval because opening files
 * can execute arbitrary code (e.g., .app, .exe, .sh, .command files).
 * Only open files from trusted sources.
 */
export class FileOpenTool {
  async execute(
    terminalService: TerminalService,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { file_path: filePath } = args;

    if (!filePath || typeof filePath !== 'string') {
      return this.createErrorResult('file_path is required');
    }

    try {
      const { windowId } = await ensureTerminalSessionForFileOps(terminalService, context);
      const absolutePath = resolveAbsoluteFilePath(normalizeInputPath(filePath), terminalService, windowId);
      assertPathAllowedForRead(terminalService, windowId, absolutePath);

      // Check if file exists
      if (!fs.existsSync(absolutePath)) {
        return this.createErrorResult(`File not found: ${absolutePath}`);
      }

      if (args.open_in_ide === true) {
        const ideResult = await FileEditorUIService.openInEditor({
          filePath: absolutePath,
          line: 1,
        });

        if (!ideResult.success) {
          return this.createErrorResult(
            ideResult.error || 'Failed to open file in a supported editor'
          );
        }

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
                  openedWith: ideResult.displayName || ideResult.ide || 'editor',
                  extension: ext || '(none)',
                },
                null,
                2
              ),
            },
          ],
          isError: false,
          _meta: {
            action: 'file_open',
            filePath: absolutePath,
            openedInIDE: ideResult.ide,
          },
        };
      }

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
