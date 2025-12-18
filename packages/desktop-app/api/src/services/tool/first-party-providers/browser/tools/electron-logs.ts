import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService, ElectronLogEntry } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

type ElectronLogStream = 'stdout' | 'stderr' | 'both';

@singleton()
export class ElectronLogsTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_electron_logs';
  }

  get name(): string {
    return 'p1_browser_electron_logs';
  }

  get shortDescription(): string {
    return 'Fetch Electron main-process logs';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Desktop'];
  }

  get providerId(): string {
    return 'system';
  }

  private formatLogs(entries: ElectronLogEntry[]): string {
    if (!entries.length) {
      return '_No Electron main-process logs captured for this session._';
    }

    const formatted = entries
      .map(entry => {
        const timestamp = new Date(entry.timestamp).toISOString();
        return `[${timestamp}] [${entry.stream.toUpperCase()}] ${entry.text.trimEnd()}`;
      })
      .join('\n');

    return `\`\`\`\n${formatted}\n\`\`\``;
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const windowId = this.getBrowserId(args, context);
    let agentId: string;
    let session;

    try {
      agentId = this.resolveAgentId(args, context);
      session = this.getSessionForAgent(agentId, windowId, context);
      if (!session) {
        throw new Error(
          `No active Electron session found for windowId "${windowId}". Use \`open_electron\` before requesting logs.`
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const result: CallToolResult = {
        content: [{ type: 'text', text: message }],
        isError: true,
        _meta: {
          action: 'electron_logs',
          windowId,
          agentId: args.agentId || context?.agentId,
        },
      };
      return { result, skipAutomaticCapture: true };
    }

    if (session.runtime !== 'electron') {
      const message = 'The active browser session is not using the Electron runtime.';
      const result: CallToolResult = {
        content: [{ type: 'text', text: message }],
        isError: true,
        _meta: {
          action: 'electron_logs',
          windowId,
          agentId,
        },
      };
      return { result, skipAutomaticCapture: true };
    }

    const stream: ElectronLogStream = args.stream ?? 'both';
    const limit = typeof args.limit === 'number' ? args.limit : 100;

    const logs = this.browserService.getElectronLogSnapshot(session.sessionId, agentId, {
      stream,
      limit,
    });

    const summaryText = this.formatLogs(logs);
    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `📜 **Electron Main-Process Logs** (last ${logs.length} entries, stream: ${stream})\n\nSession: ${session.sessionId}\nBrowser ID: ${windowId}\n\n${summaryText}`,
        },
      ],
      isError: false,
      _meta: {
        sessionId: session.sessionId,
        agentId,
        windowId,
        stream,
        entries: logs,
      },
    };

    return {
      result,
      sessionId: session.sessionId,
      skipAutomaticCapture: true,
    };
  }
}
