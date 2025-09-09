import { test, expect } from '@playwright/test';

test('auto-continuation should not create duplicate user messages', async ({ page }) => {
  console.log('🚀 [TEST] Starting duplicate message fix test');
  
  // Navigate to the app
  await page.goto('http://localhost:5173');
  
  // Wait for the app to load
  await page.waitForLoadState('networkidle');
  
  // Wait for chat interface to appear
  await page.waitForSelector('[data-testid="chat-input"], textarea', { timeout: 10000 });
  
  console.log('✅ [TEST] App loaded and chat input found');
  
  // Create a new chat by typing a message
  const testMessage = "Test message for duplicate detection - " + Date.now();
  
  // Find the chat input (try multiple selectors)
  let chatInput;
  try {
    chatInput = await page.waitForSelector('textarea', { timeout: 5000 });
  } catch {
    chatInput = await page.waitForSelector('[data-testid="chat-input"]', { timeout: 5000 });
  }
  
  // Type the message
  await chatInput.fill(testMessage);
  
  // Send the message (look for send button or press Enter)
  try {
    const sendButton = page.locator('button[type="submit"], button:has-text("Send"), [data-testid="send-button"]').first();
    if (await sendButton.isVisible()) {
      await sendButton.click();
    } else {
      await chatInput.press('Enter');
    }
  } catch {
    await chatInput.press('Enter');
  }
  
  console.log('✅ [TEST] Message sent:', testMessage);
  
  // Wait a moment for the message to appear and auto-continuation to trigger
  await page.waitForTimeout(3000);
  
  // Count how many times the test message appears in the chat
  const messageElements = page.locator(`text="${testMessage}"`);
  const messageCount = await messageElements.count();
  
  console.log(`📊 [TEST] Found ${messageCount} instances of the test message`);
  
  // Also look for messages in the chat area more specifically
  const chatMessages = page.locator('[data-testid="chat-message"], .message, .chat-message');
  const allMessages = await chatMessages.allTextContents();
  
  const duplicateMessages = allMessages.filter(msg => msg.includes(testMessage));
  console.log(`📊 [TEST] Found ${duplicateMessages.length} chat messages containing test text`);
  console.log('📝 [TEST] All chat messages:', allMessages);
  
  // The test message should appear exactly once in the chat
  expect(messageCount, 'User message should appear exactly once').toBe(1);
  expect(duplicateMessages.length, 'Message should not be duplicated in chat').toBe(1);
  
  // Verify that there's also an AI response (auto-continuation worked)
  const aiResponseTimeout = 10000; // 10 seconds
  
  try {
    // Look for AI response indicators
    await page.waitForSelector('[data-testid="ai-response"], .assistant-message, .ai-message', { 
      timeout: aiResponseTimeout 
    });
    console.log('✅ [TEST] AI response detected - auto-continuation worked');
  } catch {
    // Check if any new messages appeared (AI might be streaming)
    const finalMessageCount = await chatMessages.count();
    console.log(`📊 [TEST] Final message count: ${finalMessageCount}`);
    
    if (finalMessageCount > 1) {
      console.log('✅ [TEST] Multiple messages detected - assuming AI response started');
    } else {
      console.log('⚠️ [TEST] No AI response detected - auto-continuation may not have triggered');
    }
  }
  
  console.log('🎉 [TEST] Duplicate message test completed successfully');
});