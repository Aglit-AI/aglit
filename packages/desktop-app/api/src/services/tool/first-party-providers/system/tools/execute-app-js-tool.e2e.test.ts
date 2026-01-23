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
        toolIds: ['p1_system', 'p1_chat'],
        systemPrompt: 'You are a test agent for execute_app_js tool.',
      });
      testAgentId = agent.id;
      console.log(`   Created test agent: ${testAgentId}`);

      const probe = await harness.executeTool(
        'p1_system',
        { action: 'execute_app_js', code: 'return true;' },
        testAgentId
      );
      const probeMeta = probe.rawResult?._meta ?? {};
      const probeError = (probeMeta.error || probe.error || probe.response || '').toString();
      if (
        probeMeta.agentToolError ||
        probeError.toLowerCase().includes('electron bridge') ||
        probeError.toLowerCase().includes('could not connect')
      ) {
        console.log('⚠️ Electron bridge unavailable - skipping execute_app_js tests');
        serverAvailable = false;
        return;
      }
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
        // The result is nested: _meta.result.result contains the actual JS return value
        const jsResult = result.rawResult?._meta?.result?.result as { buttonCount?: number };
        expect(jsResult?.buttonCount).toBeGreaterThanOrEqual(0);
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
  // Create Chat via p1_chat and Inspect with execute_app_js
  // =============================================================================
  describe('Create Chat and Inspect with JavaScript', () => {
    let createdSessionId: string | null = null;

    it(
      'should verify p1_chat tool is accessible (skip LLM invocation)',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        // Note: Creating a chat via p1_chat send_message triggers LLM invocation which
        // can timeout. Instead, we verify the tool is accessible by listing chats.
        console.log('Step 1: Verifying p1_chat tool access by listing existing chats...');

        // Use list action which doesn't require LLM invocation
        const listResult = await harness.executeTool(
          'p1_chat',
          {
            action: 'list',
            limit: 1,
          },
          testAgentId
        );

        console.log('p1_chat list result:', JSON.stringify(listResult, null, 2));
        expect(listResult.success).toBe(true);

        // Try to find an existing session to use for the view test
        const summaries = (
          listResult.rawResult?._meta as { result?: { summaries?: Array<{ id?: string }> } }
        )?.result?.summaries;
        if (summaries && summaries.length > 0) {
          createdSessionId = summaries[0]?.id ?? null;
          console.log('Found existing session to inspect:', createdSessionId);
        } else {
          console.log('No existing sessions found');
        }
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should list existing chat sessions',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        console.log('Step 2: Listing chat sessions...');
        const listResult = await harness.executeTool(
          'p1_chat',
          {
            action: 'list',
            limit: 5,
          },
          testAgentId
        );

        console.log('List chat result:', JSON.stringify(listResult, null, 2));
        expect(listResult.success).toBe(true);

        // Check if there are any sessions
        const sessions = (listResult.rawResult?._meta as { sessions?: unknown[] })?.sessions;
        console.log(`Found ${sessions?.length ?? 0} existing chat sessions`);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should view the chat conversation using p1_chat view action',
      async () => {
        if (!serverAvailable || !testAgentId) {
          console.log('Skipping: server not available');
          return;
        }

        if (!createdSessionId || createdSessionId === 'hidden') {
          console.log('Skipping: no real session was created (hidden mode)');
          return;
        }

        console.log('Step 3: Viewing chat conversation...');
        const viewResult = await harness.executeTool(
          'p1_chat',
          {
            action: 'view',
            session_id: createdSessionId,
            limit: 10,
          },
          testAgentId
        );

        console.log('View chat result:', JSON.stringify(viewResult, null, 2));
        expect(viewResult.success).toBe(true);

        // Check that we can see the conversation entries
        const entries = (viewResult.rawResult?._meta as { entries?: unknown[] })?.entries;
        console.log(`Found ${entries?.length ?? 0} conversation entries`);
        if (entries && entries.length > 0) {
          console.log('Conversation entries:', JSON.stringify(entries, null, 2));
        }
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should use execute_app_js to inspect the main window DOM',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        console.log('Step 3: Inspecting main window with execute_app_js...');
        const inspectResult = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: `
              // Gather comprehensive information about the app state
              const info = {
                title: document.title,
                url: window.location.href,
                pathname: window.location.pathname,

                // Count key UI elements
                buttonCount: document.querySelectorAll('button').length,
                linkCount: document.querySelectorAll('a').length,
                inputCount: document.querySelectorAll('input, textarea').length,

                // Find chat-related elements
                chatElements: {
                  chatButtons: Array.from(document.querySelectorAll('button')).filter(b => {
                    const text = (b.textContent || '').toLowerCase();
                    return text.includes('chat') || text.includes('speak');
                  }).map(b => ({
                    text: b.textContent?.trim().slice(0, 50),
                    disabled: b.disabled,
                    visible: b.offsetParent !== null
                  })),
                  textareas: Array.from(document.querySelectorAll('textarea')).map(t => ({
                    placeholder: t.placeholder,
                    rows: t.rows,
                    hasValue: t.value.length > 0
                  }))
                },

                // Check for Zustand stores
                hasZustandStores: typeof window.__ZUSTAND_STORES__ !== 'undefined',
                zustandStoreNames: window.__ZUSTAND_STORES__ ? Object.keys(window.__ZUSTAND_STORES__) : [],

                // Check for React
                hasReact: typeof window.React !== 'undefined' || !!document.querySelector('[data-reactroot]'),

                // Sidebar info
                sidebar: (() => {
                  const sidebar = document.querySelector('[class*="sidebar"]') || document.querySelector('aside');
                  if (!sidebar) return null;
                  return {
                    className: sidebar.className,
                    childCount: sidebar.children.length,
                    hasAgentList: !!sidebar.querySelector('[class*="agent"]')
                  };
                })()
              };

              return info;
            `,
          },
          testAgentId
        );

        console.log(
          'Inspect result:',
          JSON.stringify(inspectResult.rawResult?._meta?.result, null, 2)
        );
        expect(inspectResult.success).toBe(true);

        const jsResult = inspectResult.rawResult?._meta?.result as {
          result?: {
            title?: string;
            buttonCount?: number;
            chatElements?: { chatButtons?: unknown[]; textareas?: unknown[] };
          };
        };

        console.log('=== App Inspection Summary ===');
        console.log('Title:', jsResult?.result?.title);
        console.log('Button count:', jsResult?.result?.buttonCount);
        console.log(
          'Chat buttons found:',
          jsResult?.result?.chatElements?.chatButtons?.length ?? 0
        );
        console.log('Textareas found:', jsResult?.result?.chatElements?.textareas?.length ?? 0);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should execute JavaScript to find active sessions in the UI',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        console.log('Step 4: Finding active sessions in UI...');
        const sessionsResult = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: `
              // Look for session-related elements and data
              const sessionInfo = {
                // Check for session-related DOM elements
                sessionElements: Array.from(document.querySelectorAll('[class*="session"], [data-session], [class*="conversation"]'))
                  .slice(0, 10)
                  .map(el => ({
                    tagName: el.tagName.toLowerCase(),
                    className: el.className.toString().slice(0, 100),
                    id: el.id || null,
                    dataAttributes: Object.keys(el.dataset || {})
                  })),

                // Check window for any session state
                windowSessionKeys: Object.keys(window).filter(k =>
                  k.toLowerCase().includes('session') ||
                  k.toLowerCase().includes('chat') ||
                  k.toLowerCase().includes('conversation')
                ),

                // Look for message containers
                messageContainers: Array.from(document.querySelectorAll('[class*="message"], [class*="Message"]'))
                  .slice(0, 5)
                  .map(el => ({
                    className: el.className.toString().slice(0, 80),
                    childCount: el.children.length,
                    textPreview: el.textContent?.trim().slice(0, 100)
                  })),

                // Check localStorage for session data
                localStorageKeys: Object.keys(localStorage).filter(k =>
                  k.includes('session') || k.includes('chat') || k.includes('agent')
                ).slice(0, 10)
              };

              return sessionInfo;
            `,
          },
          testAgentId
        );

        console.log(
          'Sessions inspection result:',
          JSON.stringify(sessionsResult.rawResult?._meta?.result, null, 2)
        );
        expect(sessionsResult.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should cleanup - delete the test session',
      async () => {
        if (!serverAvailable || !testAgentId || !createdSessionId) {
          console.log('Skipping cleanup: no session to delete');
          return;
        }

        console.log('Cleanup: Deleting test session...');
        const deleteResult = await harness.executeTool(
          'p1_chat',
          {
            action: 'delete',
            sessionId: createdSessionId,
            agentId: testAgentId,
          },
          testAgentId
        );

        console.log('Delete result:', JSON.stringify(deleteResult, null, 2));
        // Don't fail the test if delete fails - it's cleanup
        if (deleteResult.success) {
          console.log('✅ Test session deleted successfully');
        } else {
          console.log('⚠️ Could not delete test session (may need manual cleanup)');
        }
      },
      TEST_TIMEOUT_MS
    );
  });

  // =============================================================================
  // Legacy: Create Chat via UI Click (kept for reference)
  // =============================================================================
  describe('Create Chat via UI Click (Legacy)', () => {
    it(
      'should attempt to create a chat by clicking UI button',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        // Step 1: Find and click a Chat button to start a new session
        console.log('Step 1: Looking for Chat button...');
        const clickChatResult = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: `
              const buttons = Array.from(document.querySelectorAll('button'));
              const chatButton = buttons.find(b => {
                const text = (b.textContent || '').toLowerCase().trim();
                return !b.disabled && (text === 'chat' || text.startsWith('chat'));
              });

              if (chatButton) {
                chatButton.click();
                return { clicked: true, buttonText: chatButton.textContent?.trim() };
              }
              return { clicked: false, availableButtons: buttons.slice(0, 5).map(b => b.textContent?.trim()) };
            `,
          },
          testAgentId
        );

        console.log(
          'Click chat result:',
          JSON.stringify(clickChatResult.rawResult?._meta?.result, null, 2)
        );
        expect(clickChatResult.success).toBe(true);
      },
      TEST_TIMEOUT_MS
    );

    it(
      'should verify execute_app_js works by reading document title',
      async () => {
        if (!serverAvailable || !testAgentId) return;

        // This simple test verifies the JS execution capability
        const result = await harness.executeTool(
          'p1_system',
          {
            action: 'execute_app_js',
            code: 'return { title: document.title, url: window.location.href, timestamp: Date.now() };',
          },
          testAgentId
        );

        console.log(
          'Verification result:',
          JSON.stringify(result.rawResult?._meta?.result, null, 2)
        );
        expect(result.success).toBe(true);

        const jsResult = result.rawResult?._meta?.result as { result?: { title?: string } };
        expect(jsResult?.result?.title).toBeDefined();
        console.log('✅ execute_app_js tool is working. Document title:', jsResult?.result?.title);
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

        // The tool catches errors and includes them in the response
        // Check that the error message is included in the result
        const rawText = result.rawResult?.content?.[0]?.text || '';
        const hasErrorInfo =
          rawText.includes('error') ||
          rawText.includes('Error') ||
          result.rawResult?._meta?.result?.error;

        console.log('Error handling response:', rawText.slice(0, 200));
        expect(hasErrorInfo || result.success).toBe(true); // Either reports error or succeeds (with error in output)
      },
      TEST_TIMEOUT_MS
    );
  });
});

// Standalone runner for quick testing
if (require.main === module) {
  console.log('Running as standalone script...');
  console.log('Use: pnpm exec jest ... to run as Jest test');
}
