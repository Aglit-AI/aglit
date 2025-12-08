import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

/**
 * Set a variable value when paused
 */
@singleton()
export class DebuggerSetVariableTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser-debugger_set_variable';
  }

  get name(): string {
    return 'p1_browser-debugger_set_variable';
  }

  get description(): string {
    return [
      'Set a variable value when execution is paused.',
      '',
      'This allows you to modify the value of a local variable while debugging.',
      'Use p1_browser-debugger_get_call_stack to get the callFrameId.',
      '',
      'Parameters:',
      '- variableName: Name of the variable to set',
      '- newValue: The new value (primitive values only: string, number, boolean)',
      '- callFrameId: The frame containing the variable',
      '- scopeNumber: The scope index (0 = local scope, higher = outer scopes)',
      '',
      'Note: Complex values (objects, arrays) cannot be set directly.',
      'Use p1_browser-debugger_evaluate to modify object properties instead.',
    ].join('\n');
  }

  get shortDescription(): string {
    return 'Modify a variable value (when paused)';
  }

  get categories(): string[] {
    return ['Browser', 'Debug'];
  }

  get providerId(): string {
    return 'system';
  }

  get autoExecute(): boolean {
    return false; // Modifying variables requires approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        windowId: {
          type: 'string',
          description: 'Browser instance identifier',
        },
        variableName: {
          type: 'string',
          description: 'Name of the variable to modify',
        },
        newValue: {
          description: 'New value for the variable (string, number, boolean, or null)',
        },
        callFrameId: {
          type: 'string',
          description: 'Frame ID from get_call_stack',
        },
        scopeNumber: {
          type: 'number',
          description: 'Scope index (0 = local, higher = outer scopes)',
          default: 0,
        },
      },
      required: ['variableName', 'newValue', 'callFrameId'],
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

    if (!args.variableName || args.newValue === undefined || !args.callFrameId) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: 'variableName, newValue, and callFrameId are required',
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
              text: 'The debugger is not paused. Variable modification only works when paused.',
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    // Build the new value payload based on the type
    const newValue: { value?: any; unserializableValue?: string } = {};
    if (args.newValue === null) {
      newValue.value = null;
    } else if (typeof args.newValue === 'string') {
      newValue.value = args.newValue;
    } else if (typeof args.newValue === 'number') {
      if (Number.isNaN(args.newValue)) {
        newValue.unserializableValue = 'NaN';
      } else if (args.newValue === Infinity) {
        newValue.unserializableValue = 'Infinity';
      } else if (args.newValue === -Infinity) {
        newValue.unserializableValue = '-Infinity';
      } else {
        newValue.value = args.newValue;
      }
    } else if (typeof args.newValue === 'boolean') {
      newValue.value = args.newValue;
    } else {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: 'newValue must be a primitive (string, number, boolean, or null). For objects, use evaluate instead.',
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const scopeNumber = typeof args.scopeNumber === 'number' ? args.scopeNumber : 0;

    const success = await this.browserService.setDebuggerVariableValue(
      internalSessionId,
      scopeNumber,
      args.variableName,
      args.callFrameId,
      newValue
    );

    if (!success) {
      return {
        result: {
          content: [
            {
              type: 'text',
              text: `Failed to set ${args.variableName}. The variable may not exist in the specified scope, or the value type may be incompatible.`,
            },
          ],
          isError: true,
        },
        skipAutomaticCapture: true,
      };
    }

    const result: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `✅ Variable "${args.variableName}" set to ${JSON.stringify(args.newValue)}`,
        },
      ],
      isError: false,
      _meta: {
        windowId,
        action: 'debugger_set_variable',
        variableName: args.variableName,
        newValue: args.newValue,
        scopeNumber,
      },
    };

    return { result, skipAutomaticCapture: true };
  }
}
