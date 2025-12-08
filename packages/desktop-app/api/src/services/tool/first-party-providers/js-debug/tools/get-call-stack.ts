import { CallToolResult } from '@aglit-ai/types';

import { JsDebugService } from '../../../../core/js-debug-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseJsDebugTool } from '../base-js-debug-tool';

export class GetJsDebugCallStackTool extends BaseJsDebugTool {
  constructor(jsDebugService: JsDebugService) {
    super(jsDebugService);
  }

  get id(): string {
    return 'p1_code-debugger_get_call_stack';
  }

  get description(): string {
    return 'Fetch the most recent paused call stack from the js-debug session.';
  }

  get inputSchema() {
    return { type: 'object', properties: {} };
  }

  async execute(
    _args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { agentId, sessionId } = this.resolveContext({}, context);
    const frames = this.jsDebugService.getCallStack(agentId, sessionId);

    if (!frames.length) {
      return this.createTextResult('No call stack is available. The debugger may not be paused.');
    }

    const formatted = frames
      .map(
        frame => `${frame.functionName} (${frame.url}:${frame.lineNumber}:${frame.columnNumber})`
      )
      .join('\n');

    // Use the first frame's URL/file path as windowId for stream correlation
    const filePath = frames[0]?.url || 'js-debug';
    return {
      content: [{ type: 'text', text: formatted }],
      isError: false,
      _meta: {
        toolName: this.name,
        windowId: filePath,
        appId: 'file',
        result: frames,
      },
    };
  }
}
