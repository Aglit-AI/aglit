import { ToolProvider, ExtendedTool } from '../../types/tools.js';
import { UserConnection } from '../../types/auth.js';
import { google } from 'googleapis';

export class GoogleToolsProvider implements ToolProvider {
  name = 'Google Workspace';
  requiresAuth = true;
  authProviderId = 'google';

  getTools(): ExtendedTool[] {
    return [
      {
        name: 'google_calendar_list',
        description: 'List Google Calendar events',
        category: 'calendar',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            calendarId: {
              type: 'string',
              description: 'Calendar ID (default: primary)'
            },
            timeMin: {
              type: 'string',
              description: 'Start time (ISO 8601)'
            },
            timeMax: {
              type: 'string',
              description: 'End time (ISO 8601)'
            },
            maxResults: {
              type: 'number',
              description: 'Maximum number of events to return'
            }
          }
        }
      },
      {
        name: 'google_drive_list',
        description: 'List Google Drive files',
        category: 'files',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            folderId: {
              type: 'string',
              description: 'Folder ID (default: root)'
            },
            query: {
              type: 'string',
              description: 'Search query'
            },
            maxResults: {
              type: 'number',
              description: 'Maximum number of files to return'
            }
          }
        }
      },
      {
        name: 'google_gmail_list',
        description: 'List Gmail messages',
        category: 'email',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Search query'
            },
            maxResults: {
              type: 'number',
              description: 'Maximum number of messages to return'
            }
          }
        }
      }
    ];
  }

  async executeTool(toolName: string, args: Record<string, any>, userConnection?: UserConnection): Promise<any> {
    if (!userConnection) {
      throw new Error('Authentication required for Google tools');
    }

    const auth = new google.auth.OAuth2();
    auth.setCredentials({
      access_token: userConnection.tokens.accessToken,
      refresh_token: userConnection.tokens.refreshToken
    });

    switch (toolName) {
      case 'google_calendar_list':
        return this.listCalendarEvents(auth, args);
      case 'google_drive_list':
        return this.listDriveFiles(auth, args);
      case 'google_gmail_list':
        return this.listGmailMessages(auth, args);
      default:
        throw new Error(`Unknown tool: ${toolName}`);
    }
  }

  private async listCalendarEvents(auth: any, args: Record<string, any>): Promise<any> {
    const calendar = google.calendar({ version: 'v3', auth });
    
    const response = await calendar.events.list({
      calendarId: args.calendarId || 'primary',
      timeMin: args.timeMin || new Date().toISOString(),
      timeMax: args.timeMax || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      maxResults: args.maxResults || 10,
      singleEvents: true,
      orderBy: 'startTime'
    });

    return response.data.items?.map(event => ({
      id: event.id,
      summary: event.summary,
      start: event.start?.dateTime || event.start?.date,
      end: event.end?.dateTime || event.end?.date,
      location: event.location,
      description: event.description
    })) || [];
  }

  private async listDriveFiles(auth: any, args: Record<string, any>): Promise<any> {
    const drive = google.drive({ version: 'v3', auth });
    
    const response = await drive.files.list({
      q: args.query || '',
      pageSize: args.maxResults || 10,
      fields: 'files(id,name,mimeType,size,createdTime,modifiedTime)',
      orderBy: 'modifiedTime desc'
    });

    return response.data.files?.map(file => ({
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      size: file.size,
      createdTime: file.createdTime,
      modifiedTime: file.modifiedTime
    })) || [];
  }

  private async listGmailMessages(auth: any, args: Record<string, any>): Promise<any> {
    const gmail = google.gmail({ version: 'v1', auth });
    
    const response = await gmail.users.messages.list({
      userId: 'me',
      q: args.query || '',
      maxResults: args.maxResults || 10
    });

    const messages = response.data.messages || [];
    const detailedMessages = [];

    for (const message of messages.slice(0, 5)) { // Limit to 5 for performance
      const detail = await gmail.users.messages.get({
        userId: 'me',
        id: message.id!
      });

      const headers = detail.data.payload?.headers || [];
      const subject = headers.find(h => h.name === 'Subject')?.value || '';
      const from = headers.find(h => h.name === 'From')?.value || '';
      const date = headers.find(h => h.name === 'Date')?.value || '';

      detailedMessages.push({
        id: message.id,
        threadId: message.threadId,
        subject,
        from,
        date,
        snippet: detail.data.snippet
      });
    }

    return detailedMessages;
  }
}
