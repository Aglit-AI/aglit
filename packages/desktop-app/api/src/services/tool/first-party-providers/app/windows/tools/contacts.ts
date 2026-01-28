import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../../base-tool';
import { ToolExecutionContext } from '../../../../tool-provider-types';
import { runOutlookScript } from './outlook-utils';

type ContactInfo = {
  name: string;
  email?: string;
  phone?: string;
  id?: string;
};

export class WindowsContactsTool extends BaseTool {
  get id(): string {
    return 'office_app_contacts';
  }

  get name(): string {
    return 'office_app_contacts';
  }

  get displayName(): string {
    return 'Contacts';
  }

  get description(): string {
    return 'Manage contacts through Outlook on Windows.';
  }

  get categories(): string[] {
    return ['Windows'];
  }

  async execute(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (process.platform !== 'win32') {
      return this.createErrorResult('Windows Contacts tools are only available on Windows.');
    }

    const { action } = args ?? {};
    if (!action) {
      return this.createErrorResult('action is required');
    }

    switch (action) {
      case 'list_all':
        return this.listAll(args);
      case 'search':
        return this.search(args);
      case 'get_details':
        return this.getDetails(args);
      case 'create':
        return this.createContact(args);
      default:
        return this.createErrorResult(
          `Unsupported action: ${action}. Use list_all, search, get_details, or create.`
        );
    }
  }

  private async listAll(args: Record<string, any>): Promise<CallToolResult> {
    const script = `
  $limit = [int]$args.limit
  if (-not $limit -or $limit -le 0) { $limit = 20 }
  $folder = $namespace.GetDefaultFolder(10)
  $items = $folder.Items
  $results = @()
  foreach ($item in $items) {
    if ($null -eq $item) { continue }
    $results += [pscustomobject]@{
      name = $item.FullName
      email = $item.Email1Address
      phone = $item.PrimaryTelephoneNumber
      id = $item.EntryID
    }
    if ($results.Count -ge $limit) { break }
  }
  Write-Json @{ success = $true; data = $results }
`;

    const result = await runOutlookScript<ContactInfo[]>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to list contacts.');
    }

    const contacts = result.data ?? [];
    const message =
      contacts.length === 0
        ? 'No contacts found.'
        : `👥 Contacts (${contacts.length}):\n${contacts
            .map((contact, index) => `${index + 1}. ${contact.name || '(No name)'}`)
            .join('\n')}`;
    return this.createSuccessResult({ contacts, success: true, operation: 'list_all' }, message);
  }

  private async search(args: Record<string, any>): Promise<CallToolResult> {
    const { query } = args ?? {};
    if (!query) {
      return this.createErrorResult('query is required for search');
    }

    const script = `
  $query = $args.query.ToLower()
  $limit = [int]$args.limit
  if (-not $limit -or $limit -le 0) { $limit = 20 }
  $folder = $namespace.GetDefaultFolder(10)
  $items = $folder.Items
  $results = @()
  foreach ($item in $items) {
    if ($null -eq $item) { continue }
    $name = ($item.FullName ?? '')
    $email = ($item.Email1Address ?? '')
    if ($name.ToLower().Contains($query) -or $email.ToLower().Contains($query)) {
      $results += [pscustomobject]@{
        name = $name
        email = $email
        phone = $item.PrimaryTelephoneNumber
        id = $item.EntryID
      }
      if ($results.Count -ge $limit) { break }
    }
  }
  Write-Json @{ success = $true; data = $results }
`;

    const result = await runOutlookScript<ContactInfo[]>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to search contacts.');
    }

    const contacts = result.data ?? [];
    const message =
      contacts.length === 0
        ? `No contacts found matching "${query}".`
        : `👥 Found ${contacts.length} contacts:\n${contacts
            .map((contact, index) => `${index + 1}. ${contact.name || '(No name)'}`)
            .join('\n')}`;
    return this.createSuccessResult({ contacts, success: true, operation: 'search' }, message);
  }

  private async getDetails(args: Record<string, any>): Promise<CallToolResult> {
    const { query } = args ?? {};
    if (!query) {
      return this.createErrorResult('query is required for get_details');
    }

    const script = `
  $query = $args.query.ToLower()
  $folder = $namespace.GetDefaultFolder(10)
  $items = $folder.Items
  $result = $null
  foreach ($item in $items) {
    if ($null -eq $item) { continue }
    $name = ($item.FullName ?? '')
    $email = ($item.Email1Address ?? '')
    if ($name.ToLower().Contains($query) -or $email.ToLower().Contains($query)) {
      $result = [pscustomobject]@{
        name = $name
        email = $email
        phone = $item.PrimaryTelephoneNumber
        mobile = $item.MobileTelephoneNumber
        businessPhone = $item.BusinessTelephoneNumber
        homePhone = $item.HomeTelephoneNumber
        id = $item.EntryID
      }
      break
    }
  }
  Write-Json @{ success = $true; data = $result }
`;

    const result = await runOutlookScript<ContactInfo | null>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to get contact details.');
    }

    if (!result.data) {
      return this.createSuccessResult(
        { contact: null, success: true, operation: 'get_details' },
        `No contact found matching "${query}".`
      );
    }

    return this.createSuccessResult(
      { contact: result.data, success: true, operation: 'get_details' },
      `👤 Contact details for ${result.data.name}`
    );
  }

  private async createContact(args: Record<string, any>): Promise<CallToolResult> {
    const { name } = args ?? {};
    if (!name) {
      return this.createErrorResult('name is required for create');
    }

    const script = `
  $contact = $outlook.CreateItem(2)
  $contact.FullName = $args.name
  if ($args.email) { $contact.Email1Address = $args.email }
  if ($args.phone) { $contact.PrimaryTelephoneNumber = $args.phone }
  if ($args.company) { $contact.CompanyName = $args.company }
  $contact.Save() | Out-Null
  Write-Json @{ success = $true; data = @{ id = $contact.EntryID; name = $contact.FullName } }
`;

    const result = await runOutlookScript<{ id: string; name: string }>(script, args);
    if (!result.success) {
      return this.createErrorResult(result.error || 'Failed to create contact.');
    }

    return this.createSuccessResult(
      { contact: result.data, success: true, operation: 'create' },
      `✅ Contact created: ${name}`
    );
  }
}
