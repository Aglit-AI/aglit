import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import Database from 'better-sqlite3';
import * as os from 'os';
import * as path from 'path';

/**
 * Base class for Mail tools with shared utilities
 */
export abstract class BaseMailTool extends BaseAppleTool {
  get providerId(): string {
    return 'apple';
  }

  get requiredApp(): string | undefined {
    return 'Mail';
  }

  get categories(): string[] {
    return ['Apple', 'Mail'];
  }

  /**
   * Execute a direct SQLite query against the Mail Envelope Index database
   * This bypasses AppleScript and queries the database directly for better performance
   */
  protected async executeDirectQuery<T = any>(query: string, params: any[] = []): Promise<T[]> {
    const dbPath = path.join(os.homedir(), 'Library', 'Mail', 'V10', 'MailData', 'Envelope Index');
    let db: Database.Database | null = null;

    try {
      // Open database in readonly mode for safety
      db = new Database(dbPath, { readonly: true, fileMustExist: true });

      // Execute query
      const stmt = db.prepare(query);
      const results = stmt.all(...params);

      return results as T[];
    } catch (error: any) {
      console.error('❌ [MailTool] Direct query failed:', error);
      throw new Error(`Database query failed: ${error.message}`);
    } finally {
      if (db) {
        db.close();
      }
    }
  }

  /**
   * Resolve mailbox parameter to account ID or URL pattern
   * Handles email addresses, account IDs, or mailbox URLs
   */
  protected async resolveMailboxPattern(mailbox: string): Promise<string> {
    // If it looks like an email address, find the account ID
    if (mailbox.includes('@')) {
      const emailQuery = `
        SELECT DISTINCT substr(url, 8, 36) as account_id
        FROM recipients r
        JOIN addresses addr ON r.address = addr.ROWID
        JOIN messages msg ON r.message = msg.ROWID
        JOIN mailboxes m ON msg.mailbox = m.ROWID
        WHERE addr.address = ?
        LIMIT 1
      `;

      const result = await this.executeDirectQuery<{ account_id: string }>(emailQuery, [mailbox]);
      if (result.length > 0) {
        return result[0].account_id;
      }
      // Fallback: return original if not found (will likely return no results)
      return mailbox;
    }

    // Otherwise return as-is (account ID or mailbox name)
    return mailbox;
  }

  /**
   * Escape special characters in strings for use in SQLite LIKE patterns
   */
  protected escapeAppleScriptString(str: string): string {
    return str.replace(/'/g, "''");
  }

  /**
   * Get the Mail directory path
   */
  protected getMailDirectory(): string {
    return path.join(os.homedir(), 'Library', 'Mail', 'V10');
  }
}
