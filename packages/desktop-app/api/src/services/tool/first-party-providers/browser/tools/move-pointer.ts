import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

@singleton()
export class MovePointerTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_move_pointer';
  }

  get name(): string {
    return 'p1_browser_move_pointer';
  }

  get description(): string {
    return 'Move the browser mouse cursor to a specific x,y coordinate.';
  }

  get shortDescription(): string {
    return 'Move browser cursor';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Interaction'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        reason: {
          type: 'string',
          description:
            'Brief explanation of why you are moving the pointer (e.g., "hover over menu", "position for click", "trigger tooltip").',
        },
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. Provide a unique value to control multiple browsers concurrently.',
          default: 'default',
        },
        x: {
          type: 'number',
          description: 'Destination X coordinate in viewport pixels.',
        },
        y: {
          type: 'number',
          description: 'Destination Y coordinate in viewport pixels.',
        },
      },
      required: ['reason', 'x', 'y'],
    };
  }

  validateArgs(args: any): void {
    if (!args?.reason || typeof args.reason !== 'string') {
      throw new Error('reason is required and must be a string');
    }
    if (typeof args.x !== 'number' || typeof args.y !== 'number') {
      throw new Error('Both x and y coordinates are required to move the pointer.');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const agentId = this.resolveAgentId(args, context);
    const browserId = this.getBrowserId(args, context);
    const session = this.getSessionForAgent(agentId, browserId, context);
    if (!session) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `❌ No active browser session found for browserId "${browserId}". Run the navigate tool first to create one.`,
          },
        ],
        isError: true,
        _meta: {
          action: 'pointer_move',
          agentId,
          browserId,
        },
      };
      return { result, skipAutomaticCapture: true };
    }

    await this.browserService.movePointer(session.sessionId, args.x, args.y);

    const source = args?.initiatedBy === 'user' ? 'user' : 'automation';

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `Moved pointer to (${Math.round(args.x)}, ${Math.round(args.y)}) in browserId ${browserId}.`,
        },
      ],
      isError: false,
      metadata: {
        sessionId: session.sessionId,
        agentId,
        browserId,
        action: 'pointer_move',
        coordinates: { x: args.x, y: args.y },
        source,
      },
      _meta: {
        sessionId: session.sessionId,
        agentId,
        browserId,
        action: 'pointer_move',
        reason: args?.reason?.trim() || 'Pointer move requested',
        coordinates: { x: args.x, y: args.y },
        source,
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
