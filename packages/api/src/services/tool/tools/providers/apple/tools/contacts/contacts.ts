import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS, ERROR_MESSAGES } from '../../constants';

/**
 * Tool for managing contacts via macOS Contacts app
 */
export class ContactsTool extends BaseAppleTool {
  get id(): string {
    return '1p_apple_contacts';
  }

  get name(): string {
    return '1p_apple_contacts';
  }

  get description(): string {
    return 'Search, create, and manage contacts using the macOS Contacts app. Can search by name, phone, email, or other contact fields.';
  }

  get shortDescription(): string {
    return 'Search and manage contacts';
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
        action: {
          type: 'string',
          enum: ['search', 'create', 'get_details', 'list_all'],
          description: 'Action to perform: search for contacts, create new contact, get contact details, or list all contacts'
        },
        query: {
          type: 'string',
          description: 'Search query for name, phone, email, or other contact fields (required for search and get_details actions)'
        },
        contact_data: {
          type: 'object',
          description: 'Contact data for creating new contacts (required for create action)',
          properties: {
            first_name: { type: 'string', description: 'First name' },
            last_name: { type: 'string', description: 'Last name' },
            phone: { type: 'string', description: 'Phone number' },
            email: { type: 'string', description: 'Email address' },
            company: { type: 'string', description: 'Company name' },
            notes: { type: 'string', description: 'Additional notes' }
          }
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 10)',
          default: 10,
          minimum: 1,
          maximum: 100
        }
      },
      required: ['action']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { action, query, contact_data, limit = 10 } = args;

      if (!action) {
        return this.formatErrorResult('Action is required');
      }

      switch (action) {
        case 'search':
          return await this.searchContacts(query, limit);
        case 'create':
          return await this.createContact(contact_data);
        case 'get_details':
          return await this.getContactDetails(query);
        case 'list_all':
          return await this.listAllContacts(limit);
        default:
          return this.formatErrorResult(`Unknown action: ${action}`);
      }

    } catch (error: any) {
      console.error(`❌ [ContactsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to execute contacts operation');
    }
  }

  private async searchContacts(query: string, limit: number): Promise<CallToolResult> {
    if (!query || query.trim().length === 0) {
      return this.formatErrorResult('Search query is required for search action');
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

          if (personName contains "${query}") or (phoneString contains "${query}") or (emailString contains "${query}") then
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
          return "No contacts found matching: ${query}"
        else
          return "Found " & (count of searchResults) & " contacts:\\n" & (searchResults as string)
        end if
      end tell
    `;

    const context: AppleScriptContext = {
      script: script.replace(/\${query}/g, this.escapeAppleScriptString(query)),
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to search contacts');
    }

    return this.formatSuccessResult(`📇 **Contacts Search Results**\n\n${result.output}`);
  }

  private async createContact(contactData: any): Promise<CallToolResult> {
    if (!contactData || typeof contactData !== 'object') {
      return this.formatErrorResult('Contact data is required for create action');
    }

    const { first_name, last_name, phone, email, company, notes } = contactData;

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

        ${phone ? `
        set newPhone to make new phone at end of phones of newPerson
        set value of newPhone to "${this.escapeAppleScriptString(phone)}"
        set label of newPhone to "mobile"
        ` : ''}

        ${email ? `
        set newEmail to make new email at end of emails of newPerson
        set value of newEmail to "${this.escapeAppleScriptString(email)}"
        set label of newEmail to "home"
        ` : ''}

        save

        set contactName to (first name of newPerson) & " " & (last name of newPerson)
        return "Contact created: " & contactName
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to create contact');
    }

    return this.formatSuccessResult(`✅ **Contact Created**\n\n${result.output}`);
  }

  private async getContactDetails(query: string): Promise<CallToolResult> {
    if (!query || query.trim().length === 0) {
      return this.formatErrorResult('Contact identifier is required for get_details action');
    }

    const script = `
      tell application "Contacts"
        set allPeople to every person

        repeat with aPerson in allPeople
          set personName to (first name of aPerson as string) & " " & (last name of aPerson as string)

          if personName contains "${query}" then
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

        return "Contact not found: ${query}"
      end tell
    `;

    const context: AppleScriptContext = {
      script: script.replace(/\${query}/g, this.escapeAppleScriptString(query)),
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to get contact details');
    }

    return this.formatSuccessResult(`📇 **Contact Details**\n\n${result.output}`);
  }

  private async listAllContacts(limit: number): Promise<CallToolResult> {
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
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to list contacts');
    }

    return this.formatSuccessResult(`📇 **All Contacts**\n\n${result.output}`);
  }

}