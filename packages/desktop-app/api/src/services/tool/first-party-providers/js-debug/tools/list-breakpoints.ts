import { CallToolResult } from '@aglit-ai/types';

import { JsDebugService } from '../../../../core/js-debug-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseJsDebugTool } from '../base-js-debug-tool';

export class ListJsDebugBreakpointsTool extends BaseJsDebugTool {
  constructor(jsDebugService: JsDebugService) {
    super(jsDebugService);
  }

  get id(): string {
    return 'p1_code-debugger_list_breakpoints';
  }

  get description(): string {
    return 'List currently registered js-debug breakpoints.';
  }

  get inputSchema() {
    return { type: 'object', properties: {} };
  }

  async execute(
    _args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { agentId, sessionId } = this.resolveContext({}, context);
    const breakpoints = await this.jsDebugService.listBreakpoints(agentId, sessionId);
    if (!breakpoints.length) {
      return this.createTextResult('No breakpoints are currently registered.');
    }

    const lines = breakpoints.map(
      bp =>
        `${bp.breakpointId}: ${bp.url}:${bp.lineNumber}${bp.columnNumber ? `:${bp.columnNumber}` : ''}`
    );
    return this.createTextResult(lines.join('\n'));
  }
}
