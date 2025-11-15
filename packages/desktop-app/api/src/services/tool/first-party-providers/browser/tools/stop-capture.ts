import { CallToolResult } from '@aglit-ai/types';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

export class StopCaptureTool extends BaseBrowserTool {
  get id(): string {
    return '1p_browser_stop_capture';
  }

  get name(): string {
    return '1p_browser_stop_capture';
  }

  get description(): string {
    return 'Finish a manual browser capture session started with 1p_browser_start_capture and return the artifact paths (capture directory, console logs, user actions, network requests, trace). Use 1p_browser_visual_analysis when you also need a fresh screenshot.';
  }

  get shortDescription(): string {
    return 'Finish capture and surface artifact paths';
  }

  get categories(): string[] {
    return ['Browser', 'Capture'];
  }

  get providerId(): string {
    return 'system';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        browserId: {
          type: 'string',
          description:
            'Optional browser instance identifier. Defaults to the latest navigate session.',
        },
        url: {
          type: 'string',
          description:
            'Optional URL label used for capture naming (falls back to current page URL).',
        },
      },
    };
  }

  protected async executeWithBrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const { session } = this.resolveSession(args, context, { required: true });
    if (!session) {
      throw new Error('No active browser session found.');
    }

    try {
      const artifacts = await this.browserService.completeManualCaptureSession(
        session.sessionId,
        typeof args.url === 'string' && args.url.trim().length > 0 ? args.url.trim() : undefined
      );

      const lines: string[] = ['**Browser capture completed. Artifacts:**'];
      lines.push(`• Capture folder: ${artifacts.captureAssetPath ?? artifacts.capturePath}`);
      if (artifacts.consoleLogsAssetPath || artifacts.consoleLogsPath) {
        lines.push(
          `• Console logs: ${artifacts.consoleLogsAssetPath ?? artifacts.consoleLogsPath}`
        );
      }
      if (artifacts.userActionsAssetPath || artifacts.userActionsPath) {
        lines.push(
          `• User actions: ${artifacts.userActionsAssetPath ?? artifacts.userActionsPath}`
        );
      }
      if (artifacts.networkRequestsAssetPath || artifacts.networkRequestsPath) {
        lines.push(
          `• Network requests: ${artifacts.networkRequestsAssetPath ?? artifacts.networkRequestsPath}`
        );
      }
      if (artifacts.traceZipAssetPath || artifacts.traceZipPath) {
        lines.push(`• Trace ZIP: ${artifacts.traceZipAssetPath ?? artifacts.traceZipPath}`);
      }

      const content: CallToolResult['content'] = [
        {
          type: 'text',
          text: lines.join('\n'),
        },
      ];

      const addResourceLink = (name: string, uri?: string | null) => {
        if (!uri) {
          return;
        }
        content.push({
          type: 'resource_link',
          name,
          uri,
        });
      };

      addResourceLink('Capture Folder', artifacts.captureAssetPath ?? artifacts.capturePath);
      addResourceLink('Console Logs', artifacts.consoleLogsAssetPath ?? artifacts.consoleLogsPath);
      addResourceLink('User Actions', artifacts.userActionsAssetPath ?? artifacts.userActionsPath);
      addResourceLink(
        'Network Requests',
        artifacts.networkRequestsAssetPath ?? artifacts.networkRequestsPath
      );
      addResourceLink(
        'Trace ZIP',
        artifacts.traceZipAssetPath ?? artifacts.traceZipPath ?? undefined
      );

      const result: CallToolResult = {
        content,
        isError: false,
        _meta: {
          sessionId: session.sessionId,
          browserId: session.browserId,
          action: 'stop_capture',
          capture: artifacts,
        },
      };

      return {
        result,
        sessionId: session.sessionId,
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Manual capture has not been started yet.';
      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Failed to stop capture: ${message}`,
            },
          ],
          isError: true,
        },
        sessionId: session.sessionId,
      };
    }
  }
}
