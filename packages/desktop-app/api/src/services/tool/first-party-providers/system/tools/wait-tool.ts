import type { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';

const MAX_WAIT_SECONDS = 300; // 5 minutes max
const DEFAULT_WAIT_SECONDS = 5;

export class WaitTool extends BaseTool {
  get id(): string {
    return 'p1_system_wait';
  }

  get description(): string {
    return `Pause execution for a specified number of seconds. Use this when you need to wait before proceeding (e.g., waiting for an external process, rate limiting, or giving time for a system to stabilize). Maximum wait time is ${MAX_WAIT_SECONDS} seconds.`;
  }

  get shortDescription(): string {
    return 'Pause execution for a specified duration.';
  }

  get categories(): string[] {
    return ['System'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        seconds: {
          type: 'number',
          description: `Number of seconds to wait (1-${MAX_WAIT_SECONDS}). Defaults to ${DEFAULT_WAIT_SECONDS} if not specified.`,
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
    let seconds = Number(args.seconds);

    if (isNaN(seconds) || seconds < 1) {
      seconds = DEFAULT_WAIT_SECONDS;
    }

    if (seconds > MAX_WAIT_SECONDS) {
      seconds = MAX_WAIT_SECONDS;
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
        requestedSeconds: seconds,
        actualSeconds: parseFloat(actualWaitSeconds),
        reason: reason || null,
      },
      message
    );
  }
}
