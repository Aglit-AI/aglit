import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS, ERROR_MESSAGES } from '../constants';

/**
 * Tool for managing maps and directions via macOS Maps app
 */
export class MapsTool extends BaseAppleTool {
  get id(): string {
    return 'p1_apple_maps';
  }

  get name(): string {
    return 'p1_apple_maps';
  }

  get description(): string {
    return 'Search locations, get directions, and manage maps using the macOS Maps app. Can search for places, businesses, and addresses.';
  }

  get shortDescription(): string {
    return 'Search locations and get directions';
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
        action: {
          type: 'string',
          enum: ['search_location', 'get_directions', 'open_location', 'search_nearby'],
          description:
            'Action to perform: search for location, get directions between two places, open location in Maps, or search for nearby places',
        },
        query: {
          type: 'string',
          description:
            'Search query for location, address, or business name (required for search_location, search_nearby actions)',
        },
        from: {
          type: 'string',
          description: 'Starting location for directions (required for get_directions action)',
        },
        to: {
          type: 'string',
          description: 'Destination location for directions (required for get_directions action)',
        },
        location: {
          type: 'string',
          description: 'Location to open in Maps (required for open_location action)',
        },
        nearby_type: {
          type: 'string',
          description:
            'Type of nearby places to search for (e.g., "restaurants", "gas stations", "coffee", "hotels") (required for search_nearby)',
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
          description:
            'Center location for nearby search (optional for search_nearby, defaults to current location)',
        },
        transport_type: {
          type: 'string',
          enum: ['driving', 'walking', 'transit'],
          description:
            'Type of transportation for directions (optional for get_directions, default: driving)',
          default: 'driving',
        },
        open_in_app: {
          type: 'boolean',
          description: 'Whether to open the result in Maps app (default: true)',
          default: true,
        },
      },
      required: ['action'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const {
        action,
        query,
        from,
        to,
        location,
        nearby_type,
        center_location,
        transport_type = 'driving',
        open_in_app = true,
      } = args;

      if (!action) {
        return this.formatErrorResult('Action is required');
      }

      switch (action) {
        case 'search_location':
          return await this.searchLocation(query, open_in_app);
        case 'get_directions':
          return await this.getDirections(from, to, transport_type, open_in_app);
        case 'open_location':
          return await this.openLocation(location);
        case 'search_nearby':
          return await this.searchNearby(nearby_type, center_location, open_in_app);
        default:
          return this.formatErrorResult(`Unknown action: ${action}`);
      }
    } catch (error: any) {
      console.error(`❌ [MapsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to execute maps operation');
    }
  }

  private async searchLocation(query: string, openInApp: boolean): Promise<CallToolResult> {
    if (!query || query.trim().length === 0) {
      return this.formatErrorResult('Search query is required for search_location action');
    }

    const script = `
      tell application "Maps"
        ${openInApp ? 'activate' : ''}

        try
          search for "${this.escapeAppleScriptString(query)}"

          -- Wait a moment for search to complete
          delay 2

          -- Try to get the search results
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
  }

  private async getDirections(
    from: string,
    to: string,
    transportType: string,
    openInApp: boolean
  ): Promise<CallToolResult> {
    if (!from || !to) {
      return this.formatErrorResult(
        'Both from and to locations are required for get_directions action'
      );
    }

    // Maps app AppleScript is limited, so we'll use a different approach
    const script = `
      tell application "Maps"
        ${openInApp ? 'activate' : ''}

        try
          -- Search for destination first
          search for "${this.escapeAppleScriptString(to)}"
          delay 2

          return "Directions requested from '${this.escapeAppleScriptString(from)}' to '${this.escapeAppleScriptString(to)}' using ${transportType} mode. Maps app opened with destination."
        on error errorMessage
          return "Error getting directions: " & errorMessage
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
      return this.formatErrorResult(result.error || 'Failed to get directions');
    }

    // Also try to open the Maps URL scheme for better directions support
    const mapsUrl = this.buildMapsUrl(from, to, transportType);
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

    await this.executeAppleScript(urlContext);

    return this.formatSuccessResult(
      `🧭 **Directions**\n\n${result.output}\n\n**Route:** ${from} → ${to}\n**Transport:** ${transportType}`
    );
  }

  private async openLocation(location: string): Promise<CallToolResult> {
    if (!location) {
      return this.formatErrorResult('Location is required for open_location action');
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
  }

  private async searchNearby(
    nearbyType: string,
    centerLocation?: string,
    openInApp: boolean = true
  ): Promise<CallToolResult> {
    if (!nearbyType) {
      return this.formatErrorResult('Nearby type is required for search_nearby action');
    }

    const searchQuery = centerLocation ? `${nearbyType} near ${centerLocation}` : nearbyType;

    const script = `
      tell application "Maps"
        ${openInApp ? 'activate' : ''}

        try
          search for "${this.escapeAppleScriptString(searchQuery)}"

          -- Wait for search to complete
          delay 2

          return "Nearby search completed for: ${this.escapeAppleScriptString(nearbyType)}${centerLocation ? ' near ' + this.escapeAppleScriptString(centerLocation) : ''}. Results displayed in Maps app."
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

  // Alternative method using URL schemes for better integration
  private async openMapsUrl(url: string): Promise<CallToolResult> {
    const script = `
      tell application "System Events"
        try
          open location "${this.escapeAppleScriptString(url)}"
          return "Maps URL opened successfully"
        on error errorMessage
          return "Error opening Maps URL: " & errorMessage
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
      return this.formatErrorResult(result.error || 'Failed to open Maps URL');
    }

    return this.formatSuccessResult(`🗺️ **Maps Opened**\n\n${result.output}`);
  }
}
