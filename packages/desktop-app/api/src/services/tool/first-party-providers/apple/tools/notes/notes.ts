import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS, ERROR_MESSAGES } from '../../constants';

/**
 * Tool for managing notes via macOS Notes app
 */
export class NotesTool extends BaseAppleTool {
  get id(): string {
    return 'p1_apple_notes';
  }

  get name(): string {
    return 'p1_apple_notes';
  }

  get description(): string {
    return 'Create, read, search, and manage notes using the macOS Notes app. Can organize notes in folders and search by content.';
  }

  get shortDescription(): string {
    return 'Create and manage notes';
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
        action: {
          type: 'string',
          enum: ['create', 'list', 'search', 'read', 'update', 'delete', 'list_folders'],
          description:
            'Action to perform: create new note, list notes, search notes, read specific note, update note, delete note, or list folders',
        },
        title: {
          type: 'string',
          description: 'Note title (required for create action, optional for update)',
        },
        content: {
          type: 'string',
          description: 'Note content/body (required for create action, optional for update)',
        },
        folder: {
          type: 'string',
          description: 'Folder name to organize note in (optional, default: Notes)',
          default: 'Notes',
        },
        query: {
          type: 'string',
          description: 'Search query for note content or title (required for search action)',
        },
        note_name: {
          type: 'string',
          description:
            'Name of the note to read, update, or delete (required for read, update, delete actions)',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 10)',
          default: 10,
          minimum: 1,
          maximum: 50,
        },
      },
      required: ['action'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { action, title, content, folder = 'Notes', query, note_name, limit = 10 } = args;

      if (!action) {
        return this.formatErrorResult('Action is required');
      }

      switch (action) {
        case 'create':
          return await this.createNote(title, content, folder);
        case 'list':
          return await this.listNotes(folder, limit);
        case 'search':
          return await this.searchNotes(query, limit);
        case 'read':
          return await this.readNote(note_name, folder);
        case 'update':
          return await this.updateNote(note_name, title, content, folder);
        case 'delete':
          return await this.deleteNote(note_name, folder);
        case 'list_folders':
          return await this.listFolders();
        default:
          return this.formatErrorResult(`Unknown action: ${action}`);
      }
    } catch (error: any) {
      console.error(`❌ [NotesTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to execute notes operation');
    }
  }

  private async createNote(
    title: string,
    content: string,
    folder: string
  ): Promise<CallToolResult> {
    if (!title || !content) {
      return this.formatErrorResult('Title and content are required for create action');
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
  }

  private async listNotes(folder: string, limit: number): Promise<CallToolResult> {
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

          return "📝 " & folder & " folder (" & notesCount & " total notes, showing " & maxNotes & "):\\n" & (resultList as string)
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
  }

  private async searchNotes(query: string, limit: number): Promise<CallToolResult> {
    if (!query || query.trim().length === 0) {
      return this.formatErrorResult('Search query is required for search action');
    }

    const script = `
      tell application "Notes"
        set allNotes to notes
        set searchResults to {}
        set resultCount to 0

        repeat with currentNote in allNotes
          if resultCount >= ${limit} then exit repeat

          set noteName to name of currentNote
          set noteContent to body of currentNote

          if (noteName contains "${query}") or (noteContent contains "${query}") then
            set resultCount to resultCount + 1
            set noteFolder to name of folder of currentNote
            set noteModified to modification date of currentNote

            set noteInfo to noteName & " (Folder: " & noteFolder & ", Modified: " & (noteModified as string) & ")"
            set end of searchResults to noteInfo
          end if
        end repeat

        if searchResults is {} then
          return "No notes found matching: ${query}"
        else
          return "Found " & (count of searchResults) & " notes matching '${query}':\\n" & (searchResults as string)
        end if
      end tell
    `;

    const context: AppleScriptContext = {
      script: script.replace(/\${query}/g, this.escapeAppleScriptString(query)),
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to search notes');
    }

    return this.formatSuccessResult(`🔍 **Search Results**\n\n${result.output}`);
  }

  private async readNote(noteName: string, folder: string): Promise<CallToolResult> {
    if (!noteName) {
      return this.formatErrorResult('Note name is required for read action');
    }

    const script = `
      tell application "Notes"
        try
          set targetFolder to folder "${this.escapeAppleScriptString(folder)}"
          set notesList to notes of targetFolder

          repeat with currentNote in notesList
            if name of currentNote is "${this.escapeAppleScriptString(noteName)}" then
              set noteContent to body of currentNote
              set noteCreated to creation date of currentNote
              set noteModified to modification date of currentNote

              return "📝 " & name of currentNote & "\\n" & "Folder: " & name of targetFolder & "\\n" & "Created: " & (noteCreated as string) & "\\n" & "Modified: " & (noteModified as string) & "\\n\\n--- Content ---\\n" & noteContent
            end if
          end repeat

          return "Note not found: ${this.escapeAppleScriptString(noteName)} in folder ${this.escapeAppleScriptString(folder)}"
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
  }

  private async updateNote(
    noteName: string,
    newTitle?: string,
    newContent?: string,
    folder: string = 'Notes'
  ): Promise<CallToolResult> {
    if (!noteName) {
      return this.formatErrorResult('Note name is required for update action');
    }

    if (!newTitle && !newContent) {
      return this.formatErrorResult('At least title or content must be provided for update action');
    }

    const script = `
      tell application "Notes"
        try
          set targetFolder to folder "${this.escapeAppleScriptString(folder)}"
          set notesList to notes of targetFolder
          set noteFound to false

          repeat with currentNote in notesList
            if name of currentNote is "${this.escapeAppleScriptString(noteName)}" then
              set noteFound to true
              ${newTitle ? `set name of currentNote to "${this.escapeAppleScriptString(newTitle)}"` : ''}
              ${newContent ? `set body of currentNote to "${this.escapeAppleScriptString(newContent)}"` : ''}

              return "Note updated: " & name of currentNote
            end if
          end repeat

          if not noteFound then
            return "Note not found: ${this.escapeAppleScriptString(noteName)} in folder ${this.escapeAppleScriptString(folder)}"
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
  }

  private async deleteNote(noteName: string, folder: string): Promise<CallToolResult> {
    if (!noteName) {
      return this.formatErrorResult('Note name is required for delete action');
    }

    const script = `
      tell application "Notes"
        try
          set targetFolder to folder "${this.escapeAppleScriptString(folder)}"
          set notesList to notes of targetFolder
          set noteFound to false

          repeat with currentNote in notesList
            if name of currentNote is "${this.escapeAppleScriptString(noteName)}" then
              set noteFound to true
              delete currentNote
              return "Note deleted: ${this.escapeAppleScriptString(noteName)}"
            end if
          end repeat

          if not noteFound then
            return "Note not found: ${this.escapeAppleScriptString(noteName)} in folder ${this.escapeAppleScriptString(folder)}"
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
  }

  private async listFolders(): Promise<CallToolResult> {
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
  }
}
