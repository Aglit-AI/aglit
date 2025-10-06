import { CallToolResult } from '@aglit-ai/types';
import { BaseMailTool } from './base-mail-tool';
import * as os from 'os';
import * as path from 'path';

/**
 * Tool for searching messages in macOS Mail app
 * Note: Searches only subject and sender (message body content requires reading .emlx files)
 */
export class SearchMessagesTool extends BaseMailTool {
  get id(): string {
    return '1p_apple_search_messages';
  }

  get name(): string {
    return '1p_apple_search_messages';
  }

  get description(): string {
    return 'Search messages by subject or sender in the macOS Mail app. For content search, use the glob patterns provided in results.';
  }

  get shortDescription(): string {
    return 'Search messages';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        query: {
          type: 'string',
          description: 'Search query for subject or sender (required)'
        },
        mailbox: {
          type: 'string',
          description: 'Mailbox to search in. Can be an email address (e.g., "allen@aglit.ai"), account ID, or mailbox name (e.g., "INBOX", "[Gmail]/All Mail"). Use list_mailboxes to see all available mailboxes.',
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
      required: ['query']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { query, mailbox = 'INBOX', limit = 10, offset = 0 } = args;

      if (!query || query.trim().length === 0) {
        return this.formatErrorResult('Search query is required');
      }

      // Resolve email address to account ID if needed
      const resolvedMailbox = await this.resolveMailboxPattern(mailbox);

      const searchQuery = `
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
          AND (
            subj.subject LIKE '%' || ? || '%'
            OR addr.address LIKE '%' || ? || '%'
          )
        ORDER BY m.date_received DESC
        LIMIT ? OFFSET ?
      `;

      const results = await this.executeDirectQuery<{
        id: number;
        subject: string;
        sender: string;
        received: string;
        status: string;
      }>(searchQuery, [query, query, limit, offset]);

      if (results.length === 0) {
        return this.formatSuccessResult(
          `🔍 **Search Results**\n\nNo messages found matching '${query}' in subject/sender.\n` +
          `Note: This search only checks subject and sender. To search message body content, ` +
          `first use read_inbox to get messages, then use the Glob patterns provided to read and search individual .emlx files.`
        );
      }

      // Add glob patterns so LLM can read full content if needed
      const mailDir = path.join(os.homedir(), 'Library', 'Mail', 'V10');
      const messageList = results
        .map((msg) => {
          const globPattern = `${mailDir}/**/${msg.id}.emlx`;
          return `${msg.status} From: ${msg.sender}\n   Subject: ${msg.subject}\n   Date: ${msg.received}\n   To search content: Glob("${globPattern}") then Read the result`;
        })
        .join('\n\n');

      return this.formatSuccessResult(
        `🔍 **Search Results**\n\n` +
        `Found ${results.length} matches for '${query}' in subject/sender (showing from position ${offset + 1}).\n` +
        `To search message body content, use Glob with the pattern provided, then Read and search the file.\n\n${messageList}`
      );
    } catch (error: any) {
      console.error(`❌ [SearchMessagesTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to search messages');
    }
  }
}
