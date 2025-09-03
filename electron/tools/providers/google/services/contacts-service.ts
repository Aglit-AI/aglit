import { google } from 'googleapis';

import { Contact, ContactSearchResult } from '../../../../../src/types/toolResult.js';

export class ContactsService {
  async findContact(auth: any, args: any): Promise<ContactSearchResult> {
    try {
      const results: Contact[] = [];
      const people = google.people({ version: 'v1', auth });
      let hasAuthError = false;

      // Get current user email
      let currentUserEmail = '';
      try {
        const gmail = google.gmail({ version: 'v1', auth });
        const profile = await gmail.users.getProfile({ userId: 'me' });
        currentUserEmail = profile.data.emailAddress?.toLowerCase() || '';
      } catch (error) {
        // Continue without user email
      }

      // Method 1: searchContacts - most direct approach
      try {
        const searchData = await people.people.searchContacts({
          query: args.query,
          pageSize: 20,
          readMask: 'names,emailAddresses,organizations',
        });

        if (searchData.data.results) {
          searchData.data.results.forEach((result: any) => {
            const person = result.person;
            const name = person.names?.[0]?.displayName || 'Unknown';
            const emails = person.emailAddresses?.map((e: any) => e.value) || [];

            results.push({
              name,
              emails: emails.filter((email: string) => email && email !== currentUserEmail),
              phones: person.phoneNumbers?.map((p: any) => p.value) || [],
              organization: person.organizations?.[0]?.name || '',
              source: 'searchContacts',
            });
          });
        }
      } catch (error: any) {
        console.log('❌ searchContacts error:', error.message);
        if (error.message?.includes('invalid_grant') || error.code === 401 || error.code === 403) {
          hasAuthError = true;
        }
      }

      // Method 2: connections.list - saved contacts
      try {
        const connectionsData = await people.people.connections.list({
          resourceName: 'people/me',
          pageSize: 100,
          personFields: 'names,emailAddresses,organizations',
        });

        if (connectionsData.data.connections) {
          const queryLower = args.query.toLowerCase();
          connectionsData.data.connections.forEach((person: any) => {
            const name = person.names?.[0]?.displayName || 'Unknown';
            const emails = person.emailAddresses?.map((e: any) => e.value) || [];

            if (
              name.toLowerCase().includes(queryLower) ||
              emails.some((email: string) => email.toLowerCase().includes(queryLower))
            ) {
              results.push({
                name,
                emails: emails.filter((email: string) => email && email !== currentUserEmail),
                phones: person.phoneNumbers?.map((p: any) => p.value) || [],
                organization: person.organizations?.[0]?.name || '',
                source: 'connections',
              });
            }
          });
        }
      } catch (error: any) {
        console.log('❌ connections error:', error.message);
        if (error.message?.includes('invalid_grant') || error.code === 401 || error.code === 403) {
          hasAuthError = true;
        }
      }

      // Method 3: otherContacts.list - Gmail interactions (THIS IS KEY FOR EMILY!)
      try {
        const otherData = await people.otherContacts.list({
          pageSize: 100,
          readMask: 'names,emailAddresses',
        });

        if (otherData.data.otherContacts) {
          const queryLower = args.query.toLowerCase();
          otherData.data.otherContacts.forEach((person: any) => {
            const name =
              person.names?.[0]?.displayName ||
              person.emailAddresses?.[0]?.value?.split('@')[0] ||
              'Unknown';
            const emails = person.emailAddresses?.map((e: any) => e.value) || [];

            if (
              name.toLowerCase().includes(queryLower) ||
              emails.some((email: string) => email.toLowerCase().includes(queryLower))
            ) {
              results.push({
                name,
                emails: emails.filter((email: string) => email && email !== currentUserEmail),
                phones: person.phoneNumbers?.map((p: any) => p.value) || [],
                organization: person.organizations?.[0]?.name || '',
                source: 'otherContacts',
              });
            }
          });
        }
      } catch (error: any) {
        console.log('❌ otherContacts error:', error.message);
        console.log(
          '   This means you need to re-authenticate with Google to get otherContacts access'
        );
        if (error.message?.includes('invalid_grant') || error.code === 401 || error.code === 403) {
          hasAuthError = true;
        }
      }

      // Method 4: Gmail People API - frequently contacted people
      try {
        const peopleService = google.people({ version: 'v1', auth });
        const connectionsData = await peopleService.people.connections.list({
          resourceName: 'people/me',
          pageSize: 100,
          personFields: 'names,emailAddresses,organizations',
        });

        if (connectionsData.data.connections) {
          const queryLower = args.query.toLowerCase();
          connectionsData.data.connections.forEach((person: any) => {
            const name = person.names?.[0]?.displayName || 'Unknown';
            const emails = person.emailAddresses?.map((e: any) => e.value) || [];

            if (
              name.toLowerCase().includes(queryLower) ||
              emails.some((email: string) => email.toLowerCase().includes(queryLower))
            ) {
              results.push({
                name,
                emails: emails.filter((email: string) => email && email !== currentUserEmail),
                phones: person.phoneNumbers?.map((p: any) => p.value) || [],
                organization: person.organizations?.[0]?.name || '',
                source: 'peopleConnections',
              });
            }
          });
        }
      } catch (error: any) {
        console.log('❌ peopleConnections error:', error.message);
        if (error.message?.includes('invalid_grant') || error.code === 401 || error.code === 403) {
          hasAuthError = true;
        }
      }

      // Method 5: Gmail message search - check recent email interactions
      try {
        const gmail = google.gmail({ version: 'v1', auth });
        const queryLower = args.query.toLowerCase();

        // Search for emails from or to people with the query name/email
        const searchQuery = `from:${args.query} OR to:${args.query}`;
        const messagesResult = await gmail.users.messages.list({
          userId: 'me',
          q: searchQuery,
          maxResults: 20,
        });

        if (messagesResult.data.messages) {
          const emailSet = new Set<string>();

          // Get message details to extract sender/recipient info
          for (const message of messagesResult.data.messages.slice(0, 10)) {
            try {
              const messageDetail = await gmail.users.messages.get({
                userId: 'me',
                id: message.id!,
                format: 'metadata',
                metadataHeaders: ['From', 'To', 'Cc', 'Bcc'],
              });

              const headers = messageDetail.data.payload?.headers || [];
              headers.forEach(header => {
                if (['From', 'To', 'Cc', 'Bcc'].includes(header.name || '')) {
                  const value = header.value || '';
                  // Extract emails from header value (handles "Name <email>" format)
                  const emailMatches = value.match(
                    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g
                  );
                  if (emailMatches) {
                    emailMatches.forEach(email => {
                      const emailLower = email.toLowerCase();
                      if (
                        emailLower !== currentUserEmail &&
                        (emailLower.includes(queryLower) ||
                          value.toLowerCase().includes(queryLower))
                      ) {
                        emailSet.add(email);
                      }
                    });
                  }
                }
              });
            } catch (err) {
              // Continue with next message
            }
          }

          // Add found emails as results
          emailSet.forEach(email => {
            results.push({
              name: email.split('@')[0] || 'Unknown',
              emails: [email],
              phones: [],
              organization: '',
              source: 'gmailMessages',
            });
          });
        }
      } catch (error: any) {
        console.log('❌ gmailMessages error:', error.message);
        if (error.message?.includes('invalid_grant') || error.code === 401 || error.code === 403) {
          hasAuthError = true;
        }
      }

      // Method 6: searchDirectoryPeople - organization
      try {
        const directoryData = await people.people.searchDirectoryPeople({
          query: args.query,
          pageSize: 20,
          readMask: 'names,emailAddresses,organizations',
          sources: ['DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE'],
        });

        if (directoryData.data.people) {
          directoryData.data.people.forEach((person: any) => {
            const name = person.names?.[0]?.displayName || 'Unknown';
            const emails = person.emailAddresses?.map((e: any) => e.value) || [];

            results.push({
              name,
              emails: emails.filter((email: string) => email && email !== currentUserEmail),
              phones: person.phoneNumbers?.map((p: any) => p.value) || [],
              organization: person.organizations?.[0]?.name || '',
              source: 'searchDirectoryPeople',
            });
          });
        }
      } catch (error: any) {
        console.log('❌ searchDirectoryPeople error:', error.message);
        if (error.message?.includes('invalid_grant') || error.code === 401 || error.code === 403) {
          hasAuthError = true;
        }
      }

      // Remove duplicates
      const uniqueResults = this.removeDuplicates(results);

      // If we had authentication errors and no results, return an error
      if (hasAuthError && uniqueResults.length === 0) {
        return {
          count: 0,
          results: [],
          query: args.query,
          error: 'Authentication required. Please re-authenticate with Google to access contacts.',
          needsAuth: true,
        };
      }

      return {
        count: uniqueResults.length,
        results: uniqueResults.slice(0, args.pageSize || 10),
        query: args.query,
      };
    } catch (error: any) {
      // Any error should trigger re-authentication
      return {
        count: 0,
        results: [],
        query: args.query,
        error: 'Authentication required. Please re-authenticate with Google to access contacts.',
        needsAuth: true,
      };
    }
  }

  private removeDuplicates(results: any[]): any[] {
    const seen = new Set<string>();
    return results.filter(result => {
      const key = result.emails[0]?.toLowerCase() || result.name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
}
