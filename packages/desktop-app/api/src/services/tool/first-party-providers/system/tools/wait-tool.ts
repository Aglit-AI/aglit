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
    return `Pause execution for a specified number of seconds. Use this when you need to wait before proceeding (e.g., waiting for an external process, rate limiting, or giving time for a system to stabilize). Maximum wait time per call is ${MAX_WAIT_SECONDS} seconds—run the tool again if you need to wait longer.`;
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

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        seconds: {
          type: 'number',
          description: `Number of seconds to wait (1-${MAX_WAIT_SECONDS}). Defaults to ${DEFAULT_WAIT_SECONDS} if not specified. Requests above ${MAX_WAIT_SECONDS} seconds will fail—chain multiple waits instead.`,
          minimum: 1,
          maximum: MAX_WAIT_SECONDS,
          default: DEFAULT_WAIT_SECONDS,
        },
        reason: {
          type: 'string',
          description: 'Optional reason for waiting (for logging purposes).',
        },
      },
      required: [],
    };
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

    const reason = typeof args.reason === 'string' ? args.reason.trim() : undefined;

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
