import { CallToolResult } from '@aglit-ai/types';

import { JsDebugService } from '../../../../core/js-debug-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseJsDebugTool } from '../base-js-debug-tool';

export class ResumeJsDebugTool extends BaseJsDebugTool {
  constructor(jsDebugService: JsDebugService) {
    super(jsDebugService);
  }

  get id(): string {
    return 'p1_code-debugger_resume';
  }

  get description(): string {
    return 'Resume execution in the js-debug session after hitting a breakpoint.';
  }

  get inputSchema() {
    return { type: 'object', properties: {} };
  }

  async execute(
    _args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { agentId, sessionId } = this.resolveContext({}, context);
    await this.jsDebugService.resume(agentId, sessionId);
    return this.createTextResult(
      'Execution resumed. The debugger will pause at the next breakpoint.'
    );
  }
}
