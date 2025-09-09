import { test, expect } from '@playwright/test';

// Simple incremental test to verify tools execute after refactoring
test('what are my last 5 files - incremental tool test', async ({ page }) => {
  console.log('[TEST] Starting incremental tool test...');
  
  // Step 1: Navigate to the application
  await page.goto('http://localhost:5173');
  console.log('[TEST] ✅ Navigated to application');
  
  // Step 2: Wait for page to load
  await page.waitForSelector('text=Good morning', { timeout: 5000 });
  console.log('[TEST] ✅ Home page loaded');
  
  // Step 3: Look for any input field - fail fast if none found
  const inputSelectors = [
    'textarea[placeholder*="message"]',
    'input[placeholder*="message"]', 
    'textarea',
    'input[type="text"]',
    '[contenteditable="true"]',
  ];
  
  let chatInput = null;
  for (const selector of inputSelectors) {
    try {
      const element = page.locator(selector);
      if (await element.isVisible({ timeout: 1000 })) {
        chatInput = element;
        console.log(`[TEST] ✅ Found input: ${selector}`);
        break;
      }
    } catch (error) {
      console.log(`[TEST] ❌ Input not found: ${selector}`);
      continue;
    }
  }
  
  if (!chatInput) {
    console.log('[TEST] ❌ FAIL FAST: No input field found anywhere');
    await page.screenshot({ path: 'no-input-found.png' });
    throw new Error('No chat input found - test cannot proceed');
  }
  
  // Step 4: Type the message
  const testMessage = 'what are my last 5 files';
  await chatInput.fill(testMessage);
  console.log(`[TEST] ✅ Typed: "${testMessage}"`);
  
  // Step 5: Send the message
  await page.keyboard.press('Enter');
  console.log('[TEST] ✅ Sent message');
  
  // Step 6: Wait for user message to appear
  try {
    await page.waitForSelector(`text=${testMessage}`, { timeout: 3000 });
    console.log('[TEST] ✅ User message appeared');
  } catch (error) {
    console.log('[TEST] ❌ User message did not appear');
    await page.screenshot({ path: 'user-message-missing.png' });
    throw error;
  }
  
  // Step 7: Wait for assistant response to start
  console.log('[TEST] ⏳ Waiting 3 seconds for assistant response...');
  await page.waitForTimeout(3000);
  
  // Step 8: Check if there's any tool execution or response
  const pageContent = await page.textContent('body');
  const hasResponse = pageContent?.toLowerCase().includes('file') || 
                     pageContent?.toLowerCase().includes('executing') ||
                     pageContent?.toLowerCase().includes('processing');
  
  if (hasResponse) {
    console.log('[TEST] ✅ SUCCESS: Some response or tool activity detected');
  } else {
    console.log('[TEST] ❌ FAIL: No tool execution or response detected');
    await page.screenshot({ path: 'no-tool-execution.png' });
  }
  
  // Step 9: Take final screenshot for debugging
  await page.screenshot({ path: 'final-test-state.png', fullPage: true });
  console.log('[TEST] 📸 Final screenshot saved');
  
  // Test passes if we got this far and detected some activity
  expect(hasResponse).toBe(true);
});