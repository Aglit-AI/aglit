import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * List all scripts loaded in the current debugger session
 */
@singleton()
export class DebuggerListScriptsTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser-debugger_list_scripts';
  }

  get name(): string {
    return 'p1_browser-debugger_list_scripts';
  }

  get description(): string {
    return [
      'List all JavaScript files loaded in the current debugging session.',
      '',
      'Returns an array of scripts with:',
      '- scriptId: Unique identifier to use with other debugger tools',
      '- url: Script URL (or "(inline)" for inline scripts)',
      '- startLine/endLine: Line range of the script',
      '- hasSourceMap: Whether the script has source maps',
      '',
      'Use the scriptId with:',
      '- p1_browser-debugger_get_script_source to view the source code',
      '- p1_browser-debugger_add_breakpoint to set breakpoints by scriptId',
      '',
      'Note: Scripts are tracked as they load. If you need to see newly loaded scripts,',
      'refresh the page or trigger the code that loads them.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'List all loaded JavaScript files';
  }

  get categories(): string[] {
    return ['Browser', 'Debug'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    return true; // Read-only operation
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        windowId: {
          type: 'string',
          description: 'Browser instance identifier from navigate_with_debugger',
        },
        filter: {
          type: 'string',
          description: 'Optional filter to match script URLs (case-insensitive substring match)',
        },
        excludeInline: {
          type: 'boolean',
          description: 'Exclude inline scripts (default: false)',
          default: false,
        },
        limit: {
          type: 'number',
          description: 'Maximum number of scripts to return (default: 50)',
          default: 50,
        },
      },
      required: [],
    };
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
          content: [
            {
              type: 'text',
              text: 'No active browser session found. Use p1_browser-debugger_navigate first.',
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const internalSessionId = this.browserService.getInternalSessionId(sessionId, windowId);
    if (!internalSessionId) {
      return {
        result: {
          content: [{ type: 'text', text: 'Could not find internal session' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    // Check if debugger is enabled
    if (!this.browserService.hasDebuggerSession(internalSessionId)) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: 'No debugger session found. Use p1_browser-debugger_navigate to start a debugging session.',
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    // Get scripts
    let scripts = this.browserService.getDebuggerScripts(internalSessionId);

    // Apply filters
    const filter = args.filter?.toLowerCase();
    const excludeInline = args.excludeInline === true;
    const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(args.limit, 500)) : 50;

    if (excludeInline) {
      scripts = scripts.filter(s => s.url !== '(inline)');
    }

    if (filter) {
      scripts = scripts.filter(s => s.url.toLowerCase().includes(filter));
    }

    // Sort by URL for consistent ordering, putting .js files first
    scripts.sort((a, b) => {
      const aIsJs = a.url.includes('.js');
      const bIsJs = b.url.includes('.js');
      if (aIsJs && !bIsJs) return -1;
      if (!aIsJs && bIsJs) return 1;
      return a.url.localeCompare(b.url);
    });

    const totalCount = scripts.length;
    scripts = scripts.slice(0, limit);

    // Format output
    const scriptLines = scripts.map(s => {
      const lines = s.endLine - s.startLine + 1;
      const sourceMap = s.hasSourceMap ? ' [has source map]' : '';
      return `• ${s.scriptId}: ${s.url} (${lines} lines)${sourceMap}`;
    });

    const summaryParts = [
      `Found ${totalCount} scripts${filter ? ` matching "${args.filter}"` : ''}`,
    ];
    if (excludeInline) {
      summaryParts.push('(excluding inline)');
    }
    if (totalCount > limit) {
      summaryParts.push(`(showing first ${limit})`);
    }

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: [summaryParts.join(' '), '', ...scriptLines].join('\n'),
        },
      ],
      isError: false,
      _meta: {
        windowId,
        action: 'debugger_list_scripts',
        totalScripts: totalCount,
        returnedScripts: scripts.length,
        filter: args.filter,
        excludeInline,
      },
      metadata: {
        scripts: scripts.map(s => ({
          scriptId: s.scriptId,
          url: s.url,
          lines: s.endLine - s.startLine + 1,
          hasSourceMap: s.hasSourceMap,
        })),
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
