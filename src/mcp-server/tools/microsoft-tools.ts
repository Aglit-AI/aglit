import { ToolProvider, ExtendedTool } from '../types/tools.js';
import { UserConnection } from '../types/auth.js';
import { MicrosoftAuthProvider } from '../providers/microsoft-auth.js';

export class MicrosoftToolsProvider implements ToolProvider {
  id = 'microsoft';
  name = 'Microsoft 365';
  description = 'Tools for Outlook, Microsoft Calendar, and OneDrive';
  requiresAuth = true;
  authProviderId = 'microsoft';
  tools: ExtendedTool[] = [];

  constructor(private authProvider: MicrosoftAuthProvider) {}

  async initialize(): Promise<void> {
    this.tools = [
      // People / Contacts
      {
        name: 'outlook_find_person',
        description: 'Find a person by name or email using Microsoft Graph',
        providerId: this.id,
        category: 'directory',
        requiredScopes: ['https://graph.microsoft.com/People.Read'],
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Name or email to search' },
            top: { type: 'number', description: 'Max results (default 5)' }
          },
          required: ['query']
        }
      },
      {
        name: 'contacts_list',
        description: 'List or find people by name/email (alias of outlook_find_person)',
        providerId: this.id,
        category: 'directory',
        requiredScopes: ['https://graph.microsoft.com/People.Read'],
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Name or email to search' },
            top: { type: 'number', description: 'Max results (default 5)' }
          }
        }
      },
      // Outlook Mail Tools
      {
        name: 'outlook_list_messages',
        description: 'List Outlook messages with optional filters',
        providerId: this.id,
        category: 'email',
        requiredScopes: ['https://graph.microsoft.com/Mail.Read'],
        inputSchema: {
          type: 'object',
          properties: {
            filter: { type: 'string', description: 'OData filter (e.g., "isRead eq false")' },
            search: { type: 'string', description: 'Search query' },
            top: { type: 'number', description: 'Number of messages to return (default: 10)' },
            orderBy: { type: 'string', description: 'Sort order (e.g., "receivedDateTime desc")' }
          }
        }
      },
      {
        name: 'outlook_get_message',
        description: 'Get a specific Outlook message by ID',
        providerId: this.id,
        category: 'email',
        requiredScopes: ['https://graph.microsoft.com/Mail.Read'],
        inputSchema: {
          type: 'object',
          properties: {
            messageId: { type: 'string', description: 'The ID of the message to retrieve' }
          },
          required: ['messageId']
        }
      },
      {
        name: 'outlook_send_message',
        description: 'Send an email via Outlook',
        providerId: this.id,
        category: 'email',
        requiredScopes: ['https://graph.microsoft.com/Mail.Send'],
        inputSchema: {
          type: 'object',
          properties: {
            to: { type: 'array', items: { type: 'string' }, description: 'Recipient email addresses' },
            subject: { type: 'string', description: 'Email subject' },
            body: { type: 'string', description: 'Email body (HTML)' },
            cc: { type: 'array', items: { type: 'string' }, description: 'CC recipients' },
            bcc: { type: 'array', items: { type: 'string' }, description: 'BCC recipients' },
            importance: { type: 'string', enum: ['low', 'normal', 'high'], description: 'Message importance' }
          },
          required: ['to', 'subject', 'body']
        }
      },
      // Calendar Tools
      {
        name: 'outlook_list_events',
        description: 'List Outlook Calendar events',
        providerId: this.id,
        category: 'calendar',
        requiredScopes: ['https://graph.microsoft.com/Calendars.Read'],
        inputSchema: {
          type: 'object',
          properties: {
            startTime: { type: 'string', description: 'Start time filter (ISO 8601)' },
            endTime: { type: 'string', description: 'End time filter (ISO 8601)' },
            top: { type: 'number', description: 'Number of events to return (default: 10)' },
            filter: { type: 'string', description: 'OData filter' }
          }
        }
      },
      {
        name: 'outlook_create_event',
        description: 'Create a new Outlook Calendar event',
        providerId: this.id,
        category: 'calendar',
        requiredScopes: ['https://graph.microsoft.com/Calendars.ReadWrite'],
        inputSchema: {
          type: 'object',
          properties: {
            subject: { type: 'string', description: 'Event title' },
            body: { type: 'string', description: 'Event description' },
            startDateTime: { type: 'string', description: 'Start time (ISO 8601)' },
            endDateTime: { type: 'string', description: 'End time (ISO 8601)' },
            attendees: { type: 'array', items: { type: 'string' }, description: 'Attendee email addresses' },
            location: { type: 'string', description: 'Event location' },
            isOnlineMeeting: { type: 'boolean', description: 'Create as Teams meeting' }
          },
          required: ['subject', 'startDateTime', 'endDateTime']
        }
      },
      // OneDrive Tools
      {
        name: 'onedrive_list_files',
        description: 'List OneDrive files and folders',
        providerId: this.id,
        category: 'storage',
        requiredScopes: ['https://graph.microsoft.com/Files.Read'],
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Folder path (default: root)' },
            search: { type: 'string', description: 'Search query' },
            top: { type: 'number', description: 'Number of items to return (default: 10)' }
          }
        }
      },
      {
        name: 'onedrive_get_file',
        description: 'Get OneDrive file metadata and content',
        providerId: this.id,
        category: 'storage',
        requiredScopes: ['https://graph.microsoft.com/Files.Read'],
        inputSchema: {
          type: 'object',
          properties: {
            fileId: { type: 'string', description: 'The ID of the file to retrieve' }
          },
          required: ['fileId']
        }
      },
      {
        name: 'onedrive_upload_file',
        description: 'Upload a file to OneDrive',
        providerId: this.id,
        category: 'storage',
        requiredScopes: ['https://graph.microsoft.com/Files.ReadWrite'],
        inputSchema: {
          type: 'object',
          properties: {
            fileName: { type: 'string', description: 'Name of the file' },
            content: { type: 'string', description: 'File content (base64 encoded for binary files)' },
            path: { type: 'string', description: 'Upload path (default: root)' },
            contentType: { type: 'string', description: 'MIME type of the file' }
          },
          required: ['fileName', 'content']
        }
      }
    ];
  }

  getTools(): ExtendedTool[] {
    return this.tools;
  }

  async executeTool(name: string, args: Record<string, any>, userConnection?: UserConnection): Promise<any> {
    if (!userConnection) {
      throw new Error('Microsoft tools require authentication');
    }

    const accessToken = userConnection.tokens.access_token;

    switch (name) {
      case 'outlook_list_messages':
        return this.listOutlookMessages(accessToken, args);
      case 'outlook_get_message':
        return this.getOutlookMessage(accessToken, args);
      case 'outlook_send_message':
        return this.sendOutlookMessage(accessToken, args);
      case 'outlook_list_events':
        return this.listOutlookEvents(accessToken, args);
      case 'outlook_create_event':
        return this.createOutlookEvent(accessToken, args);
      case 'onedrive_list_files':
        return this.listOneDriveFiles(accessToken, args);
      case 'onedrive_get_file':
        return this.getOneDriveFile(accessToken, args);
      case 'onedrive_upload_file':
        return this.uploadOneDriveFile(accessToken, args);
      case 'outlook_find_person':
      case 'contacts_list':
        return this.findOutlookPerson(accessToken, args);
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  private async findOutlookPerson(accessToken: string, args: any) {
    const top = args.top || 5;
    const res = await this.authProvider.makeGraphRequest(
      accessToken,
      `/me/people?$search=${encodeURIComponent(args.query)}&$top=${top}`,
      'GET',
      undefined,
      { 'ConsistencyLevel': 'eventual' }
    );
    const results = (res.value || []).map((p: any) => ({
      name: p.displayName,
      emails: (p.scoredEmailAddresses || []).map((e: any) => e.address)
    }));
    return { count: results.length, results };
  }

  private async listOutlookMessages(accessToken: string, args: any) {
    let endpoint = '/me/messages';
    const params = new URLSearchParams();

    if (args.filter) params.append('$filter', args.filter);
    if (args.search) params.append('$search', args.search);
    if (args.top) params.append('$top', args.top.toString());
    if (args.orderBy) params.append('$orderby', args.orderBy);

    if (params.toString()) {
      endpoint += `?${params.toString()}`;
    }

    return this.authProvider.makeGraphRequest(accessToken, endpoint);
  }

  private async getOutlookMessage(accessToken: string, args: any) {
    return this.authProvider.makeGraphRequest(accessToken, `/me/messages/${args.messageId}`);
  }

  private async sendOutlookMessage(accessToken: string, args: any) {
    const message = {
      subject: args.subject,
      body: {
        contentType: 'HTML',
        content: args.body
      },
      toRecipients: args.to.map((email: string) => ({
        emailAddress: { address: email }
      })),
      ccRecipients: args.cc?.map((email: string) => ({
        emailAddress: { address: email }
      })),
      bccRecipients: args.bcc?.map((email: string) => ({
        emailAddress: { address: email }
      })),
      importance: args.importance || 'normal'
    };

    return this.authProvider.makeGraphRequest(
      accessToken, 
      '/me/sendMail', 
      'POST', 
      { message }
    );
  }

  private async listOutlookEvents(accessToken: string, args: any) {
    let endpoint = '/me/events';
    const params = new URLSearchParams();

    if (args.startTime && args.endTime) {
      params.append('$filter', `start/dateTime ge '${args.startTime}' and end/dateTime le '${args.endTime}'`);
    } else if (args.filter) {
      params.append('$filter', args.filter);
    }
    
    if (args.top) params.append('$top', args.top.toString());
    params.append('$orderby', 'start/dateTime');

    if (params.toString()) {
      endpoint += `?${params.toString()}`;
    }

    return this.authProvider.makeGraphRequest(accessToken, endpoint);
  }

  private async createOutlookEvent(accessToken: string, args: any) {
    const event = {
      subject: args.subject,
      body: {
        contentType: 'HTML',
        content: args.body || ''
      },
      start: {
        dateTime: args.startDateTime,
        timeZone: 'UTC'
      },
      end: {
        dateTime: args.endDateTime,
        timeZone: 'UTC'
      },
      location: args.location ? {
        displayName: args.location
      } : undefined,
      attendees: args.attendees?.map((email: string) => ({
        emailAddress: { address: email, name: email }
      })),
      isOnlineMeeting: args.isOnlineMeeting || false
    };

    return this.authProvider.makeGraphRequest(accessToken, '/me/events', 'POST', event);
  }

  private async listOneDriveFiles(accessToken: string, args: any) {
    let endpoint = '/me/drive/root/children';
    
    if (args.path && args.path !== 'root') {
      endpoint = `/me/drive/root:/${args.path}:/children`;
    }

    if (args.search) {
      endpoint = `/me/drive/root/search(q='${args.search}')`;
    }

    const params = new URLSearchParams();
    if (args.top) params.append('$top', args.top.toString());

    if (params.toString()) {
      endpoint += endpoint.includes('?') ? `&${params.toString()}` : `?${params.toString()}`;
    }

    return this.authProvider.makeGraphRequest(accessToken, endpoint);
  }

  private async getOneDriveFile(accessToken: string, args: any) {
    return this.authProvider.makeGraphRequest(accessToken, `/me/drive/items/${args.fileId}`);
  }

  private async uploadOneDriveFile(accessToken: string, args: any) {
    let endpoint = `/me/drive/root:/${args.fileName}:/content`;
    
    if (args.path && args.path !== 'root') {
      endpoint = `/me/drive/root:/${args.path}/${args.fileName}:/content`;
    }

    // For simplicity, this handles small files. Large files would need resumable upload
    const content = args.content.includes('base64,') 
      ? Buffer.from(args.content.split('base64,')[1], 'base64')
      : Buffer.from(args.content, 'utf-8');

    const response = await fetch(`https://graph.microsoft.com/v1.0${endpoint}`, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': args.contentType || 'application/octet-stream'
      },
      body: content
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`File upload failed: ${response.status} ${errorText}`);
    }

    return await response.json();
  }
}
