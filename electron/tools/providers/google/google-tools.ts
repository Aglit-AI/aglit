import { google } from 'googleapis';

import { CallToolResult, TextContent } from '../../../../shared/types/api.js';
import { UserConnection } from '../../types/auth.js';
import { ExtendedTool, ToolProvider } from '../../types/tools.js';
import { ToolExecutionContext } from '../../tool-registry.js';
import { CalendarService } from './services/calendar-service.js';
import { ContactsService } from './services/contacts-service.js';
import { DriveService } from './services/drive-service.js';
import { GmailService } from './services/gmail-service.js';

export class GoogleToolsProvider extends ToolProvider {
  name = 'Google Workspace';
  requiresAuth = true;
  authProviderId = 'google';

  private calendarService = new CalendarService();
  private driveService = new DriveService();
  private gmailService = new GmailService();
  private contactsService = new ContactsService();

  getTools(): ExtendedTool[] {
    return [
      {
        id: 'google_calendar_list',
        name: 'Google Calendar (Read)',
        description: 'List Google Calendar events',
        category: 'calendar',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            maxResults: { type: 'number', description: 'Maximum number of events to return' },
            timeMin: { type: 'string', description: 'Lower bound (exclusive) for an event\'s end time' },
            timeMax: { type: 'string', description: 'Upper bound (exclusive) for an event\'s start time' },
            q: { type: 'string', description: 'Free text search terms' }
          }
        }
      },
      {
        id: 'google_drive_list',
        name: 'Google Drive Files (List)',
        description: 'List Google Drive files with metadata',
        category: 'drive',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            q: { type: 'string', description: 'Search query' },
            pageSize: { type: 'number', description: 'Maximum number of files to return' },
            fields: { type: 'string', description: 'Fields to return' }
          }
        }
      },
      {
        id: 'google_drive_read_files',
        name: 'Google Drive Files (Read Content)',
        description: 'Read content from Google Drive files',
        category: 'drive',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            fileIds: {
              type: 'array',
              items: { type: 'string' },
              description: 'Array of Google Drive file IDs to read'
            }
          },
          required: ['fileIds']
        }
      },
      {
        id: 'google_drive_write_file',
        name: 'Google Drive File (Write)',
        description: 'Write content to a Google Drive file',
        category: 'drive',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            fileName: { type: 'string', description: 'Name of the file' },
            content: { type: 'string', description: 'Content to write' },
            mimeType: { type: 'string', description: 'MIME type of the file' }
          },
          required: ['fileName', 'content']
        }
      },
      {
        id: 'google_gmail_list',
        name: 'Gmail Messages (List)',
        description: 'List Gmail messages',
        category: 'email',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            q: { type: 'string', description: 'Gmail search query' },
            maxResults: { type: 'number', description: 'Maximum number of messages to return' },
            labelIds: { type: 'array', items: { type: 'string' }, description: 'Label IDs to filter by' }
          }
        }
      },
      {
        id: 'google_gmail_send',
        name: 'Gmail Message (Send)',
        description: 'Send an email via Gmail',
        category: 'email',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            to: { type: 'string', description: 'Recipient email address' },
            subject: { type: 'string', description: 'Email subject' },
            body: { type: 'string', description: 'Email body' },
            cc: { type: 'string', description: 'CC recipients' },
            bcc: { type: 'string', description: 'BCC recipients' }
          },
          required: ['to', 'subject', 'body']
        }
      },
      {
        id: 'google_find_contact',
        name: 'Google Contacts (Find)',
        description: 'Find contact information in Google Contacts',
        category: 'contacts',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Contact search query' },
            maxResults: { type: 'number', description: 'Maximum number of contacts to return' }
          },
          required: ['query']
        }
      }
    ];
  }

  /**
   * Helper to create MCP success response
   */
  private createSuccessResult(data: any, context?: ToolExecutionContext): CallToolResult {
    const content: TextContent = {
      type: 'text',
      text: JSON.stringify(data)
    };

    return {
      content: [content],
      isError: false,
      _meta: {
        contextVariables: context?.chat?.contextVariables,
        contextVectorSets: context?.chat?.contextVectorSets
      }
    };
  }

  /**
   * Helper to create MCP error response
   */
  private createErrorResult(error: string, meta?: any): CallToolResult {
    const content: TextContent = {
      type: 'text',
      text: error
    };

    return {
      content: [content],
      isError: true,
      _meta: meta
    };
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: UserConnection,
    context?: ToolExecutionContext,
    streamUpdate?: (type: string, data: any) => void
  ): Promise<CallToolResult> {
    if (!userConnection) {
      const scopeError = new Error('SCOPE_REQUIRED');
      (scopeError as any).scopeError = {
        requiredScope:
          'gmail.readonly contacts contacts.readonly contacts.other.readonly directory.readonly profile userinfo.email userinfo.profile',
        providerId: 'google',
        message:
          'This tool requires comprehensive Google authentication with access to Gmail, Contacts, Other Contacts, Directory, and Profile information. Please re-authenticate to enable all contact search features.',
      };
      throw scopeError;
    }

    // Create OAuth2 client with proper credentials for token refresh
    const auth = new google.auth.OAuth2(
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_CLIENT_SECRET,
      process.env.GOOGLE_REDIRECT_URI
    );
    auth.setCredentials({
      access_token: userConnection.tokens.accessToken,
      refresh_token: userConnection.tokens.refreshToken,
    });

    switch (toolName) {
      case 'google_calendar_list': {
        const result = await this.calendarService.listEvents(auth, args);
        
        // Handle service errors
        if (result?.error || result?.needsAuth) {
          return this.createErrorResult(
            result.error || 'Authentication required',
            {
              errorType: 'auth',
              requiredScope: 'https://www.googleapis.com/auth/calendar.readonly',
              providerId: 'google'
            }
          );
        }
        
        return this.createSuccessResult(result, context);
      }
      
      case 'google_drive_list': {
        const result = await this.driveService.listFiles(auth, args);
        
        // Handle service errors
        if (result?.error || result?.needsAuth) {
          return this.createErrorResult(
            result.error || 'Authentication required',
            {
              errorType: 'auth',
              requiredScope: 'https://www.googleapis.com/auth/drive.readonly',
              providerId: 'google'
            }
          );
        }

        return this.createSuccessResult(result, context);
      }

      case 'google_drive_read_files': {
        const result = await this.driveService.readFiles(auth, args, streamUpdate);
        return this.createSuccessResult(result, context);
      }

      case 'google_drive_write_file': {
        const result = await this.driveService.writeFile(auth, args);
        
        // Handle service errors
        if (result?.error || result?.needsAuth) {
          return this.createErrorResult(
            result.error || 'Authentication required',
            {
              errorType: 'auth',
              requiredScope: 'https://www.googleapis.com/auth/drive.file',
              providerId: 'google'
            }
          );
        }

        return this.createSuccessResult(result, context);
      }

      case 'google_gmail_list': {
        const result = await this.gmailService.listMessages(auth, args);
        
        // Handle service errors
        if (result?.error || result?.needsAuth) {
          return this.createErrorResult(
            result.error || 'Authentication required',
            {
              errorType: 'auth',
              requiredScope: 'https://www.googleapis.com/auth/gmail.readonly',
              providerId: 'google'
            }
          );
        }

        return this.createSuccessResult(result, context);
      }

      case 'google_gmail_send': {
        const result = await this.gmailService.sendMessage(auth, args);
        
        // Handle service errors
        if (result?.error || result?.needsAuth) {
          return this.createErrorResult(
            result.error || 'Authentication required',
            {
              errorType: 'auth',
              requiredScope: 'https://www.googleapis.com/auth/gmail.send',
              providerId: 'google'
            }
          );
        }

        return this.createSuccessResult(result, context);
      }

      case 'google_find_contact': {
        const result = await this.contactsService.findContact(auth, args);
        
        // Handle service errors
        if (result?.error || result?.needsAuth) {
          return this.createErrorResult(
            result.error || 'Authentication required',
            {
              errorType: 'auth',
              requiredScope: 'https://www.googleapis.com/auth/contacts.readonly',
              providerId: 'google'
            }
          );
        }

        return this.createSuccessResult(result, context);
      }

      default:
        return this.createErrorResult(`Unknown tool: ${toolName}`);
    }
  }
}