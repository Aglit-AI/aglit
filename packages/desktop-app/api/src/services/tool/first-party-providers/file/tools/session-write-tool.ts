import { getCodexNativeIoService } from '../../../../provider/codex-native-io-service';
import { CallToolResult } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';

import { ToolExecutionContext } from '../../../tool-provider-types';
import {
  buildSessionPath,
  canonicalizeFileAccessPath,
  createTextAssetEventMetadata,
  ensureParentDirectoryExists,
  inferTextFormatFromPath,
} from '../file-tool-service';

interface SessionWriteArgs {
  file_path: string;
  content: string;
}

/**
 * Writes files exclusively within the session folder.
 * Marked as auto-executable (no approval) since writes are sandboxed to the session directory.
 */
export class SessionWriteTool {
  get name(): string {
    return 'p1_file_session_write';
  }

  get id(): string {
    return 'p1_file_session_write';
  }

  private validateArgs(args: any): asserts args is SessionWriteArgs {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
    }
    if (typeof args.file_path !== 'string' || !args.file_path.trim()) {
      throw new Error('file_path is required and must be a non-empty string.');
    }
    if (typeof args.content !== 'string') {
      throw new Error('content is required and must be a string.');
    }
  }

  async execute(
    _terminalService: unknown,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const executionId = `session-write-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    console.log(
      `✍️ [SessionWriteTool:${executionId}] Starting session write for ${args?.file_path}`
    );

    try {
      this.validateArgs(args);

      const employeeId = context?.employeeId;
      const sessionId = context?.sessionId;

      if (!employeeId || !sessionId) {
        throw new Error(
          'session_write requires both employeeId and sessionId in context. ' +
            'This tool can only be used within an active chat session.'
        );
      }

      // Build the session directory path
      const sessionDir = buildSessionPath(employeeId, sessionId);

      // Reject absolute paths — file_path must be relative to the session folder
      const filePath = args.file_path.trim();
      if (path.isAbsolute(filePath)) {
        throw new Error(
          'file_path must be relative to the session folder. ' +
            `Received absolute path: ${filePath}`
        );
      }

      // Resolve the target path within the session directory
      const absolutePath = path.resolve(sessionDir, filePath);

      // Validate the resolved path is still within the session directory (prevent traversal)
      const relative = path.relative(canonicalizeFileAccessPath(sessionDir), canonicalizeFileAccessPath(absolutePath));
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        throw new Error(
          'file_path must resolve to a location within the session folder. ' +
            `Path "${filePath}" resolves outside the session directory.`
        );
      }

      // Check if target is a directory
      if (fs.existsSync(absolutePath)) {
        const stats = fs.statSync(absolutePath);
        if (stats.isDirectory()) {
          throw new Error(`Cannot write to directory: ${absolutePath}`);
        }
      }

      await ensureParentDirectoryExists(absolutePath);

      const content = args.content;
      const existing = fs.existsSync(absolutePath);

      await getCodexNativeIoService().writeFile(absolutePath, Buffer.from(content, 'utf8'));
      const bytesWritten = Buffer.byteLength(content, 'utf8');
      const formatHint = inferTextFormatFromPath(absolutePath);
      const statusLine = existing
        ? `Overwrote session file (${bytesWritten} bytes)`
        : `Created session file (${bytesWritten} bytes)`;

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `✅ ${statusLine} at \`${absolutePath}\``,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          filePath: absolutePath,
          action: 'session_write',
          assetEvent: createTextAssetEventMetadata({
            filePath: absolutePath,
            message: statusLine,
            content,
            format: formatHint,
            metadata: {
              operation: 'session_write',
              bytesWritten,
              existedBefore: existing,
            },
          }),
        },
      };

      console.log(
        `✅ [SessionWriteTool:${executionId}] Wrote ${bytesWritten} bytes to ${absolutePath}`
      );

      return result;
    } catch (error: any) {
      console.error(`❌ [SessionWriteTool:${executionId}] Failed`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Failed to write session file: ${error?.message ?? String(error)}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'session_write',
          error: error?.message ?? String(error),
        },
      };
    }
  }
}
