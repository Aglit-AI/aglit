import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS } from '../constants';

/**
 * Open a specific location in Apple Maps
 */
export class OpenLocationTool extends BaseAppleTool {
  get id(): string {
    return 'p1_desktop_open_location';
  }

  get name(): string {
    return 'p1_desktop_open_location';
  }

  get displayName(): string {
    return 'Open Location';
  }

  get description(): string {
    return 'Open a specific location in Apple Maps';
  }

  get shortDescription(): string {
    return 'Open location in Maps';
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

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        location: {
          type: 'string',
          description: 'Location to open in Maps (address, place name, or coordinates)',
        },
      },
      required: ['location'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { location } = args;

      if (!location) {
        return this.formatErrorResult('Location is required');
      }

      const script = `
        tell application "Maps"
          activate

          try
            search for "${this.escapeAppleScriptString(location)}"

            return "Opened location in Maps: ${this.escapeAppleScriptString(location)}"
          on error errorMessage
            return "Error opening location: " & errorMessage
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
        return this.formatErrorResult(result.error || 'Failed to open location');
      }

      return this.formatSuccessResult(`📍 **Location Opened**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [OpenLocationTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to open location');
    }
  }
}
