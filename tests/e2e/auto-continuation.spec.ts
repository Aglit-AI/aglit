import { test, expect } from '@playwright/test';
import { ElectronApplication, _electron as electron } from 'playwright';
import path from 'path';

/**
 * E2E tests to debug auto-continuation flow issues
 * 
 * This test suite will help us understand:
 * 1. When ToolExecution components are rendered
 * 2. Whether auto-execution triggers properly
 * 3. If continuation messages are sent after tool completion
 * 4. Why fresh tool calls get stuck in "thinking" state
 */

let electronApp: ElectronApplication;

test.beforeAll(async () => {
  // Launch Electron app
  const appPath = path.resolve(__dirname, '../../dist-electron/desktop-app/electron/main.js');
  
  electronApp = await electron.launch({
    args: [appPath],
    env: {
      ...process.env,
      NODE_ENV: 'test',
    },
  });
});

test.afterAll(async () => {
  if (electronApp) {
    await electronApp.close();
  }
});

test.describe('Auto-continuation Debug Suite', () => {
  test('should debug tool execution flow for google_drive_list', async () => {
    // Get the main window
    const window = await electronApp.firstWindow();
    
    // Wait for app to load
    await window.waitForLoadState('domcontentloaded');
    await window.waitForTimeout(2000);
    
    console.log('🔍 Starting auto-continuation debug test...');
    
    // Navigate to chat if not already there
    try {
      const newChatButton = window.locator('button:has-text("New Chat")');
      if (await newChatButton.isVisible()) {
        await newChatButton.click();
        await window.waitForTimeout(1000);
      }
    } catch (error) {
      console.log('No New Chat button found, assuming we are already in a chat');
    }
    
    // Find the chat input and send a message that will trigger google_drive_list
    const chatInput = window.locator('textarea[placeholder*="message"], input[placeholder*="message"], textarea, input[type="text"]').first();
    
    await expect(chatInput).toBeVisible({ timeout: 10000 });
    
    const testMessage = 'Find all resumes in my Google Drive';
    console.log(`📝 Sending test message: "${testMessage}"`);
    
    await chatInput.fill(testMessage);
    await chatInput.press('Enter');
    
    // Wait for the message to appear in chat
    await expect(window.locator(`text="${testMessage}"`)).toBeVisible();
    
    console.log('✅ Message sent, waiting for tool execution...');
    
    // Monitor for tool execution indicators
    const toolExecutionSelectors = [
      '[data-testid="tool-execution"]',
      '.tool-execution',
      '[class*="tool"]',
      '[class*="Tool"]',
      'button:has-text("google_drive_list")',
      'div:has-text("google_drive_list")',
      '.loading',
      '[data-loading="true"]',
    ];
    
    let foundToolExecution = false;
    for (const selector of toolExecutionSelectors) {
      try {
        const element = window.locator(selector).first();
        await element.waitFor({ state: 'visible', timeout: 5000 });
        console.log(`🔧 Found tool execution element: ${selector}`);
        foundToolExecution = true;
        break;
      } catch (error) {
        // Continue trying other selectors
      }
    }
    
    if (!foundToolExecution) {
      console.log('⚠️ No tool execution UI elements found, checking for loading states...');
    }
    
    // Check for "thinking" or loading indicators
    const loadingSelectors = [
      'text="Thinking"',
      'text="thinking"',
      'text="Loading"',
      'text="loading"',
      '.animate-spin',
      '.loading-spinner',
      '[aria-label*="loading"]',
      '[role="status"]',
    ];
    
    for (const selector of loadingSelectors) {
      try {
        const element = window.locator(selector).first();
        if (await element.isVisible()) {
          console.log(`🔄 Found loading indicator: ${selector}`);
          
          // Wait and see if it gets stuck
          await window.waitForTimeout(10000); // Wait 10 seconds
          
          if (await element.isVisible()) {
            console.log('🚨 ISSUE DETECTED: Loading indicator still visible after 10 seconds - this indicates the auto-continuation is broken!');
            
            // Take a screenshot for debugging
            await window.screenshot({ 
              path: `test-results/stuck-loading-${Date.now()}.png`,
              fullPage: true 
            });
            
            // Log the current state
            const bodyText = await window.locator('body').textContent();
            console.log('📄 Current page content:', bodyText?.substring(0, 1000) + '...');
          } else {
            console.log('✅ Loading indicator disappeared - auto-continuation seems to be working');
          }
          break;
        }
      } catch (error) {
        // Continue checking other selectors
      }
    }
    
    // Check browser console for our debug logs
    const consoleLogs: string[] = [];
    window.on('console', (msg) => {
      const text = msg.text();
      consoleLogs.push(text);
      
      // Log our specific debug messages
      if (text.includes('🔍 [ToolExecution]') || 
          text.includes('🔄 [AUTO-EXEC]') || 
          text.includes('🔄 [CACHED-AUTO-EXEC]') ||
          text.includes('🔄 [SEND-MESSAGE]') ||
          text.includes('✅ [AUTO-EXEC] Continuation message sent')) {
        console.log(`[Browser Console] ${text}`);
      }
    });
    
    // Wait for any tool execution to complete
    await window.waitForTimeout(15000);
    
    // Check final state
    const finalBodyText = await window.locator('body').textContent();
    const hasStuckLoading = loadingSelectors.some(selector => 
      window.locator(selector).isVisible()
    );
    
    console.log('📊 Test Results:');
    console.log(`- Found tool execution UI: ${foundToolExecution}`);
    console.log(`- Still has loading indicators: ${hasStuckLoading}`);
    console.log(`- Console logs collected: ${consoleLogs.length}`);
    
    // Look for specific debug logs that indicate the issue
    const hasToolExecutionLogs = consoleLogs.some(log => log.includes('🔍 [ToolExecution]'));
    const hasAutoExecLogs = consoleLogs.some(log => log.includes('🔄 [AUTO-EXEC]'));
    const hasSendMessageLogs = consoleLogs.some(log => log.includes('🔄 [SEND-MESSAGE]'));
    const hasContinuationSent = consoleLogs.some(log => log.includes('✅ [AUTO-EXEC] Continuation message sent'));
    
    console.log(`- ToolExecution component triggered: ${hasToolExecutionLogs}`);
    console.log(`- Auto-execution triggered: ${hasAutoExecLogs}`);
    console.log(`- Send message triggered: ${hasSendMessageLogs}`);
    console.log(`- Continuation message sent: ${hasContinuationSent}`);
    
    // This will help us understand exactly where the flow is breaking
    if (!hasToolExecutionLogs) {
      console.log('🚨 ROOT CAUSE: ToolExecution component is not being rendered for fresh tool calls!');
    } else if (!hasAutoExecLogs) {
      console.log('🚨 ROOT CAUSE: Auto-execution logic is not triggering within ToolExecution!');
    } else if (!hasSendMessageLogs) {
      console.log('🚨 ROOT CAUSE: Send message is not being called after tool completion!');
    } else if (!hasContinuationSent) {
      console.log('🚨 ROOT CAUSE: Continuation message is not being sent after tool execution!');
    } else {
      console.log('🎉 SUCCESS: All debug logs present - auto-continuation should be working!');
    }
    
    // Save debug information
    await window.screenshot({ 
      path: `test-results/final-state-${Date.now()}.png`,
      fullPage: true 
    });
  });
  
  test('should test delegate tool auto-continuation', async () => {
    const window = await electronApp.firstWindow();
    
    await window.waitForLoadState('domcontentloaded');
    await window.waitForTimeout(2000);
    
    console.log('🔍 Testing delegate tool auto-continuation...');
    
    // Send a message that should trigger delegation
    const chatInput = window.locator('textarea, input[type="text"]').first();
    await expect(chatInput).toBeVisible({ timeout: 10000 });
    
    const delegateMessage = 'Please delegate this task: analyze my Google Drive files and create a summary';
    console.log(`📝 Sending delegate message: "${delegateMessage}"`);
    
    await chatInput.fill(delegateMessage);
    await chatInput.press('Enter');
    
    await expect(window.locator(`text="${delegateMessage}"`)).toBeVisible();
    
    // Monitor console logs for delegation
    const consoleLogs: string[] = [];
    window.on('console', (msg) => {
      const text = msg.text();
      consoleLogs.push(text);
      
      if (text.includes('🔥🔥🔥 DELEGATE TOOL IS BEING EXECUTED!') ||
          text.includes('🔄 [DELEGATE]') ||
          text.includes('🔄 [CACHED-AUTO-EXEC]') ||
          text.includes('🔄 [DELEGATION]') ||
          text.includes('Refreshing chat list')) {
        console.log(`[Browser Console] ${text}`);
      }
    });
    
    // Wait for delegation to complete
    await window.waitForTimeout(15000);
    
    // Check if we can see evidence of delegation working
    const hasDelegateExecution = consoleLogs.some(log => 
      log.includes('🔥🔥🔥 DELEGATE TOOL IS BEING EXECUTED!') ||
      log.includes('Created delegated chat')
    );
    
    const hasCachedAutoExec = consoleLogs.some(log => 
      log.includes('🔄 [CACHED-AUTO-EXEC]')
    );

    const hasChatListRefresh = consoleLogs.some(log =>
      log.includes('🔄 [DELEGATION]') && log.includes('Refreshing chat list')
    );
    
    console.log('📊 Delegate Test Results:');
    console.log(`- Delegate execution detected: ${hasDelegateExecution}`);
    console.log(`- Cached auto-exec triggered: ${hasCachedAutoExec}`);
    console.log(`- Chat list refresh triggered: ${hasChatListRefresh}`);
    
    // Test the manual refresh button
    try {
      const refreshButton = window.locator('button[title*="refresh" i], button:has(svg)').first();
      if (await refreshButton.isVisible()) {
        console.log('🔄 Testing manual refresh button...');
        await refreshButton.click();
        await window.waitForTimeout(2000);
        console.log('✅ Manual refresh button clicked');
      }
    } catch (error) {
      console.log('⚠️ Could not find or click refresh button');
    }
  });
});
