import { CallToolResult } from '@aglit-ai/types';
import { BaseMailTool } from './base-mail-tool';
import * as os from 'os';
import * as path from 'path';

/**
 * Tool for reading inbox messages via macOS Mail app
 */
export class ReadInboxTool extends BaseMailTool {
  get id(): string {
    return '1p_apple_read_inbox';
  }

  get name(): string {
    return '1p_apple_read_inbox';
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
          description: 'Mailbox to read from. Can be an email address (e.g., "allen@aglit.ai"), account ID, or mailbox name (e.g., "INBOX", "[Gmail]/All Mail"). Use list_mailboxes to see all available mailboxes.',
          default: 'INBOX'
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 10)',
          default: 10,
          minimum: 1,
          maximum: 50
        },
        offset: {
          type: 'number',
          description: 'Number of messages to skip (for pagination, default: 0)',
          default: 0,
          minimum: 0
        }
      },
      required: []
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { mailbox = 'INBOX', limit = 10, offset = 0 } = args;

      // Resolve email address to account ID if needed
      const resolvedMailbox = await this.resolveMailboxPattern(mailbox);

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
        WHERE m.mailbox = (SELECT ROWID FROM mailboxes WHERE url LIKE '%${this.escapeAppleScriptString(resolvedMailbox)}%' LIMIT 1)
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
      }>(query, [limit, offset]);

      if (results.length === 0) {
        return this.formatSuccessResult(`📥 **${mailbox} Contents**\n\nNo messages found at offset ${offset}`);
      }

      // Add glob patterns so LLM can read full content if needed
      const mailDir = path.join(os.homedir(), 'Library', 'Mail', 'V10');
      const messageList = results
        .map((msg, idx) => {
          const globPattern = `${mailDir}/**/${msg.id}.emlx`;
          return (
            `${msg.status} ${offset + idx + 1}. From: ${msg.sender}\n` +
            `   Subject: ${msg.subject}\n` +
            `   Date: ${msg.received}\n` +
            `   Read full content fast: 1) run Glob("${globPattern}") to get the .emlx path, 2) run ReadFile on that path.`
          );
        })
        .join('\n\n');

      return this.formatSuccessResult(
        `📥 **${mailbox} Contents**\n\n` +
        `Showing ${results.length} messages from position ${offset + 1}.\n` +
        `To search message content, use Glob tool with the pattern provided, then Read the file.\n\n${messageList}`
      );
    } catch (error: any) {
      console.error(`❌ [ReadInboxTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to read inbox');
    }
  }
}
