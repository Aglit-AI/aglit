import { CallToolResult } from '@aglit-ai/types';
import { exec } from 'child_process';
import { promisify } from 'util';
import { BaseTool } from '../../../base-tool';
import { ToolExecutionContext } from '../../../../tool-provider-types';
import {
  hasNewOutlookIndexedDb,
  listNewOutlookMessages,
  readNewOutlookMessage,
} from './new-outlook-indexeddb';
import { runOutlookScript } from './outlook-utils';

const execAsync = promisify(exec);

export class WindowsMailTool extends BaseTool {
  get id(): string {
    return 'office_app_mail';
  }

  get name(): string {
    return 'office_app_mail';
  }

  get displayName(): string {
    return 'Mail';
  }

  get description(): string {
    return 'Open the default mail client to compose a message.';
  }

  get categories(): string[] {
    return ['Windows'];
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (process.platform !== 'win32') {
      return this.createErrorResult('Windows Mail tools are only available on Windows.');
    }

    const { action } = args ?? {};
    if (!action) {
      return this.createErrorResult('action is required');
    }

    switch (action) {
      case 'list':
        return this.listMessages(args);
      case 'send':
      case 'create':
        return this.composeEmail(args);
      case 'read':
        return this.readMessage(args);
      default:
        return this.createErrorResult(
          `Unsupported action: ${action}. Available actions: list, read, send, create.`
        );
    }
  }

  private async composeEmail(args: Record<string, any>): Promise<CallToolResult> {
    const { to, cc, bcc, subject, body } = args ?? {};

    if (!Array.isArray(to) || to.length === 0) {
      return this.createErrorResult('to (array of email addresses) is required');
    }

    const mailto = this.buildMailto({
      to,
      cc,
      bcc,
      subject,
      body,
    });

    try {
      const escaped = this.escapePowerShellSingleQuotes(mailto);
      await execAsync(`powershell -NoProfile -Command "Start-Process -FilePath '${escaped}'"`);

      return this.createSuccessResult(
        { success: true, operation: 'send', mailto },
        '📧 Opened the default mail client to compose the message.'
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to open mail client'
      );
    }
  }

  private async listMessages(args: Record<string, any>): Promise<CallToolResult> {
    const script = `
  $limit = [int]$args.limit
  if (-not $limit -or $limit -le 0) { $limit = 10 }
  $folder = $namespace.GetDefaultFolder(6)
  $items = $folder.Items
  $items.Sort("[ReceivedTime]", $true)
  $results = @()
  foreach ($item in $items) {
    if ($null -eq $item) { continue }
    $results += [pscustomobject]@{
      id = $item.EntryID
      subject = $item.Subject
      sender = $item.SenderEmailAddress
      received = $item.ReceivedTime
      unread = $item.UnRead
    }
    if ($results.Count -ge $limit) { break }
  }
  Write-Json @{ success = $true; data = $results }
`;

    const result = await runOutlookScript<Array<Record<string, any>>>(script, args);
    if (!result.success) {
      const fallback = await this.tryNewOutlookList(args, result.error);
      if (fallback) {
        return fallback;
      }
      return this.createErrorResult(result.error || 'Failed to list messages.');
    }

    const messages = result.data ?? [];
    const message =
      messages.length === 0
        ? 'No messages found.'
        : `📬 Inbox messages (${messages.length}):\n${messages
            .map(
              (msg, index) =>
                `${index + 1}. ${msg.subject || '(No subject)'} — ${msg.sender || 'Unknown'}`
            )
            .join('\n')}`;
    return this.createSuccessResult(
      { messages, success: true, operation: 'list', source: 'classic_outlook' },
      message
    );
  }

