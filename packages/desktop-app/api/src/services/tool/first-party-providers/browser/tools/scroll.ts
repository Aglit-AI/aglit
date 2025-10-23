import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

@injectable()
export class ScrollTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_scroll';
  }

  get name(): string {
    return '1p_browser_scroll';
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
      required: [],
    };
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
            text: 'Agent ID is required to scroll the browser.',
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

    const deltaX = typeof args.deltaX === 'number' ? args.deltaX : 0;
    const deltaY = typeof args.deltaY === 'number' ? args.deltaY : 0;

    await this.browserService.scrollBy(session.sessionId, { deltaX, deltaY });

    const source = args?.initiatedBy === 'user' ? 'user' : 'automation';

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `Scrolled by Δx=${deltaX}, Δy=${deltaY}.`,
        },
      ],
      isError: false,
      metadata: {
        sessionId: session.sessionId,
        agentId,
        action: 'scroll',
        deltaX,
        deltaY,
        source,
      },
      _meta: {
        sessionId: session.sessionId,
        agentId,
        action: 'scroll',
        deltaX,
        deltaY,
        source,
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
