import { CallToolResult } from '@aglit-ai/types';
import { BaseMailTool } from './base-mail-tool';

/**
 * Tool for reading a specific message by index
 * This bypasses AppleScript by directly reading from the filesystem
 */
export class ReadMessageTool extends BaseMailTool {
  get id(): string {
    return 'p1_app_read_message';
  }

  get name(): string {
    return 'p1_app_read_message';
  }

  get displayName(): string {
    return 'Read Message';
  }

  get description(): string {
    return 'Read a specific message by its index number from the macOS Mail app.';
  }

  get shortDescription(): string {
    return 'Read specific message';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        message_index: {
          type: 'number',
          description: 'Message index to read (1-based, required)',
          minimum: 1,
        },
        mailbox: {
          type: 'string',
          description:
            'Mailbox to read from. Can be an email address (e.g., "allen@aglit.ai"), account ID, or mailbox name (e.g., "INBOX", "[Gmail]/All Mail"). Use list_mailboxes to see all available mailboxes.',
          default: 'INBOX',
        },
      },
      required: ['message_index'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { message_index, mailbox = 'INBOX' } = args;

      if (!message_index || message_index < 1) {
        return this.formatErrorResult('Message index is required and must be greater than 0');
      }

      const mailboxInfo = await this.resolveMailbox(mailbox);
      if (!mailboxInfo) {
        return this.formatErrorResult(
          `Mailbox '${mailbox}' could not be found. Try p1_app_list_mailboxes to see available options.`
        );
      }

      // Step 1: Query SQLite to get message metadata and ROWID
      const query = `
        SELECT
          m.ROWID as message_id,
          subj.subject,
          addr.address as sender,
          datetime(m.date_received, 'unixepoch', 'localtime') as received,
          CASE WHEN m.read = 0 THEN 'Unread' ELSE 'Read' END as status
        FROM messages m
        LEFT JOIN subjects subj ON m.subject = subj.ROWID
        LEFT JOIN addresses addr ON m.sender = addr.ROWID
        WHERE m.mailbox = ?
          AND m.deleted = 0
        ORDER BY m.date_received DESC
        LIMIT 1 OFFSET ?
      `;

      const results = await this.executeDirectQuery<{
        message_id: number;
        subject: string;
        sender: string;
        received: string;
        status: string;
      }>(query, [mailboxInfo.rowId, message_index - 1]);

      if (results.length === 0) {
        return this.formatErrorResult(
          `Message index ${message_index} not found in ${mailboxInfo.friendlyPath}`
        );
      }

      const message = results[0];

      const bodyInfo = await this.loadMessageBody(message.message_id);
      if (!bodyInfo) {
        return this.formatErrorResult(
          `Email file not found locally for message #${message_index}. Open this email in Mail to download it, then try again.`
        );
      }

      const normalizedBody = this.normalizeMessageBody(bodyInfo.body);
      const MAX_DISPLAY_CHARS = 4000;
      const truncated = normalizedBody.length > MAX_DISPLAY_CHARS;
      const displayBody = truncated
        ? `${normalizedBody.substring(0, MAX_DISPLAY_CHARS).trimEnd()}\n\n[Content truncated. Open in Mail for the full message.]`
        : normalizedBody;

      return this.formatSuccessResult(
        `📧 **Message #${message_index}**\n\n` +
          `**From:** ${message.sender}\n` +
          `**Subject:** ${message.subject}\n` +
          `**Date:** ${message.received}\n` +
          `**Status:** ${message.status}\n\n` +
          `**--- Content ---**\n${displayBody}`
      );
    } catch (error: any) {
      console.error(`❌ [ReadMessageTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to read message');
    }
  }
}
