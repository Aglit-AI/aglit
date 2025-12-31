import type { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';

const MAX_WAIT_SECONDS = 30; // 30 seconds max per invocation
const DEFAULT_WAIT_SECONDS = 5;

export class WaitTool extends BaseTool {
  get id(): string {
    return 'p1_system_wait';
  }

  get description(): string {
    return `Pause execution for 1-${MAX_WAIT_SECONDS} seconds. Chain multiple calls for longer waits.`;
  }

  get shortDescription(): string {
    return 'Pause execution for a specified duration.';
  }

  get categories(): string[] {
    return ['System'];
  }

  get autoExecute(): boolean {
    return true;
  }

  async execute(
    args: Record<string, unknown>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const requestedSeconds = Number(args.seconds);
    const hasExplicitSeconds = !isNaN(requestedSeconds);
    let seconds = requestedSeconds;

    if (hasExplicitSeconds && requestedSeconds > MAX_WAIT_SECONDS) {
      return this.createErrorResult(
        `System wait can only pause for up to ${MAX_WAIT_SECONDS} seconds per call. Requested ${requestedSeconds} seconds. Run the wait tool again if you need more time.`,
        {
          windowId: 'system',
          requestedSeconds,
          maxWaitSeconds: MAX_WAIT_SECONDS,
        }
      );
    }

    if (isNaN(seconds) || seconds < 1) {
      seconds = DEFAULT_WAIT_SECONDS;
    }

    const reason =
      typeof args.x_aglit_tool_reason === 'string' ? args.x_aglit_tool_reason.trim() : undefined;

    const startTime = Date.now();

    // Perform the wait
    await new Promise(resolve => setTimeout(resolve, seconds * 1000));

    const actualWaitMs = Date.now() - startTime;
    const actualWaitSeconds = (actualWaitMs / 1000).toFixed(2);

    const message = reason
      ? `Waited ${actualWaitSeconds} seconds. Reason: ${reason}`
      : `Waited ${actualWaitSeconds} seconds.`;

    return this.createSuccessResult(
      {
        requestedSeconds: hasExplicitSeconds ? requestedSeconds : seconds,
        effectiveSeconds: seconds,
        actualSeconds: parseFloat(actualWaitSeconds),
        reason: reason || null,
      },
      'system',
      message
    );
  }
}
