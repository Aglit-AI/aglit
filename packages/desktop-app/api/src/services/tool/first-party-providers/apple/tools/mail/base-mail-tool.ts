import { BaseAppleTool } from '../../base-apple-tool';
import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

interface MailboxMetadata {
  rowId: number;
  url: string;
  accountId: string;
  accountEmail?: string;
  friendlyPath: string;
  label: string;
  messageCount: number;
  unreadCount: number;
}

/**
 * Base class for Mail tools with shared utilities
 */
export abstract class BaseMailTool extends BaseAppleTool {
  private static messageFileCache: Map<number, string> = new Map();
  private static mailDirectoryCache: string | null = null;
  private static mailboxMetadataCache: MailboxMetadata[] | null = null;

  get providerId(): string {
    return 'apple';
  }

  get requiredAppleBundleId(): string | undefined {
    return 'com.apple.mail';
  }

  get desktopAppleBundleId(): string | undefined {
    return 'com.apple.mail';
  }

  get categories(): string[] {
    return ['Apple', 'Mail'];
  }

  /**
   * Execute a direct SQLite query against the Mail Envelope Index database
   * This bypasses AppleScript and queries the database directly for better performance
   */
  protected async executeDirectQuery<T = any>(query: string, params: any[] = []): Promise<T[]> {
    const mailDir = this.getMailDirectory();
    const dbPath = path.join(mailDir, 'MailData', 'Envelope Index');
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
  protected getMailDirectory(): string {
    if (BaseMailTool.mailDirectoryCache) {
      return BaseMailTool.mailDirectoryCache;
    }

    const root = path.join(os.homedir(), 'Library', 'Mail');
    if (!fs.existsSync(root)) {
      throw new Error('Mail directory not found. Open the Mail app once to initialize it.');
    }

    const entries = fs.readdirSync(root, { withFileTypes: true });
    const versionDirs = entries
      .filter(entry => entry.isDirectory() && /^V\d+/i.test(entry.name))
      .map(entry => entry.name)
      .sort((a, b) => Number.parseInt(b.slice(1), 10) - Number.parseInt(a.slice(1), 10));

    for (const dir of versionDirs) {
      const candidate = path.join(root, dir);
      const envelopePath = path.join(candidate, 'MailData', 'Envelope Index');
      if (fs.existsSync(envelopePath)) {
        BaseMailTool.mailDirectoryCache = candidate;
        return candidate;
      }
    }

    throw new Error('Unable to locate the Mail data directory (Envelope Index).');
  }

  /**
   * Locate the on-disk .emlx file for a given message ROWID.
   * Results are cached to avoid repeated filesystem scans for the same message.
   */
  protected async locateMessageFile(rowId: number, timeoutMs = 5000): Promise<string | null> {
    const cachedPath = BaseMailTool.messageFileCache.get(rowId);
    if (cachedPath && fs.existsSync(cachedPath)) {
      return cachedPath;
    }

    const mailDir = this.getMailDirectory();

    try {
      const { stdout } = await Promise.race([
        execAsync(`find "${mailDir}" -name "${rowId}.emlx" -type f 2>/dev/null | head -1`),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Message file search timed out')), timeoutMs)
        ),
      ]);

      const resolvedPath = stdout.trim();
      if (resolvedPath && fs.existsSync(resolvedPath)) {
        BaseMailTool.messageFileCache.set(rowId, resolvedPath);
        return resolvedPath;
      }
    } catch (error) {
      console.warn(
        `⚠️ [MailTool] Unable to locate message file for ROWID ${rowId}:`,
        error instanceof Error ? error.message : error
      );
    }

    return null;
  }

  protected parseEmlxFile(filePath: string): { headers: string; body: string } {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const lines = raw.split('\n');

    // The first line contains the byte length – skip it.
    const emailContent = lines.slice(1).join('\n');
    const headerEndIndex = emailContent.indexOf('\n\n');

    if (headerEndIndex < 0) {
      return { headers: '', body: this.normalizeMessageBody(emailContent) };
    }

    const headers = emailContent.substring(0, headerEndIndex);
    const body = emailContent.substring(headerEndIndex + 2);
    return {
      headers,
      body: this.normalizeMessageBody(body),
    };
  }

