import { google } from 'googleapis';

import { ToolExecutionResponse } from '../../../../shared/types/api.js';
import { UserConnection } from '../../types/auth.js';
import { ExtendedTool, ToolProvider } from '../../types/tools.js';
import { CalendarService } from './services/calendar-service.js';
import { ContactsService } from './services/contacts-service.js';
import { DriveService } from './services/drive-service.js';
import { GmailService } from './services/gmail-service.js';

export class GoogleToolsProvider implements ToolProvider {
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
            calendarId: {
              type: 'string',
              description: 'Calendar ID (default: primary)',
            },
            timeMin: {
              type: 'string',
              description: 'Start time (ISO 8601)',
            },
            timeMax: {
              type: 'string',
              description: 'End time (ISO 8601)',
            },
            maxResults: {
              type: 'number',
              description: 'Maximum number of events to return',
            },
            offset: {
              type: 'number',
              description:
                'Number of events to skip before returning results (for pagination). Use 0 for first page, maxResults for second page, etc.',
            },
          },
        },
      },
      {
        id: 'google_drive_list',
        name: 'Google Drive List (Read)',
        description:
          'Search and list Google Drive files. Use "search" for simple text search in file names and content, or "ownerName" to find files owned by a specific person. DO NOT USE OR, AND, or other complex query operators.',
        category: 'files',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            folderId: {
              type: 'string',
              description: 'Folder ID',
            },
            search: {
              type: 'string',
              description:
                'Search text to find in file names and content. Use simple text only - NO OR, AND, quotes, regex patterns, or boolean operators. For multiple terms like "resume OR cv", make separate calls with "resume" and "cv".',
            },
            ownerName: {
              type: 'string',
              description:
                'Name of the person who owns the files you want to find (e.g., "Mike", "John Smith"). Will prioritize files owned by people with matching names.',
            },
            maxResults: {
              type: 'number',
              description:
                'Maximum number of files to return. Since a user can have a lot, default to 50',
            },
            offset: {
              type: 'number',
              description:
                'Number of files to skip before returning results (for pagination). Use 0 for first page, 50 for second page, etc.',
            },
          },
        },
      },
      {
        id: 'google_drive_read_file',
        name: 'Google Drive Read File',
        description:
          'Read the contents of a specific Google Drive file. Used for whenever you wnt to read the contents of a file.',
        category: 'files',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            fileId: {
              type: 'string',
              description: 'The ID of the Google Drive file to read',
            },
          },
          required: ['fileId'],
        },
      },
      {
        id: 'google_drive_write_file',
        name: 'Google Drive Write File',
        description: 'Create or update a Google Drive file with content',
        category: 'files',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            fileName: {
              type: 'string',
              description: 'Name of the file to create or update',
            },
            content: {
              type: 'string',
              description: 'Content to write to the file',
            },
            parentFolderId: {
              type: 'string',
              description: 'ID of parent folder (optional, defaults to root)',
            },
            mimeType: {
              type: 'string',
              description: 'MIME type of the file (e.g., text/plain, application/json)',
            },
          },
          required: ['fileName', 'content'],
        },
      },
      {
        id: 'google_gmail_list',
        name: 'Gmail (Read)',
        description: 'List Gmail messages',
        category: 'email',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Search query',
            },
            maxResults: {
              type: 'number',
              description:
                'Maximum number of messages to return. Since a user can have a lot, default to 50',
            },
            offset: {
              type: 'number',
              description:
                'Number of messages to skip before returning results (for pagination). Use 0 for first page, 50 for second page, etc.',
            },
          },
        },
      },
      {
        id: 'google_gmail_send',
        name: 'Gmail (Write)',
        description: 'Send an email via Gmail',
        category: 'email',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            to: {
              type: 'string',
              description:
                'Recipient email address. This MUST to be a valid email and NOT an example. DO NOT USE SOMETHING LIKE bob@example.com. Make sure you can cite where you found the email address.',
            },
            subject: {
              type: 'string',
              description: 'Email subject',
            },
            body: {
              type: 'string',
              description: 'Email body content',
            },
            cc: {
              type: 'string',
              description: 'CC email addresses (comma separated)',
            },
            bcc: {
              type: 'string',
              description: 'BCC email addresses (comma separated)',
            },
          },
          required: ['to', 'subject', 'body'],
        },
      },
      {
        id: 'google_find_contact',
        name: 'Google Contacts (Read)',
        description:
          'Find contacts by name or email with Gmail-like autocomplete suggestions. Uses Google Contacts, Other Contacts, Google Workspace Directory (Admin SDK), and Gmail interaction history with frequency-based ranking. Includes organization colleagues like Gmail. Use larger pageSize (10-20) for comprehensive results.',
        category: 'contacts',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Name or email to search for',
            },
            pageSize: {
              type: 'number',
              description:
                'Maximum number of results (default: 5, recommend 10-20 for comprehensive search)',
            },
            offset: {
              type: 'number',
              description:
                'Number of contacts to skip before returning results (for pagination). Use 0 for first page, pageSize for second page, etc.',
            },
          },
          required: ['query'],
        },
      },
    ];
  }

  /**
   * Wrapper to handle Google tool results consistently
   * Checks for error/needsAuth fields and converts them to proper ToolExecutionResponse format
   */
  private wrapToolResult(result: any): ToolExecutionResponse {
    const executionId = `exec-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    
    // Check if result has error or needsAuth fields (common in our Google services)
    if (result && typeof result === 'object') {
      if (result.error || result.needsAuth) {
        return {
          success: false,
          error: result.error || 'Authentication required',
          errorType: 'auth',
          executionId,
          ...(result.needsAuth && {
            requiredScope: 'https://www.googleapis.com/auth/contacts.readonly',
            providerId: 'google',
          }),
        };
      }

      // Check if result is already in ToolExecutionResponse format
      if (result.hasOwnProperty('success') && result.hasOwnProperty('data')) {
        return { ...result, executionId };
      }
      
      // If no error, it's a successful result that needs wrapping
      return {
        success: true,
        data: result,
        executionId,
      };
    }

    // For simple results (arrays, strings, etc.)
    return {
      success: true,
      data: result,
      executionId,
    };
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: UserConnection
  ): Promise<ToolExecutionResponse> {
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
      case 'google_calendar_list':
        return this.wrapToolResult(await this.calendarService.listEvents(auth, args));
      case 'google_drive_list':
        return this.wrapToolResult(await this.driveService.listFiles(auth, args));
      case 'google_drive_read_file':
        return this.wrapToolResult(await this.driveService.readFile(auth, args));
      case 'google_drive_write_file':
        return this.wrapToolResult(await this.driveService.writeFile(auth, args));
      case 'google_gmail_list':
        return this.wrapToolResult(await this.gmailService.listMessages(auth, args));
      case 'google_gmail_send':
        return this.wrapToolResult(await this.gmailService.sendMessage(auth, args));
      case 'google_find_contact':
        return this.wrapToolResult(await this.contactsService.findContact(auth, args));
      default:
        return {
          success: false,
          error: `Unknown tool: ${toolName}`,
          executionId: `exec-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        };
    }
  }
}
