import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * Get detailed information for a specific contact
 */
export class GetContactDetailsTool extends BaseAppleTool {
  get id(): string {
    return 'get_contact_details';
  }

  get name(): string {
    return 'Get Contact Details';
  }

  get description(): string {
    return 'Get detailed information for a specific contact including phone numbers, emails, addresses, and notes';
  }

  get shortDescription(): string {
    return 'Get contact details';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredApp(): string | undefined {
    return "Contacts";
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        name: {
          type: 'string',
          description: 'Name of the contact to look up'
        }
      },
      required: ['name']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { name } = args;

      if (!name || name.trim().length === 0) {
        return this.formatErrorResult('Contact name is required');
      }

      const script = `
        tell application "Contacts"
          set allPeople to every person

          repeat with aPerson in allPeople
            set personName to (first name of aPerson as string) & " " & (last name of aPerson as string)

            if personName contains "${this.escapeAppleScriptString(name)}" then
              set contactDetails to "Name: " & personName & "\\n"

              try
                set org to organization of aPerson
                if org is not missing value then
                  set contactDetails to contactDetails & "Company: " & org & "\\n"
                end if
              end try

              try
                repeat with aPhone in phones of aPerson
                  set contactDetails to contactDetails & "Phone (" & (label of aPhone) & "): " & (value of aPhone) & "\\n"
                end repeat
              end try

              try
                repeat with anEmail in emails of aPerson
                  set contactDetails to contactDetails & "Email (" & (label of anEmail) & "): " & (value of anEmail) & "\\n"
                end repeat
              end try

              try
                repeat with anAddress in addresses of aPerson
                  set contactDetails to contactDetails & "Address (" & (label of anAddress) & "): " & (formatted address of anAddress) & "\\n"
                end repeat
              end try

              try
                set notes to note of aPerson
                if notes is not missing value and notes is not "" then
                  set contactDetails to contactDetails & "Notes: " & notes & "\\n"
                end if
              end try

              return contactDetails
            end if
          end repeat

          return "Contact not found: ${this.escapeAppleScriptString(name)}"
        end tell
      `;

      const context: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
        appName: 'Contacts'
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to get contact details');
      }

      return this.formatSuccessResult(`📇 **Contact Details**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [GetContactDetailsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to get contact details');
    }
  }
}