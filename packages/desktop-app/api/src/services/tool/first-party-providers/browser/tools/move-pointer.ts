import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

@injectable()
export class MovePointerTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_move_pointer';
  }

  get name(): string {
    return '1p_browser_move_pointer';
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
        x: {
          type: 'number',
          description: 'Destination X coordinate in viewport pixels.',
        },
        y: {
          type: 'number',
          description: 'Destination Y coordinate in viewport pixels.',
        },
      },
      required: ['x', 'y'],
    };
  }

  validateArgs(args: any): void {
    if (typeof args.x !== 'number' || typeof args.y !== 'number') {
      throw new Error('Both x and y coordinates are required to move the pointer.');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const agentId = args.agentId || context?.agentId;
    if (!agentId) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'Agent ID is required to move the browser pointer.',
          },
        ],
        isError: true,
      };
      return { result, skipAutomaticCapture: true };
    }

    const requestedSessionId = args.sessionId || context?.sessionId;
    const session = this.browserService.getSessionForAgent(agentId, requestedSessionId);
    if (!session) {
      const missingIdText = requestedSessionId
        ? `Browser session not found: ${requestedSessionId}.`
        : 'No active browser session found for this agent.';
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `❌ ${missingIdText} Use \`open_browser\` to start a session first.`,
          },
        ],
        isError: true,
      };
      return { result, skipAutomaticCapture: true };
    }

    await this.browserService.movePointer(session.sessionId, args.x, args.y);

    const source = args?.initiatedBy === 'user' ? 'user' : 'automation';

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `Moved pointer to (${Math.round(args.x)}, ${Math.round(args.y)}).`,
        },
      ],
      isError: false,
      metadata: {
        sessionId: session.sessionId,
        agentId,
        action: 'pointer_move',
        coordinates: { x: args.x, y: args.y },
        source,
      },
      _meta: {
        sessionId: session.sessionId,
        agentId,
        action: 'pointer_move',
        coordinates: { x: args.x, y: args.y },
        source,
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
