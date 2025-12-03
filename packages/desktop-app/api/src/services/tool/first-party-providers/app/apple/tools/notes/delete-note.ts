import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * Delete a note from Apple Notes
 */
export class DeleteNoteTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_delete_note';
  }

  get name(): string {
    return 'p1_app_delete_note';
  }

  get displayName(): string {
    return 'Delete Note';
  }

  get description(): string {
    return 'Delete a note from Apple Notes';
  }

  get shortDescription(): string {
    return 'Delete note';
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

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        note_name: {
          type: 'string',
          description: 'Name of the note to delete',
        },
        folder: {
          type: 'string',
          description: 'Folder containing the note (default: Notes)',
          default: 'Notes',
        },
      },
      required: ['note_name'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { note_name, folder = 'Notes' } = args;

      if (!note_name) {
        return this.formatErrorResult('Note name is required');
      }

      const script = `
        tell application "Notes"
          try
            set targetFolder to folder "${this.escapeAppleScriptString(folder)}"
            set notesList to notes of targetFolder
            set noteFound to false

            repeat with currentNote in notesList
              if name of currentNote is "${this.escapeAppleScriptString(note_name)}" then
                set noteFound to true
                delete currentNote
                return "Note deleted: ${this.escapeAppleScriptString(note_name)}"
              end if
            end repeat

            if not noteFound then
              return "Note not found: ${this.escapeAppleScriptString(note_name)} in folder ${this.escapeAppleScriptString(folder)}"
            end if
          on error errorMessage
            return "Error deleting note: " & errorMessage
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
        return this.formatErrorResult(result.error || 'Failed to delete note');
      }

      return this.formatSuccessResult(`🗑️ **Note Deleted**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [DeleteNoteTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to delete note');
    }
  }
}
