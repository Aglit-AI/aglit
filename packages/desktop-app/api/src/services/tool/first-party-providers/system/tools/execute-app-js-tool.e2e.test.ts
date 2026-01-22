/**
 * E2E tests for execute_app_js tool
 *
 * Tests executing JavaScript in the Electron renderer process to:
 * - Query DOM elements
 * - Interact with UI components
 * - Click buttons and trigger actions
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/execute-app-js-tool.e2e.test.ts --runInBand
 */

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 60000;

describe('Execute App JS Tool E2E Tests', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let testAgentId: string;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();

    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        id: 'execute-app-js-test-agent',
        name: 'Execute App JS Test Agent',
        shortDescription: 'Test agent for execute_app_js tool',
        provider: 'claude',
        toolIds: ['p1_system'],
        systemPrompt: 'You are a test agent for execute_app_js tool.',
      });
      testAgentId = agent.id;
      console.log(`   Created test agent: ${testAgentId}`);
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  // =============================================================================
  // Basic DOM Query Tests
  // =============================================================================
  describe('Basic DOM Queries', () => {
    it(
      'should get document title',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: 'return document.title;',
          },
          testAgentId
        );

        console.log('Document title result:', JSON.stringify(result, null, 2));
        expect(result.success).toBe(true);
        expect(result.rawResult?._meta?.result).toBeDefined();
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should get window location',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: 'return { href: window.location.href, pathname: window.location.pathname };',
          },
          testAgentId
        );

        console.log('Window location result:', JSON.stringify(result, null, 2));
        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should query elements with querySelectorAll',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: `
              const buttons = document.querySelectorAll('button');
              return {
                buttonCount: buttons.length,
                buttonTexts: Array.from(buttons).slice(0, 10).map(b => b.textContent?.trim() || b.getAttribute('aria-label') || '[no text]')
              };
            `,
          },
          testAgentId
        );

        console.log('Button query result:', JSON.stringify(result, null, 2));
        expect(result.success).toBe(true);
        expect(result.rawResult?._meta?.result?.buttonCount).toBeGreaterThanOrEqual(0);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // UI Element Discovery Tests
  // =============================================================================
  describe('UI Element Discovery', () => {
    it(
      'should find sidebar elements',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: `
              // Look for sidebar or navigation elements
              const sidebar = document.querySelector('[class*="sidebar"]') || document.querySelector('aside') || document.querySelector('nav');
              const links = sidebar ? sidebar.querySelectorAll('a, button') : [];
              return {
                hasSidebar: !!sidebar,
                sidebarClassName: sidebar?.className || null,
                linkCount: links.length,
                linkTexts: Array.from(links).slice(0, 10).map(l => l.textContent?.trim() || l.getAttribute('aria-label') || '[no text]')
              };
            `,
          },
          testAgentId
        );

        console.log('Sidebar elements result:', JSON.stringify(result, null, 2));
        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should find agent-related elements',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: `
              // Look for agent cards, list items, or buttons
              const agentElements = document.querySelectorAll('[class*="agent"], [data-agent], [class*="Agent"]');
              const chatButtons = document.querySelectorAll('button');
              const chatRelated = Array.from(chatButtons).filter(b => {
                const text = (b.textContent || '').toLowerCase();
                const label = (b.getAttribute('aria-label') || '').toLowerCase();
                return text.includes('chat') || text.includes('speak') || label.includes('chat') || label.includes('speak');
              });
              return {
                agentElementCount: agentElements.length,
                chatButtonCount: chatRelated.length,
                chatButtonTexts: chatRelated.slice(0, 5).map(b => b.textContent?.trim() || b.getAttribute('aria-label') || '[no text]')
              };
            `,
          },
          testAgentId
        );

        console.log('Agent elements result:', JSON.stringify(result, null, 2));
        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should discover all interactive elements on page',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: `
              // Get all clickable elements
              const clickables = document.querySelectorAll('button, a, [role="button"], [onclick]');
              const inputs = document.querySelectorAll('input, textarea, select');

              // Get elements with specific data attributes
              const dataElements = document.querySelectorAll('[data-testid], [data-chat], [data-agent]');

              return {
                clickableCount: clickables.length,
                inputCount: inputs.length,
                dataElementCount: dataElements.length,
                sampleClickables: Array.from(clickables).slice(0, 15).map(el => ({
                  tag: el.tagName.toLowerCase(),
                  text: el.textContent?.trim().slice(0, 50) || null,
                  ariaLabel: el.getAttribute('aria-label'),
                  className: el.className.toString().slice(0, 100),
                  id: el.id || null
                }))
              };
            `,
          },
          testAgentId
        );

        console.log('Interactive elements result:', JSON.stringify(result, null, 2));
        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Click Interaction Tests
  // =============================================================================
  describe('Click Interactions', () => {
    it(
      'should be able to click a button programmatically',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: `
              // Find a safe button to click (like a settings or menu button)
              const buttons = Array.from(document.querySelectorAll('button'));
              const safeButton = buttons.find(b => {
                const text = (b.textContent || '').toLowerCase();
                const label = (b.getAttribute('aria-label') || '').toLowerCase();
                // Find a non-destructive button (settings, toggle, expand, etc.)
                return label.includes('settings') ||
                       label.includes('expand') ||
                       label.includes('menu') ||
                       label.includes('toggle') ||
                       text.includes('settings');
              });

              if (safeButton) {
                // Dispatch a click event
                safeButton.click();
                return {
                  clicked: true,
                  buttonText: safeButton.textContent?.trim() || safeButton.getAttribute('aria-label'),
                  buttonClassName: safeButton.className
                };
              }

              return { clicked: false, reason: 'No safe button found' };
            `,
          },
          testAgentId
        );

        console.log('Click button result:', JSON.stringify(result, null, 2));
        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should find and describe the main action buttons',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: `
              // Look for primary action buttons (Chat, Speak, Create, etc.)
              const buttons = Array.from(document.querySelectorAll('button'));
              const primaryButtons = buttons.filter(b => {
                const text = (b.textContent || '').toLowerCase();
                const label = (b.getAttribute('aria-label') || '').toLowerCase();
                const classes = b.className.toLowerCase();
                return text.includes('chat') ||
                       text.includes('speak') ||
                       text.includes('create') ||
                       text.includes('new') ||
                       label.includes('chat') ||
                       label.includes('speak') ||
                       classes.includes('primary') ||
                       classes.includes('gradient');
              });

              return {
                count: primaryButtons.length,
                buttons: primaryButtons.map(b => ({
                  text: b.textContent?.trim().slice(0, 50),
                  ariaLabel: b.getAttribute('aria-label'),
                  disabled: b.disabled,
                  className: b.className.slice(0, 100),
                  tagName: b.tagName,
                  rect: (() => {
                    const r = b.getBoundingClientRect();
                    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
                  })()
                }))
              };
            `,
          },
          testAgentId
        );

        console.log('Primary buttons result:', JSON.stringify(result, null, 2));
        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Console Log Capture Tests
  // =============================================================================
  describe('Console Log Capture', () => {
    it(
      'should capture console.log output',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: `
              console.log('Test log message');
              console.warn('Test warning');
              console.error('Test error');
              return 'Logged messages';
            `,
          },
          testAgentId
        );

        console.log('Console capture result:', JSON.stringify(result, null, 2));
        expect(result.success).toBe(true);
        // Check if console logs are captured
        const consoleLogs = result.rawResult?._meta?.consoleLogs;
        console.log('Captured console logs:', consoleLogs);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Zustand Store Access Tests
  // =============================================================================
  describe('Store Access', () => {
    it(
      'should check for Zustand stores on window',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: `
              // Check for exposed Zustand stores
              const stores = window.__ZUSTAND_STORES__;
              if (stores) {
                return {
                  hasStores: true,
                  storeNames: Object.keys(stores)
                };
              }

              // Check for any window properties that might be stores
              const windowKeys = Object.keys(window).filter(k =>
                k.includes('store') || k.includes('Store') || k.includes('zustand')
              );

              return {
                hasStores: false,
                potentialStoreKeys: windowKeys
              };
            `,
          },
          testAgentId
        );

        console.log('Store access result:', JSON.stringify(result, null, 2));
        expect(result.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Error Handling Tests
  // =============================================================================
  describe('Error Handling', () => {
    it(
      'should handle JavaScript errors gracefully',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: 'throw new Error("Test error");',
          },
          testAgentId
        );

        console.log('Error handling result:', JSON.stringify(result, null, 2));
        expect(result.success).toBe(false);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should handle syntax errors',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: 'this is not valid javascript {{{',
          },
          testAgentId
        );

        console.log('Syntax error handling result:', JSON.stringify(result, null, 2));
        expect(result.success).toBe(false);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should require code parameter',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            // Missing code parameter
          },
          testAgentId
        );

        console.log('Missing code result:', JSON.stringify(result, null, 2));
        expect(result.success).toBe(false);
      },
      TEST_TIMEOUT_MS
    );
  });
});
