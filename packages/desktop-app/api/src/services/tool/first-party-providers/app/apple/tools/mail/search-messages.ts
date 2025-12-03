import { CallToolResult } from '@aglit-ai/types';
import { BaseMailTool } from './base-mail-tool';

/**
 * Tool for searching messages in macOS Mail app
 * Note: Searches only subject and sender (message body content requires reading .emlx files)
 */
export class SearchMessagesTool extends BaseMailTool {
  get id(): string {
    return 'p1_app_search_messages';
  }

  get name(): string {
    return 'p1_app_search_messages';
  }

  get displayName(): string {
    return 'Search Messages';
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
          description: 'Search query for subject or sender (required)',
        },
        mailbox: {
          type: 'string',
          description:
            'Mailbox to search in. Can be an email address (e.g., "allen@aglit.ai"), account ID, or mailbox name (e.g., "INBOX", "[Gmail]/All Mail"). Use list_mailboxes to see all available mailboxes.',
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
      required: ['query'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { query, mailbox = 'INBOX', limit = 10, offset = 0 } = args;

      if (!query || query.trim().length === 0) {
        return this.formatErrorResult('Search query is required');
      }

      const normalizedMailbox = mailbox.trim().toLowerCase();
      const searchAllMailboxes =
        normalizedMailbox.length === 0 ||
        normalizedMailbox === 'all' ||
        normalizedMailbox === 'all_mailboxes' ||
        normalizedMailbox === 'any' ||
        normalizedMailbox === '*';

      let mailboxInfo = null as Awaited<ReturnType<typeof this.resolveMailbox>>;
      if (!searchAllMailboxes) {
        mailboxInfo = await this.resolveMailbox(mailbox);
        if (!mailboxInfo) {
          return this.formatErrorResult(
            `Mailbox '${mailbox}' could not be found. Try p1_app_list_mailboxes for available options.`
          );
        }
      }

      const searchQuery = searchAllMailboxes
        ? `
          SELECT
            m.ROWID as id,
            subj.subject,
            addr.address as sender,
            datetime(m.date_received, 'unixepoch', 'localtime') as received,
            CASE WHEN m.read = 0 THEN '🆕' ELSE '📖' END as status,
            m.mailbox as mailbox_rowid
          FROM messages m
          LEFT JOIN subjects subj ON m.subject = subj.ROWID
          LEFT JOIN addresses addr ON m.sender = addr.ROWID
          WHERE m.deleted = 0
            AND (
              subj.subject LIKE '%' || ? || '%'
              OR addr.address LIKE '%' || ? || '%'
            )
          ORDER BY m.date_received DESC
          LIMIT ? OFFSET ?
        `
        : `
          SELECT
            m.ROWID as id,
            subj.subject,
            addr.address as sender,
            datetime(m.date_received, 'unixepoch', 'localtime') as received,
            CASE WHEN m.read = 0 THEN '🆕' ELSE '📖' END as status,
            m.mailbox as mailbox_rowid
          FROM messages m
          LEFT JOIN subjects subj ON m.subject = subj.ROWID
          LEFT JOIN addresses addr ON m.sender = addr.ROWID
          WHERE m.mailbox = ?
            AND m.deleted = 0
            AND (
              subj.subject LIKE '%' || ? || '%'
              OR addr.address LIKE '%' || ? || '%'
            )
          ORDER BY m.date_received DESC
          LIMIT ? OFFSET ?
        `;

      const params = searchAllMailboxes
        ? [query, query, limit, offset]
        : [mailboxInfo!.rowId, query, query, limit, offset];

      const results = await this.executeDirectQuery<{
        id: number;
        subject: string;
        sender: string;
        received: string;
        status: string;
        mailbox_rowid: number;
      }>(searchQuery, params);

      if (results.length === 0) {
        return this.formatSuccessResult(
          `🔍 **Search Results**\n\nNo messages found matching '${query}' in subject/sender.\n` +
            `Note: This search only checks subject and sender. To search message body content, ` +
            `first use read_inbox to get messages, then use the Glob patterns provided to read and search individual .emlx files.`
        );
      }

      // Add glob patterns so LLM can read full content if needed
      const mailDir = this.getMailDirectory();
      const mailboxMetadata = searchAllMailboxes ? await this.getMailboxMetadata() : null;
      const mailboxMap = mailboxMetadata
        ? new Map(mailboxMetadata.map(meta => [meta.rowId, meta]))
        : null;

      const mailboxLabel = (rowId: number) => {
        if (mailboxInfo && !searchAllMailboxes) {
          return mailboxInfo.friendlyPath;
        }
        const meta = mailboxMap?.get(rowId);
        return meta?.friendlyPath ?? `Mailbox ${rowId}`;
      };

      const messageList = results
        .map(msg => {
          const globPattern = `${mailDir}/**/${msg.id}.emlx`;
          const mailboxLine = searchAllMailboxes
            ? `\n   Mailbox: ${mailboxLabel(msg.mailbox_rowid)}`
            : '';
          return `${msg.status} From: ${msg.sender}\n   Subject: ${msg.subject}\n   Date: ${msg.received}${mailboxLine}\n   To search content: Glob("${globPattern}") then Read the result`;
        })
        .join('\n\n');

      const scopeLabel = searchAllMailboxes ? 'All Mailboxes' : mailboxInfo!.friendlyPath;

      return this.formatSuccessResult(
        `🔍 **Search Results — ${scopeLabel}**\n\n` +
          `Found ${results.length} matches for '${query}' in subject/sender (showing from position ${offset + 1}).\n` +
          `To search message body content, use Glob with the pattern provided, then Read and search the file.\n\n${messageList}`
      );
    } catch (error: any) {
      console.error(`❌ [SearchMessagesTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to search messages');
    }
  }
}
