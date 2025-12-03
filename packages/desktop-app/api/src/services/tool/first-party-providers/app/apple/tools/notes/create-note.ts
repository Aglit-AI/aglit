import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * Create a new note in Apple Notes
 */
export class CreateNoteTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_create_note';
  }

  get name(): string {
    return 'p1_app_create_note';
  }

  get displayName(): string {
    return 'Create Note';
  }

  get description(): string {
    return 'Create a new note in Apple Notes with title and content';
  }

  get shortDescription(): string {
    return 'Create a new note';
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
        title: {
          type: 'string',
          description: 'Title of the note',
        },
        content: {
          type: 'string',
          description: 'Content/body of the note',
        },
        folder: {
          type: 'string',
          description: 'Folder to organize note in (default: Notes)',
          default: 'Notes',
        },
      },
      required: ['title', 'content'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { title, content, folder = 'Notes' } = args;

      if (!title || !content) {
        return this.formatErrorResult('Title and content are required');
      }

      const script = `
        tell application "Notes"
          try
            set targetFolder to folder "${this.escapeAppleScriptString(folder)}"
          on error
            -- Create folder if it doesn't exist
            set targetFolder to make new folder with properties {name:"${this.escapeAppleScriptString(folder)}"}
          end try

          set newNote to make new note in targetFolder with properties {name:"${this.escapeAppleScriptString(title)}", body:"${this.escapeAppleScriptString(content)}"}

          return "Note created: " & name of newNote & " in folder " & name of targetFolder
        end tell
      `;

      const context: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to create note');
      }

      return this.formatSuccessResult(`📝 **Note Created**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [CreateNoteTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to create note');
    }
  }
}
