import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Get the current call stack when paused
 */
@singleton()
export class DebuggerGetCallStackTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser-debugger_get_call_stack';
  }

  get name(): string {
    return 'p1_browser-debugger_get_call_stack';
  }

  get description(): string {
    return [
      'Get the current call stack when execution is paused.',
      '',
      'Shows all the functions that were called to get to the current point,',
      'with the most recent call at the top.',
      '',
      'Each frame includes:',
      '- callFrameId: Use with evaluate or restart_frame',
      '- functionName: Name of the function',
      '- url: Script file',
      '- lineNumber/columnNumber: Location in the code',
      '- scopeChain: Available scopes for variable inspection',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'View call stack (when paused)';
  }

  get categories(): string[] {
    return ['Browser', 'Debug'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    return true;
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
              text: 'The debugger is not paused. Call stack is only available when execution is paused.',
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const callStack = debuggerState.callStack;
    if (!callStack || callStack.length === 0) {
      return {
        result: {
          content: [{ type: 'text', text: 'No call stack available.' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    // Format call stack
    const frameLines = callStack.map((frame, index) => {
      const indicator = index === 0 ? '▶' : ' ';
      const scopes = frame.scopeChain?.length || 0;
      return [
        `${indicator} #${index} ${frame.functionName || '(anonymous)'}`,
        `     ${frame.url}:${frame.lineNumber}:${frame.columnNumber}`,
        `     frameId: ${frame.callFrameId} | ${scopes} scope(s)`,
      ].join('\n');
    });

    const pauseInfo = debuggerState.pauseReason ? `Paused: ${debuggerState.pauseReason}` : 'Paused';

    const exceptionInfo = debuggerState.exception
      ? `\nException: ${debuggerState.exception.text}`
      : '';

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: [
            pauseInfo + exceptionInfo,
            '',
            `Call Stack (${callStack.length} frames):`,
            '',
            ...frameLines,
            '',
            'Use the frameId with:',
            '• p1_browser-debugger_evaluate - Evaluate in that frame',
            '• p1_browser-debugger_get_scope_variables - Get variables',
            '• p1_browser-debugger_restart_frame - Restart from frame',
          ].join('\n'),
        },
      ],
      isError: false,
      _meta: {
        windowId,
        action: 'debugger_get_call_stack',
        frameCount: callStack.length,
        pauseReason: debuggerState.pauseReason,
      },
      metadata: {
        callStack: callStack.map(f => ({
          callFrameId: f.callFrameId,
          functionName: f.functionName,
          url: f.url,
          lineNumber: f.lineNumber,
          columnNumber: f.columnNumber,
        })),
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
