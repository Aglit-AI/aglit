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
        requiredScope: 'contacts.readonly',
        providerId: 'google',
        message: 'This tool requires Google authentication. Please authenticate with your Google account to access your contacts and Gmail data.'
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
    try {
      const calendar = google.calendar({ version: 'v3', auth });
      
      console.log('📅 Calendar API request params:', {
        calendarId: args.calendarId || 'primary',
        timeMin: args.timeMin || new Date().toISOString(),
        timeMax: args.timeMax || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        maxResults: args.maxResults || 10
      });
      
      const response = await calendar.events.list({
        calendarId: args.calendarId || 'primary',
        timeMin: args.timeMin || new Date().toISOString(),
        timeMax: args.timeMax || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        maxResults: args.maxResults || 10,
        singleEvents: true,
        orderBy: 'startTime'
      });

      console.log('📅 Calendar API response:', response.data);

      return response.data.items?.map(event => ({
        id: event.id,
        summary: event.summary,
        start: event.start?.dateTime || event.start?.date,
        end: event.end?.dateTime || event.end?.date,
        location: event.location,
        description: event.description
      })) || [];
    } catch (error: any) {
      console.error('📅 Calendar API error:', error);
      
      // Provide more specific error information
      if (error.code === 400) {
        return {
          success: false,
          error: 'Invalid request parameters. Check calendar ID and time range.',
          details: error.message,
          fixTool: {
            type: 'restart_auth',
            message: 'Re-authenticate with Google',
            providerId: 'google'
          }
        };
      }
      
      if (error.code === 401 || error.code === 403) {
        return {
          success: false,
          error: 'Authentication failed. Please re-authenticate with Google Calendar.',
          details: error.message,
          fixTool: {
            type: 'restart_auth',
            message: 'Re-authenticate with Google',
            providerId: 'google'
          }
        };
      }
      
      throw error;
    }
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

    const limit = Math.min(args.maxResults || 10, messages.length);
    for (const message of messages.slice(0, limit)) {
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
    console.log('🔍 STARTING Google contact search for:', args.query);
    const people = google.people({ version: 'v1', auth });
    const results: any[] = [];
    let uniqueResults: any[] = [];
    
    try {
      // Method 1: Search Gmail contacts (most reliable)
      try {
        console.log('🔍 Attempting Gmail contacts search...');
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
        console.log('Gmail contacts search error details:', {
          code: contactsError.code,
          message: contactsError.message,
          status: contactsError.status
        });
        
        // Check if this is a scope-related error
        if (contactsError.code === 403 && 
            (contactsError.message?.includes('insufficient authentication scopes') || 
             contactsError.message?.includes('PERMISSION_DENIED'))) {
          throw new Error('SCOPE_REQUIRED:contacts.readonly');
        }
        // Handle 404 errors gracefully - the People API searchContacts may not be available
        if (contactsError.code === 404 || contactsError.status === 404) {
          console.log('Gmail contacts search API not available (404), skipping...');
        } else {
          console.log('Gmail contacts search failed:', contactsError.message || contactsError);
        }
      }
      
      // Method 2: Search people directory (broader search)
      try {
        console.log('🔍 Attempting people directory search...');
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
        console.log('People directory search error details:', {
          code: peopleError.code,
          message: peopleError.message,
          status: peopleError.status
        });
        
        // Check if this is a scope-related error
        if (peopleError.code === 403 && 
            (peopleError.message?.includes('insufficient authentication scopes') || 
             peopleError.message?.includes('PERMISSION_DENIED'))) {
          throw new Error('SCOPE_REQUIRED:contacts.readonly');
        }
        // Handle 404 errors gracefully - the People API searchDirectoryPeople may not be available
        if (peopleError.code === 404 || peopleError.status === 404) {
          console.log('People directory search API not available (404), skipping...');
        } else {
          console.log('People directory search failed:', peopleError.message || peopleError);
        }
      }
      
      // Method 3: Better Gmail contact search - focus on actual email addresses, not subject lines
      try {
        console.log('🔍 Searching Gmail for actual email contacts (not subjects)...');
        const gmail = google.gmail({ version: 'v1', auth });
        
        // More targeted search queries focusing on email headers, not content
        const searchQueries = [
          `from:"${args.query}"`, // Emails from this person (quoted for exact match)
          `to:"${args.query}"`, // Emails to this person (quoted for exact match)
          `from:${args.query}`, // From this person (unquoted for partial match)
          `to:${args.query}`, // To this person (unquoted for partial match)  
        ];

        const contactMap = new Map<string, any>(); // Use email as key to avoid duplicates
        
        for (const searchQuery of searchQueries) {
          try {
            const messagesData = await gmail.users.messages.list({
              userId: 'me',
              q: searchQuery,
              maxResults: 25 // Limit to 25 per query for speed (4 queries = 100 total)
            });

            if (messagesData.data.messages && messagesData.data.messages.length > 0) {
              console.log(`📧 Found ${messagesData.data.messages.length} messages for query "${searchQuery}"`);
              
              // Process fewer messages for speed - focus on most recent
              const messagesToProcess = messagesData.data.messages.slice(0, 5);
              
              for (const message of messagesToProcess) {
                try {
                  const messageDetail = await gmail.users.messages.get({
                    userId: 'me',
                    id: message.id!,
                    format: 'metadata',
                    metadataHeaders: ['From', 'To', 'Cc', 'Bcc', 'Reply-To']
                  });

                  const headers = messageDetail.data.payload?.headers || [];
                  
                  // Extract contacts from all email headers
                  ['From', 'To', 'Cc', 'Bcc', 'Reply-To'].forEach(headerName => {
                    const header = headers.find(h => h.name === headerName);
                    if (header?.value) {
                      const contacts = this.parseEmailHeaderContacts(header.value, args.query);
                      contacts.forEach(contact => {
                        if (contact.email && contact.email !== 'me') { // Skip self
                          contactMap.set(contact.email.toLowerCase(), {
                            name: contact.name || args.query,
                            emails: [contact.email],
                            phones: [],
                            organization: '',
                            source: 'gmail_autocomplete',
                            score: this.calculateRelevanceScore(contact, args.query)
                          });
                        }
                      });
                    }
                  });
                } catch (msgError: any) {
                  // Skip individual message errors to avoid breaking the whole search
                  continue;
                }
              }
            }
          } catch (queryError: any) {
            console.log(`Query "${searchQuery}" failed:`, queryError.message);
            continue; // Try next search query
          }
        }

        // Convert to array and sort by relevance
        const gmailContacts = Array.from(contactMap.values())
          .sort((a, b) => (b.score || 0) - (a.score || 0))
          .slice(0, args.pageSize || 10); // Limit results

        if (gmailContacts.length > 0) {
          results.push(...gmailContacts);
          console.log(`✅ Found ${gmailContacts.length} contacts from Gmail autocomplete search`);
        } else {
          console.log('No contacts found in Gmail autocomplete search');
        }
        
      } catch (gmailError: any) {
        console.log('Gmail autocomplete search error:', gmailError.message);
      }

      // Method 4: Google People API Connections (user's personal contacts)
      try {
        console.log('🔍 Trying Google People API connections...');
        
        const people = google.people({ version: 'v1', auth });
        
        // Try listing connections (user's personal contacts)
        const connectionsData = await people.people.connections.list({
          resourceName: 'people/me',
          pageSize: 100,
          personFields: 'names,emailAddresses,phoneNumbers,organizations'
        });
        
        if (connectionsData.data.connections && connectionsData.data.connections.length > 0) {
          const matchingConnections = connectionsData.data.connections
            .filter((person: any) => {
              const name = person.names?.[0]?.displayName || '';
              const emails = person.emailAddresses?.map((e: any) => e.value).join(' ') || '';
              const queryLower = args.query.toLowerCase();
              
              return name.toLowerCase().includes(queryLower) || 
                     emails.toLowerCase().includes(queryLower);
            })
            .map((person: any) => ({
              name: person.names?.[0]?.displayName || 'Unknown',
              emails: person.emailAddresses?.map((e: any) => e.value) || [],
              phones: person.phoneNumbers?.map((p: any) => p.value) || [],
              organization: person.organizations?.[0]?.name || '',
              source: 'google_connections'
            }));

          if (matchingConnections.length > 0) {
            results.push(...matchingConnections);
            console.log(`✅ Found ${matchingConnections.length} contacts from Google connections`);
          }
        }
      } catch (connectionsError: any) {
        console.log('Google Connections search error:', connectionsError.message);
      }

      // Method 5: Try Google Directory API (admin-only, but worth trying)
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
      
    } catch (error: any) {
      console.error('Outer catch - Contact search error details:', {
        code: error.code,
        message: error.message,
        status: error.status,
        name: error.name,
        stack: error.stack
      });
      
      // If it's a 404 error and we're at the outer level, it means all methods failed
      // Return empty results instead of throwing
      if (error.code === 404 || error.status === 404 || error.message?.includes('HTTP 404') || error.message?.includes('Not Found')) {
        console.log('Contact search returned 404-related error, returning empty results');
        return { 
          count: 0, 
          results: [],
          query: args.query,
          searchMethods: ['gmail_contacts', 'people_directory', 'gmail_history', 'admin_directory'],
          message: 'No contact search APIs are currently available (404 responses from all methods)'
        };
      }
      
      // Don't throw the error - return an empty result with error message instead
      console.error('Contact search failed with error:', error.message || error);
      return { 
        count: 0, 
        results: [],
        query: args.query,
        searchMethods: ['gmail_contacts', 'people_directory', 'gmail_history', 'admin_directory'],
        error: error.message || 'Contact search failed',
        message: 'Contact search encountered an error but did not crash the tool'
      };
    }
    
    const finalResult = { 
      count: uniqueResults.length, 
      results: uniqueResults,
      query: args.query,
      searchMethods: ['gmail_contacts', 'people_directory', 'gmail_history', 'admin_directory']
    };
    
    console.log('🔍 FINAL RESULT for', args.query, ':', JSON.stringify(finalResult, null, 2));
    return finalResult;
  }

  // Helper method to parse email headers and extract contacts
  private parseEmailHeaderContacts(headerValue: string, query: string): Array<{name?: string, email: string}> {
    const contacts: Array<{name?: string, email: string}> = [];
    
    // Split on commas to handle multiple recipients
    const recipients = headerValue.split(',').map(r => r.trim());
    
    for (const recipient of recipients) {
      // Handle formats: "Name <allen@aglit.ai>", "<allen@aglit.ai>", "allen@aglit.ai"
      const emailMatch = recipient.match(/<(.+?)>/) || recipient.match(/([^\s<>]+@[^\s<>]+)/);
      if (emailMatch) {
        const email = emailMatch[1] || emailMatch[0];
        
        // Extract name if present
        let name: string | undefined;
        const nameMatch = recipient.match(/^([^<]+?)\s*</);
        if (nameMatch) {
          name = nameMatch[1].trim().replace(/['"]/g, '');
        }
        
        // Only include if email is relevant to query
        if (this.isRelevantContact(email, name, query)) {
          contacts.push({ name, email: email.toLowerCase() });
        }
      }
    }
    
    return contacts;
  }

  // Helper method to check if a contact is relevant to the search query
  private isRelevantContact(email: string, name: string | undefined, query: string): boolean {
    const queryLower = query.toLowerCase();
    const emailLower = email.toLowerCase();
    const nameLower = name?.toLowerCase() || '';
    
    // Check if query matches email or name
    return emailLower.includes(queryLower) || 
           nameLower.includes(queryLower) ||
           queryLower.includes(emailLower.split('@')[0]) || // Check username part
           queryLower.includes(nameLower);
  }

  // Helper method to calculate relevance score for sorting
  private calculateRelevanceScore(contact: {name?: string, email: string}, query: string): number {
    const queryLower = query.toLowerCase();
    const emailLower = contact.email.toLowerCase();
    const nameLower = contact.name?.toLowerCase() || '';
    
    let score = 0;
    
    // Exact name match gets highest score
    if (nameLower === queryLower) score += 100;
    
    // Name starts with query gets high score
    if (nameLower.startsWith(queryLower)) score += 80;
    
    // Name contains query gets medium score
    if (nameLower.includes(queryLower)) score += 60;
    
    // Email username starts with query gets good score
    if (emailLower.split('@')[0].startsWith(queryLower)) score += 70;
    
    // Email contains query gets lower score
    if (emailLower.includes(queryLower)) score += 40;
    
    // Boost common email domains slightly
    if (emailLower.includes('@gmail.com') || emailLower.includes('@company.com')) {
      score += 5;
    }
    
    return score;
  }
}
