import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';

import { JsDebugService } from '../../../../core/js-debug-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseJsDebugTool } from '../base-js-debug-tool';

export class EvaluateJsDebugExpressionTool extends BaseJsDebugTool {
  constructor(jsDebugService: JsDebugService) {
    super(jsDebugService);
  }

  get id(): string {
    return 'p1_code-debugger_evaluate';
  }

  get description(): string {
    return 'Evaluate a JavaScript expression in the current js-debug context.';
  }

  get inputSchema(): ExtendedJSONSchema {
    return {
      type: 'object',
      required: ['expression'],
      properties: {
        expression: {
          type: 'string',
          description: 'Expression to evaluate in the paused debugger context.',
        },
      },
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { agentId, sessionId } = this.resolveContext(args, context);
    const expression = typeof args.expression === 'string' ? args.expression.trim() : '';
    if (!expression) {
      throw new Error('expression is required');
    }

    const result = await this.jsDebugService.evaluate(agentId, sessionId, expression);
    const text = result?.result?.value ?? result?.result?.description ?? JSON.stringify(result);
    // Use the script URL/file path as windowId for stream correlation
    const filePath = result?.result?.objectId || expression;
    return {
      content: [{ type: 'text', text: String(text) }],
      isError: false,
      _meta: {
        toolName: this.name,
        windowId: filePath,
        appId: 'file',
        result,
      },
    };
  }
}
