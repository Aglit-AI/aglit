import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../../core/browser-service';

/**
 * Open Electron tool - launches a new Electron-backed browsing session
 */
@injectable()
export class OpenElectronTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return '1p_browser_open_electron';
  }

  get name(): string {
    return '1p_browser_open_electron';
  }

  get description(): string {
    return 'Open a new Electron-based browser session using a bundled Electron main script. Ideal for exercising the desktop application in an automated environment.';
  }

  get shortDescription(): string {
    return 'Launch Electron desktop bundles';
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
        mainEntryPath: {
          type: 'string',
          description: 'Path to the Electron main bundle to execute (e.g. packages/desktop-app/dist-electron/desktop-app/electron/main.js).'
        }
      },
      required: []
    };
  }

  validateArgs(args: any): void {
    if (args.mainEntryPath && typeof args.mainEntryPath !== 'string') {
      throw new Error('mainEntryPath must be a string when provided');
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
          timeoutMs: 15000,
          electronMainPath: args.mainEntryPath
        },
        agentId
      );

      return {
        content: [{
          type: 'text',
          text: `🎯 Electron session opened successfully!\n\n**Session ID**: ${sessionId}${args.mainEntryPath ? `\n**Main Entry**: ${args.mainEntryPath}` : ''}`
        }],
        isError: false,
        _meta: {
          sessionId,
          agentId: session.agentId,
          runtime: 'electron',
          mainEntryPath: args.mainEntryPath,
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
