import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Add a breakpoint in the debugger session
 */
@singleton()
export class DebuggerAddBreakpointTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_debugger_add_breakpoint';
  }

  get name(): string {
    return 'p1_browser_debugger_add_breakpoint';
  }

  get description(): string {
    return [
      'Add a breakpoint at a specific location in a JavaScript file.',
      '',
      'You can set a breakpoint by:',
      '1. URL + line number (works across page reloads)',
      '2. Script ID + line number (more precise, but only for current session)',
      '',
      'When execution reaches the breakpoint, it will pause and you can:',
      '- Inspect variables with p1_browser_debugger_get_scope_variables',
      '- View call stack with p1_browser_debugger_get_call_stack',
      '- Evaluate expressions with p1_browser_debugger_evaluate',
      '- Step through code with step_over/step_into/step_out',
      '',
      'Conditional breakpoints: Use the condition parameter to only pause',
      'when a JavaScript expression evaluates to true.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Set a breakpoint at a line number';
  }

  get categories(): string[] {
    return ['Browser', 'Debug'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    return true; // Setting breakpoints is safe
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        browserId: {
          type: 'string',
          description: 'Browser instance identifier',
        },
        url: {
          type: 'string',
          description:
            'Script URL to set breakpoint in (use with lineNumber). Preferred for persistent breakpoints.',
        },
        urlRegex: {
          type: 'string',
          description:
            'Regex pattern to match script URLs (alternative to url). Useful for versioned files.',
        },
        scriptId: {
          type: 'string',
          description:
            'Script ID from list_scripts (alternative to url). More precise but session-specific.',
        },
        lineNumber: {
          type: 'number',
          description: 'Line number to set breakpoint on (0-indexed)',
        },
        columnNumber: {
          type: 'number',
          description: 'Column number for breakpoint (0-indexed, optional)',
        },
        condition: {
          type: 'string',
          description: 'JavaScript expression that must evaluate to true for breakpoint to trigger',
        },
      },
      required: ['lineNumber'],
    };
  }

  validateArgs(args: any): void {
    if (typeof args.lineNumber !== 'number') {
      throw new Error('lineNumber is required and must be a number');
    }
    if (!args.url && !args.urlRegex && !args.scriptId) {
      throw new Error('Either url, urlRegex, or scriptId is required');
    }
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

    const browserId = this.normalizeBrowserId(args.browserId ?? context?.browserId);
    const sessionId = this.browserService.resolveSessionIdForAgent(
      agentId,
      context?.sessionId,
      browserId
    );

    if (!sessionId) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: 'No active browser session found. Use p1_browser_navigate_with_debugger first.',
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const internalSessionId = this.browserService.getInternalSessionId(sessionId, browserId);
    if (!internalSessionId || !this.browserService.hasDebuggerSession(internalSessionId)) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: 'No debugger session found. Use p1_browser_navigate_with_debugger first.',
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    // Add the breakpoint
    const breakpoint = await this.browserService.addDebuggerBreakpoint(internalSessionId, {
      url: args.url,
      urlRegex: args.urlRegex,
      scriptId: args.scriptId,
      lineNumber: args.lineNumber,
      columnNumber: args.columnNumber,
      condition: args.condition,
    });

    if (!breakpoint) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Failed to set breakpoint at line ${args.lineNumber}. The line may not contain executable code, or the script may not be loaded.`,
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const location = args.url || args.urlRegex || `script:${args.scriptId}`;
    const conditionNote = args.condition ? ` (condition: ${args.condition})` : '';

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: [
            `✅ Breakpoint set successfully`,
            '',
            `ID: ${breakpoint.breakpointId}`,
            `Location: ${location}:${args.lineNumber}`,
            conditionNote ? `Condition: ${args.condition}` : '',
            '',
            'Execution will pause when this line is reached.',
            'Use p1_browser_debugger_list_breakpoints to see all breakpoints.',
            'Use p1_browser_debugger_remove_breakpoint to remove it.',
          ]
            .filter(Boolean)
            .join('\n'),
        },
      ],
      isError: false,
      _meta: {
        action: 'debugger_breakpoint_set',
        breakpointId: breakpoint.breakpointId,
        url: breakpoint.url,
        lineNumber: breakpoint.lineNumber,
        columnNumber: breakpoint.columnNumber,
        condition: breakpoint.condition,
      },
      metadata: {
        breakpointId: breakpoint.breakpointId,
        url: breakpoint.url,
        lineNumber: breakpoint.lineNumber,
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
