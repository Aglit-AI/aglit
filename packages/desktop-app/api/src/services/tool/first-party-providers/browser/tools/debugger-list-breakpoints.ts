import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * List all active breakpoints in the debugger session
 */
@singleton()
export class DebuggerListBreakpointsTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser-debugger_list_breakpoints';
  }

  get name(): string {
    return 'p1_browser-debugger_list_breakpoints';
  }

  get description(): string {
    return [
      'List all active breakpoints in the current debugging session.',
      '',
      'Returns breakpoint IDs, locations, and any conditions.',
      'Use the breakpointId with p1_browser-debugger_remove_breakpoint to remove them.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'List all active breakpoints';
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

    const breakpoints = this.browserService.getDebuggerBreakpoints(internalSessionId);

    if (breakpoints.length === 0) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'No breakpoints set. Use p1_browser-debugger_add_breakpoint to add one.',
          },
        ],
        isError: false,
        _meta: { windowId, action: 'debugger_list_breakpoints', count: 0 },
      };
      return { result, skipAutomaticCapture: true };
    }

    const breakpointLines = breakpoints.map(bp => {
      const condition = bp.condition ? ` [condition: ${bp.condition}]` : '';
      const column = bp.columnNumber !== undefined ? `:${bp.columnNumber}` : '';
      return `• ${bp.breakpointId}: ${bp.url}:${bp.lineNumber}${column}${condition}`;
    });

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: [`${breakpoints.length} breakpoint(s) set:`, '', ...breakpointLines].join('\n'),
        },
      ],
      isError: false,
      _meta: {
        windowId,
        action: 'debugger_list_breakpoints',
        count: breakpoints.length,
      },
      metadata: {
        breakpoints: breakpoints.map(bp => ({
          breakpointId: bp.breakpointId,
          url: bp.url,
          lineNumber: bp.lineNumber,
          columnNumber: bp.columnNumber,
          condition: bp.condition,
        })),
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
