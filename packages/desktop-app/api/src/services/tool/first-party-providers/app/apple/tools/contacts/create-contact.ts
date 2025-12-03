import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * Create a new contact in Apple Contacts app
 */
export class CreateContactTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_create_contact';
  }

  get name(): string {
    return 'p1_app_create_contact';
  }

  get displayName(): string {
    return 'Create Contact';
  }

  get description(): string {
    return 'Create a new contact in the macOS Contacts app with name, phone, email, company, and notes';
  }

  get shortDescription(): string {
    return 'Create new contact';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredAppleBundleId(): string | undefined {
    return 'Contacts';
  }

  get desktopAppleBundleId(): string | undefined {
    return 'com.apple.AddressBook';
  }

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        first_name: {
          type: 'string',
          description: 'First name',
        },
        last_name: {
          type: 'string',
          description: 'Last name',
        },
        phone: {
          type: 'string',
          description: 'Phone number',
        },
        email: {
          type: 'string',
          description: 'Email address',
        },
        company: {
          type: 'string',
          description: 'Company name',
        },
        notes: {
          type: 'string',
          description: 'Additional notes',
        },
      },
      required: [],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { first_name, last_name, phone, email, company, notes } = args;

      if (!first_name && !last_name) {
        return this.formatErrorResult('At least first name or last name is required');
      }

      const script = `
        tell application "Contacts"
          set newPerson to make new person

          ${first_name ? `set first name of newPerson to "${this.escapeAppleScriptString(first_name)}"` : ''}
          ${last_name ? `set last name of newPerson to "${this.escapeAppleScriptString(last_name)}"` : ''}
          ${company ? `set organization of newPerson to "${this.escapeAppleScriptString(company)}"` : ''}
          ${notes ? `set note of newPerson to "${this.escapeAppleScriptString(notes)}"` : ''}

          ${
            phone
              ? `
          set newPhone to make new phone at end of phones of newPerson
          set value of newPhone to "${this.escapeAppleScriptString(phone)}"
          set label of newPhone to "mobile"
          `
              : ''
          }

          ${
            email
              ? `
          set newEmail to make new email at end of emails of newPerson
          set value of newEmail to "${this.escapeAppleScriptString(email)}"
          set label of newEmail to "home"
          `
              : ''
          }

          save

          set contactName to (first name of newPerson) & " " & (last name of newPerson)
          return "Contact created: " & contactName
        end tell
      `;

      const context: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to create contact');
      }

      return this.formatSuccessResult(`✅ **Contact Created**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [CreateContactTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to create contact');
    }
  }
}
