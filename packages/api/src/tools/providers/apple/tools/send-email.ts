import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS } from '../constants';

/**
 * Send an email using Apple Mail
 */
export class SendEmailTool extends BaseAppleTool {
  get id(): string {
    return 'send_email';
  }

  get name(): string {
    return 'Send Email';
  }

  get description(): string {
    return 'Send an email using Apple Mail with optional CC, BCC, and attachments';
  }

  get shortDescription(): string {
    return 'Send email';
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
        to: {
          type: 'string',
          description: 'Recipient email address'
        },
        subject: {
          type: 'string',
          description: 'Email subject'
        },
        body: {
          type: 'string',
          description: 'Email body/content'
        },
        cc: {
          type: 'string',
          description: 'CC email addresses separated by commas'
        },
        bcc: {
          type: 'string',
          description: 'BCC email addresses separated by commas'
        }
      },
      required: ['to', 'subject', 'body']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { to, subject, body, cc, bcc } = args;

      if (!to || !subject || !body) {
        return this.formatErrorResult('To, subject, and body are required');
      }

      const script = `
        tell application "Mail"
          set newMessage to make new outgoing message with properties {
            subject:"${this.escapeAppleScriptString(subject)}",
            content:"${this.escapeAppleScriptString(body)}",
            visible:true
          }

          tell newMessage
            make new to recipient with properties {address:"${this.escapeAppleScriptString(to)}"}

            ${cc ? `
            set ccAddresses to "${this.escapeAppleScriptString(cc)}"
            repeat with ccAddr in paragraphs of ccAddresses
              if ccAddr is not "" then
                make new cc recipient with properties {address:ccAddr}
              end if
            end repeat
            ` : ''}

            ${bcc ? `
            set bccAddresses to "${this.escapeAppleScriptString(bcc)}"
            repeat with bccAddr in paragraphs of bccAddresses
              if bccAddr is not "" then
                make new bcc recipient with properties {address:bccAddr}
              end if
            end repeat
            ` : ''}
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

      return this.formatSuccessResult(`📧 **Email Sent**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [SendEmailTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to send email');
    }
  }
}