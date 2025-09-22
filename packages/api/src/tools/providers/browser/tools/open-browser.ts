import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService, BrowserSecurityOptions } from '../../../../services/core/browser-service';

/**
 * Open browser tool - creates a new browser session
 */
@injectable()
export class OpenBrowserTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return 'open_browser';
  }

  get name(): string {
    return 'Open Browser';
  }

  get description(): string {
    return 'Open a new browser session. Creates a visible browser window ready for navigation and interaction.';
  }

  get suggestedTimeout(): number {
    return 30000; // 30 seconds
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description: 'Optional session ID. If not provided, generates unique session ID.'
        },
        headless: {
          type: 'boolean',
          description: 'Run browser in headless mode',
          default: false
        },
        allowedOrigins: {
          type: 'array',
          description: 'List of allowed domains for network access (optional security restriction)',
          items: {
            type: 'string'
          }
        },
        profileMode: {
          type: 'string',
          description: 'Browser profile mode: existing, dedicated, or isolated',
          enum: ['existing', 'dedicated', 'isolated'],
          default: 'isolated'
        },
        timeoutMs: {
          type: 'number',
          description: 'Timeout in milliseconds (defaults to 30 seconds)'
        },
        agentId: {
          type: 'string',
          description: 'Agent ID for session isolation'
        }
      },
      required: []
    };
  }

  validateArgs(args: any): void {
    // Basic validation - no specific requirements for opening browser
    if (args.profileMode && !['existing', 'dedicated', 'isolated'].includes(args.profileMode)) {
      throw new Error('profileMode must be one of: existing, dedicated, isolated');
    }
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const sessionId = args.sessionId || this.browserService.generateSessionId();

      const options: BrowserSecurityOptions = {
        headless: args.headless ?? false,
        allowedOrigins: args.allowedOrigins,
        timeoutMs: args.timeoutMs || this.suggestedTimeout,
        profileMode: args.profileMode || 'isolated'
      };

      console.log(`🚀 [OpenBrowser] Creating browser session: ${sessionId}`);

      const session = await this.browserService.getOrCreateSession(
        sessionId,
        options,
        args.agentId || context?.agentId
      );

      const sessionStats = this.browserService.getSessionStats(sessionId);

      return {
        content: [{
          type: 'text',
          text: `🎯 Browser session opened successfully!

**Session ID**: ${sessionId}
**Profile Mode**: ${session.profileMode}
**Headless**: ${options.headless ? 'Yes' : 'No'}
**Agent**: ${session.agentId || 'default'}

**Security Settings**:
${options.allowedOrigins ? `- Allowed domains: ${options.allowedOrigins.join(', ')}` : '- No domain restrictions'}

The browser window is now open and ready for navigation. Use the \`navigate\` tool to go to a website.`
        }],
        isError: false,
        _meta: {
          sessionId,
          sessionStats,
          profileMode: session.profileMode,
          agentId: session.agentId
        }
      };

    } catch (error) {
      console.error(`❌ [OpenBrowser] Error: ${error}`);
      return {
        content: [{
          type: 'text',
          text: `Error opening browser: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }
}