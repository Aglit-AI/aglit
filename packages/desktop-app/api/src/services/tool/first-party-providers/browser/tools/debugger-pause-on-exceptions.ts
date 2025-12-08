import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Configure pause on exceptions behavior
 */
@singleton()
export class DebuggerPauseOnExceptionsTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser-debugger_pause_on_exceptions';
  }

  get name(): string {
    return 'p1_browser-debugger_pause_on_exceptions';
  }

  get description(): string {
    return [
      'Configure when the debugger should pause on JavaScript exceptions.',
      '',
      'Options:',
      '- none: Never pause on exceptions (default)',
      '- uncaught: Pause only on unhandled exceptions',
      '- all: Pause on all exceptions, including caught ones',
      '',
      'This is useful for debugging error handling code or finding',
      'where exceptions are being thrown.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Configure exception handling';
  }

  get categories(): string[] {
    return ['Browser', 'Debug'];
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
        windowId: {
          type: 'string',
          description: 'Browser instance identifier',
        },
        mode: {
          type: 'string',
          enum: ['none', 'uncaught', 'all'],
          description:
            'When to pause: none (never), uncaught (unhandled only), or all (every exception)',
        },
      },
      required: ['mode'],
    };
  }

  validateArgs(args: any): void {
    if (!['none', 'uncaught', 'all'].includes(args.mode)) {
      throw new Error('mode must be "none", "uncaught", or "all"');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const agentId = args.agentId || context?.agentId;
    if (!agentId) {
      return {
        result: {
          content: [{ type: 'text', text: 'Agent ID is required' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const windowId = this.normalizeBrowserId(args.windowId ?? context?.windowId);
    const sessionId = this.browserService.resolveSessionIdForAgent(
      agentId,
      context?.sessionId,
      windowId
    );

    if (!sessionId) {
      return {
        result: {
          content: [{ type: 'text', text: 'No active browser session found.' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const internalSessionId = this.browserService.getInternalSessionId(sessionId, windowId);
    if (!internalSessionId || !this.browserService.hasDebuggerSession(internalSessionId)) {
      return {
        result: {
          content: [{ type: 'text', text: 'No debugger session found.' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const success = await this.browserService.setDebuggerPauseOnExceptions(
      internalSessionId,
      args.mode
    );

    if (!success) {
      return {
        result: {
          content: [{ type: 'text', text: 'Failed to set pause on exceptions mode.' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const modeDescriptions: Record<string, string> = {
      none: 'Exceptions will not pause execution',
      uncaught: 'Only unhandled exceptions will pause execution',
      all: 'All exceptions (including caught) will pause execution',
    };

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `✅ Pause on exceptions set to: ${args.mode}\n\n${modeDescriptions[args.mode]}`,
        },
      ],
      isError: false,
      _meta: {
        windowId,
        action: 'debugger_pause_on_exceptions',
        mode: args.mode,
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
