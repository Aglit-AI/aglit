import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../../base-tool';
import { ToolExecutionContext } from '../../../../tool-provider-types';
import { runOutlookScript } from './outlook-utils';

type TaskInfo = {
  subject: string;
  dueDate?: string;
  status?: string;
  id?: string;
  list?: string;
};

export class WindowsRemindersTool extends BaseTool {
  get id(): string {
    return 'office_app_reminders';
  }

  get name(): string {
    return 'office_app_reminders';
  }

  get displayName(): string {
    return 'Reminders';
  }

  get description(): string {
    return 'Manage Outlook tasks as reminders on Windows.';
  }

  get categories(): string[] {
    return ['Windows'];
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (process.platform !== 'win32') {
      return this.createErrorResult('Windows Reminders tools are only available on Windows.');
    }

    const { action } = args ?? {};
    if (!action) {
      return this.createErrorResult('action is required');
    }

    switch (action) {
      case 'list_lists':
        return this.listLists();
      case 'create_list':
        return this.createList(args);
      case 'list':
        return this.listTasks(args);
      case 'search':
        return this.searchTasks(args);
      case 'create':
        return this.createTask(args);
      case 'complete':
        return this.completeTask(args);
      case 'delete':
        return this.deleteTask(args);
      default:
        return this.createErrorResult(
          `Unsupported action: ${action}. Use list_lists, create_list, list, search, create, complete, or delete.`
        );
    }
  }

  private async listLists(): Promise<CallToolResult> {
    const script = `
  $folder = $namespace.GetDefaultFolder(13)
  $results = @($folder.Name)
  foreach ($sub in $folder.Folders) {
    $results += $sub.Name
  }
  Write-Json @{ success = $true; data = $results }
`;

    const result = await runOutlookScript<string[]>(script);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to list reminder lists.');
    }

