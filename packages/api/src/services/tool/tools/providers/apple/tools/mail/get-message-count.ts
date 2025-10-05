import { CallToolResult } from '@aglit-ai/types';
import { BaseMailTool } from './base-mail-tool';

/**
 * Tool for getting message count in a mailbox
 */
export class GetMessageCountTool extends BaseMailTool {
  get id(): string {
    return '1p_apple_get_message_count';
  }

  get name(): string {
    return '1p_apple_get_message_count';
  }

  get description(): string {
    return 'Get total and unread message count for a mailbox in the macOS Mail app.';
  }

  get shortDescription(): string {
    return 'Get message count';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        mailbox: {
          type: 'string',
          description: 'Mailbox to count messages in. Can be an email address (e.g., "allen@aglit.ai"), account ID, or mailbox name (e.g., "INBOX", "[Gmail]/All Mail"). Use list_mailboxes to see all available mailboxes.',
          default: 'INBOX'
        }
      },
      required: []
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { mailbox = 'INBOX' } = args;

      // Resolve email address to account ID if needed
      const resolvedMailbox = await this.resolveMailboxPattern(mailbox);

      const query = `
        SELECT
          COUNT(*) as total_messages,
          SUM(CASE WHEN read = 0 THEN 1 ELSE 0 END) as unread_messages
        FROM messages
        WHERE mailbox = (SELECT ROWID FROM mailboxes WHERE url LIKE '%${this.escapeAppleScriptString(resolvedMailbox)}%' LIMIT 1)
          AND deleted = 0
      `;

      const results = await this.executeDirectQuery<{
        total_messages: number;
        unread_messages: number;
      }>(query);

      if (results.length === 0) {
        return this.formatErrorResult(`Mailbox not found: ${mailbox}`);
      }

      const { total_messages, unread_messages } = results[0];

      return this.formatSuccessResult(
        `📊 **${mailbox} Statistics**\n\nTotal messages: ${total_messages}\nUnread messages: ${unread_messages}`
      );
    } catch (error: any) {
      console.error(`❌ [GetMessageCountTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to get message count');
    }
  }
}
