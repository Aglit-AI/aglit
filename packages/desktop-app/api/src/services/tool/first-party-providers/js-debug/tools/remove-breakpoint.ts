import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';

import { JsDebugService } from '../../../../core/js-debug-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseJsDebugTool } from '../base-js-debug-tool';

export class RemoveJsDebugBreakpointTool extends BaseJsDebugTool {
  constructor(jsDebugService: JsDebugService) {
    super(jsDebugService);
  }

  get id(): string {
    return 'p1_code-debugger_remove_breakpoint';
  }

  get description(): string {
    return 'Remove a breakpoint from the js-debug session using its breakpointId.';
  }

  get inputSchema(): ExtendedJSONSchema {
    return {
      type: 'object',
      required: ['breakpointId'],
      properties: {
        breakpointId: {
          type: 'string',
          description: 'Breakpoint identifier returned by the add breakpoint tool.',
        },
      },
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { agentId, sessionId } = this.resolveContext(args, context);
    const breakpointId = typeof args.breakpointId === 'string' ? args.breakpointId.trim() : '';
    if (!breakpointId) {
      throw new Error('breakpointId is required');
    }

    const removed = await this.jsDebugService.removeBreakpoint({
      agentId,
      sessionId,
      breakpointId,
    });

    if (!removed) {
      throw new Error(`Breakpoint ${breakpointId} was not found.`);
    }

    return this.createTextResult(`Removed breakpoint ${breakpointId}.`);
  }
}
