import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * Search for contacts in Apple Contacts app
 */
export class SearchContactsTool extends BaseAppleTool {
  get id(): string {
    return 'search_contacts';
  }

  get name(): string {
    return 'Search Contacts';
  }

  get description(): string {
    return 'Search for contacts by name, phone, or email in the macOS Contacts app';
  }

  get shortDescription(): string {
    return 'Search contacts';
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
        query: {
          type: 'string',
          description: 'Search query for name, phone, or email'
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 10)',
          default: 10,
          minimum: 1,
          maximum: 100
        }
      },
      required: ['query']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { query, limit = 10 } = args;

      if (!query || query.trim().length === 0) {
        return this.formatErrorResult('Search query is required');
      }

      const script = `
        tell application "Contacts"
          set searchResults to {}
          set allPeople to every person
          set resultCount to 0

          repeat with aPerson in allPeople
            if resultCount >= ${limit} then exit repeat

            set personName to (first name of aPerson as string) & " " & (last name of aPerson as string)
            set phoneList to {}
            set emailList to {}

            try
              repeat with aPhone in phones of aPerson
                set end of phoneList to (value of aPhone as string)
              end repeat
            end try

            try
              repeat with anEmail in emails of aPerson
                set end of emailList to (value of anEmail as string)
              end repeat
            end try

            set phoneString to ""
            repeat with aPhone in phoneList
              set phoneString to phoneString & aPhone & " "
            end repeat

            set emailString to ""
            repeat with anEmail in emailList
              set emailString to emailString & anEmail & " "
            end repeat

            if (personName contains "${this.escapeAppleScriptString(query)}") or (phoneString contains "${this.escapeAppleScriptString(query)}") or (emailString contains "${this.escapeAppleScriptString(query)}") then
              set resultCount to resultCount + 1
              set contactInfo to "Name: " & personName
              if phoneList is not {} then
                set contactInfo to contactInfo & " | Phone: " & (item 1 of phoneList)
              end if
              if emailList is not {} then
                set contactInfo to contactInfo & " | Email: " & (item 1 of emailList)
              end if
              set end of searchResults to contactInfo
            end if
          end repeat

          if searchResults is {} then
            return "No contacts found matching: ${this.escapeAppleScriptString(query)}"
          else
            return "Found " & (count of searchResults) & " contacts:\\n" & (searchResults as string)
          end if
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
        return this.formatErrorResult(result.error || 'Failed to search contacts');
      }

      return this.formatSuccessResult(`📇 **Contacts Search Results**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [SearchContactsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to search contacts');
    }
  }
}