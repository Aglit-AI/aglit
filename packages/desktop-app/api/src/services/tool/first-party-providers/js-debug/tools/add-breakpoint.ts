import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';

import { JsDebugService } from '../../../../core/js-debug-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseJsDebugTool } from '../base-js-debug-tool';

export class AddJsDebugBreakpointTool extends BaseJsDebugTool {
  constructor(jsDebugService: JsDebugService) {
    super(jsDebugService);
  }

  get id(): string {
    return 'p1_code-debugger_add_breakpoint';
  }

  get description(): string {
    return 'Add a breakpoint to a local file in a js-debug session.';
  }

  get inputSchema(): ExtendedJSONSchema {
    return {
      type: 'object',
      required: ['filePath', 'lineNumber'],
      properties: {
        filePath: {
          type: 'string',
          description: 'Absolute path to the source file where the breakpoint should be added.',
        },
        lineNumber: {
          type: 'number',
          description: '1-based line number for the breakpoint.',
        },
        columnNumber: {
          type: 'number',
          description: 'Optional column number for more precision.',
        },
        condition: {
          type: 'string',
          description: 'Optional breakpoint condition evaluated before pausing.',
        },
      },
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { agentId, sessionId } = this.resolveContext(args, context);
    const filePath = typeof args.filePath === 'string' ? args.filePath.trim() : '';
    if (!filePath) {
      throw new Error('filePath is required');
    }
    const lineNumber = Number(args.lineNumber);
    if (!Number.isFinite(lineNumber) || lineNumber <= 0) {
      throw new Error('lineNumber must be a positive number');
    }

    const result = await this.jsDebugService.addBreakpoint({
      agentId,
      sessionId,
      sourcePath: filePath,
      lineNumber,
      columnNumber: typeof args.columnNumber === 'number' ? args.columnNumber : undefined,
      condition:
        typeof args.condition === 'string' && args.condition.trim().length > 0
          ? args.condition.trim()
          : undefined,
    });

    const latest = result[result.length - 1];
    const message = latest
      ? `Breakpoint ${latest.breakpointId} set at ${latest.url}:${latest.lineNumber}.`
      : 'Breakpoint set.';

    return this.createTextResult(message);
  }
}
