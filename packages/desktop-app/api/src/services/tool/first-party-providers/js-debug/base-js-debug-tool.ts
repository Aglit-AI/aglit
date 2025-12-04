import { inject } from 'tsyringe';

import { CallToolResult } from '@aglit-ai/types';

import { JsDebugService } from '../../../core/js-debug-service';
import { deriveTerminalStreamId } from '../../../provider/support/tool-event-service';
import { ToolExecutionContext } from '../../tool-provider-types';
import { BaseTool } from '../base-tool';

export interface JsDebugToolContext {
  agentId: string;
  sessionId: string;
  streamId: string;
}

export abstract class BaseJsDebugTool extends BaseTool {
  protected constructor(@inject(JsDebugService) protected readonly jsDebugService: JsDebugService) {
    super();
  }

  protected resolveContext(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): JsDebugToolContext {
    const agentId = (args.agentId || context?.agentId)?.trim();
    const sessionId = (args.sessionId || context?.sessionId)?.trim();
    if (!agentId || !sessionId) {
      throw new Error('agentId and sessionId are required for js-debug tools');
    }

    let streamId: string | undefined;
    if (typeof args.streamId === 'string' && args.streamId.trim().length > 0) {
      streamId = args.streamId.trim();
    } else if (sessionId) {
      const terminalSource =
        (typeof args.terminalId === 'string' && args.terminalId.trim().length > 0
          ? args.terminalId.trim()
          : undefined) ??
        (typeof context?.terminalId === 'string' && context.terminalId.trim().length > 0
          ? context.terminalId.trim()
          : undefined) ??
        'default';
      streamId = deriveTerminalStreamId(sessionId, terminalSource);
    }

    return { agentId, sessionId, streamId: streamId ?? '' };
  }

  protected createTextResult(text: string): CallToolResult {
    return {
      content: [{ type: 'text', text }],
      isError: false,
      _meta: { toolName: this.name },
    };
  }
}