  private async readMessage(args: Record<string, any>): Promise<CallToolResult> {
    const { messageId } = args ?? {};
    if (!messageId) {
      return this.createErrorResult('messageId is required for read');
    }

    const script = `
  $item = $null
  try {
    $item = $namespace.GetItemFromID($args.messageId)
  } catch {
    $item = $null
  }

  if ($null -eq $item) {
    Write-Json @{ success = $true; data = $null }
    return
  }

  $data = [pscustomobject]@{
    id = $item.EntryID
    subject = $item.Subject
    sender = $item.SenderEmailAddress
    received = $item.ReceivedTime
    body = $item.Body
  }
  Write-Json @{ success = $true; data = $data }
`;

    const result = await runOutlookScript<Record<string, any> | null>(script, args);
    if (!result.success) {
      const fallback = await this.tryNewOutlookRead(messageId, result.error);
      if (fallback) {
        return fallback;
      }
      return this.createErrorResult(result.error || 'Failed to read message.');
    }

    if (!result.data) {
      return this.createSuccessResult(
        { message: null, success: true, operation: 'read' },
        `Message not found for id ${messageId}.`
      );
    }

    return this.createSuccessResult(
      { message: result.data, success: true, operation: 'read', source: 'classic_outlook' },
      `📧 ${result.data.subject || '(No subject)'}\nFrom: ${result.data.sender || 'Unknown'}\n\n${
        result.data.body || ''
      }`.trim()
    );
  }


  private async tryNewOutlookList(
    args: Record<string, any>,
    errorMessage?: string
  ): Promise<CallToolResult | null> {
    if (!this.shouldFallbackToNewOutlook(errorMessage)) {
      return null;
    }
    const available = await hasNewOutlookIndexedDb();
    if (!available) {
      return null;
    }
    const limit = typeof args?.limit === 'number' ? Math.max(1, args.limit) : 10;
    const messages = await listNewOutlookMessages(limit);
    const summary = messages
      .map(
        (msg, index) => `${index + 1}. ${msg.subject || '(No subject)'} - ${msg.sender || 'Unknown'}`
      )
      .join('\n');
    const message =
      messages.length === 0
        ? 'No messages found.'
        : `Inbox messages (${messages.length}):\n${summary}`;
    return this.createSuccessResult(
      { messages, success: true, operation: 'list', source: 'new_outlook' },
      message
    );
  }

  private async tryNewOutlookRead(
    messageId: string,
    errorMessage?: string
  ): Promise<CallToolResult | null> {
    if (!this.shouldFallbackToNewOutlook(errorMessage)) {
      return null;
    }
    const available = await hasNewOutlookIndexedDb();
    if (!available) {
      return null;
    }
    const message = await readNewOutlookMessage(messageId);
    if (!message) {
      return this.createSuccessResult(
        { message: null, success: true, operation: 'read', source: 'new_outlook' },
        `Message not found for id ${messageId}.`
      );
    }
    const body = message.body || '';
    const detail = `${message.subject || '(No subject)'}\nFrom: ${message.sender || 'Unknown'}\n\n${body}`.trim();
    return this.createSuccessResult(
      { message, success: true, operation: 'read', source: 'new_outlook' },
      detail
    );
  }

  private shouldFallbackToNewOutlook(errorMessage?: string): boolean {
    if (!errorMessage) {
      return false;
    }
    const normalized = errorMessage.toLowerCase();
    return (
      normalized.includes('class not registered') ||
      normalized.includes('80040154') ||
      normalized.includes('outlook.application')
    );
  }

  private buildMailto(input: {
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject?: string;
    body?: string;
  }): string {
    const toList = input.to.map(addr => encodeURIComponent(addr)).join(',');
    const params: Record<string, string> = {};

    if (Array.isArray(input.cc) && input.cc.length > 0) {
      params.cc = input.cc.join(',');
    }
    if (Array.isArray(input.bcc) && input.bcc.length > 0) {
      params.bcc = input.bcc.join(',');
    }
    if (typeof input.subject === 'string' && input.subject.trim()) {
      params.subject = input.subject;
    }
    if (typeof input.body === 'string' && input.body.trim()) {
      params.body = input.body;
    }

    const query = Object.entries(params)
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join('&');

    return query.length > 0 ? `mailto:${toList}?${query}` : `mailto:${toList}`;
  }

  private escapePowerShellSingleQuotes(value: string): string {
    return value.replace(/'/g, "''");
  }
}
