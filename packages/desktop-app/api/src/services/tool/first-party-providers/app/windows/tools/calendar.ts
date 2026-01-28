import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../../base-tool';
import { ToolExecutionContext } from '../../../../tool-provider-types';
import { runOutlookScript } from './outlook-utils';

type CalendarEvent = {
  subject: string;
  start: string;
  end: string;
  location?: string;
  organizer?: string;
  id?: string;
};

export class WindowsCalendarTool extends BaseTool {
  get id(): string {
    return 'office_app_calendar';
  }

  get name(): string {
    return 'office_app_calendar';
  }

  get displayName(): string {
    return 'Calendar';
  }

  get description(): string {
    return 'List and create calendar events via Outlook on Windows.';
  }

  get categories(): string[] {
    return ['Windows'];
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (process.platform !== 'win32') {
      return this.createErrorResult('Windows Calendar tools are only available on Windows.');
    }

    const { action } = args ?? {};
    if (!action) {
      return this.createErrorResult('action is required');
    }

    switch (action) {
      case 'list':
        return this.listEvents(args);
      case 'create':
        return this.createEvent(args);
      default:
        return this.createErrorResult(`Unsupported action: ${action}. Use list or create.`);
    }
  }

  private async listEvents(args: Record<string, any>): Promise<CallToolResult> {
    const script = `
  $daysAhead = [int]$args.daysAhead
  if (-not $daysAhead -or $daysAhead -le 0) { $daysAhead = 7 }
  $limit = [int]$args.limit
  if (-not $limit -or $limit -le 0) { $limit = 20 }

  $folder = $namespace.GetDefaultFolder(9)
  $items = $folder.Items
  $items.Sort("[Start]")
  $items.IncludeRecurrences = $true

  $now = Get-Date
  $end = $now.AddDays($daysAhead)
  $results = @()

  foreach ($item in $items) {
    if ($null -eq $item -or $null -eq $item.Start) { continue }
    if ($item.Start -lt $now -or $item.Start -gt $end) { continue }
    $results += [pscustomobject]@{
      subject = $item.Subject
      start = $item.Start
      end = $item.End
      location = $item.Location
      organizer = $item.Organizer
      id = $item.EntryID
    }
    if ($results.Count -ge $limit) { break }
  }

  Write-Json @{ success = $true; data = $results }
`;

    const result = await runOutlookScript<CalendarEvent[]>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to list calendar events.');
    }

    const events = result.data ?? [];
    const message =
      events.length === 0
        ? 'No upcoming events found.'
        : `📅 Upcoming events (${events.length}):\n${events
            .map(
              (event, index) =>
                `${index + 1}. ${event.subject || '(No subject)'} — ${new Date(
                  event.start
                ).toLocaleString()}`
            )
            .join('\n')}`;

    return this.createSuccessResult({ events, success: true, operation: 'list' }, message);
  }

  private async createEvent(args: Record<string, any>): Promise<CallToolResult> {
    const { eventTitle, startDate } = args ?? {};
    if (!eventTitle || !startDate) {
      return this.createErrorResult('eventTitle and startDate are required for create');
    }

    const script = `
  $title = $args.eventTitle
  $start = [datetime]::Parse($args.startDate)
  $end = $null
  if ($args.endDate) { $end = [datetime]::Parse($args.endDate) }
  if (-not $end) { $end = $start.AddHours(1) }

  $appt = $outlook.CreateItem(1)
  $appt.Subject = $title
  $appt.Start = $start
  $appt.End = $end
  if ($args.location) { $appt.Location = $args.location }
  if ($args.notes) { $appt.Body = $args.notes }
  $appt.Save() | Out-Null

  Write-Json @{ success = $true; data = @{ id = $appt.EntryID; subject = $appt.Subject; start = $appt.Start; end = $appt.End } }
`;

    const result = await runOutlookScript<{
      id: string;
      subject: string;
      start: string;
      end: string;
    }>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to create calendar event.');
    }

    return this.createSuccessResult(
      { event: result.data, success: true, operation: 'create' },
      `✅ Calendar event created: ${eventTitle}`
    );
  }
}
