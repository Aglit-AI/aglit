import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Step into a function call
 */
@singleton()
export class DebuggerStepIntoTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser-debugger_step_into';
  }

  get name(): string {
    return 'p1_browser-debugger_step_into';
  }

  get description(): string {
    return [
      'Step into a function call to debug inside it.',
      '',
      'If the current line contains a function call, execution will',
      'pause at the first line inside that function.',
      '',
      'If there is no function call on the current line, this behaves',
      'like step_over and moves to the next line.',
      '',
      'Use step_out to exit the current function.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Step into function call (when paused)';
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

    const success = await this.browserService.debuggerStepInto(internalSessionId);

    if (!success) {
      return {
        result: {
          content: [{ type: 'text', text: 'Failed to step into.' }],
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
            ? `⬇️ Stepped into. Now at: ${newState.pausedAt?.functionName || 'anonymous'}:${newState.pausedAt?.lineNumber}`
            : '⬇️ Stepped into. Execution continued.',
        },
      ],
      isError: false,
      _meta: {
        windowId,
        action: 'debugger_step',
        stepType: 'into',
        debugState: newState,
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
