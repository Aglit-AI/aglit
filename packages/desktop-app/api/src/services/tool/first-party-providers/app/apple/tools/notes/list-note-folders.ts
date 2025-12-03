import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * List available folders in Apple Notes
 */
export class ListNoteFoldersTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_list_note_folders';
  }

  get name(): string {
    return 'p1_app_list_note_folders';
  }

  get displayName(): string {
    return 'List Note Folders';
  }

  get description(): string {
    return 'List all available folders in Apple Notes with note counts';
  }

  get shortDescription(): string {
    return 'List note folders';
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
      properties: {},
    };
  }

  async execute(_args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const script = `
        tell application "Notes"
          set foldersList to folders
          set foldersCount to count of foldersList

          if foldersCount is 0 then
            return "No folders found"
          end if

          set resultList to {}

          repeat with i from 1 to foldersCount
            set currentFolder to item i of foldersList
            set folderName to name of currentFolder
            set notesCount to count of notes of currentFolder

            set folderInfo to (i as string) & ". " & folderName & " (" & notesCount & " notes)"
            set end of resultList to folderInfo
          end repeat

          return "📁 Available folders (" & foldersCount & " total):\\n" & (resultList as string)
        end tell
      `;

      const context: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to list folders');
      }

      return this.formatSuccessResult(`📁 **Available Folders**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [ListNoteFoldersTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to list folders');
    }
  }
}
