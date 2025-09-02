import { ToolProvider, ExtendedTool } from '../../types/tools.js';
import { UserConnection } from '../../types/auth.js';

export class MicrosoftToolsProvider implements ToolProvider {
  name = 'Microsoft 365';
  requiresAuth = true;
  authProviderId = 'microsoft';

  getTools(): ExtendedTool[] {
    return [
      {
        id: 'microsoft_calendar_list',
        name: 'microsoft_calendar_list',
        description: 'List Microsoft Calendar events',
        category: 'calendar',
        providerId: 'microsoft',
        requiresAuth: true,
        inputSchema: {
          type: 'object',
          properties: {
            startDateTime: {
              type: 'string',
              description: 'Start time (ISO 8601)'
            },
            endDateTime: {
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
        id: 'microsoft_drive_list',
        name: 'microsoft_drive_list',
        description: 'List OneDrive files',
        category: 'files',
        providerId: 'microsoft',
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
        id: 'microsoft_mail_list',
        name: 'microsoft_mail_list',
        description: 'List Outlook messages',
        category: 'email',
        providerId: 'microsoft',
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
      throw new Error('Authentication required for Microsoft tools');
    }

    // For now, return mock data since the full Microsoft Graph implementation isn't ready
    switch (toolName) {
      case 'microsoft_calendar_list':
        return this.getMockCalendarEvents(args);
      case 'microsoft_drive_list':
        return this.getMockDriveFiles(args);
      case 'microsoft_mail_list':
        return this.getMockMailMessages(args);
      default:
        throw new Error(`Unknown tool: ${toolName}`);
    }
  }

  private getMockCalendarEvents(args: Record<string, any>): any[] {
    return [
      {
        id: '1',
        subject: 'Team Meeting',
        start: new Date().toISOString(),
        end: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        location: 'Conference Room A',
        body: 'Weekly team sync meeting'
      },
      {
        id: '2',
        subject: 'Client Call',
        start: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
        end: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(),
        location: 'Zoom',
        body: 'Quarterly review with client'
      }
    ];
  }

  private getMockDriveFiles(args: Record<string, any>): any[] {
    return [
      {
        id: '1',
        name: 'Project Proposal.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size: '245KB',
        createdTime: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString(),
        modifiedTime: new Date().toISOString()
      },
      {
        id: '2',
        name: 'Budget Spreadsheet.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: '156KB',
        createdTime: new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString(),
        modifiedTime: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()
      }
    ];
  }

  private getMockMailMessages(args: Record<string, any>): any[] {
    return [
      {
        id: '1',
        subject: 'Project Update',
        from: 'allen@aglit.ai',
        receivedDateTime: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
        bodyPreview: 'Here is the latest update on the project...'
      },
      {
        id: '2',
        subject: 'Meeting Reminder',
        from: 'allen@aglit.ai',
        receivedDateTime: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(),
        bodyPreview: 'Reminder: Team meeting tomorrow at 10 AM...'
      }
    ];
  }
}
