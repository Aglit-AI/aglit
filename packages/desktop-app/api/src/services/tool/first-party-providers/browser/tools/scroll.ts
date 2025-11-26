import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

@singleton()
export class ScrollTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_scroll';
  }

  get name(): string {
    return 'p1_browser_scroll';
  }

  get description(): string {
    return 'Scroll the current page by the specified deltas.';
  }

  get shortDescription(): string {
    return 'Scroll page';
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
            'Brief explanation of why you are scrolling (e.g., "view more content", "scroll to bottom", "find element").',
        },
        browserId: {
          type: 'string',
          description:
            'Optional identifier for the browser instance. Provide a unique value to control multiple browsers concurrently.',
          default: 'default',
        },
        deltaX: {
          type: 'number',
          description: 'Horizontal scroll delta in pixels (positive scrolls right, negative left).',
          default: 0,
        },
        deltaY: {
          type: 'number',
          description: 'Vertical scroll delta in pixels (positive scrolls down, negative up).',
          default: 0,
        },
      },
      required: ['reason'],
    };
  }

  validateArgs(args: any): void {
    if (!args?.reason || typeof args.reason !== 'string') {
      throw new Error('reason is required and must be a string');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    let agentId: string;
    let browserId: string;
    let session: ReturnType<BrowserService['getSessionForAgent']>;

    try {
      agentId = this.resolveAgentId(args, context);
      browserId = this.getBrowserId(args, context);
      session = this.getSessionForAgent(agentId, browserId, context);
      if (!session) {
        throw new Error(
          `No active browser session found for browserId "${browserId}". Run the navigate tool first to create one.`
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `❌ ${message}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'scroll',
          agentId: args.agentId || context?.agentId,
          browserId: this.getBrowserId(args, context),
        },
      };
      return { result, skipAutomaticCapture: true };
    }

    const deltaX = typeof args.deltaX === 'number' ? args.deltaX : 0;
    const deltaY = typeof args.deltaY === 'number' ? args.deltaY : 0;

    await this.browserService.scrollBy(session.sessionId, { deltaX, deltaY });

    const source = args?.initiatedBy === 'user' ? 'user' : 'automation';

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `Scrolled by Δx=${deltaX}, Δy=${deltaY} in browserId ${browserId}.`,
        },
      ],
      isError: false,
      metadata: {
        sessionId: session.sessionId,
        agentId,
        browserId,
        action: 'scroll',
        deltaX,
        deltaY,
        source,
      },
      _meta: {
        sessionId: session.sessionId,
        agentId,
        browserId,
        action: 'scroll',
        reason: args?.reason?.trim() || 'Browser scroll requested',
        deltaX,
        deltaY,
        source,
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
