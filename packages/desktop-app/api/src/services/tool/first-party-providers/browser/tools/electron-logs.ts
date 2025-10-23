import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';

import {
  BrowserService,
  ElectronLogEntry,
} from '../../../../core/browser-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

type ElectronLogStream = 'stdout' | 'stderr' | 'both';

@injectable()
export class ElectronLogsTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return '1p_browser_electron_logs';
  }

  get name(): string {
    return '1p_browser_electron_logs';
  }

  get description(): string {
    return 'Inspect Electron main-process stdout/stderr emitted during an automated session. Use after `open_electron` to review backend logging alongside renderer console output.';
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

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionId: {
          type: 'string',
          description:
            'Browser session identifier. Defaults to the active session for the invoking agent.',
        },
        stream: {
          type: 'string',
          enum: ['stdout', 'stderr', 'both'],
          description: 'Which Electron log stream to include.',
          default: 'both',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of log entries to include (most recent first).',
          default: 100,
          minimum: 1,
          maximum: 500,
        },
      },
      required: [],
    };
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
    const agentId = args.agentId || context?.agentId;
    if (!agentId) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'Agent ID is required to inspect Electron logs. Launch a session using `open_electron` first.',
          },
        ],
        isError: true,
      };
      return { result, skipAutomaticCapture: true };
    }

    const requestedSessionId = args.sessionId || context?.sessionId;
    const session = this.browserService.getSessionForAgent(agentId, requestedSessionId);

    if (!session || session.runtime !== 'electron') {
      const message = session
        ? 'The active browser session is not using the Electron runtime.'
        : 'No active Electron session found. Use `open_electron` to launch the desktop application before requesting logs.';
      const result: CallToolResult = {
        content: [{ type: 'text', text: message }],
        isError: true,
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
          text: `📜 **Electron Main-Process Logs** (last ${logs.length} entries, stream: ${stream})\n\n${summaryText}`,
        },
      ],
      isError: false,
      _meta: {
        sessionId: session.sessionId,
        agentId,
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
