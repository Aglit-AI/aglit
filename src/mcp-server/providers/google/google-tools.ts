import { ToolProvider, ExtendedTool } from '../../types/tools.js';
import { UserConnection } from '../../types/auth.js';
import { google } from 'googleapis';
import { OAuthProvider } from '../unified-oauth-manager.js';

export class GoogleToolsProvider implements ToolProvider {
  id = 'google';
  name = 'Google Workspace';
  description = 'Tools for Gmail, Google Calendar, and Google Drive';
  requiresAuth = true;
  authProviderId = 'google';
  tools: ExtendedTool[] = [];

  constructor(private oauthManager: OAuthProvider) {}

  async initialize(): Promise<void> {
    this.tools = [
      // Contacts
      {
        name: 'find_contact',
        description: 'Find contacts by name or email using Gmail People API',
        providerId: this.id,
        category: 'directory',
        requiredScopes: ['https://www.googleapis.com/auth/contacts.readonly'],
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Name or email to search for' },
            pageSize: { type: 'number', description: 'Maximum number of results (default: 10)' }
          },
          required: ['query']
        }
      },

      // Gmail Tools
      {
        name: 'gmail_list_messages',
        description: 'List Gmail messages with optional query filters',
        providerId: this.id,
        category: 'email',
        requiredScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Search query (Gmail search syntax)' },
            maxResults: { type: 'number', description: 'Maximum number of messages to return (default: 10)' },
            labelIds: { type: 'array', items: { type: 'string' }, description: 'Only return messages with these label IDs' }
          }
        }
      },
      {
        name: 'gmail_get_message',
        description: 'Get a specific Gmail message by ID',
        providerId: this.id,
        category: 'email',
        requiredScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
        inputSchema: {
          type: 'object',
          properties: {
            messageId: { type: 'string', description: 'The ID of the message to retrieve' }
          },
          required: ['messageId']
        }
      },
      {
        name: 'gmail_send_message',
        description: 'Send an email via Gmail',
        providerId: this.id,
        category: 'email',
        requiredScopes: ['https://www.googleapis.com/auth/gmail.send'],
        inputSchema: {
          type: 'object',
          properties: {
            to: { type: 'string', description: 'Recipient email address' },
            subject: { type: 'string', description: 'Email subject' },
            body: { type: 'string', description: 'Email body (HTML or plain text)' },
            cc: { type: 'string', description: 'CC recipients (comma-separated)' },
            bcc: { type: 'string', description: 'BCC recipients (comma-separated)' }
          },
          required: ['to', 'subject', 'body']
        }
      },
      // Calendar Tools
      {
        name: 'calendar_list_events',
        description: 'List Google Calendar events',
        providerId: this.id,
        category: 'calendar',
        requiredScopes: ['https://www.googleapis.com/auth/calendar.readonly'],
        inputSchema: {
          type: 'object',
          properties: {
            calendarId: { type: 'string', description: 'Calendar ID (default: primary)' },
            timeMin: { type: 'string', description: 'Lower bound for events (ISO 8601)' },
            timeMax: { type: 'string', description: 'Upper bound for events (ISO 8601)' },
            maxResults: { type: 'number', description: 'Maximum number of events (default: 10)' }
          }
        }
      },
      {
        name: 'calendar_create_event',
        description: 'Create a new Google Calendar event',
        providerId: this.id,
        category: 'calendar',
        requiredScopes: ['https://www.googleapis.com/auth/calendar.events'],
        inputSchema: {
          type: 'object',
          properties: {
            calendarId: { type: 'string', description: 'Calendar ID (default: primary)' },
            summary: { type: 'string', description: 'Event title' },
            description: { type: 'string', description: 'Event description' },
            startDateTime: { type: 'string', description: 'Start time (ISO 8601)' },
            endDateTime: { type: 'string', description: 'End time (ISO 8601)' },
            attendees: { type: 'array', items: { type: 'string' }, description: 'Attendee email addresses' }
          },
          required: ['summary', 'startDateTime', 'endDateTime']
        }
      },
      // Drive Tools
      {
        name: 'drive_list_files',
        description: 'List Google Drive files',
        providerId: this.id,
        category: 'storage',
        requiredScopes: ['https://www.googleapis.com/auth/drive.readonly'],
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Search query' },
            pageSize: { type: 'number', description: 'Maximum number of files (default: 10)' },
            orderBy: { type: 'string', description: 'Sort order (e.g., "modifiedTime desc")' }
          }
        }
      },
      {
        name: 'drive_get_file',
        description: 'Get Google Drive file metadata and content',
        providerId: this.id,
        category: 'storage',
        requiredScopes: ['https://www.googleapis.com/auth/drive.readonly'],
        inputSchema: {
          type: 'object',
          properties: {
            fileId: { type: 'string', description: 'The ID of the file to retrieve' }
          },
          required: ['fileId']
        }
      }
    ];
  }

  getTools(): ExtendedTool[] {
    return this.tools;
  }

  async executeTool(name: string, args: Record<string, any>, userConnection?: UserConnection): Promise<any> {
    if (!userConnection) {
      throw new Error('Google tools require authentication');
    }

    const auth = this.oauthManager.getOAuth2Client(userConnection.userId);

    switch (name) {
      case 'gmail_list_messages':
        return this.listGmailMessages(auth, args);
      case 'gmail_get_message':
        return this.getGmailMessage(auth, args);
      case 'gmail_send_message':
        return this.sendGmailMessage(auth, args);
      case 'calendar_list_events':
        return this.listCalendarEvents(auth, args);
      case 'calendar_create_event':
        return this.createCalendarEvent(auth, args);
      case 'drive_list_files':
        return this.listDriveFiles(auth, args);
      case 'drive_get_file':
        return this.getDriveFile(auth, args);
      case 'find_contact':
        return this.findGoogleContact(auth, args);

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  private async findGoogleContact(auth: any, args: any) {
    const people = google.people({ version: 'v1', auth });
    const results: any[] = [];
    let uniqueResults: any[] = [];
    
    try {
      // Method 1: Search Gmail contacts (most reliable)
      try {
        const contactsData = await (people.people as any).searchContacts({
          query: args.query,
          pageSize: args.pageSize || 10,
          readMask: 'names,emailAddresses,phoneNumbers,organizations'
        });
        
        if (contactsData.data.results && contactsData.data.results.length > 0) {
          const contactResults = contactsData.data.results.map((r: any) => {
            const person = r.person;
            const name = person?.names?.[0]?.displayName || 
                        (person?.names?.[0]?.givenName + ' ' + person?.names?.[0]?.familyName) || 'Unknown';
            const emails = person?.emailAddresses?.map((e: any) => e.value) || [];
            const phones = person?.phoneNumbers?.map((p: any) => p.value) || [];
            const organization = person?.organizations?.[0]?.name || '';
            
            return { 
              name, 
              emails, 
              phones,
              organization,
              source: 'gmail_contacts'
            };
          });
          
          results.push(...contactResults);
          console.log(`✅ Found ${contactResults.length} contacts from Gmail contacts`);
        }
      } catch (contactsError: any) {
        // Check if this is a scope-related error
        if (contactsError.code === 403 && 
            (contactsError.message?.includes('insufficient authentication scopes') || 
             contactsError.message?.includes('PERMISSION_DENIED'))) {
          throw new Error('SCOPE_REQUIRED:contacts.readonly');
        }
        console.log('Gmail contacts search failed:', contactsError);
      }
      
      // Method 2: Search people directory (broader search)
      try {
        const peopleData = await people.people.searchDirectoryPeople({
          query: args.query,
          pageSize: args.pageSize || 10,
          readMask: 'names,emailAddresses,phoneNumbers,organizations'
        });
        
        if (peopleData.data.people && peopleData.data.people.length > 0) {
          const peopleResults = peopleData.data.people.map((person: any) => ({
            name: person.names?.[0]?.displayName || 'Unknown',
            emails: person.emailAddresses?.map((e: any) => e.value) || [],
            phones: person.phoneNumbers?.map((p: any) => p.value) || [],
            organization: person.organizations?.[0]?.name || '',
            source: 'people_directory'
          }));
          
          results.push(...peopleResults);
          console.log(`✅ Found ${peopleResults.length} people from directory search`);
        }
      } catch (peopleError: any) {
        // Check if this is a scope-related error
        if (peopleError.code === 403 && 
            (peopleError.message?.includes('insufficient authentication scopes') || 
             peopleError.message?.includes('PERMISSION_DENIED'))) {
          throw new Error('SCOPE_REQUIRED:contacts.readonly');
        }
        console.log('People directory search failed:', peopleError);
      }
      
      // Method 3: Try Google Directory API (admin-only, but worth trying)
      try {
        const directory = google.admin({ version: 'directory_v1', auth });
        const directoryData = await directory.users.list({
          query: `name:${args.query} OR email:${args.query}`,
          maxResults: args.pageSize || 10,
          orderBy: 'email'
        });
        
        if (directoryData.data.users && directoryData.data.users.length > 0) {
          const directoryResults = directoryData.data.users.map((user: any) => ({
            name: user.name?.fullName || user.primaryEmail,
            emails: [user.primaryEmail],
            phones: [],
            organization: user.organizations?.[0]?.name || '',
            source: 'admin_directory'
          }));
          
          results.push(...directoryResults);
          console.log(`✅ Found ${directoryResults.length} users from admin directory`);
        }
      } catch (directoryError: any) {
        // Check if this is a scope-related error
        if (directoryError.code === 403 && 
            (directoryError.message?.includes('insufficient authentication scopes') || 
             directoryError.message?.includes('PERMISSION_DENIED'))) {
          throw new Error('SCOPE_REQUIRED:admin.directory.user.readonly');
        }
        console.log('Admin directory search failed (expected for non-admin users):', directoryError);
      }
      
      // Remove duplicates based on email addresses
      uniqueResults = results.filter((result, index, self) => {
        const resultEmails = result.emails || [];
        return index === self.findIndex(r => {
          const rEmails = r.emails || [];
          return resultEmails.some((email: string) => rEmails.includes(email));
        });
      });
      
      console.log(`🔍 Total unique results: ${uniqueResults.length} (from ${results.length} total)`);
      
    } catch (error) {
      console.error('Error in contact search:', error);
      throw error;
    }
    
    return { 
      count: uniqueResults.length, 
      results: uniqueResults,
      query: args.query,
      searchMethods: ['gmail_contacts', 'people_directory', 'admin_directory']
    };
  }

  private async listGmailMessages(auth: any, args: any) {
    const gmail = google.gmail({ version: 'v1', auth });
    const { data } = await gmail.users.messages.list({
      userId: 'me',
      q: args.query,
      maxResults: args.maxResults || 10,
      labelIds: args.labelIds
    });
    return data;
  }

  private async getGmailMessage(auth: any, args: any) {
    const gmail = google.gmail({ version: 'v1', auth });
    const { data } = await gmail.users.messages.get({
      userId: 'me',
      id: args.messageId
    });
    return data;
  }

  private async sendGmailMessage(auth: any, args: any) {
    const gmail = google.gmail({ version: 'v1', auth });
    
    // Create the email
    const email = [
      `To: ${args.to}`,
      args.cc ? `Cc: ${args.cc}` : '',
      args.bcc ? `Bcc: ${args.bcc}` : '',
      `Subject: ${args.subject}`,
      '',
      args.body
    ].filter(line => line !== '').join('\n');

    const encodedEmail = Buffer.from(email).toString('base64url');

    const { data } = await gmail.users.messages.send({
      userId: 'me',
      requestBody: {
        raw: encodedEmail
      }
    });
    return data;
  }

  private async listCalendarEvents(auth: any, args: any) {
    const calendar = google.calendar({ version: 'v3', auth });
    const { data } = await calendar.events.list({
      calendarId: args.calendarId || 'primary',
      timeMin: args.timeMin,
      timeMax: args.timeMax,
      maxResults: args.maxResults || 10,
      singleEvents: true,
      orderBy: 'startTime'
    });
    return data;
  }

  private async createCalendarEvent(auth: any, args: any) {
    const calendar = google.calendar({ version: 'v3', auth });
    
    const event = {
      summary: args.summary,
      description: args.description,
      start: {
        dateTime: args.startDateTime
      },
      end: {
        dateTime: args.endDateTime
      },
      attendees: args.attendees?.map((email: string) => ({ email }))
    };

    const { data } = await calendar.events.insert({
      calendarId: args.calendarId || 'primary',
      requestBody: event
    });
    return data;
  }

  private async listDriveFiles(auth: any, args: any) {
    const drive = google.drive({ version: 'v3', auth });
    const { data } = await drive.files.list({
      q: args.query,
      pageSize: args.pageSize || 10,
      orderBy: args.orderBy,
      fields: 'nextPageToken, files(id, name, mimeType, size, modifiedTime, webViewLink)'
    });
    return data;
  }

  private async getDriveFile(auth: any, args: any) {
    const drive = google.drive({ version: 'v3', auth });
    const { data } = await drive.files.get({
      fileId: args.fileId,
      fields: 'id, name, mimeType, size, modifiedTime, webViewLink, parents'
    });
    return data;
  }
}
