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
      case 'google_gmail_send':
        return this.sendGmailMessage(auth, args);
      case 'google_find_contact':
        return this.findGoogleContact(auth, args);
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

  private async sendGmailMessage(auth: any, args: Record<string, any>): Promise<any> {
    const gmail = google.gmail({ version: 'v1', auth });
    
    // Create the email message
    const { to, subject, body, cc, bcc } = args;
    
    // Build email headers
    const headers = [
      `To: ${to}`,
      `Subject: ${subject}`,
    ];
    
    if (cc) {
      headers.push(`Cc: ${cc}`);
    }
    
    if (bcc) {
      headers.push(`Bcc: ${bcc}`);
    }
    
    // Create the raw email
    const email = [
      ...headers,
      '',  // Empty line separates headers from body
      body
    ].join('\n');
    
    // Encode the email in base64url format
    const encodedEmail = Buffer.from(email)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    
    try {
      const response = await gmail.users.messages.send({
        userId: 'me',
        requestBody: {
          raw: encodedEmail
        }
      });
      
      return {
        success: true,
        messageId: response.data.id,
        threadId: response.data.threadId,
        message: `Email sent successfully to ${to}`
      };
    } catch (error) {
      throw new Error(`Failed to send email: ${error instanceof Error ? error.message : 'Unknown error'}`);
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
        // Handle 404 errors gracefully - the People API searchContacts may not be available
        if (contactsError.code === 404) {
          console.log('Gmail contacts search API not available (404), skipping...');
        } else {
          console.log('Gmail contacts search failed:', contactsError);
        }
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
        // Handle 404 errors gracefully - the People API searchDirectoryPeople may not be available
        if (peopleError.code === 404) {
          console.log('People directory search API not available (404), skipping...');
        } else {
          console.log('People directory search failed:', peopleError);
        }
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
}
