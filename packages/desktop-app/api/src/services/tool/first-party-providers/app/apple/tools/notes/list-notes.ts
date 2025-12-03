import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * List notes from a specific folder in Apple Notes
 */
export class ListNotesTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_list_notes';
  }

  get name(): string {
    return 'p1_app_list_notes';
  }

  get displayName(): string {
    return 'List Notes';
  }

  get description(): string {
    return 'List notes from a specific folder in Apple Notes';
  }

  get shortDescription(): string {
    return 'List notes from a folder';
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
        folder: {
          type: 'string',
          description: 'Folder name to list notes from (default: Notes)',
          default: 'Notes',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 10)',
          default: 10,
          minimum: 1,
          maximum: 50,
        },
      },
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { folder = 'Notes', limit = 10 } = args;

      const script = `
        tell application "Notes"
          try
            set targetFolder to folder "${this.escapeAppleScriptString(folder)}"
            set notesList to notes of targetFolder
            set notesCount to count of notesList

            if notesCount is 0 then
              return "No notes found in folder: ${this.escapeAppleScriptString(folder)}"
            end if

            set resultList to {}
            set maxNotes to ${limit}
            if notesCount < maxNotes then set maxNotes to notesCount

            repeat with i from 1 to maxNotes
              set currentNote to item i of notesList
              set noteName to name of currentNote
              set noteCreated to creation date of currentNote
              set noteModified to modification date of currentNote

              set noteInfo to (i as string) & ". " & noteName & " (Created: " & (noteCreated as string) & ", Modified: " & (noteModified as string) & ")"
              set end of resultList to noteInfo
            end repeat

            return "📝 " & "${folder}" & " folder (" & notesCount & " total notes, showing " & maxNotes & "):\\n" & (resultList as string)
          on error errorMessage
            return "Error: Could not access folder '" & "${folder}" & "' - " & errorMessage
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
        return this.formatErrorResult(result.error || 'Failed to list notes');
      }

      return this.formatSuccessResult(`📝 **Notes in ${folder}**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [ListNotesTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to list notes');
    }
  }
}
