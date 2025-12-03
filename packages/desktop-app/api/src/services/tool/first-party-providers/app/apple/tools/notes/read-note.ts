import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * Read a specific note from Apple Notes
 */
export class ReadNoteTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_read_note';
  }

  get name(): string {
    return 'p1_app_read_note';
  }

  get displayName(): string {
    return 'Read Note';
  }

  get description(): string {
    return 'Read the content of a specific note from Apple Notes';
  }

  get shortDescription(): string {
    return 'Read note content';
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
        note_name: {
          type: 'string',
          description: 'Name of the note to read',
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

            repeat with currentNote in notesList
              if name of currentNote is "${this.escapeAppleScriptString(note_name)}" then
                set noteContent to body of currentNote
                set noteCreated to creation date of currentNote
                set noteModified to modification date of currentNote

                return "📝 " & name of currentNote & "\\n" & "Folder: " & name of targetFolder & "\\n" & "Created: " & (noteCreated as string) & "\\n" & "Modified: " & (noteModified as string) & "\\n\\n--- Content ---\\n" & noteContent
              end if
            end repeat

            return "Note not found: ${this.escapeAppleScriptString(note_name)} in folder ${this.escapeAppleScriptString(folder)}"
          on error errorMessage
            return "Error reading note: " & errorMessage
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
        return this.formatErrorResult(result.error || 'Failed to read note');
      }

      return this.formatSuccessResult(`📝 **Note Details**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [ReadNoteTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to read note');
    }
  }
}
