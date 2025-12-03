import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS } from '../constants';

/**
 * Search for nearby places in Apple Maps
 */
export class SearchNearbyTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_search_nearby';
  }

  get name(): string {
    return 'p1_app_search_nearby';
  }

  get displayName(): string {
    return 'Search Nearby';
  }

  get description(): string {
    return 'Search for nearby places in Apple Maps (restaurants, gas stations, coffee shops, etc.)';
  }

  get shortDescription(): string {
    return 'Search for nearby places';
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
        place_type: {
          type: 'string',
          description:
            'Type of nearby places to search for (e.g., "restaurants", "gas stations", "coffee", "hotels")',
          examples: [
            'restaurants',
            'gas stations',
            'coffee shops',
            'hotels',
            'banks',
            'hospitals',
            'pharmacies',
            'shopping',
          ],
        },
        center_location: {
          type: 'string',
          description: 'Center location for nearby search (optional, defaults to current location)',
        },
        open_in_app: {
          type: 'boolean',
          description: 'Whether to open the result in Maps app (default: true)',
          default: true,
        },
      },
      required: ['place_type'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { place_type, center_location, open_in_app = true } = args;

      if (!place_type) {
        return this.formatErrorResult('Place type is required');
      }

      const searchQuery = center_location ? `${place_type} near ${center_location}` : place_type;

      const script = `
        tell application "Maps"
          -- Always activate Maps to ensure it's ready
          activate

          -- Give Maps time to fully initialize
          delay 1

          try
            search for "${this.escapeAppleScriptString(searchQuery)}"

            -- Wait for search to complete
            delay 2

            ${!open_in_app ? '-- Deactivate Maps if user didn\'t want it visible\n            tell application "System Events" to set visible of process "Maps" to false' : ''}

            return "Nearby search completed for: ${this.escapeAppleScriptString(place_type)}${center_location ? ' near ' + this.escapeAppleScriptString(center_location) : ''}. Results displayed in Maps app."
          on error errorMessage
            return "Error searching for nearby places: " & errorMessage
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
        return this.formatErrorResult(result.error || 'Failed to search nearby places');
      }

      return this.formatSuccessResult(`🔍 **Nearby Search**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [SearchNearbyTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to search nearby places');
    }
  }
}
