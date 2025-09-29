import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS, ERROR_MESSAGES } from '../constants';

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
    return ['Apple', 'macOS', 'System Integration'];
  }

  get providerId(): string {
    return 'apple';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        action: {
          type: 'string',
          enum: ['send', 'read_inbox', 'search', 'get_message_count', 'read_message'],
          description: 'Action to perform: send email, read inbox, search messages, get message count, or read specific message'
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
          description: 'Mailbox to search (default: Inbox)',
          default: 'Inbox'
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 10)',
          default: 10,
          minimum: 1,
          maximum: 50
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

      const { action, to, cc, bcc, subject, body, query, mailbox = 'Inbox', limit = 10, message_index } = args;

      if (!action) {
        return this.formatErrorResult('Action is required');
      }

      switch (action) {
        case 'send':
          return await this.sendEmail(to, cc, bcc, subject, body);
        case 'read_inbox':
          return await this.readInbox(mailbox, limit);
        case 'search':
          return await this.searchMessages(query, mailbox, limit);
        case 'get_message_count':
          return await this.getMessageCount(mailbox);
        case 'read_message':
          return await this.readMessage(message_index, mailbox);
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

  private async readInbox(mailbox: string, limit: number): Promise<CallToolResult> {
    const script = `
      tell application "Mail"
        try
          set targetMailbox to mailbox "${this.escapeAppleScriptString(mailbox)}"
          set messageList to messages of targetMailbox
          set messageCount to count of messageList

          if messageCount is 0 then
            return "No messages in ${this.escapeAppleScriptString(mailbox)}"
          end if

          set resultList to {}
          set maxMessages to ${limit}
          if messageCount < maxMessages then set maxMessages to messageCount

          repeat with i from 1 to maxMessages
            set currentMessage to item i of messageList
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
          end repeat

          return "📥 " & mailbox & " (" & messageCount & " total messages, showing " & maxMessages & "):\\n" & (resultList as string)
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

  private async searchMessages(query: string, mailbox: string, limit: number): Promise<CallToolResult> {
    if (!query || query.trim().length === 0) {
      return this.formatErrorResult('Search query is required for search action');
    }

    const script = `
      tell application "Mail"
        try
          set targetMailbox to mailbox "${this.escapeAppleScriptString(mailbox)}"
          set messageList to messages of targetMailbox
          set searchResults to {}
          set resultCount to 0

          repeat with currentMessage in messageList
            if resultCount >= ${limit} then exit repeat

            set messageSubject to subject of currentMessage
            set messageSender to sender of currentMessage
            set messageContent to content of currentMessage

            if (messageSubject contains "${query}") or (messageSender contains "${query}") or (messageContent contains "${query}") then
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
          end repeat

          if searchResults is {} then
            return "No messages found matching: ${query}"
          else
            return "Found " & (count of searchResults) & " messages matching '${query}':\\n" & (searchResults as string)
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
          set targetMailbox to mailbox "${this.escapeAppleScriptString(mailbox)}"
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
          set targetMailbox to mailbox "${this.escapeAppleScriptString(mailbox)}"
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

}