  protected normalizeMessageBody(rawBody: string): string {
    return rawBody
      .replace(/\r/g, '')
      .replace(/\u0000/g, '')
      .trim();
  }

  protected buildBodyPreview(
    body: string,
    maxLength = 280
  ): { preview: string; truncated: boolean } {
    const normalized = body.replace(/\s+/g, ' ').trim();

    if (!normalized) {
      return {
        preview: 'No message body available.',
        truncated: false,
      };
    }

    if (normalized.length <= maxLength) {
      return {
        preview: normalized,
        truncated: false,
      };
    }

    const snippet = normalized.slice(0, maxLength).trimEnd();
    return {
      preview: `${snippet}…`,
      truncated: true,
    };
  }

  protected async loadMessageBody(
    rowId: number
  ): Promise<{ filePath: string; body: string } | null> {
    const filePath = await this.locateMessageFile(rowId);
    if (!filePath) {
      return null;
    }

    try {
      const { body } = this.parseEmlxFile(filePath);
      return { filePath, body };
    } catch (error) {
      console.error(`❌ [MailTool] Failed to parse message file ${filePath}:`, error);
      return null;
    }
  }

  protected escapeAppleScriptString(str: string): string {
    return str.replace(/'/g, "''");
  }

  protected async resolveMailbox(mailbox: string): Promise<MailboxMetadata | null> {
    const allMailboxes = await this.getMailboxMetadata();
    const trimmed = (mailbox ?? '').trim();
    if (trimmed.length === 0) {
      return null;
    }

    const numeric = Number(trimmed);
    if (Number.isInteger(numeric)) {
      const byRowId = allMailboxes.find(mb => mb.rowId === numeric);
      if (byRowId) {
        return byRowId;
      }
    }

    const normalized = trimmed.toLowerCase();

    const directFriendly = allMailboxes.filter(mb => mb.friendlyPath.toLowerCase() === normalized);
    if (directFriendly.length > 0) {
      return this.pickPreferredMailbox(directFriendly);
    }

    const parts = trimmed.split('/');
    if (parts.length > 1) {
      const accountPart = parts[0].trim();
      const mailboxPart = parts.slice(1).join('/').trim();
      const normalizedAccount = accountPart.toLowerCase();
      const normalizedMailbox = mailboxPart.toLowerCase();

      if (accountPart.includes('@')) {
        const accountId = await this.lookupAccountIdByEmail(accountPart);
        if (accountId) {
          const accountMatches = allMailboxes.filter(
            mb => mb.accountId.toLowerCase() === accountId.toLowerCase()
          );
          const mailboxMatch = this.findMailboxInAccount(accountMatches, normalizedMailbox);
          if (mailboxMatch) {
            return mailboxMatch;
          }
          if (accountMatches.length > 0) {
            return this.pickPreferredMailbox(accountMatches);
          }
        }
      }

      const accountMatches = allMailboxes.filter(
        mb =>
          mb.accountId.toLowerCase() === normalizedAccount ||
          (mb.accountEmail && mb.accountEmail.toLowerCase() === normalizedAccount)
      );

      if (accountMatches.length > 0) {
        const mailboxMatch = this.findMailboxInAccount(accountMatches, normalizedMailbox);
        if (mailboxMatch) {
          return mailboxMatch;
        }

        return this.pickPreferredMailbox(accountMatches);
      }
    }

    const labelMatches = allMailboxes.filter(mb => mb.label.toLowerCase() === normalized);
    if (labelMatches.length > 0) {
      return this.pickPreferredMailbox(labelMatches);
    }

    const accountMatches = allMailboxes.filter(
      mb =>
        mb.accountId.toLowerCase() === normalized ||
        (mb.accountEmail && mb.accountEmail.toLowerCase() === normalized)
    );
    if (accountMatches.length > 0) {
      return this.pickPreferredMailbox(accountMatches);
    }

    const partialMatches = allMailboxes.filter(
      mb =>
        mb.friendlyPath.toLowerCase() === normalized ||
        mb.friendlyPath.toLowerCase().includes(normalized) ||
        mb.url.toLowerCase().includes(normalized)
    );
    if (partialMatches.length > 0) {
      return this.pickPreferredMailbox(partialMatches);
    }

    return null;
  }

  private findMailboxInAccount(
    mailboxes: MailboxMetadata[],
    normalizedMailbox: string
  ): MailboxMetadata | null {
    if (mailboxes.length === 0) {
      return null;
    }

    if (!normalizedMailbox) {
      const inboxes = mailboxes.filter(mb => mb.label.toLowerCase() === 'inbox');
      if (inboxes.length > 0) {
        return this.pickPreferredMailbox(inboxes);
      }
      return this.pickPreferredMailbox(mailboxes);
    }

    const exactMatches = mailboxes.filter(
      mb =>
        mb.friendlyPath.toLowerCase() === normalizedMailbox ||
        mb.label.toLowerCase() === normalizedMailbox
    );

    if (exactMatches.length > 0) {
      return this.pickPreferredMailbox(exactMatches);
    }

    const partialMatches = mailboxes.filter(mb =>
      mb.friendlyPath.toLowerCase().includes(normalizedMailbox)
    );
    if (partialMatches.length > 0) {
      return this.pickPreferredMailbox(partialMatches);
    }

    return null;
  }

  private async lookupAccountIdByEmail(email: string): Promise<string | null> {
    const sanitized = email.trim();
    if (!sanitized) {
      return null;
    }

    const baseQuery = `
      SELECT mb.url AS url
      FROM messages msg
      JOIN mailboxes mb ON msg.mailbox = mb.ROWID
      JOIN addresses addr ON addr.ROWID = msg.sender
      WHERE addr.address = ?
      LIMIT 1
    `;

    let results = await this.executeDirectQuery<{ url: string }>(baseQuery, [sanitized]);

    if (results.length === 0) {
      const recipientQuery = `
        SELECT mb.url AS url
        FROM recipients r
        JOIN addresses addr ON r.address = addr.ROWID
        JOIN messages msg ON r.message = msg.ROWID
        JOIN mailboxes mb ON msg.mailbox = mb.ROWID
        WHERE addr.address = ?
        LIMIT 1
      `;
      results = await this.executeDirectQuery<{ url: string }>(recipientQuery, [sanitized]);
    }

    if (results.length === 0) {
      return null;
    }

    return this.extractAccountIdFromUrl(results[0].url);
  }

  protected async getMailboxMetadata(): Promise<MailboxMetadata[]> {
    if (BaseMailTool.mailboxMetadataCache) {
      return BaseMailTool.mailboxMetadataCache;
    }

    const rows = await this.executeDirectQuery<{
      ROWID: number;
      url: string;
      message_count: number;
      unread_count: number;
    }>(
      `SELECT
         m.ROWID,
         m.url,
         COUNT(msg.ROWID) AS message_count,
         SUM(CASE WHEN msg.read = 0 THEN 1 ELSE 0 END) AS unread_count
       FROM mailboxes m
       LEFT JOIN messages msg ON msg.mailbox = m.ROWID AND msg.deleted = 0
       WHERE m.url IS NOT NULL
       GROUP BY m.ROWID, m.url`
    );

    const uniqueAccounts = new Set<string>();
    const metadata: MailboxMetadata[] = [];

    for (const row of rows) {
      if (!row.url) continue;
      const parsed = this.parseMailboxUrl(
        row.ROWID,
        row.url,
        row.message_count ?? 0,
        row.unread_count ?? 0
      );
      if (parsed) {
        metadata.push(parsed);
        uniqueAccounts.add(parsed.accountId);
      }
    }

    const accountEmails = await this.buildAccountEmailMap(Array.from(uniqueAccounts));
    metadata.forEach(entry => {
      if (accountEmails.has(entry.accountId)) {
        entry.accountEmail = accountEmails.get(entry.accountId);
      }
    });

    BaseMailTool.mailboxMetadataCache = metadata;
    return metadata;
  }

  private parseMailboxUrl(
    rowId: number,
    url: string,
    messageCount: number,
    unreadCount: number
  ): MailboxMetadata | null {
    const match = url.match(/^\w+:\/\/([^\/]+)\/(.*)$/);
    if (!match) {
      return null;
    }

    const [, accountPart, pathPart] = match;
    const rawSegments = pathPart.split('/').filter(Boolean);
    const decodedSegments = rawSegments
      .map(segment => decodeURIComponent(segment))
      .map(segment => segment.replace(/\.mbox$/i, ''))
      .filter(segment => segment.length > 0);

    const friendlyPath = decodedSegments.join('/') || 'INBOX';
    const label = decodedSegments[decodedSegments.length - 1] || 'INBOX';

    return {
      rowId,
      url,
      accountId: accountPart,
      friendlyPath,
      label,
      messageCount,
      unreadCount,
    };
  }

  private async buildAccountEmailMap(accountIds: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    for (const accountId of accountIds) {
      const email = await this.lookupEmailForAccount(accountId);
      if (email) {
        map.set(accountId, email);
      }
    }
    return map;
  }

  private async lookupEmailForAccount(accountId: string): Promise<string | null> {
    const mailboxQuery = `
      SELECT ROWID
      FROM mailboxes
      WHERE instr(url, ?) > 0
      LIMIT 1
    `;
    const mailboxRows = await this.executeDirectQuery<{ ROWID: number }>(mailboxQuery, [
      `${accountId}/`,
    ]);
    if (mailboxRows.length === 0) {
      return null;
    }

    const mailboxRowId = mailboxRows[0].ROWID;

    const recipientQuery = `
      SELECT DISTINCT addr.address AS address
      FROM recipients r
      JOIN addresses addr ON r.address = addr.ROWID
      JOIN messages msg ON r.message = msg.ROWID
      WHERE msg.mailbox = ?
        AND addr.address LIKE '%@%'
      LIMIT 1
    `;

    let result = await this.executeDirectQuery<{ address: string }>(recipientQuery, [mailboxRowId]);
    if (result.length > 0) {
      return result[0].address;
    }

    const senderQuery = `
      SELECT DISTINCT addr.address AS address
      FROM messages msg
      JOIN addresses addr ON msg.sender = addr.ROWID
      WHERE msg.mailbox = ?
        AND addr.address LIKE '%@%'
        AND addr.address NOT LIKE '%noreply%'
        AND addr.address NOT LIKE '%no-reply%'
      LIMIT 1
    `;

    result = await this.executeDirectQuery<{ address: string }>(senderQuery, [mailboxRowId]);
    if (result.length > 0) {
      return result[0].address;
    }

    return null;
  }

  private extractAccountIdFromUrl(url: string): string {
    const match = url.match(/^\w+:\/\/([^\/]+)/);
    if (match) {
      return match[1];
    }
    return url;
  }

  private pickPreferredMailbox(candidates: MailboxMetadata[]): MailboxMetadata | null {
    if (candidates.length === 0) {
      return null;
    }

    const sorted = candidates.slice().sort((a, b) => {
      if (b.messageCount !== a.messageCount) {
        return b.messageCount - a.messageCount;
      }
      if (b.unreadCount !== a.unreadCount) {
        return b.unreadCount - a.unreadCount;
      }
      const bHasEmail = b.accountEmail ? 1 : 0;
      const aHasEmail = a.accountEmail ? 1 : 0;
      if (bHasEmail !== aHasEmail) {
        return bHasEmail - aHasEmail;
      }
      return a.friendlyPath.localeCompare(b.friendlyPath);
    });

    return sorted[0];
  }
}
