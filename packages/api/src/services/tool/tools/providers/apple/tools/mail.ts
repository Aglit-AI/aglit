import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS, ERROR_MESSAGES } from '../constants';
import Database from 'better-sqlite3';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * Tool for managing emails via macOS Mail app
 */
export class MailTool extends BaseAppleTool {
  get id(): string {
    return 'mail';
  }

  get name(): string {
    return 'Mail';
  }

  get description(): string {
    return 'Send emails, read inbox, search messages, and manage email using the macOS Mail app.';
  }

  get shortDescription(): string {
    return 'Send and manage emails';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredApp(): string | undefined {
    return 'Mail';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        action: {
          type: 'string',
          enum: ['send', 'read_inbox', 'search', 'get_message_count', 'read_message', 'list_mailboxes'],
          description: 'Action to perform: send email, read inbox, search messages, get message count, read specific message, or list available mailboxes'
        },
        to: {
          type: 'string',
          description: 'Recipient email address (required for send action)'
        },
        cc: {
          type: 'string',
          description: 'CC email addresses separated by commas (optional for send action)'
        },
        bcc: {
          type: 'string',
          description: 'BCC email addresses separated by commas (optional for send action)'
        },
        subject: {
          type: 'string',
          description: 'Email subject (required for send action)'
        },
        body: {
          type: 'string',
          description: 'Email body content (required for send action)'
        },
        query: {
          type: 'string',
          description: 'Search query for subject, sender, or content (required for search action)'
        },
        mailbox: {
          type: 'string',
          description: 'Mailbox name (default: INBOX). Use list_mailboxes action to see available mailboxes.',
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
        },
        message_index: {
          type: 'number',
          description: 'Message index to read (1-based, required for read_message action)'
        }
      },
      required: ['action']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { action, to, cc, bcc, subject, body, query, mailbox = 'INBOX', limit = 10, offset = 0, message_index } = args;

      if (!action) {
        return this.formatErrorResult('Action is required');
      }

      switch (action) {
        case 'send':
          return await this.sendEmail(to, cc, bcc, subject, body);
        case 'read_inbox':
          // Use direct SQLite query to bypass AppleScript timeout issues
          return await this.readInboxDirect(mailbox, limit, offset);
        case 'search':
          // Use direct SQLite query to bypass AppleScript timeout issues
          return await this.searchMessagesDirect(query, mailbox, limit, offset);
        case 'get_message_count':
          // Use direct SQLite query to bypass AppleScript timeout issues
          return await this.getMessageCountDirect(mailbox);
        case 'read_message':
          // Use direct filesystem access to bypass AppleScript timeout issues
          return await this.readMessageDirect(message_index, mailbox);
        case 'list_mailboxes':
          // Use direct SQLite query to bypass AppleScript timeout issues
          return await this.listMailboxesDirect();
        default:
          return this.formatErrorResult(`Unknown action: ${action}`);
      }

    } catch (error: any) {
      console.error(`❌ [MailTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to execute mail operation');
    }
  }

  private async sendEmail(to: string, cc?: string, bcc?: string, subject?: string, body?: string): Promise<CallToolResult> {
    if (!to || !subject || !body) {
      return this.formatErrorResult('To, subject, and body are required for send action');
    }

    const script = `
      tell application "Mail"
        set newMessage to make new outgoing message with properties {subject:"${this.escapeAppleScriptString(subject)}", content:"${this.escapeAppleScriptString(body)}"}

        tell newMessage
          make new to recipient at end of to recipients with properties {address:"${this.escapeAppleScriptString(to)}"}

          ${cc ? `make new cc recipient at end of cc recipients with properties {address:"${this.escapeAppleScriptString(cc)}"}` : ''}
          ${bcc ? `make new bcc recipient at end of bcc recipients with properties {address:"${this.escapeAppleScriptString(bcc)}"}` : ''}
        end tell

        send newMessage

        return "Email sent to: ${this.escapeAppleScriptString(to)}"
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to send email');
    }

    return this.formatSuccessResult(`📧 **Email Sent Successfully**\n\n${result.output}\n\n**Subject:** ${subject}`);
  }

