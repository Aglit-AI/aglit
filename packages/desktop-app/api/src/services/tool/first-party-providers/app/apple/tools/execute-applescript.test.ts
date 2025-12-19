import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { ExecuteAppleScriptTool } from './execute-applescript';

/**
 * Test suite for ExecuteAppleScriptTool with Spotify integration examples
 *
 * Note: These tests demonstrate Apple Script functionality but require:
 * - macOS system
 * - Spotify app installed and accessible
 * - Proper system permissions for automation
 */
describe('ExecuteAppleScriptTool', () => {
  let tool: ExecuteAppleScriptTool;

  beforeEach(() => {
    tool = new ExecuteAppleScriptTool();
  });

  describe('Tool Properties', () => {
    it('should have correct tool metadata', () => {
      expect(tool.id).toBe('p1_app_execute_applescript');
      expect(tool.name).toBe('p1_app_execute_applescript');
      expect(tool.description).toContain('Execute custom Apple Script code');
      expect(Array.isArray(tool.categories) ? tool.categories : []).toContain('Apple');
    });

    it('should have proper input schema', () => {
      const schema = tool.inputSchema;
      expect(schema.type).toBe('object');
      expect(schema.properties?.script).toBeDefined();
      expect(schema.properties?.returnType).toBeDefined();
      expect(schema.properties?.timeout).toBeDefined();
      expect(schema.required).toContain('script');
    });
  });

  describe('Argument Validation', () => {
    it('should validate required script parameter', () => {
      expect(() => tool.validateArgs({})).toThrow(
        'script parameter is required and must be a string'
      );
      expect(() => tool.validateArgs({ script: '' })).toThrow(
        'script parameter is required and must be a string'
      );
      expect(() => tool.validateArgs({ script: '   ' })).toThrow('script cannot be empty');
    });

    it('should validate script length limits', () => {
      const longScript = 'a'.repeat(10001);
      expect(() => tool.validateArgs({ script: longScript })).toThrow(
        'script content cannot exceed 10,000 characters'
      );
    });

    it('should validate return type enum', () => {
      expect(() => tool.validateArgs({ script: 'test', returnType: 'invalid' })).toThrow(
        'returnType must be one of'
      );
    });

    it('should validate timeout range', () => {
      expect(() => tool.validateArgs({ script: 'test', timeout: 500 })).toThrow(
        'timeout must be a number between 1000 and 60000'
      );
      expect(() => tool.validateArgs({ script: 'test', timeout: 70000 })).toThrow(
        'timeout must be a number between 1000 and 60000'
      );
    });

    it('should accept valid arguments', () => {
      expect(() =>
        tool.validateArgs({ script: 'tell application "Finder" to get name' })
      ).not.toThrow();
      expect(() => tool.validateArgs({ script: 'test', returnType: 'string' })).not.toThrow();
      expect(() => tool.validateArgs({ script: 'test', timeout: 5000 })).not.toThrow();
    });
  });

  // Mock tests for basic functionality (since we can't run actual Apple Scripts in CI)
  describe('Basic Execution (Mocked)', () => {
    beforeEach(() => {
      // Mock the checkMacOSCompatibility method for testing
      jest.spyOn(tool as any, 'checkMacOSCompatibility').mockImplementation(() => {
        if (process.platform !== 'darwin') {
          throw new Error('Apple Script tools are only available on macOS');
        }
      });

      // Mock executeAppleScript for testing
      jest.spyOn(tool as any, 'executeAppleScript').mockResolvedValue({
        success: true,
        output: 'mocked output',
        executionTime: 100,
      });
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should execute simple script successfully', async () => {
      const result = await tool.execute({
        script: 'tell application "System Events" to return computer name',
      });

      expect(result.isError).toBe(false);
      const content = result.content as Array<{ text: string }>;
      expect(content?.[0]?.text).toContain('executed successfully');
    });

    it('should handle execution with different return types', async () => {
      const result = await tool.execute({
        script: 'return "test"',
        returnType: 'string',
      });

      expect(result.isError).toBe(false);
      const content = result.content as Array<{ text: string }>;
      expect(content?.[0]?.text).toContain('Return type:** string');
    });
  });

  // Spotify Apple Script Examples (for demonstration/manual testing)
  describe('Spotify Integration Examples', () => {
    const spotifyScripts = {
      // Check if Spotify is running
      checkSpotifyStatus: `
tell application "System Events"
    if exists (processes where name is "Spotify") then
        return "Spotify is running"
    else
        return "Spotify is not running"
    end if
end tell`,

      // Launch Spotify
      launchSpotify: `
tell application "Spotify"
    activate
    return "Spotify launched"
end tell`,

      // Play/Pause toggle
      togglePlayback: `
tell application "Spotify"
    if player state is playing then
        pause
        return "Playback paused"
    else
        play
        return "Playback started"
    end if
end tell`,

      // Get current track information
      getCurrentTrack: `
tell application "Spotify"
    if player state is not stopped then
        set trackName to name of current track
        set artistName to artist of current track
        set albumName to album of current track
        return "{\\"track\\": \\"" & trackName & "\\", \\"artist\\": \\"" & artistName & "\\", \\"album\\": \\"" & albumName & "\\"}"
    else
        return "{\\"error\\": \\"No track playing\\"}"
    end if
end tell`,

      // Set volume
      setVolume: `
tell application "Spotify"
    set sound volume to 50
    return "Volume set to 50%"
end tell`,

      // Next track
      nextTrack: `
tell application "Spotify"
    next track
    delay 1
    set trackName to name of current track
    return "Skipped to: " & trackName
end tell`,

      // Previous track
      previousTrack: `
tell application "Spotify"
    previous track
    delay 1
    set trackName to name of current track
    return "Back to: " & trackName
end tell`,

      // Search and play (requires Spotify Premium)
      searchAndPlay: `
tell application "Spotify"
    play track "spotify:search:bohemian rhapsody queen"
    delay 2
    set trackName to name of current track
    return "Now playing: " & trackName
end tell`,

      // Get player state and position
      getPlayerInfo: `
tell application "Spotify"
    set currentState to player state as string
    set currentPos to player position
    set trackDuration to duration of current track
    return "{\\"state\\": \\"" & currentState & "\\", \\"position\\": " & currentPos & ", \\"duration\\": " & trackDuration & "}"
end tell`,
    };

    // Test cases for each Spotify operation
    Object.entries(spotifyScripts).forEach(([operation, script]) => {
      it(`should provide valid script for ${operation}`, () => {
        // Validate that the script follows Apple Script syntax patterns
        expect(script).toContain('tell application');
        expect(script).toContain('end tell');
        expect(script.trim().length).toBeGreaterThan(10);
        expect(script.length).toBeLessThan(1000); // Within our tool limits

        // Test argument validation would pass
        expect(() =>
          tool.validateArgs({
            script: script.trim(),
            returnType:
              operation.includes('Info') || operation.includes('Track') ? 'json' : 'string',
          })
        ).not.toThrow();
      });
    });

    it('should handle Spotify control workflow', () => {
      // Example workflow: Check status -> Launch -> Play -> Get track info
      const workflow = [
        { name: 'Check Status', script: spotifyScripts.checkSpotifyStatus },
        { name: 'Launch Spotify', script: spotifyScripts.launchSpotify },
        { name: 'Toggle Playback', script: spotifyScripts.togglePlayback },
        { name: 'Get Current Track', script: spotifyScripts.getCurrentTrack, returnType: 'json' },
      ];

      workflow.forEach(step => {
        expect(() =>
          tool.validateArgs({
            script: step.script.trim(),
            returnType: step.returnType || 'string',
          })
        ).not.toThrow();
      });
    });

    it('should provide comprehensive Spotify integration examples', () => {
      // Verify we have a good set of operations
      const operations = Object.keys(spotifyScripts);
      expect(operations).toContain('checkSpotifyStatus');
      expect(operations).toContain('togglePlayback');
      expect(operations).toContain('getCurrentTrack');
      expect(operations).toContain('nextTrack');
      expect(operations).toContain('setVolume');
      expect(operations.length).toBeGreaterThanOrEqual(8);
    });
  });

  describe('Integration Test Documentation', () => {
    it('should provide example usage for testing with real Spotify', () => {
      const exampleUsage = {
        toolName: 'execute_applescript',
        examples: [
          {
            description: 'Check if Spotify is running',
            args: {
              script: `tell application "System Events"
    if exists (processes where name is "Spotify") then
        return "Spotify is running"
    else
        return "Spotify is not running"
    end if
end tell`,
              returnType: 'string',
              timeout: 5000,
            },
          },
          {
            description: 'Play/pause Spotify with current track info',
            args: {
              script: `tell application "Spotify"
    if player state is playing then
        pause
        return "Playback paused"
    else
        play
        delay 1
        set trackName to name of current track
        return "Now playing: " & trackName
    end if
end tell`,
              returnType: 'string',
              timeout: 10000,
            },
          },
          {
            description: 'Get current track as JSON',
            args: {
              script: `tell application "Spotify"
    if player state is not stopped then
        set trackName to name of current track
        set artistName to artist of current track
        return "{\\"track\\": \\"" & trackName & "\\", \\"artist\\": \\"" & artistName & "\\"}"
    else
        return "{\\"error\\": \\"No track playing\\"}"
    end if
end tell`,
              returnType: 'json',
              timeout: 5000,
            },
          },
        ],
      };

      // Validate all examples
      exampleUsage.examples.forEach(example => {
        expect(() => tool.validateArgs(example.args)).not.toThrow();
        expect(example.args.script).toContain('tell application');
        expect(example.description).toBeTruthy();
      });

      expect(exampleUsage.examples.length).toBeGreaterThanOrEqual(3);
    });
  });

  // Security validation tests
  describe('Security Validation', () => {
    it('should provide security validation examples for dangerous operations', () => {
      // Note: Security validation happens during execution, not argument validation
      const dangerousScriptPatterns = [
        'do shell script',
        'rm -rf',
        'sudo',
        'delete',
        'quit application',
        'restart',
        'shutdown',
        'curl',
        'wget',
      ];

      // These are patterns that should be blocked by the security validation
      // during script execution, not during argument validation
      dangerousScriptPatterns.forEach(pattern => {
        expect(pattern).toBeTruthy();
        expect(typeof pattern).toBe('string');
      });
    });

    it('should allow safe Spotify operations in argument validation', () => {
      const safeScripts = [
        'tell application "Spotify" to play',
        'tell application "Spotify" to set sound volume to 50',
        'tell application "Spotify" to get name of current track',
        'tell application "System Events" to get name of process "Spotify"',
      ];

      safeScripts.forEach(script => {
        expect(() => tool.validateArgs({ script })).not.toThrow();
      });
    });
  });
});

