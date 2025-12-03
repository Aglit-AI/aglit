import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { getMeContact } from '../contacts/contacts-bridge';

interface PhoneEntry {
  label?: string;
  number: string;
}

export class GetMyNumberTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_get_my_number';
  }

  get name(): string {
    return 'p1_app_get_my_number';
  }

  get displayName(): string {
    return 'Get My Number';
  }

  get description(): string {
    return 'Return the primary phone number from the macOS Contacts “My Card”.';
  }

  get shortDescription(): string {
    return 'Show my phone number';
  }

  get categories(): string[] {
    return ['Apple', 'Phone'];
  }

  get requiredAppleBundleId(): string | undefined {
    return undefined;
  }

  get desktopAppleBundleId(): string | undefined {
    return undefined;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {},
      required: [],
    };
  }

  async execute(): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const result = await getMeContact();
      if (result.error) {
        return this.formatErrorResult(
          `Failed to read the “My Card” contact: ${result.error}${this.buildTroubleshootingHint(result.error)}`
        );
      }

      const meContact = result.data;
      if (!meContact) {
        return this.formatErrorResult(
          'No “My Card” contact was found. Open the Contacts app and set yourself as “Me”.\n\n**Troubleshooting**\n- Launch Contacts → select your card → choose “Card → Make This My Card”, then retry.'
        );
      }

      const allNumbers: PhoneEntry[] = (meContact.phoneNumbers ?? [])
        .map(entry => ({
          label: entry.label ?? undefined,
          number: entry.number.trim(),
        }))
        .filter(entry => entry.number.length > 0);

      if (allNumbers.length === 0) {
        return this.formatErrorResult(
          'No phone numbers were found on your “My Card”. Add a number to Contacts and try again.\n\n**Troubleshooting**\n- In Contacts, open your card and add a phone number (e.g., a “mobile” number) before re-running the tool.'
        );
      }

      const primary = this.pickPrimaryNumber(allNumbers);
      const labelSuffix = primary.label ? ` (${primary.label})` : '';
      const message = `📱 **Primary number**\n\n${primary.number}${labelSuffix}`;

      const secondaryLines = allNumbers
        .filter(entry => entry !== primary)
        .map(entry => `- ${entry.number}${entry.label ? ` (${entry.label})` : ''}`);

      const details = {
        primaryNumber: primary,
        allNumbers: allNumbers,
      };

      const fullMessage =
        secondaryLines.length > 0
          ? `${message}\n\n**Other numbers**\n${secondaryLines.join('\n')}`
          : message;

      return this.formatSuccessResult(fullMessage, details);
    } catch (error: any) {
      console.error('❌ [GetMyNumber] Execution failed:', error);
      return this.formatErrorResult(error.message || 'Failed to determine your phone number.');
    }
  }

  private pickPrimaryNumber(numbers: PhoneEntry[]): PhoneEntry {
    const preferredLabels = ['iphone', 'mobile', 'main'];
    const normalized = numbers.map(entry => ({
      entry,
      label: entry.label ? entry.label.toLowerCase() : '',
    }));

    for (const keyword of preferredLabels) {
      const match = normalized.find(item => item.label === keyword);
      if (match) {
        return match.entry;
      }
    }

    const partial = normalized.find(
      item => item.label.includes('mobile') || item.label.includes('iphone')
    );
    if (partial) {
      return partial.entry;
    }

    return numbers[0];
  }

  private buildTroubleshootingHint(rawError: unknown): string {
    const message =
      typeof rawError === 'string' ? rawError : rawError instanceof Error ? rawError.message : '';
    const lower = message.toLowerCase();
    const hints: string[] = [];

    if (lower.includes('enoent') || lower.includes('python')) {
      hints.push(
        'Run `PYTHON3=/usr/local/bin/python3.9 node packages/desktop-app/api/scripts/setup-python-deps.js --env eventkit` to install the Apple Contacts bridge dependencies.'
      );
    }
    if (lower.includes('permission') || lower.includes('access')) {
      hints.push(
        'Grant the desktop app **Contacts** access in System Settings → Privacy & Security → Contacts.'
      );
    }

    if (hints.length === 0) {
      return '\n\n**Troubleshooting**\n- Ensure you can open Contacts and view your “My Card” on this Mac, then retry.';
    }

    return `\n\n**Troubleshooting**\n${hints.map(h => `- ${h}`).join('\n')}`;
  }
}
