import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Step out of the current function
 */
@singleton()
export class DebuggerStepOutTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser-debugger_step_out';
  }

  get name(): string {
    return 'p1_browser-debugger_step_out';
  }

  get description(): string {
    return [
      'Step out of the current function and pause at the caller.',
      '',
      'Execution will continue until the current function returns,',
      'then pause at the line that called this function.',
      '',
      'Useful when you accidentally stepped into a function or',
      'have finished debugging inside a function.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Step out of current function (when paused)';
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

    const success = await this.browserService.debuggerStepOut(internalSessionId);

    if (!success) {
      return {
        result: {
          content: [{ type: 'text', text: 'Failed to step out.' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    await new Promise(resolve => setTimeout(resolve, 100));

    const newState = this.browserService.getDebuggerStateSnapshot(internalSessionId);

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: newState?.isPaused
            ? `⬆️ Stepped out. Now at: ${newState.pausedAt?.functionName || 'anonymous'}:${newState.pausedAt?.lineNumber}`
            : '⬆️ Stepped out. Execution continued.',
        },
      ],
      isError: false,
      _meta: {
        windowId,
        action: 'debugger_step',
        stepType: 'out',
        debugState: newState,
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