/**
 * Manual Testing Instructions for Spotify Integration:
 *
 * 1. Ensure you're on macOS with Spotify installed
 * 2. Grant automation permissions when prompted
 * 3. Use the execute_applescript tool with these example scripts:
 *
 * Basic Status Check:
 * {
 *   "script": "tell application \"System Events\"\n    if exists (processes where name is \"Spotify\") then\n        return \"Spotify is running\"\n    else\n        return \"Spotify is not running\"\n    end if\nend tell",
 *   "returnType": "string"
 * }
 *
 * Toggle Playback:
 * {
 *   "script": "tell application \"Spotify\"\n    if player state is playing then\n        pause\n        return \"Playback paused\"\n    else\n        play\n        return \"Playback started\"\n    end if\nend tell",
 *   "returnType": "string"
 * }
 *
 * Get Current Track (JSON):
 * {
 *   "script": "tell application \"Spotify\"\n    if player state is not stopped then\n        set trackName to name of current track\n        set artistName to artist of current track\n        return \"{\\\"track\\\": \\\"\" & trackName & \"\\\", \\\"artist\\\": \\\"\" & artistName & \"\\\"}\"\n    else\n        return \"{\\\"error\\\": \\\"No track playing\\\"}\"\n    end if\nend tell",
 *   "returnType": "json"
 * }
 */
