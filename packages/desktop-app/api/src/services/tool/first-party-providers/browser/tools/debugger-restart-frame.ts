import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Restart execution from a specific call frame
 */
@singleton()
export class DebuggerRestartFrameTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser-debugger_restart_frame';
  }

  get name(): string {
    return 'p1_browser-debugger_restart_frame';
  }

  get description(): string {
    return [
      'Restart execution from a specific call frame.',
      '',
      'This allows you to re-execute a function from the beginning.',
      'Use p1_browser-debugger_get_call_stack to see available frame IDs.',
      '',
      'Note: This rewinds execution but does not restore variable values',
      'to their original state. Side effects (like API calls) that already',
      'happened will not be undone.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Restart from a call frame (when paused)';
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
        callFrameId: {
          type: 'string',
          description: 'Call frame ID from get_call_stack',
        },
      },
      required: ['callFrameId'],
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

    if (!args.callFrameId) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: 'callFrameId is required. Use p1_browser-debugger_get_call_stack to find frame IDs.',
            },
          ],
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
              text: 'The debugger is not paused. Restart frame only works when paused.',
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const success = await this.browserService.debuggerRestartFrame(
      internalSessionId,
      args.callFrameId
    );

    if (!success) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Failed to restart frame ${args.callFrameId}. The frame may not support restarting.`,
            },
          ],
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
            ? `🔄 Frame restarted. Now at: ${newState.pausedAt?.functionName || 'anonymous'}:${newState.pausedAt?.lineNumber}`
            : '🔄 Frame restarted.',
        },
      ],
      isError: false,
      _meta: {
        windowId,
        action: 'debugger_restart_frame',
        callFrameId: args.callFrameId,
        debugState: newState,
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
