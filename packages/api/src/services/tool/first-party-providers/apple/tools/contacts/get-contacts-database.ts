import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';

/**
 * Get the path to the macOS Contacts database for direct querying
 */
export class GetContactsDatabaseTool extends BaseAppleTool {
  get id(): string {
    return '1p_apple_get_contacts_database';
  }

  get name(): string {
    return '1p_apple_get_contacts_database';
  }

  get description(): string {
    return 'Get the file path to the macOS Contacts SQLite database. Use with Read tool or sqlite3 via Bash to query contacts directly.';
  }

  get shortDescription(): string {
    return 'Get contacts database path';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredApp(): string | undefined {
    return undefined; // No app needed, just file access
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {},
      required: []
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const homeDir = os.homedir();
      const addressBookDir = path.join(homeDir, 'Library', 'Application Support', 'AddressBook');

      // Find the contacts database file
      let dbPath: string | null = null;
      const possibleFiles = [
        'AddressBook-v22.abcddb',
        'AddressBook.abcddb',
        'AddressBook-v23.abcddb'
      ];

      for (const file of possibleFiles) {
        const fullPath = path.join(addressBookDir, file);
        if (fs.existsSync(fullPath)) {
          dbPath = fullPath;
          break;
        }
      }

      if (!dbPath) {
        return this.formatErrorResult('Contacts database not found. The Contacts app may not be configured.');
      }

      // Get database stats
      const stats = fs.statSync(dbPath);
      const sizeInMB = (stats.size / (1024 * 1024)).toFixed(2);

      return this.formatSuccessResult(`📇 **Contacts Database Located**

**Database Path:** \`${dbPath}\`
**Size:** ${sizeInMB} MB
**Last Modified:** ${stats.mtime.toLocaleString()}

**How to Query Contacts:**

1. **Using SQLite via Bash:**
   \`\`\`bash
   sqlite3 "${dbPath}" "SELECT * FROM ZABCDRECORD LIMIT 5;"
   \`\`\`

2. **List all tables:**
   \`\`\`bash
   sqlite3 "${dbPath}" ".tables"
   \`\`\`

3. **Get table schema:**
   \`\`\`bash
   sqlite3 "${dbPath}" ".schema ZABCDRECORD"
   \`\`\`

4. **Common queries:**
   - List contacts: \`SELECT ZFIRSTNAME, ZLASTNAME FROM ZABCDRECORD;\`
   - Search by name: \`SELECT * FROM ZABCDRECORD WHERE ZFIRSTNAME LIKE '%John%';\`
   - Get emails: \`SELECT * FROM ZABCDEMAILADDRESS;\`
   - Get phones: \`SELECT * FROM ZABCDPHONENUMBER;\`

**Key Tables:**
- \`ZABCDRECORD\` - Main contacts table
- \`ZABCDEMAILADDRESS\` - Email addresses
- \`ZABCDPHONENUMBER\` - Phone numbers
- \`ZABCDPOSTALADDRESS\` - Physical addresses
- \`ZABCDORGANIZATION\` - Organizations

**Note:** This is a read-only SQLite database. Use standard SQL queries to search and filter contacts.`);
    } catch (error: any) {
      console.error(`❌ [GetContactsDatabaseTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to locate contacts database');
    }
  }
}
