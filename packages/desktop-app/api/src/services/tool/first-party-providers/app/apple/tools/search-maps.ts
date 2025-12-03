import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS } from '../constants';

/**
 * Search for locations in Apple Maps
 */
export class SearchMapsTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_search_maps';
  }

  get name(): string {
    return 'p1_app_search_maps';
  }

  get displayName(): string {
    return 'Search Maps';
  }

  get description(): string {
    return 'Search for locations, businesses, or addresses in Apple Maps';
  }

  get shortDescription(): string {
    return 'Search for locations in Maps';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredAppleBundleId(): string | undefined {
    return 'Maps';
  }

  get desktopAppleBundleId(): string | undefined {
    return undefined;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        query: {
          type: 'string',
          description: 'Search query for location, address, or business name',
        },
        open_in_app: {
          type: 'boolean',
          description: 'Whether to open the result in Maps app (default: true)',
          default: true,
        },
      },
      required: ['query'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { query, open_in_app = true } = args;

      if (!query || query.trim().length === 0) {
        return this.formatErrorResult('Search query is required');
      }

      const script = `
        tell application "Maps"
          -- Always activate Maps to ensure it's ready
          activate

          -- Give Maps time to fully initialize
          delay 1

          try
            search for "${this.escapeAppleScriptString(query)}"

            -- Wait a moment for search to complete
            delay 2

            ${!open_in_app ? '-- Deactivate Maps if user didn\'t want it visible\n            tell application "System Events" to set visible of process "Maps" to false' : ''}

            return "Location search completed for: ${this.escapeAppleScriptString(query)}. Results displayed in Maps app."
          on error errorMessage
            return "Error searching for location: " & errorMessage
          end try
        end tell
      `;

      const context: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to search location');
      }

      return this.formatSuccessResult(`🗺️ **Location Search**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [SearchMapsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to search location');
    }
  }
}
