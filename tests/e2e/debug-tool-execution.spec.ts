import { test, expect } from '@playwright/test';

test('debug tool execution refactor', async ({ page }) => {
  console.log('[DEBUG] Starting tool execution debug test...');
  
  // Listen for all network requests
  const requests: string[] = [];
  page.on('request', request => {
    requests.push(`${request.method()} ${request.url()}`);
    console.log(`[NETWORK] ${request.method()} ${request.url()}`);
  });
  
  // Listen for console logs
  page.on('console', msg => {
    const text = msg.text();
    if (text.includes('sendMessage') || text.includes('CHAT-INPUT') || text.includes('API') || text.includes('Error')) {
      console.log(`[BROWSER] ${text}`);
    }
  });

  // Navigate to app
  await page.goto('http://localhost:5173');
  await page.waitForSelector('text=Good morning', { timeout: 10000 });
  
  // Find and click the message input
  const messageInput = page.locator('input[type="text"]').first();
  await messageInput.click();
  
  // Type a simple message
  await messageInput.fill('hello test');
  console.log('[DEBUG] Typed message in input');
  
  // Click send button
  const sendButton = page.locator('button').filter({ hasText: /send|arrow/i }).first();
  await sendButton.click();
  console.log('[DEBUG] Clicked send button');
  
  // Wait a bit to see what happens
  await page.waitForTimeout(5000);
  
  // Check what network requests were made
  console.log('\n[DEBUG] Network requests made:');
  requests.forEach((req, i) => console.log(`  ${i + 1}. ${req}`));
  
  // Take screenshot
  await page.screenshot({ path: 'debug-tool-execution.png', fullPage: true });
  
  // Check for any visible error messages
  const bodyText = await page.textContent('body');
  if (bodyText?.includes('Error') || bodyText?.includes('failed')) {
    console.log('[DEBUG] Found error text:', bodyText.substring(0, 200));
  }
  
  // Test passes if we made any API calls
  const apiCalls = requests.filter(req => req.includes('localhost:808'));
  console.log(`[DEBUG] API calls made: ${apiCalls.length}`);
  
  expect(apiCalls.length).toBeGreaterThan(0);
});