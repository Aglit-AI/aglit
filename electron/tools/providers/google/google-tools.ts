import { ToolProvider, ExtendedTool } from '../../types/tools.js';
import { UserConnection } from '../../types/auth.js';
import { google } from 'googleapis';
import { CalendarService } from './services/calendar-service.js';
import { DriveService } from './services/drive-service.js';
import { GmailService } from './services/gmail-service.js';
import { ContactsService } from './services/contacts-service.js';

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
        description: 'List Google Drive files and search by name, content, or owner. For owner-based searches, use the ownerName parameter for better matching control. For general content/filename searches, use the query parameter with Google Drive search syntax.',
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
              description: 'General search query using Google Drive search syntax. Use for content/filename searches: "fullText contains \'text\'" or "name contains \'text\'". Other operators: mimeType=\'type\', createdTime>\'date\', modifiedTime>\'date\'. For owner searches, use ownerName parameter instead.'
            },
            ownerName: {
              type: 'string',
              description: 'Name of the person who owns the files you want to find. Will search for files owned by people with this name. Use exact names (e.g., "Mike") for stricter matching or partial names (e.g., "Mik") for broader matching.'
            },
            exactOwnerMatch: {
              type: 'boolean',
              description: 'If true with ownerName, only return files owned by people whose names exactly match the ownerName. If false (default), include partial matches (e.g., "Mike" will match "Mike Smith", "Mike Aboody", etc.)',
              default: false
            },
            maxResults: {
              type: 'number',
              description: 'Maximum number of files to return. Since a user can have a lot, default to 50'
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
              description: 'Maximum number of messages to return. Since a user can have a lot, default to 50'
            }
          }
        }
      },
      {
        name: 'google_gmail_send',
        description: 'Send an email via Gmail',
        category: 'email',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            to: {
              type: 'string',
              description: 'Recipient email address. This needs to be a valid email i.e. allen@aglit.ai'
            },
            subject: {
              type: 'string',
              description: 'Email subject'
            },
            body: {
              type: 'string',
              description: 'Email body content'
            },
            cc: {
              type: 'string',
              description: 'CC email addresses (comma separated)'
            },
            bcc: {
              type: 'string',
              description: 'BCC email addresses (comma separated)'
            }
          },
          required: ['to', 'subject', 'body']
        }
      },
      {
        name: 'google_find_contact',
        description: 'Find contacts by name or email using Google People API',
        category: 'contacts',
        providerId: 'google',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Name or email to search for'
            },
            pageSize: {
              type: 'number',
              description: 'Maximum number of results (default: 10)'
            }
          },
          required: ['query']
        }
      }
    ];
  }

  async executeTool(toolName: string, args: Record<string, any>, userConnection?: UserConnection): Promise<any> {
    if (!userConnection) {
      const scopeError = new Error('SCOPE_REQUIRED');
      (scopeError as any).scopeError = {
        requiredScope: 'gmail.readonly',
        providerId: 'google',
        message: 'This tool requires Google authentication. Please authenticate with your Google account to access Gmail data for contact searches.'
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
      refresh_token: userConnection.tokens.refreshToken
    });

    switch (toolName) {
      case 'google_calendar_list':
        return this.calendarService.listEvents(auth, args);
      case 'google_drive_list':
        return this.driveService.listFiles(auth, args);
      case 'google_gmail_list':
        return this.gmailService.listMessages(auth, args);
      case 'google_gmail_send':
        return this.gmailService.sendMessage(auth, args);
      case 'google_find_contact':
        return this.contactsService.findContact(auth, args);
      default:
        throw new Error(`Unknown tool: ${toolName}`);
    }
  }





}
