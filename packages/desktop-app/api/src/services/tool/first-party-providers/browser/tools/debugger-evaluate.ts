import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Evaluate a JavaScript expression in the debugger context
 */
@singleton()
export class DebuggerEvaluateTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser-debugger_evaluate';
  }

  get name(): string {
    return 'p1_browser-debugger_evaluate';
  }

  get description(): string {
    return [
      'Evaluate a JavaScript expression in the current debugging context.',
      '',
      'When paused at a breakpoint:',
      "- Provide a callFrameId to evaluate in that frame's scope",
      '- Without callFrameId, evaluates in the topmost frame',
      '',
      'When not paused:',
      '- Evaluates in the global context',
      '',
      'Examples:',
      '- "myVariable" - Get a variable value',
      '- "myObj.property" - Access object properties',
      '- "myArray.length" - Get array length',
      '- "JSON.stringify(data)" - Serialize an object',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Evaluate JS expression in debug context';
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
        expression: {
          type: 'string',
          description: 'JavaScript expression to evaluate',
        },
        callFrameId: {
          type: 'string',
          description:
            'Frame ID from get_call_stack to evaluate in (uses topmost frame if not specified)',
        },
      },
      required: ['expression'],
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

    if (!args.expression) {
      return {
        result: {
          content: [{ type: 'text', text: 'expression is required' }],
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

    // If paused and no callFrameId provided, use topmost frame
    let callFrameId = args.callFrameId;
    const debuggerState = this.browserService.getDebuggerSessionState(internalSessionId);
    if (debuggerState?.isPaused && !callFrameId) {
      callFrameId = debuggerState.callStack?.[0]?.callFrameId;
    }

    const evalResult = await this.browserService.debuggerEvaluate(
      internalSessionId,
      args.expression,
      callFrameId
    );

    if (!evalResult) {
      return {
        result: {
          content: [{ type: 'text', text: 'Failed to evaluate expression.' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    // Check for exception
    if (evalResult.exceptionDetails) {
      const errorText =
        evalResult.exceptionDetails.exception?.description ||
        evalResult.exceptionDetails.text ||
        'Unknown error';
      return {
        result: {
          content: [
            {
              type: 'text',
              text: `❌ Error evaluating "${args.expression}":\n\n${errorText}`,
            },
          ],
          isError: true,
          _meta: {
            windowId,
            action: 'debugger_evaluate',
            expression: args.expression,
            error: true,
          },
        },
        skipAutomaticCapture: true,
      };
    }

    // Format result
    const resultValue = evalResult.result;
    const formattedValue = this.formatResult(resultValue);

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: [
            `Expression: ${args.expression}`,
            '',
            `Result (${resultValue.type}):`,
            formattedValue,
          ].join('\n'),
        },
      ],
      isError: false,
      _meta: {
        windowId,
        action: 'debugger_evaluate',
        expression: args.expression,
        resultType: resultValue.type,
        objectId: resultValue.objectId,
      },
      metadata: {
        expression: args.expression,
        result: {
          type: resultValue.type,
          subtype: resultValue.subtype,
          value: resultValue.value,
          description: resultValue.description,
          objectId: resultValue.objectId,
        },
      },
    };

    return { result, skipAutomaticCapture: true };
  }

  private formatResult(result: any): string {
    if (!result) return 'undefined';
    if (result.type === 'undefined') return 'undefined';
    if (result.type === 'string') return JSON.stringify(result.value);
    if (result.type === 'number' || result.type === 'boolean') return String(result.value);
    if (result.type === 'symbol') return result.description || 'Symbol';
    if (result.type === 'function') return result.description || 'function';
    if (result.type === 'object') {
      if (result.subtype === 'null') return 'null';
      if (result.subtype === 'array') {
        if (result.preview) {
          const items = result.preview.properties || [];
          const values = items.slice(0, 5).map((p: any) => p.value);
          const more = items.length > 5 ? ', ...' : '';
          return `[${values.join(', ')}${more}]`;
        }
        return result.description || 'Array';
      }
      if (result.preview) {
        const entries = result.preview.properties || [];
        const props = entries.slice(0, 5).map((p: any) => `${p.name}: ${p.value}`);
        const more = entries.length > 5 ? ', ...' : '';
        return `{\n  ${props.join(',\n  ')}${more}\n}`;
      }
      return result.description || result.className || 'Object';
    }
    return String(result.value ?? result.description ?? 'unknown');
  }
}
