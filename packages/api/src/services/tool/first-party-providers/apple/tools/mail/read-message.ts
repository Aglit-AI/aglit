import { CallToolResult } from '@aglit-ai/types';
import { BaseMailTool } from './base-mail-tool';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * Tool for reading a specific message by index
 * This bypasses AppleScript by directly reading from the filesystem
 */
export class ReadMessageTool extends BaseMailTool {
  get id(): string {
    return '1p_apple_read_message';
  }

  get name(): string {
    return '1p_apple_read_message';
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
          minimum: 1
        },
        mailbox: {
          type: 'string',
          description: 'Mailbox to read from. Can be an email address (e.g., "allen@aglit.ai"), account ID, or mailbox name (e.g., "INBOX", "[Gmail]/All Mail"). Use list_mailboxes to see all available mailboxes.',
          default: 'INBOX'
        }
      },
      required: ['message_index']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { message_index, mailbox = 'INBOX' } = args;

      if (!message_index || message_index < 1) {
        return this.formatErrorResult('Message index is required and must be greater than 0');
      }

      // Resolve email address to account ID if needed
      const resolvedMailbox = await this.resolveMailboxPattern(mailbox);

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
        WHERE m.mailbox = (SELECT ROWID FROM mailboxes WHERE url LIKE '%${this.escapeAppleScriptString(resolvedMailbox)}%' LIMIT 1)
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
      }>(query, [message_index - 1]);

      if (results.length === 0) {
        return this.formatErrorResult(`Message index ${message_index} not found in ${mailbox}`);
      }

      const message = results[0];

      // Step 2: Find the .emlx file using the message ROWID
      const mailDir = path.join(os.homedir(), 'Library', 'Mail', 'V10');
      const emlxFileName = `${message.message_id}.emlx`;

      let emlxPath: string | null = null;
      try {
        // Use find with a 5-second timeout to avoid hanging
        const { stdout } = await Promise.race([
          execAsync(`find "${mailDir}" -name "${emlxFileName}" -type f 2>/dev/null | head -1`),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('File search timed out after 5 seconds')), 5000)
          )
        ]);
        emlxPath = stdout.trim();
      } catch (error: any) {
        console.error('❌ [ReadMessageTool] Failed to find emlx file:', error.message);
        return this.formatErrorResult(
          `Could not locate email file for message #${message_index}. ` +
          `This may be because the email is stored in iCloud and not downloaded locally, ` +
          `or the Mail directory has too many files to search efficiently. ` +
          `Try using 'read_inbox' to see message subjects and senders instead.`
        );
      }

      if (!emlxPath || emlxPath.length === 0 || !fs.existsSync(emlxPath)) {
        return this.formatErrorResult(
          `Email file not found for message #${message_index} (ID: ${message.message_id}). ` +
          `This message may be stored in iCloud and not available locally.`
        );
      }

      // Step 3: Parse the .emlx file
      const fileContent = fs.readFileSync(emlxPath, 'utf-8');
      const lines = fileContent.split('\n');

      // First line is byte count, skip it
      const emailContent = lines.slice(1).join('\n');

      // Parse email headers and body
      const headerEndIndex = emailContent.indexOf('\n\n');
      const body = headerEndIndex >= 0 ? emailContent.substring(headerEndIndex + 2).trim() : emailContent;

      // Limit body to first 2000 characters for display
      const displayBody = body.length > 2000 ? body.substring(0, 2000) + '\n\n[... Content truncated ...]' : body;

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
