import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * List all contacts in Apple Contacts app
 */
export class ListContactsTool extends BaseAppleTool {
  get id(): string {
    return 'list_contacts';
  }

  get name(): string {
    return 'List Contacts';
  }

  get description(): string {
    return 'List all contacts from the macOS Contacts app with their primary phone numbers';
  }

  get shortDescription(): string {
    return 'List all contacts';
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
        limit: {
          type: 'number',
          description: 'Maximum number of contacts to return (default: 10)',
          default: 10,
          minimum: 1,
          maximum: 100
        }
      },
      required: []
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { limit = 10 } = args;

      const script = `
        tell application "Contacts"
          set allPeople to every person
          set contactList to {}
          set count to 0

          repeat with aPerson in allPeople
            if count >= ${limit} then exit repeat
            set count to count + 1

            set personName to (first name of aPerson as string) & " " & (last name of aPerson as string)
            set phoneList to {}

            try
              repeat with aPhone in phones of aPerson
                set end of phoneList to (value of aPhone as string)
              end repeat
            end try

            set contactInfo to personName
            if phoneList is not {} then
              set contactInfo to contactInfo & " - " & (item 1 of phoneList)
            end if

            set end of contactList to contactInfo
          end repeat

          return "Total contacts: " & count & "\\n" & (contactList as string)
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
        return this.formatErrorResult(result.error || 'Failed to list contacts');
      }

      return this.formatSuccessResult(`📇 **All Contacts**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [ListContactsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to list contacts');
    }
  }
}