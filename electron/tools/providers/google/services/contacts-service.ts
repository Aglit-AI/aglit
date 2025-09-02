import { google } from 'googleapis';

export class ContactsService {
  async findContact(auth: any, args: any) {
    try {
      console.log('🔍 Starting Google contact search for:', args.query);

      const results: any[] = [];
      const searchMethods: string[] = [];
      let totalCount = 0;

      // Get current user's email to filter out self
      let currentUserEmail = '';
      try {
        const gmail = google.gmail({ version: 'v1', auth });
        const profile = await gmail.users.getProfile({ userId: 'me' });
        currentUserEmail = profile.data.emailAddress?.toLowerCase() || '';
        console.log('🔍 Current user email:', currentUserEmail);
      } catch (error) {
        console.log('Could not get current user email, self-filtering may be incomplete');
      }

      // Method 1: Search Google Contacts (People API) - Primary source like Gmail autosuggestions
      try {
        console.log('🔍 Searching Google Contacts via People API...');
        const people = google.people({ version: 'v1', auth });

        const contactsData = await people.people.searchContacts({
          query: args.query,
          pageSize: Math.min(args.pageSize || 10, 25), // People API has limits
          readMask: 'names,emailAddresses,phoneNumbers,organizations,photos',
        });

        if (contactsData.data.results && contactsData.data.results.length > 0) {
          console.log(`✅ Found ${contactsData.data.results.length} contacts via People API`);
          searchMethods.push('google_contacts');

          contactsData.data.results.forEach((result: any) => {
            const person = result.person;
            const name = person.names?.[0]?.displayName || 'Unknown';
            const emails = person.emailAddresses?.map((e: any) => e.value) || [];
            const phones = person.phoneNumbers?.map((p: any) => p.value) || [];
            const organization = person.organizations?.[0]?.name || '';
            const photoUrl = person.photos?.[0]?.url || '';

            // Filter out self and ensure email is relevant
            const relevantEmails = emails.filter(
              (email: string) =>
                email.toLowerCase() !== currentUserEmail &&
                this.isRelevantContact(email, name, args.query)
            );

            if (relevantEmails.length > 0) {
              results.push({
                name,
                emails: relevantEmails,
                phones,
                organization,
                source: 'google_contacts',
                photoUrl,
                score: this.calculateRelevanceScore({ name, email: relevantEmails[0] }, args.query),
              });
            }
          });

          totalCount += results.length;
        } else {
          console.log('No contacts found via People API search');
        }
      } catch (peopleError: any) {
        console.log('People API search error:', peopleError.message);
        // Don't fail completely, try other methods
      }

      // Method 2: Search People Directory (for organizations/workspace)
      try {
        console.log('🔍 Searching People Directory...');
        const people = google.people({ version: 'v1', auth });

        const directoryData = await people.people.searchDirectoryPeople({
          query: args.query,
          pageSize: Math.min(args.pageSize || 10, 25),
          readMask: 'names,emailAddresses,phoneNumbers,organizations',
        });

        if (directoryData.data.people && directoryData.data.people.length > 0) {
          console.log(`✅ Found ${directoryData.data.people.length} people via Directory API`);
          searchMethods.push('people_directory');

          directoryData.data.people.forEach((person: any) => {
            const name = person.names?.[0]?.displayName || 'Unknown';
            const emails = person.emailAddresses?.map((e: any) => e.value) || [];
            const phones = person.phoneNumbers?.map((p: any) => p.value) || [];
            const organization = person.organizations?.[0]?.name || '';

            // Filter out self and duplicates
            const relevantEmails = emails.filter(
              (email: string) =>
                email.toLowerCase() !== currentUserEmail &&
                !results.some(r => r.emails.includes(email)) &&
                this.isRelevantContact(email, name, args.query)
            );

            if (relevantEmails.length > 0) {
              results.push({
                name,
                emails: relevantEmails,
                phones,
                organization,
                source: 'people_directory',
                score: this.calculateRelevanceScore({ name, email: relevantEmails[0] }, args.query),
              });
            }
          });

          totalCount = results.length;
        } else {
          console.log('No people found via Directory search');
        }
      } catch (directoryError: any) {
        console.log('People Directory search error:', directoryError.message);
        // Continue with other methods
      }

      // Method 3: Gmail message history search (fallback/supplementary)
      try {
        console.log('🔍 Searching Gmail message history as fallback...');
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
              maxResults: 10, // Reduced since this is supplementary
            });

            if (messagesData.data.messages && messagesData.data.messages.length > 0) {
              console.log(
                `📧 Found ${messagesData.data.messages.length} messages for query "${searchQuery}"`
              );

              if (!searchMethods.includes('gmail_autocomplete')) {
                searchMethods.push('gmail_autocomplete');
              }

              // Process fewer messages for better precision - focus on most recent
              const messagesToProcess = messagesData.data.messages.slice(0, 2);

              for (const message of messagesToProcess) {
                try {
                  const messageDetail = await gmail.users.messages.get({
                    userId: 'me',
                    id: message.id!,
                    format: 'metadata',
                    metadataHeaders: ['From', 'To', 'Cc', 'Bcc', 'Reply-To'],
                  });

                  const headers = messageDetail.data.payload?.headers || [];

                  // Extract contacts from all email headers
                  ['From', 'To', 'Cc', 'Bcc', 'Reply-To'].forEach(headerName => {
                    const header = headers.find(h => h.name === headerName);
                    if (header?.value) {
                      const contacts = this.parseEmailHeaderContacts(header.value, args.query);
                      contacts.forEach(contact => {
                        const contactEmailLower = contact.email.toLowerCase();
                        // Skip self, invalid emails, and duplicates
                        if (
                          contact.email &&
                          contact.email !== 'me' &&
                          contactEmailLower !== currentUserEmail &&
                          contactEmailLower !== '' &&
                          !results.some(r =>
                            r.emails.some(
                              (email: string) => email.toLowerCase() === contactEmailLower
                            )
                          )
                        ) {
                          contactMap.set(contactEmailLower, {
                            name: contact.name || this.extractNameFromEmail(contact.email),
                            emails: [contact.email],
                            phones: [],
                            organization: '',
                            source: 'gmail_autocomplete',
                            score: this.calculateRelevanceScore(contact, args.query),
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

        // Add Gmail contacts that aren't duplicates
        const gmailContacts = Array.from(contactMap.values());
        results.push(...gmailContacts);
        totalCount = results.length;

        if (gmailContacts.length > 0) {
          console.log(
            `✅ Added ${gmailContacts.length} additional contacts from Gmail message search`
          );
        }
      } catch (gmailError: any) {
        console.log('Gmail message search error:', gmailError.message);
      }

      // Remove duplicates based on email addresses and sort by relevance
      const uniqueResults = results
        .filter((contact, index, self) => {
          return (
            index ===
            self.findIndex(
              c =>
                c.emails.some((email: string) => contact.emails.includes(email)) ||
                (c.name === contact.name && c.name !== 'Unknown')
            )
          );
        })
        .sort((a, b) => (b.score || 0) - (a.score || 0)); // Sort by relevance score

      console.log(
        `🔍 Contact search complete: ${uniqueResults.length} unique results from ${results.length} total matches`
      );
      console.log(`📊 Search methods used: ${searchMethods.join(', ')}`);

      return {
        count: uniqueResults.length,
        results: uniqueResults.slice(0, args.pageSize || 8),
        query: args.query,
        searchMethods: Array.from(new Set(searchMethods)),
      };
    } catch (error: any) {
      console.error('🔍 Contact search error:', error);

      if (error.code === 400) {
        return {
          count: 0,
          results: [],
          query: args.query,
          error: 'Invalid contact search parameters.',
          searchMethods: [],
        };
      }

      if (error.code === 401 || error.code === 403) {
        return {
          count: 0,
          results: [],
          query: args.query,
          error: 'Contact search authentication failed. Please re-authenticate with Google.',
          searchMethods: [],
        };
      }

      return {
        count: 0,
        results: [],
        query: args.query,
        error: `Contact search failed: ${error.message}`,
        searchMethods: [],
      };
    }
  }

  // Helper method to parse email headers and extract contacts
  private parseEmailHeaderContacts(
    headerValue: string,
    query: string
  ): Array<{ name?: string; email: string }> {
    const contacts: Array<{ name?: string; email: string }> = [];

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
    return (
      emailLower.includes(queryLower) ||
      nameLower.includes(queryLower) ||
      queryLower.includes(emailLower.split('@')[0]) || // Check username part
      queryLower.includes(nameLower)
    );
  }

  // Helper method to calculate relevance score for sorting
  private calculateRelevanceScore(
    contact: { name?: string; email: string },
    query: string
  ): number {
    const queryLower = query.toLowerCase();
    const emailLower = contact.email.toLowerCase();
    const nameLower = contact.name?.toLowerCase() || '';

    let score = 0;

    // HIGHEST PRIORITY: Exact email match gets the highest possible score
    if (emailLower === queryLower) score += 1000;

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

  // Helper method to extract name from email address
  private extractNameFromEmail(email: string): string {
    const namePart = email.split('@')[0];
    // Convert dots and underscores to spaces and capitalize
    return namePart
      .replace(/[._-]/g, ' ')
      .split(' ')
      .map(word => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }
}
