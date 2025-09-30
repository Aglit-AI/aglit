import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { BrowserService } from '../../../../services/core/browser-service';

/**
 * Type tool - types text into input elements and provides page overview
 */
@injectable()
export class TypeTool {
  constructor(
    @inject('BrowserService') private browserService: BrowserService
  ) {}

  get id(): string {
    return 'type';
  }

  get name(): string {
    return 'Type';
  }

  get description(): string {
    return 'Type text into the currently focused element (click first to focus). Supports escape sequences like \\n for Enter and individual character typing. Use after clicking on an input field.';
  }

  get shortDescription(): string {
    return 'Type text into page input fields';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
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
          description: 'Browser session ID to use for typing'
        },
        text: {
          type: 'string',
          description: 'Text to type into the currently focused element. Supports escape sequences like \\n for Enter, \\t for Tab'
        },
        pressEnter: {
          type: 'boolean',
          description: 'Whether to press Enter after typing',
          default: false
        },
        specialKeys: {
          type: 'array',
          description: 'Additional special keys to press after typing (e.g., ["Tab", "Escape"])',
          items: { type: 'string' },
          default: []
        },
        waitAfter: {
          type: 'number',
          description: 'Milliseconds to wait after typing (for form validation)',
          default: 1000
        },
      },
      required: ['sessionId', 'text']
    };
  }

  validateArgs(args: any): void {
    if (!args.sessionId) {
      throw new Error('sessionId parameter is required');
    }

    if (!args.text && args.text !== '') {
      throw new Error('text parameter is required');
    }

    if (args.specialKeys && !Array.isArray(args.specialKeys)) {
      throw new Error('specialKeys must be an array');
    }
  }

  async execute(args: any, context?: any): Promise<CallToolResult> {
    try {
      const session = this.browserService.getSession(args.sessionId);
      if (!session) {
        return {
          content: [{
            type: 'text',
            text: `❌ Browser session not found: ${args.sessionId}. Use \`navigate\` first to create a session.`
          }],
          isError: true
        };
      }

      console.log(`⌨️ [Type] Typing text: "${args.text}" (session: ${args.sessionId})`);

      // Perform the typing using enhanced method
      const typeResult = await this.browserService.typeWithSpecialKeys(
        args.sessionId,
        args.text,
        {
          pressEnter: args.pressEnter || false,
          specialKeys: args.specialKeys || []
        }
      );

      // Wait for any form validation or page changes
      const waitTime = args.waitAfter || 1000;
      await session.page.waitForTimeout(waitTime);

      // Extract updated page overview
      console.log(`🔍 [Type] Extracting page overview after typing`);
      const pageOverview = await this.browserService.extractPageOverview(args.sessionId);

      // Always capture full page data after typing
      console.log(`📄 [Type] Capturing page data after typing`);
      const capturePath = await this.browserService.saveFullPageCapture(args.sessionId);

      const sessionStats = this.browserService.getSessionStats(args.sessionId);

      console.log(`✅ [Type] Typing completed: "${args.text}"`);

      // Format special keys if any were pressed
      const specialKeysText = typeResult.specialKeys && typeResult.specialKeys.length > 0
        ? ` + ${typeResult.specialKeys.join(' + ')}`
        : '';

      // Get page title for output
      const pageTitle = await session.page.title();

      return {
        content: [{
          type: 'text',
          text: `🎯 Text entered: "${args.text}"${specialKeysText}

**Page**: ${pageTitle}
**URL**: ${typeResult.currentUrl}

${this.browserService.formatCapturedFiles(capturePath, sessionStats)}`
        }],
        isError: false,
        _meta: {
          sessionId: args.sessionId,
          typeResult,
          pageOverview,
          capturePath,
          sessionStats
        }
      };

    } catch (error) {
      console.error(`❌ [Type] Error: ${error}`);
      return {
        content: [{
          type: 'text',
          text: `Error typing into element: ${error instanceof Error ? error.message : error}`
        }],
        isError: true
      };
    }
  }
}
