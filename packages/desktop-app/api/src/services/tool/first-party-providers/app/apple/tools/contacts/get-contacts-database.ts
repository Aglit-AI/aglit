import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { getContactsDatabaseStats } from './contacts-sqlite';

/**
 * Get the path to the macOS Contacts database for direct querying
 */
export class GetContactsDatabaseTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_get_contacts_database';
  }

  get name(): string {
    return 'p1_app_get_contacts_database';
  }

  get displayName(): string {
    return 'Get Contacts Database';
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

  get requiredAppleBundleId(): string | undefined {
    return undefined; // No app needed, just file access
  }

  get desktopAppleBundleId(): string | undefined {
    return 'com.apple.AddressBook';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {},
      required: [],
    };
  }

  async execute(_args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const stats = getContactsDatabaseStats();

      if (!stats) {
        return this.formatErrorResult(
          'Contacts database not found. The Contacts app may not be configured.'
        );
      }

      const sizeInMB = (stats.sizeInBytes / (1024 * 1024)).toFixed(2);

      return this.formatSuccessResult(`📇 **Contacts Database Located**

**Database Path:** \`${stats.path}\`
**Size:** ${sizeInMB} MB
**Last Modified:** ${stats.modifiedAt.toLocaleString()}

**How to Query Contacts:**

1. **Using SQLite via Bash:**
   \`\`\`bash
   sqlite3 "${stats.path}" "SELECT * FROM ZABCDRECORD LIMIT 5;"
   \`\`\`

2. **List all tables:**
   \`\`\`bash
   sqlite3 "${stats.path}" ".tables"
   \`\`\`

3. **Get table schema:**
   \`\`\`bash
   sqlite3 "${stats.path}" ".schema ZABCDRECORD"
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