  private async readInbox(mailbox: string, limit: number, offset: number = 0): Promise<CallToolResult> {
    const script = `
      tell application "Mail"
        try
          set targetMailbox to mailbox "${this.escapeAppleScriptString(mailbox)}" of account 1
          set resultList to {}
          set startIndex to ${offset} + 1
          set endIndex to ${offset} + ${limit}

          repeat with i from startIndex to endIndex
            try
              set currentMessage to message i of targetMailbox
              set messageSubject to subject of currentMessage
              set messageSender to sender of currentMessage
              set messageDate to date received of currentMessage
              set messageRead to read status of currentMessage

              set readStatus to ""
              if messageRead then
                set readStatus to "📖"
              else
                set readStatus to "🆕"
              end if

              set messageInfo to readStatus & " " & (i as string) & ". From: " & messageSender & " | Subject: " & messageSubject & " | Date: " & (messageDate as string)
              set end of resultList to messageInfo
            on error
              -- Message index doesn't exist, we've reached the end
              exit repeat
            end try
          end repeat

          if resultList is {} then
            return "No messages found at offset ${offset}"
          else
            set shownCount to count of resultList
            return "📥 " & mailbox & " (showing " & shownCount & " messages from position " & startIndex & "):\\n" & (resultList as string)
          end if
        on error errorMessage
          return "Error reading mailbox: " & errorMessage
        end try
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to read inbox');
    }

    return this.formatSuccessResult(`📥 **${mailbox} Contents**\n\n${result.output}`);
  }

  private async searchMessages(query: string, mailbox: string, limit: number, offset: number = 0): Promise<CallToolResult> {
    if (!query || query.trim().length === 0) {
      return this.formatErrorResult('Search query is required for search action');
    }

    const script = `
      tell application "Mail"
        try
          set targetMailbox to mailbox "${this.escapeAppleScriptString(mailbox)}" of account 1
          set messageList to messages of targetMailbox
          set searchResults to {}
          set resultCount to 0
          set matchCount to 0

          repeat with currentMessage in messageList
            if resultCount >= ${limit} then exit repeat

            set messageSubject to subject of currentMessage
            set messageSender to sender of currentMessage
            set messageContent to content of currentMessage

            if (messageSubject contains "${query}") or (messageSender contains "${query}") or (messageContent contains "${query}") then
              set matchCount to matchCount + 1

              -- Only add to results if we're past the offset
              if matchCount > ${offset} then
                set resultCount to resultCount + 1
                set messageDate to date received of currentMessage
                set messageRead to read status of currentMessage

                set readStatus to ""
                if messageRead then
                  set readStatus to "📖"
                else
                  set readStatus to "🆕"
                end if

                set messageInfo to readStatus & " From: " & messageSender & " | Subject: " & messageSubject & " | Date: " & (messageDate as string)
                set end of searchResults to messageInfo
              end if
            end if
          end repeat

          if searchResults is {} then
            if matchCount is 0 then
              return "No messages found matching: ${query}"
            else
              return "Found " & matchCount & " total matches for '${query}', but offset ${offset} is beyond results"
            end if
          else
            return "Found " & matchCount & " total matches for '${query}' (showing " & (count of searchResults) & " from position " & (${offset} + 1) & "):\\n" & (searchResults as string)
          end if
        on error errorMessage
          return "Error searching messages: " & errorMessage
        end try
      end tell
    `;

    const context: AppleScriptContext = {
      script: script.replace(/\${query}/g, this.escapeAppleScriptString(query)),
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to search messages');
    }

    return this.formatSuccessResult(`🔍 **Search Results**\n\n${result.output}`);
  }

  private async getMessageCount(mailbox: string): Promise<CallToolResult> {
    const script = `
      tell application "Mail"
        try
          set targetMailbox to mailbox "${this.escapeAppleScriptString(mailbox)}" of account 1
          set messageCount to count of messages of targetMailbox
          set unreadCount to count of (messages of targetMailbox whose read status is false)

          return "Total messages: " & messageCount & "\\nUnread messages: " & unreadCount
        on error errorMessage
          return "Error getting message count: " & errorMessage
        end try
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to get message count');
    }

