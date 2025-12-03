import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * Update an existing note in Apple Notes
 */
export class UpdateNoteTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_update_note';
  }

  get name(): string {
    return 'p1_app_update_note';
  }

  get displayName(): string {
    return 'Update Note';
  }

  get description(): string {
    return 'Update the title or content of an existing note in Apple Notes';
  }

  get shortDescription(): string {
    return 'Update note';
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
          description: 'Name of the note to update',
        },
        new_title: {
          type: 'string',
          description: 'New title for the note (optional)',
        },
        new_content: {
          type: 'string',
          description: 'New content for the note (optional)',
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

      const { note_name, new_title, new_content, folder = 'Notes' } = args;

      if (!note_name) {
        return this.formatErrorResult('Note name is required');
      }

      if (!new_title && !new_content) {
        return this.formatErrorResult('At least new_title or new_content must be provided');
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
                ${new_title ? `set name of currentNote to "${this.escapeAppleScriptString(new_title)}"` : ''}
                ${new_content ? `set body of currentNote to "${this.escapeAppleScriptString(new_content)}"` : ''}

                return "Note updated: " & name of currentNote
              end if
            end repeat

            if not noteFound then
              return "Note not found: ${this.escapeAppleScriptString(note_name)} in folder ${this.escapeAppleScriptString(folder)}"
            end if
          on error errorMessage
            return "Error updating note: " & errorMessage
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
        return this.formatErrorResult(result.error || 'Failed to update note');
      }

      return this.formatSuccessResult(`✅ **Note Updated**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [UpdateNoteTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to update note');
    }
  }
}
