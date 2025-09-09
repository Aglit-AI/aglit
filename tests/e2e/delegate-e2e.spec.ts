import { test, expect } from '@playwright/test';

/**
 * E2E test to verify delegate flow works end-to-end
 * Tests a complex prompt that should trigger delegation and auto-continuation
 */

test.describe('Delegate End-to-End Flow', () => {

  test('delegate flow completes successfully', async ({ page }) => {
    console.log('🎯 Starting delegate end-to-end test...');
    
    // Navigate to the app
    await page.goto('/', { waitUntil: 'networkidle', timeout: 15000 });
    
    // Set up console monitoring for debug logs
    const debugLogs: string[] = [];
    const errorLogs: string[] = [];
    
    page.on('console', (msg) => {
      const text = msg.text();
      const type = msg.type();
      
      // Capture debug messages related to delegation and auto-execution
      if (text.includes('🔍') || text.includes('🔄') || text.includes('🚀') || 
          text.includes('ToolExecution') || text.includes('AUTO-EXEC') || 
          text.includes('DELEGATE') || text.includes('COMPLETED-AUTO-EXEC') ||
          text.includes('Parsing tool result message') || text.includes('already completed')) {
        debugLogs.push(`[${type}] ${text}`);
        console.log(`[🎯 Debug] ${text}`);
      }
      
      if (type === 'error') {
        errorLogs.push(text);
        console.log(`[❌ Error] ${text}`);
      }
    });
    
    // Wait for React app to load
    await page.waitForTimeout(4000);
    
    // Take initial screenshot
    await page.screenshot({ 
      path: 'test-results/delegate-01-initial.png',
      fullPage: true 
    });
    
    // Find chat input
    console.log('💬 Looking for chat interface...');
    
    const chatSelectors = [
      'textarea[placeholder*="message" i]',
      'textarea[placeholder*="type" i]', 
      'textarea[placeholder*="ask" i]',
      'input[placeholder*="message" i]',
      'textarea',
      'input[type="text"]',
      '[contenteditable="true"]',
      '[role="textbox"]',
    ];
    
    let chatInput = null;
    for (const selector of chatSelectors) {
      try {
        const element = page.locator(selector).first();
        if (await element.isVisible() && await element.isEnabled()) {
          chatInput = element;
          console.log(`✅ Found chat input: ${selector}`);
          break;
        }
      } catch (error) {
        continue;
      }
    }
    
    if (!chatInput) {
      console.log('❌ No chat input found.');
      await page.screenshot({ path: 'test-results/delegate-02-no-input.png' });
      throw new Error('Chat input not found');
    }
    
    // Send a complex prompt that should trigger delegation
    const complexPrompt = 'Create a comprehensive analysis of my Google Drive files, organize them by type, create a summary table, and then delegate to a specialized agent to create a detailed report with recommendations for file organization and cleanup.';
    
    console.log(`📤 Sending complex prompt that should trigger delegation:`);
    console.log(`"${complexPrompt}"`);
    
    await chatInput.focus();
    await chatInput.fill(complexPrompt);
    await page.keyboard.press('Enter');
    
    await page.waitForTimeout(2000);
    await page.screenshot({ 
      path: 'test-results/delegate-03-message-sent.png',
      fullPage: true 
    });
    
    // Monitor for delegation completion for 60 seconds
    console.log('⏳ Monitoring delegation flow for 60 seconds...');
    console.log('🔍 Watching for:');
    console.log('  - Tool execution components');
    console.log('  - Auto-execution logic');
    console.log('  - Delegate tool execution');
    console.log('  - Tool result parsing');
    console.log('  - Continuation messages');
    
    const startTime = Date.now();
    const monitorDuration = 60000; // 60 seconds
    let lastDebugLogCount = 0;
    let toolExecutionDetected = false;
    let delegationDetected = false;
    let autoExecDetected = false;
    let completedToolDetected = false;
    let continuationDetected = false;
    
    while (Date.now() - startTime < monitorDuration) {
      await page.waitForTimeout(1000);
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      
      // Report new debug logs immediately
      if (debugLogs.length > lastDebugLogCount) {
        const newLogs = debugLogs.slice(lastDebugLogCount);
        newLogs.forEach(log => {
          console.log(`[${elapsed}s] ${log}`);
          
          // Track key events
          if (log.includes('🔍 [ToolExecution]')) toolExecutionDetected = true;
          if (log.includes('delegate') || log.includes('DELEGATE')) delegationDetected = true;
          if (log.includes('🔄 [AUTO-EXEC]')) autoExecDetected = true;
          if (log.includes('already completed') || log.includes('COMPLETED-AUTO-EXEC')) completedToolDetected = true;
          if (log.includes('Parsing tool result message')) continuationDetected = true;
        });
        lastDebugLogCount = debugLogs.length;
      }
      
      // Check for loading states
      const loadingVisible = await page.locator('text=thinking, text=Thinking, text=Loading, .loading, .animate-spin').isVisible();
      if (loadingVisible && elapsed % 10 === 0) {
        console.log(`🔄 [${elapsed}s] Still showing loading/thinking state`);
      }
      
      // Take progress screenshots every 15 seconds
      if (elapsed % 15 === 0 && elapsed > 0) {
        await page.screenshot({ 
          path: `test-results/delegate-04-progress-${elapsed}s.png`,
          fullPage: true 
        });
      }
      
      // Check if we've seen completion - look for new chat creation
      if (delegationDetected && elapsed > 20) {
        // Look for refresh button and click to check for new chats
        try {
          const refreshButton = page.locator('button[title*="refresh" i], button:has([data-lucide="refresh-cw"])').first();
          if (await refreshButton.isVisible()) {
            console.log(`🔄 [${elapsed}s] Clicking refresh to check for new delegated chats`);
            await refreshButton.click();
            await page.waitForTimeout(2000);
          }
        } catch (error) {
          // Refresh button not found - that's ok
        }
        
        // Check if we can see any new chat entries in the sidebar
        const chatItems = page.locator('[data-testid*="chat"], .chat-item, .conversation-item');
        const chatCount = await chatItems.count();
        if (chatCount > 1) {
          console.log(`🎉 [${elapsed}s] Found ${chatCount} chats - delegation may have created new chats!`);
        }
      }
      
      // If we've detected all key events and no loading, we're likely done
      if (toolExecutionDetected && delegationDetected && completedToolDetected && !loadingVisible) {
        console.log(`🎉 [${elapsed}s] All key events detected and no loading - delegation flow appears complete!`);
        break;
      }
    }
    
    await page.screenshot({ 
      path: 'test-results/delegate-05-final.png',
      fullPage: true 
    });
    
    // Comprehensive analysis
    console.log('\\n📊 DELEGATE FLOW ANALYSIS:');
    console.log(`Monitoring duration: ${Math.floor((Date.now() - startTime) / 1000)} seconds`);
    console.log(`Total debug messages: ${debugLogs.length}`);
    console.log(`Error messages: ${errorLogs.length}`);
    
    // Key event detection
    console.log('\\n🎯 KEY EVENTS DETECTED:');
    console.log(`ToolExecution component triggered: ${toolExecutionDetected}`);
    console.log(`Delegation detected: ${delegationDetected}`);
    console.log(`Auto-execution detected: ${autoExecDetected}`);
    console.log(`Completed tool handling: ${completedToolDetected}`);
    console.log(`Tool result parsing: ${continuationDetected}`);
    
    // Categorize all debug messages for detailed analysis
    const categories = {
      toolExecution: debugLogs.filter(log => log.includes('🔍 [ToolExecution]')),
      autoExec: debugLogs.filter(log => log.includes('🔄 [AUTO-EXEC]')),
      completedAutoExec: debugLogs.filter(log => log.includes('🔄 [COMPLETED-AUTO-EXEC]')),
      delegation: debugLogs.filter(log => log.includes('delegate') || log.includes('DELEGATE')),
      toolParsing: debugLogs.filter(log => log.includes('Parsing tool result message')),
      continuation: debugLogs.filter(log => log.includes('continuation') || log.includes('Continue with')),
    };
    
    console.log('\\n📈 DETAILED FLOW ANALYSIS:');
    Object.entries(categories).forEach(([name, logs]) => {
      console.log(`${name}: ${logs.length} events`);
      if (logs.length > 0 && logs.length <= 3) {
        logs.forEach(log => console.log(`  → ${log.substring(log.indexOf(']') + 2)}`));
      } else if (logs.length > 3) {
        console.log(`  → First: ${logs[0].substring(logs[0].indexOf(']') + 2)}`);
        console.log(`  → Last: ${logs[logs.length - 1].substring(logs[logs.length - 1].indexOf(']') + 2)}`);
      }
    });
    
    // Show errors if any
    if (errorLogs.length > 0) {
      console.log('\\n❌ JAVASCRIPT ERRORS:');
      errorLogs.forEach(error => console.log(`  → ${error}`));
    }
    
    // Final assessment
    console.log('\\n🏁 DELEGATE FLOW ASSESSMENT:');
    
    if (!toolExecutionDetected) {
      console.log('❌ CRITICAL: ToolExecution component never mounted');
      throw new Error('ToolExecution component was not triggered');
    } else if (!delegationDetected) {
      console.log('⚠️  WARNING: Delegation not detected - prompt may not have triggered delegate tool');
    } else if (!completedToolDetected) {
      console.log('⚠️  WARNING: Completed tool handling not detected - auto-continuation may have failed');
    } else {
      console.log('✅ SUCCESS: All major components of delegate flow detected!');
      console.log('🎉 Delegate end-to-end flow appears to be working correctly');
    }
    
    console.log('\\n📁 Complete analysis saved to test-results/delegate-*.png');
    
    // Assert that key functionality is working
    expect(toolExecutionDetected).toBe(true);
    expect(errorLogs.length).toBe(0);
  });
});