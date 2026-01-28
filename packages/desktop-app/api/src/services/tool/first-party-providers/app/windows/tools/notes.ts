import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../../base-tool';
import { ToolExecutionContext } from '../../../../tool-provider-types';
import { runOutlookScript } from './outlook-utils';

type NoteInfo = {
  subject: string;
  body?: string;
  id?: string;
  createdAt?: string;
  modifiedAt?: string;
};

export class WindowsNotesTool extends BaseTool {
  get id(): string {
    return 'office_app_notes';
  }

  get name(): string {
    return 'office_app_notes';
  }

  get displayName(): string {
    return 'Notes';
  }

  get description(): string {
    return 'Manage Outlook notes on Windows.';
  }

  get categories(): string[] {
    return ['Windows'];
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (process.platform !== 'win32') {
      return this.createErrorResult('Windows Notes tools are only available on Windows.');
    }

    const { action } = args ?? {};
    if (!action) {
      return this.createErrorResult('action is required');
    }

    switch (action) {
      case 'list_folders':
        return this.listFolders();
      case 'list':
        return this.listNotes(args);
      case 'search':
        return this.searchNotes(args);
      case 'read':
        return this.readNote(args);
      case 'create':
        return this.createNote(args);
      case 'update':
        return this.updateNote(args);
      case 'delete':
        return this.deleteNote(args);
      default:
        return this.createErrorResult(
          `Unsupported action: ${action}. Use list_folders, list, search, read, create, update, or delete.`
        );
    }
  }

  private async listFolders(): Promise<CallToolResult> {
    const script = `
  $folder = $namespace.GetDefaultFolder(12)
  $results = @($folder.Name)
  foreach ($sub in $folder.Folders) {
    $results += $sub.Name
  }
  Write-Json @{ success = $true; data = $results }
`;

    const result = await runOutlookScript<string[]>(script);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to list note folders.');
    }

