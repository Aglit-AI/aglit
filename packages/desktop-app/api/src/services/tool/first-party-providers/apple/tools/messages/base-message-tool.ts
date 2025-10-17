import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';

/**
 * Base class for Messages tools with shared utilities
 */
export abstract class BaseMessageTool extends BaseAppleTool {
  get providerId(): string {
    return 'apple';
  }

  get requiredAppleBundleId(): string | undefined {
    return 'com.apple.MobileSMS';
  }

  get desktopAppleBundleId(): string | undefined {
    return 'com.apple.MobileSMS';
  }

  get categories(): string[] {
    return ['Apple', 'Messages'];
  }

  /**
   * Validate recipient format (phone number, email, or contact name)
   */
  protected validateRecipient(recipient: string): void {
    if (!recipient || recipient.trim().length === 0) {
      throw new Error('Recipient cannot be empty');
    }

    // Phone number validation (basic)
    const isPhoneNumber = /^[\d\s\-\+\(\)]+$/.test(recipient);
    // Email validation (basic)
    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient);
    // Contact name (anything else with reasonable length)
    const isContactName = recipient.length >= 2 && recipient.length <= 100;

    if (!isPhoneNumber && !isEmail && !isContactName) {
      throw new Error(
        'Recipient must be a valid phone number, email address, or contact name'
      );
    }
  }

  /**
   * Replace template variables in AppleScript
   */
  protected replaceTemplateVariables(template: string, variables: Record<string, string>): string {
    let result = template;
    for (const [key, value] of Object.entries(variables)) {
      const placeholder = `{{${key}}}`;
      const escapedValue = this.escapeAppleScriptString(value);
      result = result.replace(new RegExp(placeholder, 'g'), escapedValue);
    }
    return result;
  }
}
