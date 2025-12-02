import { inject } from 'tsyringe';

import { CallToolResult } from '@aglit-ai/types';

import { JsDebugService } from '../../../core/js-debug-service';
import { sanitizeStreamId } from '../../../live-stream/stream-snapshot-service';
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

    const rawStreamId =
      args.streamId ||
      args.terminalId ||
      context?.terminalId ||
      (context?.sessionId && context?.terminalId
        ? `${context.sessionId}:terminal:${context.terminalId}`
        : context?.sessionId
          ? `${context.sessionId}:terminal:default`
          : '');

    const streamId =
      typeof rawStreamId === 'string' && rawStreamId.trim().length > 0
        ? sanitizeStreamId(rawStreamId.trim())
        : '';

    return { agentId, sessionId, streamId };
  }

  protected createTextResult(text: string): CallToolResult {
    return {
      content: [{ type: 'text', text }],
      isError: false,
      _meta: { toolName: this.name },
    };
  }
}
