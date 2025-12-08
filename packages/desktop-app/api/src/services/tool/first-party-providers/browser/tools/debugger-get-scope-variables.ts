import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Get variables in a scope when paused
 */
@singleton()
export class DebuggerGetScopeVariablesTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser-debugger_get_scope_variables';
  }

  get name(): string {
    return 'p1_browser-debugger_get_scope_variables';
  }

  get description(): string {
    return [
      'Get variables in a scope when execution is paused.',
      '',
      'First use p1_browser-debugger_get_call_stack to see the available frames.',
      "Then provide a scopeObjectId from one of the frame's scopeChain entries.",
      '',
      'If no scopeObjectId is provided, returns variables from the local scope',
      'of the topmost frame.',
      '',
      'Variables are returned with their name, value, and type.',
      'For objects, you can use their objectId to expand them.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'View scope variables (when paused)';
  }

  get categories(): string[] {
    return ['Browser', 'Debug'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        windowId: {
          type: 'string',
          description: 'Browser instance identifier',
        },
        objectId: {
          type: 'string',
          description: 'Scope object ID from the call stack scopeChain, or an object ID to expand',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of variables to return (default: 50)',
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
          content: [{ type: 'text', text: 'No active browser session found.' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const internalSessionId = this.browserService.getInternalSessionId(sessionId, windowId);
    if (!internalSessionId || !this.browserService.hasDebuggerSession(internalSessionId)) {
      return {
        result: {
          content: [{ type: 'text', text: 'No debugger session found.' }],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const debuggerState = this.browserService.getDebuggerSessionState(internalSessionId);
    if (!debuggerState?.isPaused) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: 'The debugger is not paused. Variables are only available when execution is paused.',
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    // Get objectId - either provided or from topmost frame's local scope
    let objectId = args.objectId;
    let scopeType = 'custom';

    if (!objectId) {
      const topFrame = debuggerState.callStack?.[0];
      const localScope = topFrame?.scopeChain?.find(s => s.type === 'local');
      if (!localScope?.objectId) {
        return {
          result: {
            content: [
              {
                type: 'text',
                text: 'No local scope available. Use get_call_stack to find scope IDs.',
              },
            ],
            isError: true,
          },
          skipAutomaticCapture: true,
        };
      }
      objectId = localScope.objectId;
      scopeType = 'local';
    }

    const variables = await this.browserService.getDebuggerScopeVariables(
      internalSessionId,
      objectId
    );

    const limit = typeof args.limit === 'number' ? Math.max(1, args.limit) : 50;
    const displayVariables = variables.slice(0, limit);

    // Format variables
    const varLines = displayVariables.map(v => {
      const expandable = v.objectId ? ' 📦' : '';
      return `• ${v.name}: ${v.value} (${v.type})${expandable}`;
    });

    const moreNote =
      variables.length > limit ? `\n... and ${variables.length - limit} more variables` : '';

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: [
            `Variables in ${scopeType} scope (${variables.length} total):`,
            '',
            ...varLines,
            moreNote,
            '',
            '📦 = object that can be expanded with its objectId',
          ]
            .filter(Boolean)
            .join('\n'),
        },
      ],
      isError: false,
      _meta: {
        windowId,
        action: 'debugger_get_scope_variables',
        scopeType,
        variableCount: variables.length,
      },
      metadata: {
        variables: displayVariables.map(v => ({
          name: v.name,
          value: v.value,
          type: v.type,
          objectId: v.objectId,
        })),
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
