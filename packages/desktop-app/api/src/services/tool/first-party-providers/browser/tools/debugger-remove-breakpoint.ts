import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Remove a breakpoint from the debugger session
 */
@singleton()
export class DebuggerRemoveBreakpointTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser-debugger_remove_breakpoint';
  }

  get name(): string {
    return 'p1_browser-debugger_remove_breakpoint';
  }

  get description(): string {
    return [
      'Remove a breakpoint by its ID.',
      '',
      'Use p1_browser-debugger_list_breakpoints to see all active breakpoints and their IDs.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Remove a breakpoint by ID';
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
        breakpointId: {
          type: 'string',
          description: 'Breakpoint ID from add_breakpoint or list_breakpoints',
        },
      },
      required: ['breakpointId'],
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

    if (!args.breakpointId) {
      return {
        result: {
          content: [{ type: 'text', text: 'breakpointId is required' }],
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

    const success = await this.browserService.removeDebuggerBreakpoint(
      internalSessionId,
      args.breakpointId
    );

    if (!success) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Failed to remove breakpoint ${args.breakpointId}. It may have already been removed.`,
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const remainingBreakpoints = this.browserService.getDebuggerBreakpoints(internalSessionId);

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `✅ Breakpoint ${args.breakpointId} removed. ${remainingBreakpoints.length} breakpoints remaining.`,
        },
      ],
      isError: false,
      _meta: {
        windowId,
        action: 'debugger_breakpoint_removed',
        breakpointId: args.breakpointId,
        remainingCount: remainingBreakpoints.length,
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
