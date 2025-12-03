import { CallToolResult } from '@aglit-ai/types';
import { APPLESCRIPT_TEMPLATES, ERROR_MESSAGES, EXECUTION_TIMEOUTS } from '../../constants';
import { AppleScriptContext } from '../../types';
import { BaseMessageTool } from './base-message-tool';

/**
 * Tool for sending messages via macOS Messages app
 */
export class SendMessageTool extends BaseMessageTool {
  get id(): string {
    return 'p1_app_send_message';
  }

  get name(): string {
    return 'p1_app_send_message';
  }

  get displayName(): string {
    return 'Send Message';
  }

  get description(): string {
    return 'Sendddd an iMessage or SMS to a contact using the macOS Messages app. You must use the contacts tool to get a phone number or email address before using this.';
  }

  get shortDescription(): string {
    return 'Send iMessages or SMS';
  }

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        recipient: {
          type: 'string',
          description: 'Phone number or email address to send the message to.',
        },
        message: {
          type: 'string',
          description: 'The text message content to send',
        },
        service: {
          type: 'string',
          enum: ['iMessage', 'SMS', 'auto'],
          description:
            'Message service to use (default: auto - attempts iMessage first, falls back to SMS)',
          default: 'auto',
        },
      },
      required: ['recipient', 'message'],
    };
  }

  validateArgs(args: any): void {
    if (!args.recipient || typeof args.recipient !== 'string') {
      throw new Error('recipient parameter is required and must be a string');
    }

    if (!args.message || typeof args.message !== 'string') {
      throw new Error('message parameter is required and must be a string');
    }

    if (args.message.length > 1000) {
      throw new Error('Message content cannot exceed 1000 characters');
    }

    // Validate recipient format
    this.validateRecipient(args.recipient);
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOSCompatibility();

      // Validate arguments
      this.validateArgs(args);

      const { recipient, message, service = 'auto' } = args;

      console.log(`📱 [SendMessage] Sending message to ${recipient} via ${service}`);

      // First check if Messages app is available
      const isMessagesAvailable = await this.checkMessagesAvailability();
      if (!isMessagesAvailable) {
        return this.formatErrorResult(ERROR_MESSAGES.MESSAGES_NOT_AVAILABLE);
      }

      // Attempt to send message based on service preference
      const result = await this.sendMessage(recipient, message, service);

      if (result.success) {
        return this.formatSuccessResult(
          `✅ **Message sent successfully!**\n\n` +
            `**To:** ${recipient}\n` +
            `**Message:** ${message.length > 50 ? message.substring(0, 50) + '...' : message}\n` +
            `**Service:** ${service === 'auto' ? 'Auto-detected' : service}\n` +
            `**Execution time:** ${result.executionTime}ms`,
          {
            recipient,
            messageLength: message.length,
            service,
            executionTime: result.executionTime,
          }
        );
      } else {
        return this.formatErrorResult(result.error || 'Failed to send message', {
          recipient,
          service,
          error: result.error,
        });
      }
    } catch (error: any) {
      console.error('❌ [SendMessage] Execution failed:', error);
      return this.formatErrorResult(
        error.message || 'An unexpected error occurred while sending the message'
      );
    }
  }

  /**
   * Check if Messages app is available and accessible
   */
  private async checkMessagesAvailability(): Promise<boolean> {
    const context: AppleScriptContext = {
      script: APPLESCRIPT_TEMPLATES.CHECK_MESSAGES_AVAILABLE,
      timeout: EXECUTION_TIMEOUTS.SYSTEM_CHECK,
      returnType: 'boolean',
    };

    const result = await this.executeAppleScript(context);
    return result.success && result.output === 'true';
  }

  /**
   * Send message using the specified service
   */
  private async sendMessage(recipient: string, message: string, service: string) {
    if (service === 'auto') {
      // Try iMessage first, fallback to SMS
      const iMessageResult = await this.sendViaService(recipient, message, 'iMessage');
      if (iMessageResult.success) {
        return iMessageResult;
      }

      console.log('📱 [SendMessage] iMessage failed, attempting SMS fallback...');
      return await this.sendViaService(recipient, message, 'SMS');
    } else {
      return await this.sendViaService(recipient, message, service as 'iMessage' | 'SMS');
    }
  }

  /**
   * Send message via specific service (iMessage or SMS)
   */
  private async sendViaService(recipient: string, message: string, service: 'iMessage' | 'SMS') {
    const template =
      service === 'iMessage' ? APPLESCRIPT_TEMPLATES.SEND_IMESSAGE : APPLESCRIPT_TEMPLATES.SEND_SMS;

    const script = this.replaceTemplateVariables(template, {
      recipient,
      message,
    });

    const context: AppleScriptContext = {
      script,
      timeout: EXECUTION_TIMEOUTS.SEND_MESSAGE,
    };

    return await this.executeAppleScript(context);
  }
}
