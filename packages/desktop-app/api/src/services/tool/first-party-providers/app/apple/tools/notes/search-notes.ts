import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * Search for notes by content or title in Apple Notes
 */
export class SearchNotesTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_search_notes';
  }

  get name(): string {
    return 'p1_app_search_notes';
  }

  get displayName(): string {
    return 'Search Notes';
  }

  get description(): string {
    return 'Search for notes by content or title in Apple Notes';
  }

  get shortDescription(): string {
    return 'Search notes';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredAppleBundleId(): string | undefined {
    return 'Notes';
  }

  get desktopAppleBundleId(): string | undefined {
    return 'com.apple.Notes';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        query: {
          type: 'string',
          description: 'Search query for note content or title',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 10)',
          default: 10,
          minimum: 1,
          maximum: 50,
        },
      },
      required: ['query'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { query, limit = 10 } = args;

      if (!query || query.trim().length === 0) {
        return this.formatErrorResult('Search query is required');
      }

      const escapedQuery = this.escapeAppleScriptString(query);

      const script = `
        tell application "Notes"
          set allNotes to notes
          set searchResults to {}
          set resultCount to 0

          repeat with currentNote in allNotes
            if resultCount >= ${limit} then exit repeat

            set noteName to name of currentNote
            set noteContent to body of currentNote

            if (noteName contains "${escapedQuery}") or (noteContent contains "${escapedQuery}") then
              set resultCount to resultCount + 1
              set noteFolder to name of folder of currentNote
              set noteModified to modification date of currentNote

              set noteInfo to noteName & " (Folder: " & noteFolder & ", Modified: " & (noteModified as string) & ")"
              set end of searchResults to noteInfo
            end if
          end repeat

          if searchResults is {} then
            return "No notes found matching: ${escapedQuery}"
          else
            return "Found " & (count of searchResults) & " notes matching '${escapedQuery}':\\n" & (searchResults as string)
          end if
        end tell
      `;

      const context: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to search notes');
      }

      return this.formatSuccessResult(`🔍 **Search Results**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [SearchNotesTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to search notes');
    }
  }
}
