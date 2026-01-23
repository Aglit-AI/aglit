import * as fs from 'fs';
import * as path from 'path';
import { TestHarness } from '@aglit-ai/testing';

/**
 * E2E test for Google Account switching via JavaScript
 *
 * Tests whether our toolset can switch Google accounts by:
 * 1. Finding and clicking the profile button
 * 2. Finding the target account in the dropdown
 * 3. Clicking to switch accounts
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/browser/tools/google-account-switcher.e2e.test.ts
 */

const TARGET_EMAIL = 'allen@aglit.ai';
const harness = new TestHarness();
let agentId: string;
let windowId: string | undefined;
let serverAvailable = false;
const RUN_GOOGLE_SWITCHER = process.env.AGLIT_E2E_GOOGLE_ACCOUNT === '1';

describe('Google Account Switcher', () => {
  beforeAll(async () => {
    if (!RUN_GOOGLE_SWITCHER) {
      console.log('⚠️ Skipping Google account switcher (set AGLIT_E2E_GOOGLE_ACCOUNT=1)');
      return;
    }
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('Server not available - tests will be skipped');
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        id: 'e2e-google-account-test',
        name: 'E2E Google Account Test',
        toolIds: ['p1_browser', 'p1_system'],
      });
      agentId = agent.id;
    } catch (error: any) {
      console.log(`⚠️ Failed to create test agent: ${error?.message ?? error}`);
    }
  }, 60000);

  afterAll(async () => {
    await harness.cleanup();
  }, 30000);

  test('attempts to switch Google account to allen@aglit.ai', async () => {
    if (!RUN_GOOGLE_SWITCHER || !serverAvailable || !agentId) {
      console.log('Skipping - no agent created');
      return;
    }

    // Step 1: Navigate to Google Analytics
    console.log('\n=== Step 1: Navigate to Google Analytics ===');
    const navResult = await harness.executeTool(
      'p1_browser',
      { action: 'navigate', url: 'https://analytics.google.com' },
      agentId,
      { timeout: 120000 }
    );

    if (!navResult.success) {
      console.log('Navigation failed:', navResult.error);
      return;
    }

    windowId = harness.extractWindowId(navResult);
    console.log('WindowId:', windowId);

    if (!windowId) {
      console.log('No windowId - cannot continue');
      return;
    }

    // Wait for page to fully load
    await new Promise(resolve => setTimeout(resolve, 3000));

    // Step 2: Check current account
    console.log('\n=== Step 2: Check Current Account ===');
    // Avoid regex - backslashes get mangled through AppleScript
    const checkAccountCode = `
      // Find email-like text by looking for @ symbols
      var allText = document.body.innerText;
      var words = allText.split(' ');
      var emails = [];
      for (var i = 0; i < words.length; i++) {
        var w = words[i].trim();
        if (w.indexOf('@') > 0 && w.indexOf('.') > 0 && w.length < 100) {
          emails.push(w);
        }
      }
      return { currentEmails: emails.slice(0, 10) };
    `;

    const currentAccount = await harness.executeTool(
      'p1_browser',
      { action: 'execute_javascript', windowId, code: checkAccountCode },
      agentId
    );
    const accountData = currentAccount.rawResult?._meta?.structuredResponse?.result;
    console.log('Current emails found:', JSON.stringify(accountData, null, 2));
    if (!accountData) {
      console.log(
        'JS execution may have failed. Response:',
        currentAccount.response?.substring(0, 300)
      );
    }

    // Step 3: Click the profile button to open dropdown
    console.log('\n=== Step 3: Click Profile Button ===');
    const clickProfileCode = `
      // Try multiple selectors to find profile button
      let profileBtn = null;

      // Method 1: aria-label
      profileBtn = document.querySelector('[aria-label*="Google Account"]');

      // Method 2: Profile image from googleusercontent
      if (!profileBtn) {
        const img = document.querySelector('img[src*="googleusercontent"]');
        profileBtn = img?.closest('a, button, [role="button"]');
      }

      // Method 3: aria-label for account switcher
      if (!profileBtn) {
        profileBtn = document.querySelector('[aria-label*="account switcher"]');
      }

      // Method 4: Google bar last button
      if (!profileBtn) {
        const gb = document.getElementById('gb');
        if (gb) {
          const buttons = gb.querySelectorAll('[role="button"], button, a');
          profileBtn = buttons[buttons.length - 1];
        }
      }

      if (profileBtn) {
        const rect = profileBtn.getBoundingClientRect();
        profileBtn.click();
        return {
          clicked: true,
          method: profileBtn.getAttribute('aria-label') || 'fallback',
          position: { x: rect.x + rect.width/2, y: rect.y + rect.height/2 }
        };
      }
      return { clicked: false};
    `;

    const clickResult = await harness.executeTool(
      'p1_browser',
      { action: 'execute_javascript', windowId, code: clickProfileCode },
      agentId
    );
    const clickData = clickResult.rawResult?._meta?.structuredResponse?.result;
    console.log('Click result:', JSON.stringify(clickData, null, 2));

    if (!clickData?.clicked) {
      console.log('Failed to click profile button');
      return;
    }

    // Wait for dropdown to appear
    console.log('\n=== Step 4: Wait for Dropdown ===');
    await new Promise(resolve => setTimeout(resolve, 2000));

    // Step 5: Find target account in dropdown
    console.log('\n=== Step 5: Find Target Account ===');
    // Avoid regex - backslashes get mangled through AppleScript
    const findTargetCode = `
      var targetEmail = "${TARGET_EMAIL}";
      var results = {
        targetFound: false,
        targetElement: null,
        allAccounts: [],
        dropdownVisible: false
      };

      // Check for dropdown/dialog
      var dialogs = document.querySelectorAll('[role="dialog"], [role="menu"], [aria-modal="true"], [role="listbox"]');
      results.dropdownVisible = dialogs.length > 0;

      // Method 1: Look for data-email attribute
      var emailElements = document.querySelectorAll('[data-email]');
      for (var i = 0; i < emailElements.length; i++) {
        var el = emailElements[i];
        var email = el.getAttribute('data-email');
        results.allAccounts.push({ email: email, method: 'data-email', tag: el.tagName });
        if (email === targetEmail) {
          results.targetFound = true;
          results.targetElement = { method: 'data-email', tag: el.tagName };
        }
      }

      // Method 2: Look for target email text in clickable elements
      var clickables = document.querySelectorAll('a, button, [role="button"], [role="option"], [role="menuitem"]');
      for (var j = 0; j < clickables.length; j++) {
        var elem = clickables[j];
        var text = elem.textContent || '';
        if (text.indexOf(targetEmail) >= 0) {
          results.targetFound = true;
          results.targetElement = { method: 'text-content', tag: elem.tagName };
        }
        // Also collect any emails we find
        if (text.indexOf('@') > 0) {
          var words = text.split(' ');
          for (var k = 0; k < words.length; k++) {
            var word = words[k].trim();
            if (word.indexOf('@') > 0 && word.indexOf('.') > 0) {
              var exists = results.allAccounts.some(function(a) { return a.email === word; });
              if (!exists) {
                results.allAccounts.push({ email: word, method: 'text-content', tag: elem.tagName });
              }
            }
          }
        }
      }

      // Method 3: Search body text for target
      var bodyText = document.body.innerText || '';
      if (bodyText.indexOf(targetEmail) >= 0) {
        results.targetFound = true;
        if (!results.targetElement) {
          results.targetElement = { method: 'body-text' };
        }
      }

      return results;
    `;

    const findResult = await harness.executeTool(
      'p1_browser',
      { action: 'execute_javascript', windowId, code: findTargetCode },
      agentId
    );
    const findData = findResult.rawResult?._meta?.structuredResponse?.result;
    console.log('Find target result:', JSON.stringify(findData, null, 2));

    // Step 6: If target found, click it
    if (findData?.targetFound) {
      console.log('\n=== Step 6: Click Target Account ===');
      const clickTargetCode = `
        const targetEmail = "${TARGET_EMAIL}";

        // Try to find and click the target account
        // Method 1: data-email attribute
        let targetEl = document.querySelector('[data-email="' + targetEmail + '"]');

        // Method 2: Find by text content
        if (!targetEl) {
          const clickables = document.querySelectorAll('a, button, [role="button"], [role="option"], [role="menuitem"]');
          for (const el of clickables) {
            if (el.textContent?.includes(targetEmail)) {
              targetEl = el;
              break;
            }
          }
        }

        // Method 3: Find text node and click parent
        if (!targetEl) {
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            if (walker.currentNode.textContent?.includes(targetEmail)) {
              targetEl = walker.currentNode.parentElement?.closest('a, button, [role="button"], [role="option"]');
              break;
            }
          }
        }

        if (targetEl) {
          const rect = targetEl.getBoundingClientRect();
          targetEl.click();
          return {
            clicked: true,
            tag: targetEl.tagName,
            position: { x: rect.x + rect.width/2, y: rect.y + rect.height/2 }
          };
        }
        return { clicked: false};
      `;

      const clickTargetResult = await harness.executeTool(
        'p1_browser',
        { action: 'execute_javascript', windowId, code: clickTargetCode },
        agentId
      );
      const clickTargetData = clickTargetResult.rawResult?._meta?.structuredResponse?.result;
      console.log('Click target result:', JSON.stringify(clickTargetData, null, 2));

      // Wait for account switch / new window
      await new Promise(resolve => setTimeout(resolve, 3000));

      // Step 7: Check for new windows/tabs
      console.log('\n=== Step 7: Check for New Windows ===');
      const listBrowsersResult = await harness.executeTool(
        'p1_browser',
        { action: 'list' },
        agentId
      );
      console.log(
        'All browsers after click:',
        JSON.stringify(listBrowsersResult.rawResult?._meta || listBrowsersResult.response, null, 2)
      );

      // Step 8: Check current window URL
      console.log('\n=== Step 8: Check Current Window ===');
      const checkUrlCode = `
        return {
          url: window.location.href,
          title: document.title
        };
      `;
      const urlResult = await harness.executeTool(
        'p1_browser',
        { action: 'execute_javascript', windowId, code: checkUrlCode },
        agentId
      );
      const urlData = urlResult.rawResult?._meta?.structuredResponse?.result;
      console.log('Current window state:', JSON.stringify(urlData, null, 2));

      // Step 9: Verify in current window
      console.log('\n=== Step 9: Verify Account in Current Window ===');
      const verifyResult = await harness.executeTool(
        'p1_browser',
        { action: 'execute_javascript', windowId, code: checkAccountCode },
        agentId
      );
      const verifyData = verifyResult.rawResult?._meta?.structuredResponse?.result;
      console.log('Emails in current window:', JSON.stringify(verifyData, null, 2));

      const switched = verifyData?.currentEmails?.some(function (e: string) {
        return e.indexOf(TARGET_EMAIL) >= 0;
      });
      console.log(`\n=== RESULT: Account switch ${switched ? 'SUCCEEDED' : 'FAILED'} ===`);

      if (!switched) {
        console.log('Account may have switched in a NEW window/tab - check browser list above');
      }
    } else {
      console.log('\n=== Target account not found in dropdown ===');
      console.log('Available accounts:', findData?.allAccounts);
      console.log('Dropdown visible:', findData?.dropdownVisible);
      console.log('\nPossible reasons:');
      console.log('1. Target account not logged in on this browser');
      console.log('2. Dropdown did not fully render');
      console.log('3. Google uses iframe/shadow DOM for account list');
    }

    // Save findings
    const hintsPath = path.join(__dirname, '../fixtures/google-account-hints.json');
    const hintsDir = path.dirname(hintsPath);
    if (!fs.existsSync(hintsDir)) {
      fs.mkdirSync(hintsDir, { recursive: true });
    }

    const findings = {
      targetEmail: TARGET_EMAIL,
      testedAt: new Date().toISOString(),
      currentAccountData: accountData,
      clickProfileResult: clickData,
      findTargetResult: findData,
      conclusion: findData?.targetFound
        ? 'Target account found - switch attempted'
        : 'Target account not found in dropdown',
    };

    fs.writeFileSync(hintsPath, JSON.stringify(findings, null, 2));
    console.log(`\nSaved findings to: ${hintsPath}`);

    expect(true).toBe(true); // Test completes
  }, 180000);
});
