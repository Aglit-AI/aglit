import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Resume execution when paused at a breakpoint
 */
@singleton()
export class DebuggerResumeTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser-debugger_resume';
  }

  get name(): string {
    return 'p1_browser-debugger_resume';
  }

  get description(): string {
    return [
      'Resume JavaScript execution after being paused at a breakpoint.',
      '',
      'Execution will continue until:',
      '- Another breakpoint is hit',
      '- An exception occurs (if pause on exceptions is enabled)',
      '- The script completes',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Continue execution (when paused)';
  }

  get categories(): string[] {
    return ['Browser', 'Debug'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        windowId: {
          type: 'string',
          description: 'Browser instance identifier',
        },
      },
      required: [],
    };
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const agentId = args.agentId || context?.agentId;
    if (!agentId) {
      return {
        result: {
          content: [{ type: 'text', text: 'Agent ID is required' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const windowId = this.normalizeBrowserId(args.windowId ?? context?.windowId);
    const sessionId = this.browserService.resolveSessionIdForAgent(
      agentId,
      context?.sessionId,
      windowId
    );

    if (!sessionId) {
      return {
        result: {
          content: [{ type: 'text', text: 'No active browser session found.' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const internalSessionId = this.browserService.getInternalSessionId(sessionId, windowId);
    if (!internalSessionId || !this.browserService.hasDebuggerSession(internalSessionId)) {
      return {
        result: {
          content: [{ type: 'text', text: 'No debugger session found.' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const debuggerState = this.browserService.getDebuggerSessionState(internalSessionId);
    if (!debuggerState?.isPaused) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: 'The debugger is not paused. Resume is only available when execution is paused at a breakpoint.',
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const success = await this.browserService.debuggerResume(internalSessionId);

    if (!success) {
      return {
        result: {
          content: [{ type: 'text', text: 'Failed to resume execution.' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: '▶️ Execution resumed. The debugger will pause again at the next breakpoint or exception.',
        },
      ],
      isError: false,
      _meta: { windowId, action: 'debugger_resumed' },
    };

    return { result, skipAutomaticCapture: true };
  }
}
