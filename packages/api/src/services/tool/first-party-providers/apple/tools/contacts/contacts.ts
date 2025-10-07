import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';
import {
  ContactAddress,
  ContactEmail,
  ContactDetails as SqlContactDetails,
  ContactPhone,
  ContactSummary as SqlContactSummary,
  getContactDetailsByQuery as getContactDetailsFromDb,
  listContacts as listContactsFromDb,
  searchContacts as searchContactsFromDb
} from './contacts-sqlite';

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
      const resolvedLimit = this.normalizeLimit(limit);

      if (!action) {
        return this.formatErrorResult('Action is required');
      }

      switch (action) {
        case 'search':
          return await this.searchContacts(query, resolvedLimit);
        case 'create':
          return await this.createContact(contact_data);
        case 'get_details':
          return await this.getContactDetails(query);
        case 'list_all':
          return await this.listAllContacts(resolvedLimit);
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

    try {
      const results = searchContactsFromDb(query.trim(), limit);

      if (results.length === 0) {
        return this.formatSuccessResult(
          `📇 **Contacts Search**\n\nNo contacts found matching \`${query.trim()}\``,
          { results: [] }
        );
      }

      const message = this.buildSummaryMarkdown('📇 **Contacts Search Results**', results);
      return this.formatSuccessResult(message, { results });
    } catch (error: any) {
      console.error('❌ [ContactsTool] Database search failed:', error);
      return this.formatErrorResult(
        'Failed to search contacts via the macOS Contacts database',
        error instanceof Error ? error.message : error
      );
    }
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

    try {
      const contact = getContactDetailsFromDb(query.trim());

      if (!contact) {
        return this.formatSuccessResult(
          `📇 **Contact Details**\n\nNo contact found matching \`${query.trim()}\``
        );
      }

      const detailsMarkdown = this.buildContactDetailsMarkdown(contact);
      return this.formatSuccessResult(`📇 **Contact Details**\n\n${detailsMarkdown}`, { contact });
    } catch (error: any) {
      console.error('❌ [ContactsTool] Failed to retrieve contact details:', error);
      return this.formatErrorResult(
        'Failed to load contact details from the macOS Contacts database',
        error instanceof Error ? error.message : error
      );
    }
  }

  private async listAllContacts(limit: number): Promise<CallToolResult> {
    try {
      const contacts = listContactsFromDb(limit);

      if (contacts.length === 0) {
        return this.formatSuccessResult('📇 **All Contacts**\n\nNo contacts found.', { results: [] });
      }

      const message = this.buildSummaryMarkdown('📇 **All Contacts**', contacts);
      return this.formatSuccessResult(message, { results: contacts });
    } catch (error: any) {
      console.error('❌ [ContactsTool] Failed to list contacts:', error);
      return this.formatErrorResult(
        'Failed to list contacts via the macOS Contacts database',
        error instanceof Error ? error.message : error
      );
    }
  }

  private buildSummaryMarkdown(title: string, contacts: SqlContactSummary[]): string {
    const lines: string[] = [title, ''];
    for (const contact of contacts) {
      lines.push(this.buildSummaryLine(contact));
    }
    return lines.join('\n');
  }

  private buildSummaryLine(contact: SqlContactSummary): string {
    const descriptorParts: string[] = [];
    if (contact.jobTitle) {
      descriptorParts.push(contact.jobTitle);
    }
    if (contact.organization) {
      descriptorParts.push(contact.organization);
    }

    const header = descriptorParts.length > 0
      ? `**${contact.displayName}** — ${descriptorParts.join(', ')}`
      : `**${contact.displayName}**`;

    const detailParts: string[] = [];
    if (contact.primaryPhone) {
      detailParts.push(`Phone: ${this.formatPhoneValue(contact.primaryPhone)}`);
    }
    if (contact.primaryEmail) {
      detailParts.push(`Email: ${this.formatEmailValue(contact.primaryEmail)}`);
    }

    const lines = [`- ${header}`];
    if (detailParts.length > 0) {
      lines.push(`  - ${detailParts.join(' | ')}`);
    }

    return lines.join('\n');
  }

  private buildContactDetailsMarkdown(contact: SqlContactDetails): string {
    const lines: string[] = [];

    lines.push(`**Name:** ${contact.displayName}`);

    if (contact.nickname) {
      lines.push(`**Nickname:** ${contact.nickname}`);
    }

    if (contact.jobTitle || contact.organization) {
      const details: string[] = [];
      if (contact.jobTitle) {
        details.push(contact.jobTitle);
      }
      if (contact.organization) {
        details.push(contact.organization);
      }
      lines.push(`**Organization:** ${details.join(', ')}`);
    }

    if (contact.phones.length > 0) {
      lines.push('');
      lines.push('**Phones:**');
      for (const phone of contact.phones) {
        lines.push(`- ${this.formatPhoneValue(phone)}`);
      }
    }

    if (contact.emails.length > 0) {
      lines.push('');
      lines.push('**Emails:**');
      for (const email of contact.emails) {
        lines.push(`- ${this.formatEmailValue(email)}`);
      }
    }

    if (contact.addresses.length > 0) {
      lines.push('');
      lines.push('**Addresses:**');
      for (const address of contact.addresses) {
        lines.push(`- ${this.formatAddressLine(address)}`);
      }
    }

    if (contact.note && contact.note.trim().length > 0) {
      lines.push('');
      lines.push('**Notes:**');
      for (const noteLine of contact.note.trim().split(/\r?\n/)) {
        lines.push(`> ${noteLine}`);
      }
    }

    return lines.join('\n');
  }

  private formatPhoneValue(phone: ContactPhone): string {
    const label = this.formatLabel(phone.label);
    const base = label ? `${label}: ${phone.number}` : phone.number;
    return phone.isPrimary ? `${base} (primary)` : base;
  }

  private formatEmailValue(email: ContactEmail): string {
    const label = this.formatLabel(email.label);
    const base = label ? `${label}: ${email.address}` : email.address;
    return email.isPrimary ? `${base} (primary)` : base;
  }

  private formatAddressLine(address: ContactAddress): string {
    const label = this.formatLabel(address.label) ?? 'Address';
    const components = [
      address.street,
      address.subLocality,
      address.city,
      address.state,
      address.postalCode,
      address.country
    ]
      .map(part => (part ?? '').trim())
      .filter(part => part.length > 0);

    const base = components.length > 0 ? components.join(', ') : '—';
    const primarySuffix = address.isPrimary ? ' (primary)' : '';
    return `${label}${primarySuffix}: ${base}`;
  }

  private formatLabel(label: string | null): string | null {
    if (!label) {
      return null;
    }

    const trimmed = label.trim();
    if (trimmed.length === 0) {
      return null;
    }

    const [firstChar, ...rest] = trimmed;
    return `${firstChar.toUpperCase()}${rest.join('')}`;
  }

  private normalizeLimit(limit: any): number {
    const parsed = typeof limit === 'number' ? limit : parseInt(limit, 10);
    if (!Number.isFinite(parsed)) {
      return 10;
    }
    return Math.min(Math.max(Math.floor(parsed), 1), 100);
  }

}
