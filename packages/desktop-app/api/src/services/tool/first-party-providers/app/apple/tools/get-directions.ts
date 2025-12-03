import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS } from '../constants';

/**
 * Get directions between two locations in Apple Maps
 */
export class GetDirectionsTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_get_directions';
  }

  get name(): string {
    return 'p1_app_get_directions';
  }

  get displayName(): string {
    return 'Get Directions';
  }

  get description(): string {
    return 'Get directions between two locations in Apple Maps';
  }

  get shortDescription(): string {
    return 'Get directions in Maps';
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
        from: {
          type: 'string',
          description: 'Starting location for directions',
        },
        to: {
          type: 'string',
          description: 'Destination location for directions',
        },
        transport_type: {
          type: 'string',
          enum: ['driving', 'walking', 'transit'],
          description: 'Type of transportation for directions (default: driving)',
          default: 'driving',
        },
      },
      required: ['from', 'to'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { from, to, transport_type = 'driving' } = args;

      if (!from || !to) {
        return this.formatErrorResult('Both from and to locations are required');
      }

      // Use Maps URL scheme for better directions support
      const mapsUrl = this.buildMapsUrl(from, to, transport_type);
      const urlScript = `
        tell application "System Events"
          open location "${mapsUrl}"
        end tell
      `;

      const urlContext: AppleScriptContext = {
        script: urlScript,
        returnType: 'string',
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
      };

      const result = await this.executeAppleScript(urlContext);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to get directions');
      }

      // Always capture screenshot of the directions
      let screenshotPath: string;
      try {
        screenshotPath = await this.captureMapScreenshot();
      } catch (screenshotError: any) {
        console.error(`❌ [GetDirectionsTool] Screenshot capture failed:`, screenshotError);
        return this.formatErrorResult(
          `Failed to capture directions screenshot: ${screenshotError.message}`
        );
      }

      return this.formatSuccessResult(
        `🧭 **Directions**\n\n**Route:** ${from} → ${to}\n**Transport:** ${transport_type}\n\n📸 Screenshot saved to: ${screenshotPath}`,
        { screenshotPath }
      );
    } catch (error: any) {
      console.error(`❌ [GetDirectionsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to get directions');
    }
  }

  private buildMapsUrl(from: string, to: string, transportType: string): string {
    const baseUrl = 'http://maps.apple.com/';
    const params = new URLSearchParams();

    params.set('saddr', from);
    params.set('daddr', to);

    // Set transport type
    switch (transportType) {
      case 'walking':
        params.set('dirflg', 'w');
        break;
      case 'transit':
        params.set('dirflg', 'r');
        break;
      case 'driving':
      default:
        params.set('dirflg', 'd');
        break;
    }

    return `${baseUrl}?${params.toString()}`;
  }

  private async captureMapScreenshot(): Promise<string> {
    const os = require('os');
    const path = require('path');
    const timestamp = Date.now();
    const screenshotPath = path.join(os.tmpdir(), `maps-directions-${timestamp}.png`);

    // Wait for Maps to load and render directions
    const waitScript = `
      tell application "Maps"
        activate
      end tell

      delay 3

      tell application "System Events"
        tell process "Maps"
          set frontmost to true
        end tell
      end tell
    `;

    const waitContext: AppleScriptContext = {
      script: waitScript,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
    };

    await this.executeAppleScript(waitContext);

    // Capture screenshot of Maps window using screencapture
    const { exec } = require('child_process');
    const { promisify } = require('util');
    const execAsync = promisify(exec);

    // Use screencapture with window ID to capture just the Maps window
    const captureScript = `
      tell application "System Events"
        tell process "Maps"
          set windowID to id of window 1
        end tell
      end tell

      set windowIDStr to windowID as string
      return windowIDStr
    `;

    const idContext: AppleScriptContext = {
      script: captureScript,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
    };

    const windowResult = await this.executeAppleScript(idContext);

    if (windowResult.success && windowResult.output) {
      // Capture using window ID
      await execAsync(`screencapture -l${windowResult.output} "${screenshotPath}"`);
    } else {
      // Fallback: capture entire screen
      await execAsync(`screencapture -x "${screenshotPath}"`);
    }

    return screenshotPath;
  }
}
