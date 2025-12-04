import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser/browser-automation-service';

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

  get displayName(): string {
    return 'Scroll in Browser';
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
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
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
      required: [],
    };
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
      const contextSessionId = context?.sessionId || 'default';

      // Check if this is an OSA session (no-sandbox on macOS)
      if (this.isOSASession(agentId, contextSessionId, browserId)) {
        return this.executeScrollWithOSA(args, context, agentId, browserId, contextSessionId);
      }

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

    // Build toolReason for scroll
    const direction = deltaY > 0 ? 'down' : deltaY < 0 ? 'up' : deltaX > 0 ? 'right' : 'left';
    const amount = Math.abs(deltaY) || Math.abs(deltaX);
    const toolReason = `Scroll ${direction} ${amount}px`;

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
        toolReason,
      },
      _meta: {
        sessionId: session.sessionId,
        agentId,
        browserId,
        action: 'scroll',
        deltaX,
        deltaY,
        source,
        toolReason,
      },
    };

    return { result, skipAutomaticCapture: true };
  }

  /**
   * Execute scroll using OSA (AppleScript) browser for no-sandbox sessions on macOS
   */
  private async executeScrollWithOSA(
    args: any,
    context: ToolExecutionContext | undefined,
    agentId: string,
    browserId: string,
    sessionId: string
  ): Promise<BrowserToolRunResult> {
    const deltaX = typeof args.deltaX === 'number' ? args.deltaX : 0;
    const deltaY = typeof args.deltaY === 'number' ? args.deltaY : 0;

    console.log(
      `🍎 [Scroll] Using OSA browser for scroll (Δx=${deltaX}, Δy=${deltaY}) (session: ${sessionId})`
    );

    try {
      await this.browserService.scrollBy(sessionId, { deltaX, deltaY });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `OSA scroll failed: ${message}`,
          },
        ],
        isError: true,
      };
      return { result, skipAutomaticCapture: true };
    }

    const direction = deltaY > 0 ? 'down' : deltaY < 0 ? 'up' : deltaX > 0 ? 'right' : 'left';
    const amount = Math.abs(deltaY) || Math.abs(deltaX);
    const toolReason = `Scroll ${direction} ${amount}px`;

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `Scrolled by Δx=${deltaX}, Δy=${deltaY} in browserId ${browserId}.
Mode: OSA (AppleScript)
Session: ${sessionId}`,
        },
      ],
      isError: false,
      _meta: {
        sessionId,
        agentId,
        browserId,
        action: 'scroll',
        deltaX,
        deltaY,
        mode: 'osa',
        toolReason,
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
