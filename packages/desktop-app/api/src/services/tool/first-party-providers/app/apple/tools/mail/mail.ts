import { CallToolResult } from '@aglit-ai/types';
import { BaseMailTool } from './base-mail-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * Unified Mail tool with action-based routing.
 * Actions: list, send, read
 */
export class MailTool extends BaseMailTool {
  get id(): string {
    return 'office_app_mail';
  }

  get name(): string {
    return 'office_app_mail';
  }

  get displayName(): string {
    return 'Mail';
  }

  get description(): string {
    return 'Read/search/send email and list mailboxes in the Mail app.';
  }

  get shortDescription(): string {
    return 'Read and send email';
  }

  get autoExecute(): boolean | string[] {
    return ['list', 'read']; // Read-only actions auto-execute
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { action } = args;

      if (!action) {
        return this.formatErrorResult('action is required');
      }

      switch (action) {
        case 'list':
          return await this.listMessages(args);
        case 'send':
          return await this.sendEmail(args);
        case 'read':
          return await this.readMessage(args);
        default:
          return this.formatErrorResult(`Invalid action: ${action}. Use list, send, or read.`);
      }
    } catch (error: any) {
      console.error('❌ [MailTool] Error:', error);
      return this.formatErrorResult(error.message || 'Failed to execute mail operation');
    }
  }

  private async listMessages(args: any): Promise<CallToolResult> {
    const { mailboxName = 'INBOX', limit = 10 } = args;

    const mailboxInfo = await this.resolveMailbox(mailboxName);
    if (!mailboxInfo) {
      return this.formatErrorResult(
        `Mailbox '${mailboxName}' could not be found. Try listing mailboxes first.`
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
      LIMIT ?
    `;

    const results = await this.executeDirectQuery<{
      id: number;
      subject: string;
      sender: string;
      received: string;
      status: string;
    }>(query, [mailboxInfo.rowId, limit]);

    if (results.length === 0) {
      return this.formatSuccessResult(`📥 **${mailboxInfo.friendlyPath}**\n\nNo messages found`, {
        messages: [],
        success: true,
        operation: 'list',
      });
    }

    const messages = results.map(msg => ({
      id: String(msg.id),
      subject: msg.subject || '(No subject)',
      from: msg.sender || '(Unknown sender)',
      date: msg.received,
      read: msg.status === '📖',
    }));

    const messageList = results
      .map((msg, idx) => {
        return `${idx + 1}. ${msg.status} **${msg.subject || '(No subject)'}**\n   From: ${msg.sender || '(Unknown)'} • ${msg.received}`;
      })
      .join('\n\n');

    return this.formatSuccessResult(
      `📥 **${mailboxInfo.friendlyPath}** (${results.length} messages)\n\n${messageList}`,
      { messages, success: true, operation: 'list' }
    );
  }

  private async sendEmail(args: any): Promise<CallToolResult> {
    const { to, cc, bcc, subject, body } = args;

    if (!to || !Array.isArray(to) || to.length === 0) {
      return this.formatErrorResult('to (array of email addresses) is required');
    }

    if (!subject || !body) {
      return this.formatErrorResult('subject and body are required');
    }

    const toAddress = to[0]; // Use first recipient for main To field
    const ccList = cc || [];
    const bccList = bcc || [];

    const script = `
      tell application "Mail"
        set newMessage to make new outgoing message with properties {subject:"${this.escapeAppleScriptString(subject)}", content:"${this.escapeAppleScriptString(body)}"}

        tell newMessage
          make new to recipient at end of to recipients with properties {address:"${this.escapeAppleScriptString(toAddress)}"}
          ${to
            .slice(1)
            .map(
              addr =>
                `make new to recipient at end of to recipients with properties {address:"${this.escapeAppleScriptString(addr)}"}`
            )
            .join('\n          ')}
          ${ccList.map((addr: string) => `make new cc recipient at end of cc recipients with properties {address:"${this.escapeAppleScriptString(addr)}"}`).join('\n          ')}
          ${bccList.map((addr: string) => `make new bcc recipient at end of bcc recipients with properties {address:"${this.escapeAppleScriptString(addr)}"}`).join('\n          ')}
        end tell

        send newMessage

        return "Email sent to: ${this.escapeAppleScriptString(to.join(', '))}"
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to send email');
    }

    return this.formatSuccessResult(
      `📧 **Email Sent Successfully**\n\n${result.output}\n\n**Subject:** ${subject}`,
      { success: true, operation: 'send' }
    );
  }

  private async readMessage(args: any): Promise<CallToolResult> {
    const { messageId, mailboxName = 'INBOX' } = args;

    if (!messageId) {
      return this.formatErrorResult('messageId is required for read action');
    }

    const rowId = typeof messageId === 'number' ? messageId : parseInt(messageId, 10);
    if (isNaN(rowId)) {
      return this.formatErrorResult('Invalid messageId');
    }

    // Get message metadata
    const metaQuery = `
      SELECT
        m.ROWID as id,
        subj.subject,
        addr.address as sender,
        datetime(m.date_received, 'unixepoch', 'localtime') as received
      FROM messages m
      LEFT JOIN subjects subj ON m.subject = subj.ROWID
      LEFT JOIN addresses addr ON m.sender = addr.ROWID
      WHERE m.ROWID = ?
    `;

    const results = await this.executeDirectQuery<{
      id: number;
      subject: string;
      sender: string;
      received: string;
    }>(metaQuery, [rowId]);

    if (results.length === 0) {
      return this.formatErrorResult(`Message with ID ${messageId} not found`);
    }

    const meta = results[0];

    // Try to load message body
    const bodyInfo = await this.loadMessageBody(rowId);
    const bodyContent = bodyInfo?.body || '(Message body not available)';

    return this.formatSuccessResult(
      `📧 **${meta.subject || '(No subject)'}**\n\nFrom: ${meta.sender || '(Unknown)'}\nDate: ${meta.received}\n\n---\n\n${bodyContent}`,
      {
        success: true,
        operation: 'read',
        messages: [
          {
            id: String(meta.id),
            subject: meta.subject || '(No subject)',
            from: meta.sender || '(Unknown)',
            date: meta.received,
            body: bodyContent,
          },
        ],
      }
    );
  }
}
