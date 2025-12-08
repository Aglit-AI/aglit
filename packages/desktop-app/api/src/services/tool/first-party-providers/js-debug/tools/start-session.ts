import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';

import { JsDebugService } from '../../../../core/js-debug-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseJsDebugTool } from '../base-js-debug-tool';

const DEFAULT_INSPECT_PORT = 9229;

export class StartJsDebugSessionTool extends BaseJsDebugTool {
  constructor(jsDebugService: JsDebugService) {
    super(jsDebugService);
  }

  get id(): string {
    return 'p1_code-debugger_start_session';
  }

  get description(): string {
    return 'Start a js-debug adapter session and receive setup instructions for Node debugging.';
  }

  get inputSchema(): ExtendedJSONSchema {
    return {
      type: 'object',
      properties: {
        inspectPort: {
          type: 'number',
          description: 'Node.js inspector port to use for debugging (default 9229).',
        },
        streamId: {
          type: 'string',
          description:
            'Target stream ID for annotations (defaults to derived terminal stream). Use this if multiple terminals are active.',
        },
        windowId: {
          type: 'string',
          description: 'Optional terminal identifier to bind annotations to a specific stream.',
        },
      },
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { agentId, sessionId, streamId } = this.resolveContext(args, context);
    const inspectPort =
      typeof args.inspectPort === 'number' ? args.inspectPort : DEFAULT_INSPECT_PORT;

    await this.jsDebugService.ensureSession({ agentId, sessionId, streamId });
    if (streamId) {
      await this.jsDebugService.markDebuggerEnabled(agentId, sessionId, streamId);
    }

    const attachCommand = `Call tool p1_code-debugger_attach with inspectPort=${inspectPort}`;
    const sampleNodeCommand = `node --inspect-brk=${inspectPort} your-app.js`;

    const instructions = [
      `Started js-debug adapter for session ${sessionId}.`,
      '',
      'Next steps:',
      `1. Launch your Node process with inspector enabled, e.g.:\n   ${sampleNodeCommand}`,
      `2. Once the process is waiting on the debugger, call p1_code-debugger_attach with:\n   ${attachCommand}`,
      '3. Set breakpoints with p1_code-debugger_add_breakpoint and resume execution with p1_code-debugger_resume.',
    ];

    if (!streamId) {
      instructions.push(
        '',
        'Tip: pass `windowId` or `streamId` so debugger annotations appear in the correct stream.'
      );
    }

    return {
      content: [{ type: 'text', text: instructions.join('\n') }],
      isError: false,
      _meta: {
        toolName: this.name,
        windowId: streamId || 'js-debug',
        appId: 'file',
        result: { inspectPort },
      },
    };
  }
}
