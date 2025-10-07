import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser-service';

/**
 * Open Electron tool - launches a new Electron-backed browsing session
 */
@injectable()
export class OpenElectronTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService
  ) {
    super(browserService);
  }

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

  protected async executeWithBrowser(args: any, context?: ToolExecutionContext): Promise<BrowserToolRunResult> {
    const sessionId = args.sessionId || context?.sessionId || this.browserService.generateSessionId();

    try {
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

      const result: CallToolResult = {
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
      return {
        result,
        sessionId,
        captureUrl: (() => {
          try {
            return session.page.url();
          } catch {
            return undefined;
          }
        })()
      };
    } catch (error) {
      console.error(`❌ [OpenElectron] Error: ${error}`);
      const result: CallToolResult = {
        content: [{
          type: 'text',
          text: `Error opening Electron session: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true
      };
    }
  }
}
