import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../../core/browser-service';

/**
 * Focus browser tool - brings browser window to foreground
 */
@injectable()
export class FocusBrowserTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return '1p_browser_focus_browser';
  }

  get name(): string {
    return '1p_browser_focus_browser';
  }

  get description(): string {
    return 'Bring the browser window to the foreground. Use this when encountering interaction issues, stale sessions, or when the browser needs user attention. Particularly helpful when automated actions are blocked or when manual user interaction may be needed.';
  }

  get shortDescription(): string {
    return 'Bring browser to foreground';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Utility'];
  }

  get providerId(): string {
    return 'system';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: 'Browser session ID to bring into focus',
          default: 'default'
        }
      },
      required: []
    };
  }

  validateArgs(args: any): void {
    // No specific validation needed
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const agentId = args.agentId || context?.agentId;
      if (!agentId) {
        throw new Error('Agent ID is required for browser session management');
      }

      const requestedSessionId = args.sessionId || context?.sessionId;
      let sessionId = this.browserService.resolveSessionIdForAgent(agentId, requestedSessionId);

      if (!sessionId) {
        throw new Error('No active browser session found to focus');
      }

      const session = this.browserService.getSession(sessionId);
      if (!session) {
        throw new Error(`Browser session not found: ${sessionId}`);
      }

      console.log(`🎯 [FocusBrowser] Bringing browser to foreground: ${sessionId}`);

      // For macOS, use osascript to bring browser to foreground
      if (process.platform === 'darwin') {
        const { execSync } = require('child_process');

        if (session.runtime === 'chromium') {
          // Focus Chrome/Chromium
          execSync('osascript -e \'tell application "Google Chrome" to activate\'', {
            stdio: 'ignore'
          });
        } else if (session.runtime === 'electron') {
          // Focus Electron app
          if (session.electronApp) {
            const windows = await session.electronApp.windows();
            if (windows.length > 0) {
              await windows[0].evaluate(() => {
                (window as any).electronAPI?.focusWindow?.();
              });
            }
          }
        }
      }

      return {
        content: [{
          type: 'text',
          text: `🎯 Browser window brought to foreground\n\nSession: ${sessionId}\n\nThe browser is now in focus and ready for interaction.`
        }],
        isError: false,
        _meta: {
          sessionId,
          agentId,
          action: 'focus_browser'
        }
      };

    } catch (error) {
      console.error(`❌ [FocusBrowser] Error: ${error}`);
      return {
        content: [{
          type: 'text',
          text: `Error focusing browser: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }
}
