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
          pageSize: Math.min(args.pageSize || 25, 50), // Increased to find more matches like Gmail
          readMask: 'names,emailAddresses,phoneNumbers,organizations,photos,metadata',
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
                score:
                  this.calculateRelevanceScore({ name, email: relevantEmails[0] }, args.query) +
                  100, // Boost People API results
              });
            }
          });

          totalCount += results.length;
        } else {
          console.log('No contacts found via People API search');
        }

        // Method 1b: Get "Other Contacts" (people you've interacted with but haven't saved)
        console.log('🔍 Searching "Other Contacts" via People API...');

        const otherContactsData = await people.otherContacts.search({
          query: args.query,
          pageSize: Math.min(args.pageSize || 25, 50),
          readMask: 'names,emailAddresses,phoneNumbers,organizations,photos,metadata',
        });

        if (
          otherContactsData.data.otherContacts &&
          otherContactsData.data.otherContacts.length > 0
        ) {
          console.log(
            `✅ Found ${otherContactsData.data.otherContacts.length} other contacts via People API`
          );
          if (!searchMethods.includes('google_contacts')) {
            searchMethods.push('google_contacts');
          }

          otherContactsData.data.otherContacts.forEach((person: any) => {
            const name = person.names?.[0]?.displayName || 'Unknown';
            const emails = person.emailAddresses?.map((e: any) => e.value) || [];
            const phones = person.phoneNumbers?.map((p: any) => p.value) || [];
            const organization = person.organizations?.[0]?.name || '';
            const photoUrl = person.photos?.[0]?.url || '';

            // Filter out self and ensure email is relevant
            const relevantEmails = emails.filter(
              (email: string) =>
                email.toLowerCase() !== currentUserEmail &&
                this.isRelevantContact(email, name, args.query) &&
                !results.some(r =>
                  r.emails.some((e: string) => e.toLowerCase() === email.toLowerCase())
                )
            );

            if (relevantEmails.length > 0) {
              results.push({
                name,
                emails: relevantEmails,
                phones,
                organization,
                source: 'other_contacts',
                photoUrl,
                score:
                  this.calculateRelevanceScore({ name, email: relevantEmails[0] }, args.query) + 80, // High priority for "Other Contacts" like Gmail
              });
            }
          });

          totalCount = results.length;
        } else {
          console.log('No other contacts found via People API search');
        }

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
                score:
                  this.calculateRelevanceScore({ name, email: relevantEmails[0] }, args.query) +
                  100, // Boost People API results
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
          pageSize: Math.min(args.pageSize || 25, 50), // Increased for more results like Gmail
          readMask: 'names,emailAddresses,phoneNumbers,organizations,metadata',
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
                score:
                  this.calculateRelevanceScore({ name, email: relevantEmails[0] }, args.query) +
                  100, // Boost People API results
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

        // Optimized search queries - fewer but more effective
        const searchQueries = [
          // Most effective combined search first (Gmail's primary approach)
          `(from:${args.query} OR to:${args.query} OR cc:${args.query})`,

          // Exact email searches for precision
          `from:"${args.query}"`,
          `to:"${args.query}"`,
        ];

        // Add domain searches only for email queries
        if (args.query.includes('@')) {
          const [username, domain] = args.query.split('@');
          if (username && domain) {
            searchQueries.push(`from:@${domain}`);
          }
        }

        const contactMap = new Map<string, any>(); // Use email as key to avoid duplicates

        for (const searchQuery of searchQueries) {
          try {
            const messagesData = await gmail.users.messages.list({
              userId: 'me',
              q: searchQuery,
              maxResults: 20, // Optimized for speed while finding enough contacts
            });

            if (messagesData.data.messages && messagesData.data.messages.length > 0) {
              console.log(
                `📧 Found ${messagesData.data.messages.length} messages for query "${searchQuery}"`
              );

              if (!searchMethods.includes('gmail_autocomplete')) {
                searchMethods.push('gmail_autocomplete');
              }

              // Process fewer messages for speed, focus on most recent
              const messagesToProcess = messagesData.data.messages.slice(0, 3);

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

      // Remove duplicates by email, keeping the highest scoring version
      const emailToContactMap = new Map<string, any>();

      results.forEach(contact => {
        contact.emails.forEach((email: string) => {
          const emailKey = email.toLowerCase();
          const existing = emailToContactMap.get(emailKey);

          if (!existing || (contact.score || 0) > (existing.score || 0)) {
            // Merge additional emails from existing contact if applicable
            if (existing) {
              contact.emails = [...new Set([...contact.emails, ...existing.emails])];
            }
            emailToContactMap.set(emailKey, contact);
          }
        });
      });

      const uniqueResults = Array.from(emailToContactMap.values()).sort(
        (a, b) => (b.score || 0) - (a.score || 0)
      ); // Sort by relevance score

      // Apply pagination offset and limit
      const offset = args.offset || 0;
      const pageSize = args.pageSize || 5;
      const paginatedResults = uniqueResults.slice(offset, offset + pageSize);

      console.log(
        `🔍 Contact search complete: ${uniqueResults.length} unique results from ${results.length} total matches`
      );
      console.log(
        `📊 Applied offset ${offset} and pageSize ${pageSize}: ${uniqueResults.length} -> ${paginatedResults.length} contacts`
      );
      console.log(`📊 Search methods used: ${searchMethods.join(', ')}`);

      return {
        count: uniqueResults.length,
        results: paginatedResults,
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
    const queryLower = query.toLowerCase().trim();
    const emailLower = email.toLowerCase();
    const nameLower = name?.toLowerCase() || '';
    const emailUsername = emailLower.split('@')[0];

    // Skip empty queries or invalid emails
    if (!queryLower || !email || !email.includes('@')) return false;

    // EXACT MATCHES - highest priority (like Gmail)
    if (emailLower === queryLower) return true;
    if (nameLower === queryLower) return true;
    if (emailUsername === queryLower) return true;

    // PREFIX MATCHES - high priority (Gmail heavily uses these)
    if (emailLower.startsWith(queryLower)) return true;
    if (nameLower.startsWith(queryLower)) return true;
    if (emailUsername.startsWith(queryLower)) return true;

    // WORD BOUNDARY MATCHES - Gmail finds contacts by individual words
    const nameWords = nameLower.split(/\s+/);
    const emailParts = emailUsername.split(/[._-]+/);

    // Check if query matches the start of any word in name
    if (nameWords.some(word => word.startsWith(queryLower))) return true;

    // Check if query matches any part of email username (common Gmail behavior)
    if (emailParts.some(part => part.startsWith(queryLower))) return true;

    // PARTIAL CONTAINS MATCHES - broader matching like Gmail
    if (queryLower.length >= 3) {
      // Only for longer queries to avoid noise
      if (emailLower.includes(queryLower)) return true;
      if (nameLower.includes(queryLower)) return true;
    }

    return false;
  }

  // Helper method to calculate relevance score for sorting
  private calculateRelevanceScore(
    contact: { name?: string; email: string },
    query: string
  ): number {
    const queryLower = query.toLowerCase().trim();
    const emailLower = contact.email.toLowerCase();
    const nameLower = contact.name?.toLowerCase() || '';
    const emailUsername = emailLower.split('@')[0];

    let score = 0;

    // HIGHEST PRIORITY: Exact matches (Gmail's top priority)
    if (emailLower === queryLower) score += 1000;
    if (nameLower === queryLower) score += 900;
    if (emailUsername === queryLower) score += 800;

    // PREFIX MATCHES: Very high priority (Gmail heavily favors these)
    if (emailLower.startsWith(queryLower)) score += 700;
    if (nameLower.startsWith(queryLower)) score += 600;
    if (emailUsername.startsWith(queryLower)) score += 500;

    // WORD BOUNDARY MATCHES: High priority for names
    const nameWords = nameLower.split(/\s+/);
    const emailParts = emailUsername.split(/[._-]+/);

    if (nameWords.some(word => word === queryLower)) score += 400;
    if (nameWords.some(word => word.startsWith(queryLower))) score += 300;
    if (emailParts.some(part => part === queryLower)) score += 350;
    if (emailParts.some(part => part.startsWith(queryLower))) score += 250;

    // SUBSTRING MATCHES: Medium priority
    if (nameLower.includes(queryLower) && queryLower.length >= 3) score += 200;
    if (emailLower.includes(queryLower) && queryLower.length >= 3) score += 150;

    // DOMAIN AND SOURCE BONUSES
    if (emailLower.includes('@gmail.com')) score += 10;
    if (emailLower.includes('@company.com')) score += 15; // Company emails often more relevant

    // Length penalty for very long emails (less likely to be the target)
    if (emailLower.length > 30) score -= 20;
    if (nameLower.length > 40) score -= 10;

    // Boost if name looks like a real person name (has space)
    if (nameLower.includes(' ') && nameLower !== 'unknown') score += 25;

    return Math.max(0, score); // Ensure non-negative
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