    const folders = result.data ?? [];
    const message =
      folders.length === 0
        ? 'No note folders found.'
        : `🗂️ Note folders:\n${folders.map((folder, index) => `${index + 1}. ${folder}`).join('\n')}`;
    return this.createSuccessResult({ folders, success: true, operation: 'list_folders' }, message);
  }

  private async listNotes(args: Record<string, any>): Promise<CallToolResult> {
    const script = `
  $limit = [int]$args.limit
  if (-not $limit -or $limit -le 0) { $limit = 20 }
  $folder = $namespace.GetDefaultFolder(12)
  $items = $folder.Items
  $results = @()
  foreach ($item in $items) {
    if ($null -eq $item) { continue }
    $results += [pscustomobject]@{
      subject = $item.Subject
      id = $item.EntryID
      createdAt = $item.CreationTime
      modifiedAt = $item.LastModificationTime
    }
    if ($results.Count -ge $limit) { break }
  }
  Write-Json @{ success = $true; data = $results }
`;

    const result = await runOutlookScript<NoteInfo[]>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to list notes.');
    }

    const notes = result.data ?? [];
    const message =
      notes.length === 0
        ? 'No notes found.'
        : `📝 Notes (${notes.length}):\n${notes
            .map((note, index) => `${index + 1}. ${note.subject || '(No subject)'}`)
            .join('\n')}`;
    return this.createSuccessResult({ notes, success: true, operation: 'list' }, message);
  }

  private async searchNotes(args: Record<string, any>): Promise<CallToolResult> {
    const { query } = args ?? {};
    if (!query) {
      return this.createErrorResult('query is required for search');
    }

    const script = `
  $query = $args.query.ToLower()
  $limit = [int]$args.limit
  if (-not $limit -or $limit -le 0) { $limit = 20 }
  $folder = $namespace.GetDefaultFolder(12)
  $items = $folder.Items
  $results = @()
  foreach ($item in $items) {
    if ($null -eq $item) { continue }
    $subject = ($item.Subject ?? '')
    $body = ($item.Body ?? '')
    if ($subject.ToLower().Contains($query) -or $body.ToLower().Contains($query)) {
      $results += [pscustomobject]@{
        subject = $item.Subject
        id = $item.EntryID
        createdAt = $item.CreationTime
        modifiedAt = $item.LastModificationTime
      }
      if ($results.Count -ge $limit) { break }
    }
  }
  Write-Json @{ success = $true; data = $results }
`;

    const result = await runOutlookScript<NoteInfo[]>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to search notes.');
    }

    const notes = result.data ?? [];
    const message =
      notes.length === 0
        ? `No notes found matching "${query}".`
        : `📝 Found ${notes.length} notes:\n${notes
            .map((note, index) => `${index + 1}. ${note.subject || '(No subject)'}`)
            .join('\n')}`;
    return this.createSuccessResult({ notes, success: true, operation: 'search' }, message);
  }

  private async readNote(args: Record<string, any>): Promise<CallToolResult> {
    const { note_name } = args ?? {};
    if (!note_name) {
      return this.createErrorResult('note_name is required for read');
    }

    const script = `
  $query = $args.note_name.ToLower()
  $folder = $namespace.GetDefaultFolder(12)
  $items = $folder.Items
  $result = $null
  foreach ($item in $items) {
    if ($null -eq $item) { continue }
    $subject = ($item.Subject ?? '')
    if ($subject.ToLower() -eq $query) {
      $result = [pscustomobject]@{
        subject = $item.Subject
        body = $item.Body
        id = $item.EntryID
        createdAt = $item.CreationTime
        modifiedAt = $item.LastModificationTime
      }
      break
    }
  }
  Write-Json @{ success = $true; data = $result }
`;

    const result = await runOutlookScript<NoteInfo | null>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to read note.');
    }

    if (!result.data) {
      return this.createSuccessResult(
        { note: null, success: true, operation: 'read' },
        `No note found matching "${note_name}".`
      );
    }

    return this.createSuccessResult(
      { note: result.data, success: true, operation: 'read' },
      `📝 ${result.data.subject}\n\n${result.data.body ?? ''}`.trim()
    );
  }

  private async createNote(args: Record<string, any>): Promise<CallToolResult> {
    const { title, content } = args ?? {};
    if (!title || !content) {
      return this.createErrorResult('title and content are required for create');
    }

    const script = `
  $note = $outlook.CreateItem(5)
  $note.Subject = $args.title
  $note.Body = $args.content
  $note.Save() | Out-Null
  Write-Json @{ success = $true; data = @{ id = $note.EntryID; subject = $note.Subject } }
`;

    const result = await runOutlookScript<{ id: string; subject: string }>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to create note.');
    }

    return this.createSuccessResult(
      { note: result.data, success: true, operation: 'create' },
      `✅ Note created: ${title}`
    );
  }

  private async updateNote(args: Record<string, any>): Promise<CallToolResult> {
    const { note_name, title, content } = args ?? {};
    if (!note_name) {
      return this.createErrorResult('note_name is required for update');
    }

    const script = `
  $query = $args.note_name.ToLower()
  $folder = $namespace.GetDefaultFolder(12)
  $items = $folder.Items
  $result = $null
  foreach ($item in $items) {
    if ($null -eq $item) { continue }
    $subject = ($item.Subject ?? '')
    if ($subject.ToLower() -eq $query) {
      if ($args.title) { $item.Subject = $args.title }
      if ($args.content) { $item.Body = $args.content }
      $item.Save() | Out-Null
      $result = [pscustomobject]@{
        subject = $item.Subject
        id = $item.EntryID
      }
      break
    }
  }
  Write-Json @{ success = $true; data = $result }
`;

    const result = await runOutlookScript<NoteInfo | null>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to update note.');
    }

    if (!result.data) {
      return this.createSuccessResult(
        { note: null, success: true, operation: 'update' },
        `No note found matching "${note_name}".`
      );
    }

    return this.createSuccessResult(
      { note: result.data, success: true, operation: 'update' },
      `✅ Note updated: ${result.data.subject}`
    );
  }

  private async deleteNote(args: Record<string, any>): Promise<CallToolResult> {
    const { note_name } = args ?? {};
    if (!note_name) {
      return this.createErrorResult('note_name is required for delete');
    }

    const script = `
  $query = $args.note_name.ToLower()
  $folder = $namespace.GetDefaultFolder(12)
  $items = $folder.Items
  $deleted = $false
  foreach ($item in $items) {
    if ($null -eq $item) { continue }
    $subject = ($item.Subject ?? '')
    if ($subject.ToLower() -eq $query) {
      $item.Delete()
      $deleted = $true
      break
    }
  }
  Write-Json @{ success = $true; data = @{ deleted = $deleted } }
`;

    const result = await runOutlookScript<{ deleted: boolean }>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to delete note.');
    }

    const deleted = result.data?.deleted ?? false;
    return this.createSuccessResult(
      { deleted, success: true, operation: 'delete' },
      deleted ? `🗑️ Note deleted: ${note_name}` : `No note found matching "${note_name}".`
    );
  }
}
