import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../services/core/browser-service';

/**
 * Open Electron tool - launches a new Electron-backed browsing session
 */
@injectable()
export class OpenElectronTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return 'open_electron';
  }

  get name(): string {
    return 'Open Electron';
  }

  get description(): string {
    return 'Open a new Electron-based browser session. Useful for testing or automating desktop-style browsing flows using an embedded Chromium runtime.';
  }

  get shortDescription(): string {
    return 'Launch Electron browser sessions';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Desktop'];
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
          description: 'Optional session ID. Generates a new session when omitted.'
        },
        url: {
          type: 'string',
          description: 'Optional URL to open immediately after the Electron window launches.'
        }
      },
      required: []
    };
  }

  validateArgs(args: any): void {
    if (args.url) {
      try {
        new URL(args.url);
      } catch {
        throw new Error('url must be a valid URL when provided');
      }
    }
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const sessionId = args.sessionId || context?.sessionId || this.browserService.generateSessionId();
      const agentId = args.agentId || context?.agentId;

      if (!agentId) {
        throw new Error('Agent ID is required for Electron session management');
      }

      const existingSession = this.browserService.getSession(sessionId);
      if (existingSession) {
        console.log(`🧹 [OpenElectron] Session ${sessionId} already exists, clearing stored data before relaunch.`);
        await this.browserService.clearSessionData(sessionId, agentId).catch(error => {
          console.warn(`⚠️ [OpenElectron] Failed to clear session data, continuing:`, error);
        });
      }

      const session = await this.browserService.getOrCreateSession(
        sessionId,
        {
          runtime: 'electron',
          timeoutMs: 15000
        },
        agentId
      );

      let navigationText = '';
      if (args.url) {
        try {
          console.log(`🌐 [OpenElectron] Navigating Electron window to: ${args.url}`);
          session.page.goto(args.url, {
            waitUntil: 'domcontentloaded',
            timeout: 15000
          }).then(() => {
            console.log(`✅ [OpenElectron] Navigation completed: ${args.url}`);
          }).catch(navError => {
            console.error(`❌ [OpenElectron] Navigation error: ${navError}`);
          });
          navigationText = `\n\nNavigating to: ${args.url}`;
        } catch (navError) {
          console.error(`❌ [OpenElectron] Navigation start error: ${navError}`);
          navigationText = `\n\n⚠️ Failed to navigate to ${args.url}: ${navError instanceof Error ? navError.message : navError}`;
        }
      }

      return {
        content: [{
          type: 'text',
          text: `🎯 Electron session opened successfully!\n\n**Session ID**: ${sessionId}${navigationText}`
        }],
        isError: false,
        _meta: {
          sessionId,
          agentId: session.agentId,
          runtime: 'electron',
          wasExistingSession: !!existingSession
        }
      };
    } catch (error) {
      console.error(`❌ [OpenElectron] Error: ${error}`);
      return {
        content: [{
          type: 'text',
          text: `Error opening Electron session: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }
}
