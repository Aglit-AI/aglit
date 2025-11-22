import { CallToolResult } from '@aglit-ai/types';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

export class StartCaptureTool extends BaseBrowserTool {
  get id(): string {
    return 'p1_browser_start_capture';
  }

  get name(): string {
    return 'p1_browser_start_capture';
  }

  get description(): string {
    return 'Begin a manual browser capture session. Call p1_browser_stop_capture when you want to save the artifacts (network requests, console logs, screenshot, trace).';
  }

  get shortDescription(): string {
    return 'Start collecting capture artifacts for the active browser session';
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
      },
    };
  }

  protected async executeWithBrowser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const { session } = this.resolveSession(args, context, { required: true });
    if (!session) {
      throw new Error('No active browser session found. Run p1_browser_navigate first.');
    }

    await this.browserService.startManualCaptureSession(session.sessionId);

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `Manual capture started for session ${session.sessionId}. Run p1_browser_stop_capture when you're ready to save the artifacts.`,
        },
      ],
      isError: false,
      _meta: {
        sessionId: session.sessionId,
        browserId: session.browserId,
        action: 'start_capture',
      },
    };

    return {
      result,
      sessionId: session.sessionId,
    };
  }
}
