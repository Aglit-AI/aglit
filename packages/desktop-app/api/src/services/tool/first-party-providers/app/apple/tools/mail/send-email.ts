import { CallToolResult } from '@aglit-ai/types';
import { BaseMailTool } from './base-mail-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * Tool for sending emails via macOS Mail app
 */
export class SendEmailTool extends BaseMailTool {
  get id(): string {
    return 'p1_app_send_email';
  }

  get name(): string {
    return 'p1_app_send_email';
  }

  get displayName(): string {
    return 'Send Email';
  }

  get description(): string {
    return 'Send an email using the macOS Mail app.';
  }

  get shortDescription(): string {
    return 'Send an email';
  }

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        to: {
          type: 'string',
          description: 'Recipient email address (required)',
        },
        cc: {
          type: 'string',
          description: 'CC email addresses separated by commas (optional)',
        },
        bcc: {
          type: 'string',
          description: 'BCC email addresses separated by commas (optional)',
        },
        subject: {
          type: 'string',
          description: 'Email subject (required)',
        },
        body: {
          type: 'string',
          description: 'Email body content (required)',
        },
      },
      required: ['to', 'subject', 'body'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { to, cc, bcc, subject, body } = args;

      if (!to || !subject || !body) {
        return this.formatErrorResult('To, subject, and body are required');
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
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to send email');
      }

      return this.formatSuccessResult(
        `📧 **Email Sent Successfully**\n\n${result.output}\n\n**Subject:** ${subject}`
      );
    } catch (error: any) {
      console.error(`❌ [SendEmailTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to send email');
    }
  }
}
