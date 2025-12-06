import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';

import { JsDebugService } from '../../../../core/js-debug-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseJsDebugTool } from '../base-js-debug-tool';

type StepKind = 'next' | 'in' | 'out';

export class StepJsDebugTool extends BaseJsDebugTool {
  constructor(jsDebugService: JsDebugService) {
    super(jsDebugService);
  }

  get id(): string {
    return 'p1_code-debugger_step';
  }

  get description(): string {
    return 'Step over, into, or out of the current statement in js-debug.';
  }

  get inputSchema(): ExtendedJSONSchema {
    return {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['next', 'in', 'out'],
          description: 'Step mode: next (over), in, or out.',
          default: 'next',
        },
      },
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { agentId, sessionId } = this.resolveContext(args, context);
    const mode = (typeof args.mode === 'string' ? args.mode : 'next') as StepKind;
    await this.jsDebugService.step(agentId, sessionId, mode);
    return this.createTextResult(`Stepped ${mode}.`);
  }
}
