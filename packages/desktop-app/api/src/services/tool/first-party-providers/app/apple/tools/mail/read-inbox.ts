import { CallToolResult } from '@aglit-ai/types';
import { BaseMailTool } from './base-mail-tool';

/**
 * Tool for reading inbox messages via macOS Mail app
 */
export class ReadInboxTool extends BaseMailTool {
  get id(): string {
    return 'p1_app_read_inbox';
  }

  get name(): string {
    return 'p1_app_read_inbox';
  }

  get displayName(): string {
    return 'Read Inbox';
  }

  get description(): string {
    return 'Read messages from a mailbox in the macOS Mail app.';
  }

  get shortDescription(): string {
    return 'Read mailbox messages';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        mailbox: {
          type: 'string',
          description:
            'Mailbox to read from. Can be an email address (e.g., "allen@aglit.ai"), account ID, or mailbox name (e.g., "INBOX", "[Gmail]/All Mail"). Use list_mailboxes to see all available mailboxes.',
          default: 'INBOX',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 10)',
          default: 10,
          minimum: 1,
          maximum: 50,
        },
        offset: {
          type: 'number',
          description: 'Number of messages to skip (for pagination, default: 0)',
          default: 0,
          minimum: 0,
        },
      },
      required: [],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { mailbox = 'INBOX', limit = 10, offset = 0 } = args;

      const mailboxInfo = await this.resolveMailbox(mailbox);
      if (!mailboxInfo) {
        return this.formatErrorResult(
          `Mailbox '${mailbox}' could not be found. Try p1_app_list_mailboxes for available options.`
        );
      }

      const query = `
        SELECT
          m.ROWID as id,
          subj.subject,
          addr.address as sender,
          datetime(m.date_received, 'unixepoch', 'localtime') as received,
          CASE WHEN m.read = 0 THEN '🆕' ELSE '📖' END as status
        FROM messages m
        LEFT JOIN subjects subj ON m.subject = subj.ROWID
        LEFT JOIN addresses addr ON m.sender = addr.ROWID
        WHERE m.mailbox = ?
          AND m.deleted = 0
        ORDER BY m.date_received DESC
        LIMIT ? OFFSET ?
      `;

      const results = await this.executeDirectQuery<{
        id: number;
        subject: string;
        sender: string;
        received: string;
        status: string;
      }>(query, [mailboxInfo.rowId, limit, offset]);

      if (results.length === 0) {
        return this.formatSuccessResult(
          `📥 **${mailboxInfo.friendlyPath} Contents**\n\nNo messages found at offset ${offset}`
        );
      }

      const previewCount = Math.min(results.length, 5);
      const enrichedResults = await Promise.all(
        results.map(async (msg, idx) => {
          if (idx >= previewCount) {
            return {
              ...msg,
              preview: null as string | null,
              previewTruncated: false,
              hasLocalCopy: false,
            };
          }

          const bodyInfo = await this.loadMessageBody(msg.id);
          if (!bodyInfo) {
            return {
              ...msg,
              preview: null as string | null,
              previewTruncated: false,
              hasLocalCopy: false,
            };
          }

          const { preview, truncated } = this.buildBodyPreview(bodyInfo.body, 220);
          return { ...msg, preview, previewTruncated: truncated, hasLocalCopy: true };
        })
      );

      const messageList = enrichedResults
        .map((msg, idx) => {
          const lines: string[] = [];
          lines.push(`${msg.status} ${offset + idx + 1}. From: ${msg.sender}`);
          lines.push(`   Subject: ${msg.subject}`);
          lines.push(`   Date: ${msg.received}`);

          if (msg.preview) {
            lines.push(`   Preview: ${msg.preview}${msg.previewTruncated ? ' (truncated)' : ''}`);
          } else if (msg.hasLocalCopy === false && idx < previewCount) {
            lines.push(
              '   Preview: Content not downloaded locally yet. Open the message in Mail first.'
            );
          }

          lines.push(
            `   Full content: use p1_app_read_message with message_index=${offset + idx + 1}.`
          );
          return lines.join('\n');
        })
        .join('\n\n');

      const previewMessage =
        results.length > 0
          ? `Included ${Math.min(previewCount, results.length)} message preview${previewCount === 1 ? '' : 's'} for quick scanning.`
          : '';

      return this.formatSuccessResult(
        `📥 **${mailboxInfo.friendlyPath} Contents**\n\n` +
          `Showing ${results.length} messages starting at position ${offset + 1}. ${previewMessage}\n\n${messageList}`
      );
    } catch (error: any) {
      console.error(`❌ [ReadInboxTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to read inbox');
    }
  }
}
