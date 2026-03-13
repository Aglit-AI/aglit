/**
 * E2E tests for Windows app tools (Outlook/Photos)
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - Running on Windows
 *   - Outlook installed/configured for Mail/Calendar/Contacts/Notes/Tasks
 *   - Pictures folder accessible for Photos
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/app/windows/windows-tools.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;
const IS_WINDOWS = process.platform === 'win32';

describe('Windows Tools E2E Tests', () => {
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

    if (!IS_WINDOWS) {
      console.log('⚠️ Not running on Windows - Windows tools tests will be skipped');
      return;
    }

    try {
      const agent = await Promise.race([
        harness.createTestAgent({
          id: 'windows-tools-test-agent',
          name: 'Windows Tools Test Agent',
          shortDescription: 'Test agent for Windows tools',
          provider: 'claude',
          toolIds: ['p1_office', 'p1_photos'],
          systemPrompt: 'You are a test agent for Windows tools.',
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
        'p1_office',
        { tool: 'app', app: 'contacts', action: 'list_all' } as any,
        testAgentId
      );
      if (!availabilityCheck.success) {
        toolsAvailable = false;
        console.log(
          `⚠️ Windows office tools not available - skipping tests (${availabilityCheck.error || availabilityCheck.response || 'unknown error'})`
        );
      }
    }
  }, 30000);

  afterAll(async () => {
    if (!harness || !serverAvailable) return;
    await harness.cleanup();
  });

  const itWindows = (name: string, fn: () => Promise<void>, timeout?: number) => {
    it(
      name,
      async () => {
        if (!IS_WINDOWS || !serverAvailable || !testAgentId || !toolsAvailable) {
          console.log(`   ⏭️ Skipping: ${name} (not Windows or server unavailable)`);
          return;
        }
        await fn();
      },
      timeout ?? TEST_TIMEOUT_MS
    );
  };

  describe('office_app_contacts', () => {
    itWindows('should list contacts', async () => {
      const result = await harness.executeCustomTool(
        'p1_office',
        { tool: 'app', app: 'contacts', action: 'list_all', limit: 5 },
        testAgentId
      );

      expect(result.success).toBe(true);
      const data = result.rawResult?._meta?.result;
      const contacts = Array.isArray(data?.contacts) ? data.contacts : [];
      expect(contacts.length).toBeGreaterThan(0);
    });

    itWindows('should search contacts', async () => {
      const result = await harness.executeCustomTool(
        'p1_office',
        { tool: 'app', app: 'contacts', action: 'search', query: 'test', limit: 5 },
        testAgentId
      );

      expect(result.success).toBe(true);
    });
  });

  describe('office_app_notes', () => {
    const testNoteTitle = `Windows Test Note ${testTimestamp}`;

    itWindows('should list note folders', async () => {
      const result = await harness.executeCustomTool(
        'p1_office',
        { tool: 'app', app: 'notes', action: 'list_folders' },
        testAgentId
      );

      expect(result.success).toBe(true);
    });

    itWindows('should create/read/update/delete a note', async () => {
      const createResult = await harness.executeCustomTool(
        'p1_office',
        {
          tool: 'app',
          app: 'notes',
          action: 'create',
          title: testNoteTitle,
          content: 'Test content',
        },
        testAgentId
      );
      expect(createResult.success).toBe(true);

      const readResult = await harness.executeCustomTool(
        'p1_office',
        { tool: 'app', app: 'notes', action: 'read', note_name: testNoteTitle },
        testAgentId
      );
      expect(readResult.success).toBe(true);

      const updateResult = await harness.executeCustomTool(
        'p1_office',
        {
          tool: 'app',
          app: 'notes',
          action: 'update',
          note_name: testNoteTitle,
          title: `${testNoteTitle} Updated`,
        },
        testAgentId
      );
      expect(updateResult.success).toBe(true);

      const deleteResult = await harness.executeCustomTool(
        'p1_office',
        { tool: 'app', app: 'notes', action: 'delete', note_name: `${testNoteTitle} Updated` },
        testAgentId
      );
      expect(deleteResult.success).toBe(true);
    });
  });

  describe('office_app_reminders', () => {
    const testReminderTitle = `Windows Test Reminder ${testTimestamp}`;

    itWindows('should list reminder lists', async () => {
      const result = await harness.executeCustomTool(
        'p1_office',
        { tool: 'app', app: 'reminders', action: 'list_lists' },
        testAgentId
      );

      expect(result.success).toBe(true);
    });

    itWindows('should create/complete/delete a reminder', async () => {
      const createResult = await harness.executeCustomTool(
        'p1_office',
        {
          tool: 'app',
          app: 'reminders',
          action: 'create',
          title: testReminderTitle,
          notes: 'Test reminder',
        },
        testAgentId
      );
      expect(createResult.success).toBe(true);

      const completeResult = await harness.executeCustomTool(
        'p1_office',
        { tool: 'app', app: 'reminders', action: 'complete', reminder_name: testReminderTitle },
        testAgentId
      );
      expect(completeResult.success).toBe(true);

      const deleteResult = await harness.executeCustomTool(
        'p1_office',
        { tool: 'app', app: 'reminders', action: 'delete', reminder_name: testReminderTitle },
        testAgentId
      );
      expect(deleteResult.success).toBe(true);
    });
  });

  describe('office_app_calendar', () => {
    itWindows('should list calendar events', async () => {
      const result = await harness.executeCustomTool(
        'p1_office',
        { tool: 'app', app: 'calendar', action: 'list', daysAhead: 7 },
        testAgentId
      );

      expect(result.success).toBe(true);
    });

    itWindows('should create a calendar event', async () => {
      const start = new Date();
      start.setDate(start.getDate() + 1);
      start.setHours(13, 0, 0, 0);

      const result = await harness.executeCustomTool(
        'p1_office',
        {
          tool: 'app',
          app: 'calendar',
          action: 'create',
          eventTitle: `Windows Test Event ${testTimestamp}`,
          startDate: start.toISOString(),
          notes: 'Test event',
        },
        testAgentId
      );

      expect(result.success).toBe(true);
    });
  });

  describe('office_app_mail', () => {
    itWindows('should list inbox messages', async () => {
      const result = await harness.executeCustomTool(
        'p1_office',
        { tool: 'app', app: 'mail', action: 'list', limit: 5 },
        testAgentId
      );

      expect(result.success).toBe(true);
      const data = result.rawResult?._meta?.result;
      const messages = Array.isArray(data?.messages) ? data.messages : [];
      expect(messages.length).toBeGreaterThan(0);
    });
  });

  describe('office_app_photos', () => {
    itWindows('should list photo albums', async () => {
      const result = await harness.executeCustomTool(
        'p1_photos',
        { action: 'list_albums' },
        testAgentId
      );

      expect(result.success).toBe(true);
    });

    itWindows('should list recent photos', async () => {
      const result = await harness.executeCustomTool(
        'p1_photos',
        { action: 'get_recent_photos', limit: 5 },
        testAgentId
      );

      expect(result.success).toBe(true);
    });
  });
});
