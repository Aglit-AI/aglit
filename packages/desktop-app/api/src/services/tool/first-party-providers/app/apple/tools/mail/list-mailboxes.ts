import { CallToolResult } from '@aglit-ai/types';
import { BaseMailTool } from './base-mail-tool';

/**
 * Tool for listing available mailboxes in macOS Mail app
 */
export class ListMailboxesTool extends BaseMailTool {
  get id(): string {
    return 'p1_app_list_mailboxes';
  }

  get name(): string {
    return 'p1_app_list_mailboxes';
  }

  get displayName(): string {
    return 'List Mailboxes';
  }

  get description(): string {
    return 'List all available mailboxes and email accounts in the macOS Mail app.';
  }

  get shortDescription(): string {
    return 'List mailboxes';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {},
      required: [],
    };
  }

  async execute(_args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const query = `
        SELECT
          m.ROWID,
          m.url,
          COUNT(msg.ROWID) as message_count,
          SUM(CASE WHEN msg.read = 0 THEN 1 ELSE 0 END) as unread_count
        FROM mailboxes m
        LEFT JOIN messages msg ON msg.mailbox = m.ROWID AND msg.deleted = 0
        WHERE m.url IS NOT NULL
        GROUP BY m.ROWID, m.url
        HAVING message_count > 0
        ORDER BY m.url
      `;

      const results = await this.executeDirectQuery<{
        ROWID: number;
        url: string;
        message_count: number;
        unread_count: number;
      }>(query);

      if (results.length === 0) {
        return this.formatSuccessResult('📫 **Available Mailboxes**\n\nNo mailboxes found');
      }

      // Group by account ID (extracted from URL)
      const accountGroups = new Map<string, typeof results>();
      results.forEach(mb => {
        const accountMatch = mb.url.match(/imap:\/\/([^\/]+)/);
        const accountId = accountMatch ? accountMatch[1] : 'local';
        if (!accountGroups.has(accountId)) {
          accountGroups.set(accountId, []);
        }
        accountGroups.get(accountId)!.push(mb);
      });

      // Get email addresses for each account by checking recipients AND senders
      const accountEmails = new Map<string, string>();
      for (const [accountId] of accountGroups) {
        // Try recipients first (most reliable for owned accounts)
        const recipientQuery = `
          SELECT DISTINCT addr.address
          FROM recipients r
          JOIN addresses addr ON r.address = addr.ROWID
          JOIN messages msg ON r.message = msg.ROWID
          WHERE msg.mailbox IN (
            SELECT ROWID FROM mailboxes WHERE url LIKE '%${accountId}%' LIMIT 1
          )
          AND addr.address LIKE '%@%'
          AND addr.address NOT LIKE 'allen@aglit.ai'
          LIMIT 1
        `;

        // Try sender addresses as fallback
        const senderQuery = `
          SELECT DISTINCT addr.address
          FROM addresses addr
          JOIN messages msg ON msg.sender = addr.ROWID
          WHERE msg.mailbox IN (
            SELECT ROWID FROM mailboxes WHERE url LIKE '%${accountId}%' LIMIT 1
          )
          AND addr.address LIKE '%@%'
          AND addr.address NOT LIKE '%noreply%'
          AND addr.address NOT LIKE '%no-reply%'
          LIMIT 1
        `;

        try {
          let emailResult = await this.executeDirectQuery<{ address: string }>(recipientQuery);
          if (emailResult.length === 0) {
            emailResult = await this.executeDirectQuery<{ address: string }>(senderQuery);
          }
          if (emailResult.length > 0) {
            accountEmails.set(accountId, emailResult[0].address);
          }
        } catch (error) {
          // Skip if can't determine email
        }
      }

      const accountSummaries: string[] = [];
      let accountIndex = 1;

      accountGroups.forEach((mailboxes, accountId) => {
        const email = accountEmails.get(accountId);
        const header = email
          ? `${accountIndex}. ${email}`
          : `${accountIndex}. Account ${accountIndex}`;

        accountSummaries.push(header);

        if (!email) {
          accountSummaries.push(`   (No primary email detected. Account ID: ${accountId})`);
        }

        mailboxes.forEach(mb => {
          const urlParts = mb.url.split('/');
          const mailboxLabel = decodeURIComponent(urlParts[urlParts.length - 1] || mb.url);
          const stats: string[] = [];
          stats.push(`${mb.message_count} messages`);
          if (mb.unread_count > 0) {
            stats.push(`${mb.unread_count} unread`);
          }

          const mailboxParam = mailboxLabel || accountId;
          accountSummaries.push(`   - ${mailboxLabel}`);
          accountSummaries.push(`     ${stats.join(', ')}`);
          accountSummaries.push(`     Use mailbox parameter: "${mailboxParam}"`);
        });

        accountSummaries.push(`   Advanced account ID: ${accountId}`);
        accountSummaries.push('');
        accountIndex++;
      });

      return this.formatSuccessResult(
        `📫 **Available Mailboxes**\n\n` +
          `Found ${results.length} mailboxes across ${accountGroups.size} account${accountGroups.size === 1 ? '' : 's'}.\n` +
          `Pick the mailbox parameter shown below to read or search messages.\n\n${accountSummaries.join('\n')}`
      );
    } catch (error: any) {
      console.error(`❌ [ListMailboxesTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to list mailboxes');
    }
  }
}
