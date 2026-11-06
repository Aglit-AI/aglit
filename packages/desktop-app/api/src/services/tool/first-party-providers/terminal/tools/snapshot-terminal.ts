import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import * as fs from 'fs';
import * as path from 'path';

import type { CallToolResult } from '@aglit-ai/types';

import { PathManager } from '../../../../../utils/path-manager';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { createTerminalSnapshotProofImage } from '../terminal-proof-image-service';

export class SnapshotTerminalTool {
  async execute(
    terminalService: TerminalService,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const employeeId = context?.employeeId?.trim();
    const sessionId = context?.sessionId?.trim();
    const executionId = context?.id?.trim();
    if (!employeeId || !sessionId || !executionId) {
      return {
        content: [
          {
            type: 'text',
            text: 'Terminal snapshot requires agent, session, and execution context.',
          },
        ],
        isError: true,
      };
    }

    const requestedWindowId =
      typeof args.windowId === 'string' || typeof args.windowId === 'number'
        ? String(args.windowId).trim()
        : '';
    const windowId = requestedWindowId || terminalService.getTerminalIds(sessionId).at(-1) || '';
    if (!windowId || !terminalService.getSession(windowId)) {
      return {
        content: [
          {
            type: 'text',
            text: 'No matching terminal was found. Open a terminal or provide windowId.',
          },
        ],
        isError: true,
      };
    }

    const lastLines =
      typeof args.lastLines === 'number' && Number.isFinite(args.lastLines)
        ? Math.max(1, Math.min(50, Math.floor(args.lastLines)))
        : 24;
    // New proof producers must persist into the authenticated agent/session namespace.
    // Shared top-level session storage remains readable for legacy history, but cannot
    // mint proof that satisfies a new todo completion.
    const sessionPath = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    const snapshot = await createTerminalSnapshotProofImage({
      sessionPath,
      employeeId,
      sessionId,
      windowId,
      executionId,
      content: terminalService.getTerminalBacklog(windowId),
      lastLines,
      title: typeof args.title === 'string' ? args.title : undefined,
    });

    return {
      content: [
        {
          type: 'text',
          text: `Captured terminal proof snapshot (${snapshot.lineCount} lines): ${snapshot.sessionAssetUri}`,
        },
        {
          type: 'resource_link',
          uri: snapshot.sessionAssetUri,
          name: 'Terminal proof snapshot',
          mimeType: 'image/png',
        },
      ],
      isError: false,
      _meta: {
        action: 'snapshot',
        windowId,
        screenshotPath: snapshot.sessionAssetUri,
        sessionAssetUri: snapshot.sessionAssetUri,
        localPath: snapshot.localPath,
        proofFramePath: snapshot.sessionAssetUri,
        lineCount: snapshot.lineCount,
      },
    };
  }
}
