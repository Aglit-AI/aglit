import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Step over to the next statement
 */
@singleton()
export class DebuggerStepOverTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser-debugger_step_over';
  }

  get name(): string {
    return 'p1_browser-debugger_step_over';
  }

  get description(): string {
    return [
      'Step to the next statement without entering function calls.',
      '',
      'This executes the current line and pauses at the next line.',
      'If the current line contains a function call, the function',
      'executes completely without pausing inside it.',
      '',
      'Use step_into if you want to enter function calls.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Step over to next line (when paused)';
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
              text: 'The debugger is not paused. Step commands only work when paused.',
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const success = await this.browserService.debuggerStepOver(internalSessionId);

    if (!success) {
      return {
        result: {
          content: [{ type: 'text', text: 'Failed to step over.' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    // Wait briefly for the debugger to pause again
    await new Promise(resolve => setTimeout(resolve, 100));

    const newState = this.browserService.getDebuggerStateSnapshot(internalSessionId);

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: newState?.isPaused
            ? `⏭️ Stepped over. Now at: ${newState.pausedAt?.functionName || 'anonymous'}:${newState.pausedAt?.lineNumber}`
            : '⏭️ Stepped over. Execution continued.',
        },
      ],
      isError: false,
      _meta: {
        windowId,
        action: 'debugger_step',
        stepType: 'over',
        debugState: newState,
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