    const lists = result.data ?? [];
    const message =
      lists.length === 0
        ? 'No reminder lists found.'
        : `📋 Reminder lists:\n${lists.map((list, index) => `${index + 1}. ${list}`).join('\n')}`;
    return this.createSuccessResult({ lists, success: true, operation: 'list_lists' }, message);
  }

  private async createList(args: Record<string, any>): Promise<CallToolResult> {
    const { list_name } = args ?? {};
    if (!list_name) {
      return this.createErrorResult('list_name is required for create_list');
    }

    const script = `
  $root = $namespace.GetDefaultFolder(13)
  $existing = $null
  foreach ($sub in $root.Folders) {
    if ($sub.Name -ieq $args.list_name) { $existing = $sub }
  }
  if ($null -eq $existing) {
    $created = $root.Folders.Add($args.list_name)
  } else {
    $created = $existing
  }
  Write-Json @{ success = $true; data = @{ name = $created.Name } }
`;

    const result = await runOutlookScript<{ name: string }>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to create reminder list.');
    }

    return this.createSuccessResult(
      { list: result.data, success: true, operation: 'create_list' },
      `✅ Reminder list ready: ${list_name}`
    );
  }

  private async listTasks(args: Record<string, any>): Promise<CallToolResult> {
    const script = `
  $listName = $args.list_name
  $limit = [int]$args.limit
  if (-not $limit -or $limit -le 0) { $limit = 20 }
  $showCompleted = $true
  if ($args.show_completed -eq $false) { $showCompleted = $false }

  $folder = $namespace.GetDefaultFolder(13)
  if ($listName) {
    foreach ($sub in $folder.Folders) {
      if ($sub.Name -ieq $listName) { $folder = $sub; break }
    }
  }
  $items = $folder.Items
  $results = @()
  foreach ($item in $items) {
    if ($null -eq $item) { continue }
    if (-not $showCompleted -and $item.Complete) { continue }
    $results += [pscustomobject]@{
      subject = $item.Subject
      dueDate = $item.DueDate
      status = if ($item.Complete) { 'completed' } else { 'pending' }
      id = $item.EntryID
      list = $folder.Name
    }
    if ($results.Count -ge $limit) { break }
  }
  Write-Json @{ success = $true; data = $results }
`;

    const result = await runOutlookScript<TaskInfo[]>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to list reminders.');
    }

    const tasks = result.data ?? [];
    const message =
      tasks.length === 0
        ? 'No reminders found.'
        : `✅ Reminders (${tasks.length}):\n${tasks
            .map(
              (task, index) => `${index + 1}. ${task.subject || '(No subject)'} — ${task.status}`
            )
            .join('\n')}`;
    return this.createSuccessResult(
      { reminders: tasks, success: true, operation: 'list' },
      message
    );
  }

  private async searchTasks(args: Record<string, any>): Promise<CallToolResult> {
    const { query } = args ?? {};
    if (!query) {
      return this.createErrorResult('query is required for search');
    }

    const script = `
  $query = $args.query.ToLower()
  $limit = [int]$args.limit
  if (-not $limit -or $limit -le 0) { $limit = 20 }
  $folder = $namespace.GetDefaultFolder(13)
  $items = $folder.Items
  $results = @()
  foreach ($item in $items) {
    if ($null -eq $item) { continue }
    $subject = ($item.Subject ?? '')
    if ($subject.ToLower().Contains($query)) {
      $results += [pscustomobject]@{
        subject = $item.Subject
        dueDate = $item.DueDate
        status = if ($item.Complete) { 'completed' } else { 'pending' }
        id = $item.EntryID
        list = $folder.Name
      }
      if ($results.Count -ge $limit) { break }
    }
  }
  Write-Json @{ success = $true; data = $results }
`;

    const result = await runOutlookScript<TaskInfo[]>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to search reminders.');
    }

    const tasks = result.data ?? [];
    const message =
      tasks.length === 0
        ? `No reminders found matching "${query}".`
        : `✅ Found ${tasks.length} reminders:\n${tasks
            .map(
              (task, index) => `${index + 1}. ${task.subject || '(No subject)'} — ${task.status}`
            )
            .join('\n')}`;
    return this.createSuccessResult(
      { reminders: tasks, success: true, operation: 'search' },
      message
    );
  }

  private async createTask(args: Record<string, any>): Promise<CallToolResult> {
    const { title } = args ?? {};
    if (!title) {
      return this.createErrorResult('title is required for create');
    }

    const script = `
  $task = $outlook.CreateItem(3)
  $task.Subject = $args.title
  if ($args.notes) { $task.Body = $args.notes }
  if ($args.due_date) { $task.DueDate = [datetime]::Parse($args.due_date) }
  $task.Save() | Out-Null
  Write-Json @{ success = $true; data = @{ id = $task.EntryID; subject = $task.Subject } }
`;

    const result = await runOutlookScript<{ id: string; subject: string }>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to create reminder.');
    }

    return this.createSuccessResult(
      { reminder: result.data, success: true, operation: 'create' },
      `✅ Reminder created: ${title}`
    );
  }

  private async completeTask(args: Record<string, any>): Promise<CallToolResult> {
    const { reminder_name } = args ?? {};
    if (!reminder_name) {
      return this.createErrorResult('reminder_name is required for complete');
    }

    const script = `
  $query = $args.reminder_name.ToLower()
  $folder = $namespace.GetDefaultFolder(13)
  $items = $folder.Items
  $updated = $false
  foreach ($item in $items) {
    if ($null -eq $item) { continue }
    $subject = ($item.Subject ?? '')
    if ($subject.ToLower() -eq $query) {
      $item.Complete = $true
      $item.Save() | Out-Null
      $updated = $true
      break
    }
  }
  Write-Json @{ success = $true; data = @{ completed = $updated } }
`;

    const result = await runOutlookScript<{ completed: boolean }>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to complete reminder.');
    }

    const completed = result.data?.completed ?? false;
    return this.createSuccessResult(
      { completed, success: true, operation: 'complete' },
      completed
        ? `✅ Reminder completed: ${reminder_name}`
        : `No reminder found matching "${reminder_name}".`
    );
  }

  private async deleteTask(args: Record<string, any>): Promise<CallToolResult> {
    const { reminder_name } = args ?? {};
    if (!reminder_name) {
      return this.createErrorResult('reminder_name is required for delete');
    }

    const script = `
  $query = $args.reminder_name.ToLower()
  $folder = $namespace.GetDefaultFolder(13)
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
      return this.createErrorResult(result.error || 'Failed to delete reminder.');
    }

    const deleted = result.data?.deleted ?? false;
    return this.createSuccessResult(
      { deleted, success: true, operation: 'delete' },
      deleted
        ? `🗑️ Reminder deleted: ${reminder_name}`
        : `No reminder found matching "${reminder_name}".`
    );
  }
}
