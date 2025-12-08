import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Get the source code of a script by ID
 */
@singleton()
export class DebuggerGetScriptSourceTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser-debugger_get_script_source';
  }

  get name(): string {
    return 'p1_browser-debugger_get_script_source';
  }

  get description(): string {
    return [
      'Get the source code of a JavaScript file by its script ID.',
      '',
      'Use p1_browser-debugger_list_scripts first to get the script IDs.',
      '',
      'Returns the full source code of the script. For large files,',
      'you can specify startLine and endLine to get a specific range.',
      '',
      'This is useful for:',
      '- Understanding the code before setting breakpoints',
      '- Finding the exact line numbers for breakpoint placement',
      '- Reviewing minified code (source maps are applied when available)',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'View source code of a loaded script';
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
          description: 'Browser instance identifier',
        },
        scriptId: {
          type: 'string',
          description: 'Script ID from p1_browser-debugger_list_scripts',
        },
        startLine: {
          type: 'number',
          description: 'Start line to return (0-indexed, default: 0)',
        },
        endLine: {
          type: 'number',
          description: 'End line to return (0-indexed, default: all lines)',
        },
        maxLines: {
          type: 'number',
          description: 'Maximum number of lines to return (default: 200)',
          default: 200,
        },
      },
      required: ['scriptId'],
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

    if (!args.scriptId) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: 'scriptId is required. Use p1_browser-debugger_list_scripts to find script IDs.',
            },
          ],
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
              text: 'No debugger session found. Use p1_browser-debugger_navigate first.',
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    // Get script source
    const sourceResult = await this.browserService.getDebuggerScriptSource(
      internalSessionId,
      args.scriptId
    );

    if (!sourceResult) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Could not get source for script ${args.scriptId}. The script may have been unloaded.`,
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    // Split into lines and apply range
    const lines = sourceResult.scriptSource.split('\n');
    const totalLines = lines.length;

    const maxLines = typeof args.maxLines === 'number' ? Math.max(1, args.maxLines) : 200;
    const startLine = typeof args.startLine === 'number' ? Math.max(0, args.startLine) : 0;
    const endLine =
      typeof args.endLine === 'number'
        ? Math.min(args.endLine, totalLines - 1)
        : Math.min(startLine + maxLines - 1, totalLines - 1);

    const selectedLines = lines.slice(startLine, endLine + 1);

    // Format with line numbers
    const numberedLines = selectedLines.map((line, idx) => {
      const lineNum = startLine + idx;
      const numStr = String(lineNum).padStart(5, ' ');
      return `${numStr} | ${line}`;
    });

    // Get script info
    const scripts = this.browserService.getDebuggerScripts(internalSessionId);
    const scriptInfo = scripts.find(s => s.scriptId === args.scriptId);

    const header = [
      `Script: ${scriptInfo?.url || args.scriptId}`,
      `Lines ${startLine}-${endLine} of ${totalLines} total`,
      '',
    ];

    const footer: string[] = [];
    if (endLine < totalLines - 1) {
      footer.push('');
      footer.push(`... ${totalLines - endLine - 1} more lines`);
      footer.push(`Use startLine: ${endLine + 1} to continue, or specify a line range.`);
    }

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: [...header, ...numberedLines, ...footer].join('\n'),
        },
      ],
      isError: false,
      _meta: {
        windowId,
        action: 'debugger_get_script_source',
        scriptId: args.scriptId,
        url: scriptInfo?.url,
        startLine,
        endLine,
        totalLines,
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
