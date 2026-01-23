/**
 * E2E tests for Apple macOS tools
 *
 * Tests the Apple provider tools for managing macOS apps:
 * - office_app_contacts: search, create, get_details, list_all
 * - office_app_notes: create, list, search, read, update, delete, list_folders
 * - office_app_reminders: create, list, search, complete, delete, list_lists, create_list
 * - office_app_calendar: list, create
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - Running on macOS (Apple Script tools only work on macOS)
 *   - Contacts, Notes, Reminders, Calendar apps available
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/app/apple/apple-tools.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const IS_MACOS = process.platform === 'darwin';

describe('Apple macOS Tools E2E Tests', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let testAgentId: string;
  let toolsAvailable = true;
  const testTimestamp = Date.now();

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
      return;
    }

    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    if (!IS_MACOS) {
      console.log('⚠️ Not running on macOS - Apple tools tests will be skipped');
      return;
    }

    try {
      const agent = await Promise.race([
        harness.createTestAgent({
          id: 'apple-tools-test-agent',
          name: 'Apple Tools Test Agent',
          shortDescription: 'Test agent for Apple macOS tools',
          provider: 'claude',
          toolIds: [
            'office_app_contacts',
            'office_app_notes',
            'office_app_reminders',
            'office_app_calendar',
          ],
          systemPrompt: 'You are a test agent for Apple macOS tools.',
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Timed out creating agent')), 12000)
        ),
      ]);
      testAgentId = agent.id;
      console.log(`   Created test agent: ${testAgentId}`);
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }

    if (testAgentId) {
      const availabilityCheck = await harness.executeTool(
        'office_app_contacts',
        { action: 'list_all' } as any,
        testAgentId
      );
      const message = (availabilityCheck.error || availabilityCheck.response || '').toLowerCase();
      if (!availabilityCheck.success || message.includes('tool not found')) {
        toolsAvailable = false;
        console.log(
          `⚠️ Apple office tools not available - skipping tests (${availabilityCheck.error || availabilityCheck.response || 'unknown error'})`
        );
      }
    }
  }, 30000);

  afterAll(async () => {
    if (!harness || !serverAvailable) return;
    await harness.cleanup();
  });

  // Helper to skip tests on non-macOS platforms
  const itMacOS = (name: string, fn: () => Promise<void>, timeout?: number) => {
    it(
      name,
      async () => {
        if (!IS_MACOS || !serverAvailable || !testAgentId || !toolsAvailable) {
          console.log(`   ⏭️ Skipping: ${name} (not macOS or server unavailable)`);
          return;
        }
        await fn();
      },
      timeout ?? TEST_TIMEOUT_MS
    );
  };

  // =============================================================================
  // Contacts Tool Tests
  // =============================================================================
  describe('office_app_contacts', () => {
    itMacOS('should list all contacts', async () => {
      const result = await harness.executeCustomTool(
        'office_app_contacts',
        { action: 'list_all', limit: 5 },
        testAgentId
      );

      expect(result.success).toBe(true);
      // The tool should return successfully even if there are no contacts
    });

    itMacOS('should search contacts', async () => {
      const result = await harness.executeCustomTool(
        'office_app_contacts',
        { action: 'search', query: 'John', limit: 5 },
        testAgentId
      );

      expect(result.success).toBe(true);
      // Should return results or "no contacts found" message
    });

    itMacOS('should get contact details', async () => {
      const result = await harness.executeCustomTool(
        'office_app_contacts',
        { action: 'get_details', query: 'Test' },
        testAgentId
      );

      expect(result.success).toBe(true);
      // Should return contact details or "no contact found" message
    });

    itMacOS('should handle missing action parameter', async () => {
      const result = await harness.executeCustomTool('office_app_contacts', {}, testAgentId);

      expect(result.success).toBe(false);
      expect(result.error || result.response).toContain('Action is required');
    });

    itMacOS('should handle unknown action', async () => {
      const result = await harness.executeCustomTool(
        'office_app_contacts',
        { action: 'invalid_action' },
        testAgentId
      );

      expect(result.success).toBe(false);
      expect(result.error || result.response).toContain('Unknown action');
    });
  });

  // =============================================================================
  // Notes Tool Tests
  // =============================================================================
  describe('office_app_notes', () => {
    const testNoteTitle = `Test Note ${testTimestamp}`;
    const testNoteContent = 'This is a test note created by the e2e test suite.';
    const testFolder = 'Notes';

    itMacOS('should list folders', async () => {
      const result = await harness.executeCustomTool(
        'office_app_notes',
        { action: 'list_folders' },
        testAgentId
      );

      expect(result.success).toBe(true);
      // Should return list of folders
    });

    itMacOS('should list notes in a folder', async () => {
      const result = await harness.executeCustomTool(
        'office_app_notes',
        { action: 'list', folder: testFolder, limit: 5 },
        testAgentId
      );

      expect(result.success).toBe(true);
      // Should return notes or "no notes found" message
    });

    itMacOS('should search notes', async () => {
      const result = await harness.executeCustomTool(
        'office_app_notes',
        { action: 'search', query: 'test', limit: 5 },
        testAgentId
      );

      expect(result.success).toBe(true);
      // Should return search results or "no notes found" message
    });

    itMacOS('should create a note', async () => {
      const result = await harness.executeCustomTool(
        'office_app_notes',
        {
          action: 'create',
          title: testNoteTitle,
          content: testNoteContent,
          folder: testFolder,
        },
        testAgentId
      );

      expect(result.success).toBe(true);
      expect(result.response).toContain('Note Created');
    });

    itMacOS('should read a note', async () => {
      const result = await harness.executeCustomTool(
        'office_app_notes',
        { action: 'read', note_name: testNoteTitle, folder: testFolder },
        testAgentId
      );

      expect(result.success).toBe(true);
      // Should return note content or "note not found" message
    });

    itMacOS('should update a note', async () => {
      const result = await harness.executeCustomTool(
        'office_app_notes',
        {
          action: 'update',
          note_name: testNoteTitle,
          title: `Updated ${testNoteTitle}`,
          content: 'Updated content',
          folder: testFolder,
        },
        testAgentId
      );

      expect(result.success).toBe(true);
    });

    itMacOS('should delete a note', async () => {
      const result = await harness.executeCustomTool(
        'office_app_notes',
        { action: 'delete', note_name: `Updated ${testNoteTitle}`, folder: testFolder },
        testAgentId
      );

      expect(result.success).toBe(true);
    });

    itMacOS('should handle missing action parameter', async () => {
      const result = await harness.executeCustomTool('office_app_notes', {}, testAgentId);

      expect(result.success).toBe(false);
      expect(result.error || result.response).toContain('Action is required');
    });
  });

  // =============================================================================
  // Reminders Tool Tests
  // =============================================================================
  describe('office_app_reminders', () => {
    const testReminderTitle = `Test Reminder ${testTimestamp}`;
    const testListName = 'Reminders';

    itMacOS('should list reminder lists', async () => {
      const result = await harness.executeCustomTool(
        'office_app_reminders',
        { action: 'list_lists' },
        testAgentId
      );

      expect(result.success).toBe(true);
      // Should return list of reminder lists
    });

    itMacOS('should list reminders in a list', async () => {
      const result = await harness.executeCustomTool(
        'office_app_reminders',
        { action: 'list', list_name: testListName, limit: 5, show_completed: false },
        testAgentId
      );

      expect(result.success).toBe(true);
    });

    itMacOS('should search reminders', async () => {
      const result = await harness.executeCustomTool(
        'office_app_reminders',
        { action: 'search', query: 'test', limit: 5 },
        testAgentId
      );

      expect(result.success).toBe(true);
    });

    itMacOS('should create a reminder', async () => {
      const result = await harness.executeCustomTool(
        'office_app_reminders',
        {
          action: 'create',
          title: testReminderTitle,
          list_name: testListName,
          notes: 'Test reminder notes',
          priority: 'medium',
        },
        testAgentId
      );

      expect(result.success).toBe(true);
      expect(result.response).toContain('Reminder Created');
    });

    itMacOS('should complete a reminder', async () => {
      const result = await harness.executeCustomTool(
        'office_app_reminders',
        { action: 'complete', reminder_name: testReminderTitle, list_name: testListName },
        testAgentId
      );

      expect(result.success).toBe(true);
    });

    itMacOS('should delete a reminder', async () => {
      const result = await harness.executeCustomTool(
        'office_app_reminders',
        { action: 'delete', reminder_name: testReminderTitle, list_name: testListName },
        testAgentId
      );

      expect(result.success).toBe(true);
    });

    itMacOS('should handle missing action parameter', async () => {
      const result = await harness.executeCustomTool('office_app_reminders', {}, testAgentId);

      expect(result.success).toBe(false);
      expect(result.error || result.response).toContain('Action is required');
    });
  });

  // =============================================================================
  // Calendar Tool Tests
  // =============================================================================
  describe('office_app_calendar', () => {
    itMacOS('should list calendar events', async () => {
      const result = await harness.executeCustomTool(
        'office_app_calendar',
        { action: 'list', daysAhead: 7 },
        testAgentId
      );

      expect(result.success).toBe(true);
      // Should return events or "no upcoming events" message
    });

    itMacOS('should create a calendar event', async () => {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(14, 0, 0, 0);

      const startDate = tomorrow.toISOString();

      const result = await harness.executeCustomTool(
        'office_app_calendar',
        {
          action: 'create',
          eventTitle: `Test Event ${testTimestamp}`,
          startDate,
          location: 'Test Location',
          notes: 'Test event notes',
        },
        testAgentId
      );

      expect(result.success).toBe(true);
      expect(result.response).toContain('Calendar Event Created');
    });

    itMacOS('should handle missing action parameter', async () => {
      const result = await harness.executeCustomTool('office_app_calendar', {}, testAgentId);

      expect(result.success).toBe(false);
      expect(result.error || result.response).toContain('action is required');
    });

    itMacOS('should handle missing required parameters for create', async () => {
      const result = await harness.executeCustomTool(
        'office_app_calendar',
        { action: 'create' }, // Missing eventTitle and startDate
        testAgentId
      );

      expect(result.success).toBe(false);
      expect(result.error || result.response).toContain('required');
    });

    itMacOS('should handle update action (not supported)', async () => {
      const result = await harness.executeCustomTool(
        'office_app_calendar',
        { action: 'update', eventId: 'test' },
        testAgentId
      );

      expect(result.success).toBe(false);
      expect(result.error || result.response).toContain('not yet supported');
    });

    itMacOS('should handle delete action (not supported)', async () => {
      const result = await harness.executeCustomTool(
        'office_app_calendar',
        { action: 'delete', eventId: 'test' },
        testAgentId
      );

      expect(result.success).toBe(false);
      expect(result.error || result.response).toContain('not yet supported');
    });
  });

  // =============================================================================
  // Platform Compatibility Tests
  // =============================================================================
  describe('Platform Compatibility', () => {
    it(
      'should reject execution on non-macOS platforms',
      async () => {
        if (IS_MACOS) {
          console.log('   ⏭️ Skipping: Platform test only runs on non-macOS');
          return;
        }

        if (!serverAvailable || !testAgentId) {
          console.log('   ⏭️ Skipping: Server not available');
          return;
        }

        const result = await harness.executeCustomTool(
          'office_app_contacts',
          { action: 'list_all' },
          testAgentId
        );

        expect(result.success).toBe(false);
        expect(result.error || result.response).toContain('macOS');
      },
      TEST_TIMEOUT_MS
    );
  });
});
