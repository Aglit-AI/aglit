import { test, expect } from '@playwright/test';

test('auto-continuation works without duplicates', async ({ page }) => {
  console.log('[TEST] Starting auto-continuation test...');
  
  // Navigate to app
  await page.goto('http://localhost:5173');
  await page.waitForSelector('text=Good morning', { timeout: 10000 });
  
  // Find and type in message input
  const messageInput = page.locator('input[type="text"]').first();
  await messageInput.click();
  await messageInput.fill('test message');
  
  // Click send button
  const sendButton = page.locator('button').filter({ hasText: /send|arrow/i }).first();
  await sendButton.click();
  
  // Wait for messages to appear
  await page.waitForTimeout(3000);
  
  // Count how many "test message" instances appear
  const userMessages = await page.locator('text=test message').count();
  
  console.log(`[TEST] Found ${userMessages} instances of user message`);
  
  // Should only be 1 instance, not 2
  expect(userMessages).toBe(1);
  
  // Check if AI responded
  const hasAiResponse = await page.locator('[data-testid="message"]').count() > 1;
  console.log(`[TEST] AI responded: ${hasAiResponse}`);
  
  expect(hasAiResponse).toBe(true);
});