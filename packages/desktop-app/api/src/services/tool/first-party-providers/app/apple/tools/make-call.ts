import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { APPLESCRIPT_TEMPLATES, EXECUTION_TIMEOUTS, ERROR_MESSAGES } from '../constants';

/**
 * Tool for making phone calls and FaceTime calls on macOS
 */
export class MakeCallTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_make_call';
  }

  get name(): string {
    return 'p1_app_make_call';
  }

  get displayName(): string {
    return 'Make Call';
  }

  get description(): string {
    return 'Make a phone call or FaceTime call to a contact using macOS Phone or FaceTime apps';
  }

  get shortDescription(): string {
    return 'Make phone calls or FaceTime calls';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredAppleBundleId(): string | undefined {
    return undefined;
  }

  get desktopAppleBundleId(): string | undefined {
    return undefined;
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
          description: 'Phone number, email address, or contact name to call',
        },
        type: {
          type: 'string',
          enum: ['phone', 'facetime-audio', 'facetime-video'],
          description: 'Type of call to make (default: phone)',
          default: 'phone',
        },
      },
      required: ['recipient'],
    };
  }

  validateArgs(args: any): void {
    if (!args.recipient || typeof args.recipient !== 'string') {
      throw new Error('recipient parameter is required and must be a string');
    }

    // Validate recipient format
    this.validateRecipient(args.recipient);

    // Validate call type
    if (args.type && !['phone', 'facetime-audio', 'facetime-video'].includes(args.type)) {
      throw new Error('type must be one of: phone, facetime-audio, facetime-video');
    }
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOSCompatibility();

      // Validate arguments
      this.validateArgs(args);

      const { recipient, type = 'phone' } = args;

      console.log(`📞 [MakeCall] Initiating ${type} call to ${recipient}`);

      // Check app availability based on call type
      if (type.startsWith('facetime')) {
        const isFaceTimeAvailable = await this.checkFaceTimeAvailability();
        if (!isFaceTimeAvailable) {
          return this.formatErrorResult(ERROR_MESSAGES.FACETIME_NOT_AVAILABLE);
        }
      }

      // Process recipient (clean up phone number if needed)
      const processedRecipient = this.processRecipient(recipient, type);

      // Make the call
      const result = await this.initiateCall(processedRecipient, type);

      if (result.success) {
        return this.formatSuccessResult(
          `📞 **Call initiated successfully!**\n\n` +
            `**To:** ${recipient}\n` +
            `**Type:** ${this.getCallTypeDisplayName(type)}\n` +
            `**Status:** Call request sent to system\n` +
            `**Execution time:** ${result.executionTime}ms\n\n` +
            `The call should now be starting. You may need to confirm the call in the ${this.getAppName(type)} app.`,
          {
            recipient,
            callType: type,
            executionTime: result.executionTime,
          }
        );
      } else {
        return this.formatErrorResult(result.error || 'Failed to initiate call', {
          recipient,
          callType: type,
          error: result.error,
        });
      }
    } catch (error: any) {
      console.error('❌ [MakeCall] Execution failed:', error);
      return this.formatErrorResult(
        error.message || 'An unexpected error occurred while making the call'
      );
    }
  }

  /**
   * Check if FaceTime app is available and accessible
   */
  private async checkFaceTimeAvailability(): Promise<boolean> {
    const context: AppleScriptContext = {
      script: APPLESCRIPT_TEMPLATES.CHECK_FACETIME_AVAILABLE,
      timeout: EXECUTION_TIMEOUTS.SYSTEM_CHECK,
      returnType: 'boolean',
    };

    const result = await this.executeAppleScript(context);
    return result.success && result.output === 'true';
  }

  /**
   * Process recipient based on call type (clean phone numbers, format emails, etc.)
   */
  private processRecipient(recipient: string, callType: string): string {
    let processed = recipient.trim();

    // For phone calls, clean up phone number
    if (callType === 'phone') {
      // Remove common phone number formatting
      processed = processed.replace(/[\s\-\(\)\.]/g, '');

      // Ensure it starts with + for international numbers if it looks like a full number
      if (/^\d{10,}$/.test(processed) && !processed.startsWith('+')) {
        // For US numbers, add +1 prefix if it's 10 digits
        if (processed.length === 10) {
          processed = '+1' + processed;
        }
      }
    }

    return processed;
  }

  /**
   * Initiate the call using the appropriate method
   */
  private async initiateCall(recipient: string, callType: string) {
    let template: string;

    switch (callType) {
      case 'facetime-audio':
        template = APPLESCRIPT_TEMPLATES.MAKE_FACETIME_AUDIO_CALL;
        break;
      case 'facetime-video':
        template = APPLESCRIPT_TEMPLATES.MAKE_FACETIME_VIDEO_CALL;
        break;
      case 'phone':
      default:
        template = APPLESCRIPT_TEMPLATES.MAKE_PHONE_CALL;
        break;
    }

    const variables: Record<string, string> =
      callType === 'phone' ? { phoneNumber: recipient } : { recipient: recipient };

    const script = this.replaceTemplateVariables(template, variables);

    const context: AppleScriptContext = {
      script,
      timeout: EXECUTION_TIMEOUTS.MAKE_CALL,
    };

    return await this.executeAppleScript(context);
  }

  /**
   * Get display name for call type
   */
  private getCallTypeDisplayName(type: string): string {
    switch (type) {
      case 'facetime-audio':
        return 'FaceTime Audio';
      case 'facetime-video':
        return 'FaceTime Video';
      case 'phone':
      default:
        return 'Phone Call';
    }
  }

  /**
   * Get app name for call type
   */
  private getAppName(type: string): string {
    return type.startsWith('facetime') ? 'FaceTime' : 'Phone';
  }
}