    return this.formatSuccessResult(`📊 **${mailbox} Statistics**\n\n${result.output}`);
  }

  private async readMessage(messageIndex: number, mailbox: string): Promise<CallToolResult> {
    if (!messageIndex || messageIndex < 1) {
      return this.formatErrorResult('Message index is required and must be greater than 0');
    }

    const script = `
      tell application "Mail"
        try
          set targetMailbox to mailbox "${this.escapeAppleScriptString(mailbox)}" of account 1
          set messageList to messages of targetMailbox
          set messageCount to count of messageList

          if ${messageIndex} > messageCount then
            return "Message index ${messageIndex} is greater than total messages (" & messageCount & ")"
          end if

          set targetMessage to item ${messageIndex} of messageList
          set messageSubject to subject of targetMessage
          set messageSender to sender of targetMessage
          set messageDate to date received of targetMessage
          set messageContent to content of targetMessage
          set messageRead to read status of targetMessage

          set readStatus to ""
          if messageRead then
            set readStatus to "Read"
          else
            set readStatus to "Unread"
          end if

          return "📧 Message #${messageIndex}\\n" & "From: " & messageSender & "\\n" & "Subject: " & messageSubject & "\\n" & "Date: " & (messageDate as string) & "\\n" & "Status: " & readStatus & "\\n" & "\\n--- Content ---\\n" & messageContent
        on error errorMessage
          return "Error reading message: " & errorMessage
        end try
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to read message');
    }

    return this.formatSuccessResult(`📧 **Message Details**\n\n${result.output}`);
  }

  private async listMailboxes(): Promise<CallToolResult> {
    const script = `
      tell application "Mail"
        try
          set accountList to every account
          set mailboxInfo to {}

          repeat with currentAccount in accountList
            set accountName to name of currentAccount
            set accountMailboxes to name of every mailbox of currentAccount

            set accountInfo to "📬 Account: " & accountName & "\\n"
            repeat with mailboxName in accountMailboxes
              set accountInfo to accountInfo & "  • " & mailboxName & "\\n"
            end repeat

            set end of mailboxInfo to accountInfo
          end repeat

          return mailboxInfo as string
        on error errorMessage
          return "Error listing mailboxes: " & errorMessage
        end try
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to list mailboxes');
    }

    return this.formatSuccessResult(`📫 **Available Mailboxes**\n\n${result.output}`);
  }

  /**
   * Execute a direct SQLite query against the Mail Envelope Index database
   * This bypasses AppleScript and queries the database directly for better performance
   */
  private async executeDirectQuery<T = any>(query: string, params: any[] = []): Promise<T[]> {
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
   * Read inbox messages using direct SQLite query (bypasses AppleScript timeout issues)
   */
  private async readInboxDirect(mailbox: string, limit: number, offset: number = 0): Promise<CallToolResult> {
    try {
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
        WHERE m.mailbox = (SELECT ROWID FROM mailboxes WHERE url LIKE '%${this.escapeAppleScriptString(mailbox)}%' LIMIT 1)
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
          return `${msg.status} ${offset + idx + 1}. From: ${msg.sender}\n   Subject: ${msg.subject}\n   Date: ${msg.received}\n   To read full content: Glob("${globPattern}") then Read the result`;
        })
        .join('\n\n');

      return this.formatSuccessResult(
        `📥 **${mailbox} Contents**\n\n` +
        `Showing ${results.length} messages from position ${offset + 1}.\n` +
        `To search message content, use Glob tool with the pattern provided, then Read the file.\n\n${messageList}`
      );
    } catch (error: any) {
      console.error('❌ [MailTool] readInboxDirect failed:', error);
      return this.formatErrorResult(error.message || 'Failed to read inbox via direct query');
    }
  }

  /**
   * Search messages using direct SQLite query (bypasses AppleScript timeout issues)
   * Note: Only searches subject and sender (message body content is stored in .emlx files, not SQLite)
   */
  private async searchMessagesDirect(query: string, mailbox: string, limit: number, offset: number = 0): Promise<CallToolResult> {
    if (!query || query.trim().length === 0) {
      return this.formatErrorResult('Search query is required for search action');
    }

    try {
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
        WHERE m.mailbox = (SELECT ROWID FROM mailboxes WHERE url LIKE '%${this.escapeAppleScriptString(mailbox)}%' LIMIT 1)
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
        if (offset === 0) {
          return this.formatSuccessResult(`🔍 **Search Results**\n\nNo messages found matching: ${query}`);
        } else {
          return this.formatSuccessResult(`🔍 **Search Results**\n\nNo more matches found for '${query}' at offset ${offset}`);
        }
      }

      // Add glob patterns so LLM can read content if needed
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
      console.error('❌ [MailTool] searchMessagesDirect failed:', error);
      return this.formatErrorResult(error.message || 'Failed to search messages via direct query');
    }
  }

  /**
   * Get message count using direct SQLite query (bypasses AppleScript timeout issues)
   */
  private async getMessageCountDirect(mailbox: string): Promise<CallToolResult> {
    try {
      const query = `
        SELECT
          COUNT(*) as total_messages,
          SUM(CASE WHEN read = 0 THEN 1 ELSE 0 END) as unread_messages
        FROM messages
        WHERE mailbox = (SELECT ROWID FROM mailboxes WHERE url LIKE '%${this.escapeAppleScriptString(mailbox)}%' LIMIT 1)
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
      console.error('❌ [MailTool] getMessageCountDirect failed:', error);
      return this.formatErrorResult(error.message || 'Failed to get message count via direct query');
    }
  }

  /**
   * List available mailboxes using direct SQLite query (bypasses AppleScript timeout issues)
   */
  private async listMailboxesDirect(): Promise<CallToolResult> {
    try {
      const query = `
        SELECT
          ROWID,
          url
        FROM mailboxes
        WHERE url IS NOT NULL
        ORDER BY url
      `;

      const results = await this.executeDirectQuery<{
        ROWID: number;
        url: string;
      }>(query);

      if (results.length === 0) {
        return this.formatSuccessResult('📫 **Available Mailboxes**\n\nNo mailboxes found');
      }

      // Extract mailbox names from URLs (e.g., "imap://allen@aglit.ai/INBOX" -> "INBOX")
      const mailboxList = results
        .map(mb => {
          const urlParts = mb.url.split('/');
          const name = urlParts[urlParts.length - 1] || mb.url;
          return `  • ${name}`;
        })
        .join('\n');

      return this.formatSuccessResult(
        `📫 **Available Mailboxes**\n\n${results.length} mailboxes found:\n${mailboxList}`
      );
    } catch (error: any) {
      console.error('❌ [MailTool] listMailboxesDirect failed:', error);
      return this.formatErrorResult(error.message || 'Failed to list mailboxes via direct query');
    }
  }

  /**
   * Read a specific message by finding and parsing its .emlx file
   * This bypasses AppleScript by directly reading from the filesystem
   */
  private async readMessageDirect(messageIndex: number, mailbox: string): Promise<CallToolResult> {
    if (!messageIndex || messageIndex < 1) {
      return this.formatErrorResult('Message index is required and must be greater than 0');
    }

    try {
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
        WHERE m.mailbox = (SELECT ROWID FROM mailboxes WHERE url LIKE '%${this.escapeAppleScriptString(mailbox)}%' LIMIT 1)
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
      }>(query, [messageIndex - 1]);

      if (results.length === 0) {
        return this.formatErrorResult(`Message index ${messageIndex} not found in ${mailbox}`);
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
        console.error('❌ [MailTool] Failed to find emlx file:', error.message);
        return this.formatErrorResult(
          `Could not locate email file for message #${messageIndex}. ` +
          `This may be because the email is stored in iCloud and not downloaded locally, ` +
          `or the Mail directory has too many files to search efficiently. ` +
          `Try using 'read_inbox' to see message subjects and senders instead.`
        );
      }

      if (!emlxPath || emlxPath.length === 0 || !fs.existsSync(emlxPath)) {
        return this.formatErrorResult(
          `Email file not found for message #${messageIndex} (ID: ${message.message_id}). ` +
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
        `📧 **Message #${messageIndex}**\n\n` +
        `**From:** ${message.sender}\n` +
        `**Subject:** ${message.subject}\n` +
        `**Date:** ${message.received}\n` +
        `**Status:** ${message.status}\n\n` +
        `**--- Content ---**\n${displayBody}`
      );

    } catch (error: any) {
      console.error('❌ [MailTool] readMessageDirect failed:', error);
      return this.formatErrorResult(error.message || 'Failed to read message via direct filesystem access');
    }
  }

}