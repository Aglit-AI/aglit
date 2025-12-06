import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';

import { JsDebugService } from '../../../../core/js-debug-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseJsDebugTool } from '../base-js-debug-tool';

export class AttachJsDebugTool extends BaseJsDebugTool {
  constructor(jsDebugService: JsDebugService) {
    super(jsDebugService);
  }

  get id(): string {
    return 'p1_code-debugger_attach';
  }

  get description(): string {
    return 'Attach the js-debug adapter to a running Node.js inspector target.';
  }

  get inputSchema(): ExtendedJSONSchema {
    return {
      type: 'object',
      required: ['inspectPort'],
      properties: {
        inspectPort: {
          type: 'number',
          description: 'Inspector port exposed by the Node.js process (default 9229).',
        },
        host: {
          type: 'string',
          description: 'Inspector host (defaults to 127.0.0.1).',
        },
        localRoot: {
          type: 'string',
          description: 'Local project root for source mapping.',
        },
        remoteRoot: {
          type: 'string',
          description: 'Remote project root if debugging inside containers.',
        },
      },
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { agentId, sessionId } = this.resolveContext(args, context);
    const port = Number(args.inspectPort);
    if (!Number.isFinite(port) || port <= 0) {
      throw new Error('inspectPort must be a positive number');
    }

    await this.jsDebugService.attach(agentId, sessionId, {
      port,
      address:
        typeof args.host === 'string' && args.host.trim().length > 0 ? args.host.trim() : undefined,
      localRoot:
        typeof args.localRoot === 'string' && args.localRoot.trim().length > 0
          ? args.localRoot.trim()
          : undefined,
      remoteRoot:
        typeof args.remoteRoot === 'string' && args.remoteRoot.trim().length > 0
          ? args.remoteRoot.trim()
          : undefined,
    });

    return this.createTextResult(
      `Attached js-debug session to inspector ${args.host ?? '127.0.0.1'}:${port}.` +
        '\nUse breakpoint tools to control execution when the process pauses.'
    );
  }
}
