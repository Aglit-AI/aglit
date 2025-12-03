import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';
import { searchContacts as searchContactsBridge, ContactRecord } from './contacts-bridge';

/**
 * Tool for managing contacts via macOS Contacts app
 */
export class ContactsTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_contacts';
  }

  get name(): string {
    return 'p1_app_contacts';
  }

  get displayName(): string {
    return 'Manage Contacts';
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

  get requiredAppleBundleId(): string | undefined {
    return 'Contacts';
  }

  get desktopAppleBundleId(): string | undefined {
    return 'com.apple.AddressBook';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        action: {
          type: 'string',
          enum: ['search', 'create', 'get_details', 'list_all'],
          description:
            'Action to perform: search for contacts, create new contact, get contact details, or list all contacts',
        },
        query: {
          type: 'string',
          description:
            'Search query for name, phone, email, or other contact fields (required for search and get_details actions)',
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
            notes: { type: 'string', description: 'Additional notes' },
          },
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 10)',
          default: 10,
          minimum: 1,
          maximum: 100,
        },
      },
      required: ['action'],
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
      const result = await searchContactsBridge({ query: query.trim(), limit });

      if (result.error) {
        return this.formatErrorResult(`Failed to search contacts: ${result.error}`);
      }

      if (!result.data || result.data.contacts.length === 0) {
        return this.formatSuccessResult(
          `📇 **Contacts Search**\n\nNo contacts found matching \`${query.trim()}\``,
          { results: [] }
        );
      }

      const message = this.buildSummaryMarkdown(
        '📇 **Contacts Search Results**',
        result.data.contacts
      );
      return this.formatSuccessResult(message, { results: result.data.contacts });
    } catch (error: any) {
      console.error('❌ [ContactsTool] Search failed:', error);
      return this.formatErrorResult(
        'Failed to search contacts',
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
  }

  private async getContactDetails(query: string): Promise<CallToolResult> {
    if (!query || query.trim().length === 0) {
      return this.formatErrorResult('Contact identifier is required for get_details action');
    }

    try {
      const result = await searchContactsBridge({ query: query.trim(), limit: 1 });

      if (result.error) {
        return this.formatErrorResult(`Failed to get contact details: ${result.error}`);
      }

      if (!result.data || result.data.contacts.length === 0) {
        return this.formatSuccessResult(
          `📇 **Contact Details**\n\nNo contact found matching \`${query.trim()}\``
        );
      }

      const contact = result.data.contacts[0];
      const detailsMarkdown = this.buildContactDetailsMarkdown(contact);
      return this.formatSuccessResult(`📇 **Contact Details**\n\n${detailsMarkdown}`, { contact });
    } catch (error: any) {
      console.error('❌ [ContactsTool] Failed to retrieve contact details:', error);
      return this.formatErrorResult(
        'Failed to load contact details',
        error instanceof Error ? error.message : error
      );
    }
  }

  private async listAllContacts(limit: number): Promise<CallToolResult> {
    try {
      const result = await searchContactsBridge({ limit });

      if (result.error) {
        return this.formatErrorResult(`Failed to list contacts: ${result.error}`);
      }

      if (!result.data || result.data.contacts.length === 0) {
        return this.formatSuccessResult('📇 **All Contacts**\n\nNo contacts found.', {
          results: [],
        });
      }

      const message = this.buildSummaryMarkdown('📇 **All Contacts**', result.data.contacts);
      return this.formatSuccessResult(message, { results: result.data.contacts });
    } catch (error: any) {
      console.error('❌ [ContactsTool] Failed to list contacts:', error);
      return this.formatErrorResult(
        'Failed to list contacts',
        error instanceof Error ? error.message : error
      );
    }
  }

  private buildSummaryMarkdown(title: string, contacts: ContactRecord[]): string {
    const lines: string[] = [title, ''];
    for (const contact of contacts) {
      lines.push(this.buildSummaryLine(contact));
    }
    return lines.join('\n');
  }

  private buildSummaryLine(contact: ContactRecord): string {
    const displayName =
      [contact.givenName, contact.familyName].filter(Boolean).join(' ') || 'Unnamed Contact';

    const descriptorParts: string[] = [];
    if (contact.jobTitle) {
      descriptorParts.push(contact.jobTitle);
    }
    if (contact.organizationName) {
      descriptorParts.push(contact.organizationName);
    }

    const header =
      descriptorParts.length > 0
        ? `**${displayName}** — ${descriptorParts.join(', ')}`
        : `**${displayName}**`;

    const detailParts: string[] = [];
    if (contact.phoneNumbers.length > 0) {
      const primaryPhone = contact.phoneNumbers[0];
      detailParts.push(`Phone: ${primaryPhone.number}`);
    }
    if (contact.emailAddresses.length > 0) {
      const primaryEmail = contact.emailAddresses[0];
      detailParts.push(`Email: ${primaryEmail.address}`);
    }

    const lines = [`- ${header}`];
    if (detailParts.length > 0) {
      lines.push(`  - ${detailParts.join(' | ')}`);
    }

    return lines.join('\n');
  }

  private buildContactDetailsMarkdown(contact: ContactRecord): string {
    const lines: string[] = [];

    const displayName =
      [contact.givenName, contact.familyName].filter(Boolean).join(' ') || 'Unnamed Contact';
    lines.push(`**Name:** ${displayName}`);

    if (contact.jobTitle || contact.organizationName) {
      const details: string[] = [];
      if (contact.jobTitle) {
        details.push(contact.jobTitle);
      }
      if (contact.organizationName) {
        details.push(contact.organizationName);
      }
      lines.push(`**Organization:** ${details.join(', ')}`);
    }

    if (contact.phoneNumbers.length > 0) {
      lines.push('');
      lines.push('**Phones:**');
      for (const phone of contact.phoneNumbers) {
        const label = this.formatLabel(phone.label) || 'Phone';
        lines.push(`- ${label}: ${phone.number}`);
      }
    }

    if (contact.emailAddresses.length > 0) {
      lines.push('');
      lines.push('**Emails:**');
      for (const email of contact.emailAddresses) {
        const label = this.formatLabel(email.label) || 'Email';
        lines.push(`- ${label}: ${email.address}`);
      }
    }

    if (contact.postalAddresses.length > 0) {
      lines.push('');
      lines.push('**Addresses:**');
      for (const address of contact.postalAddresses) {
        const label = this.formatLabel(address.label) || 'Address';
        const components = [
          address.street,
          address.city,
          address.state,
          address.postalCode,
          address.country,
        ]
          .map(part => part.trim())
          .filter(part => part.length > 0);

        const addressStr = components.length > 0 ? components.join(', ') : '—';
        lines.push(`- ${label}: ${addressStr}`);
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
