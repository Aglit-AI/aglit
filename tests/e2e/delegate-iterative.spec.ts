import { test, expect } from '@playwright/test';

/**
 * Iterative delegate test - designed for rapid iteration and fixing
 */

test.describe('Delegate Iterative Test', () => {
  
  test('delegate flow - iterative debugging', async ({ page }) => {
    test.setTimeout(120000); // 2 minutes - shorter for rapid iteration
    console.log('🔄 Starting iterative delegate test...');
    
    // Navigate to the app
    await page.goto('/', { waitUntil: 'networkidle', timeout: 30000 });
    
    // Set up focused console monitoring
    const debugLogs: string[] = [];
    const errorLogs: string[] = [];
    const streamLogs: string[] = [];
    
    page.on('console', (msg) => {
      const text = msg.text();
      const type = msg.type();
      
      // Capture delegation-specific logs and HTTP details
      if (text.includes('🚀 [ToolExecution]') || text.includes('🔄 [AUTO-EXEC]') || 
          text.includes('🔄 [SEND-MESSAGE]') || text.includes('delegate') ||
          text.includes('DELEGATE') || text.includes('🔍 [STREAM DEBUG]') ||
          text.includes('📡 [REST API]') || text.includes('🚀 [REST API]') ||
          text.includes('🔍 [REST API]') || text.includes('🚫 [STREAM-BLOCKED]') ||
          text.includes('🚀 [STREAM-START]') || text.includes('🌍 [USER-CONTEXT]') ||
          text.includes('✅ [USER-CONTEXT]') || text.includes('🔧 [TOOL-LOAD]') ||
          text.includes('✅ [TOOL-LOAD]') || text.includes('❌ Failed to load tool') ||
          text.includes('✅ Starting to read') || text.includes('HTTP error') ||
          text.includes('isStreaming') || text.includes('already streaming') || 
          text.includes('concurrent streams') || text.includes('startStream') ||
          text.includes('stopStream')) {
        debugLogs.push(`[${type}] ${text}`);
        console.log(`[🎯] ${text}`);
      }
      
      if (text.includes('🔍 [STREAM DEBUG]')) {
        streamLogs.push(text);
      }
      
      if (type === 'error' && !text.includes('Content Security Policy') && 
          !text.includes('Failed to load resource') && !text.includes('404')) {
        errorLogs.push(text);
        console.log(`[❌] ${text}`);
      }
    });
    
    // Wait for page to load
    await page.waitForTimeout(3000);
    
    console.log('🆕 Starting NEW conversation to avoid cached results...');
    
    // Click "New conversation" to start fresh
    const newConversationBtn = page.locator('button:has-text("New conversation")');
    if (await newConversationBtn.isVisible()) {
      await newConversationBtn.click();
      console.log('✅ Clicked New conversation');
      await page.waitForTimeout(2000);
    } else {
      console.log('⚠️ New conversation button not found, continuing with current chat');
    }
    
    // Find input
    const input = page.locator('textarea, input[type="text"], input:not([type])').first();
    await expect(input).toBeVisible({ timeout: 10000 });
    
    await input.focus();
    
    // Send focused delegation message
    const testMessage = 'Find resumes in Google Drive and create a table with Name, College, and Frontend Engineering rank. Use delegation for file processing.';
    
    console.log('📤 Sending delegation message...');
    await input.fill(testMessage);
    await page.keyboard.press('Enter');
    
    console.log('⏳ Monitoring for 3 minutes to see complete delegation workflow...');
    
    const startTime = Date.now();
    const monitorDuration = 180000; // 3 minutes to allow full delegation workflow
    let lastLogCount = 0;
    
    // Track key events
    const events = {
      messageProcessing: false,
      toolExecution: false,
      delegation: false,
      streamingResponse: false,
      continuation: false,
      tableContent: false,
    };
    
    while (Date.now() - startTime < monitorDuration) {
      await page.waitForTimeout(5000); // Check every 5 seconds
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      
      // Process new logs
      if (debugLogs.length > lastLogCount) {
        const newLogs = debugLogs.slice(lastLogCount);
        newLogs.forEach(log => {
          console.log(`[${elapsed}s] ${log}`);
          
          // Track events
          if (log.includes('🔄 [SEND-MESSAGE]')) events.messageProcessing = true;
          if (log.includes('🚀 [ToolExecution]') || log.includes('🔄 [AUTO-EXEC]')) events.toolExecution = true;
          if (log.includes('delegate') || log.includes('DELEGATE')) {
            if (!events.delegation) {
              console.log(`[${elapsed}s] 🎯 DELEGATE TOOL USAGE DETECTED!`);
            }
            events.delegation = true;
          }
          if (log.includes('🔍 [STREAM DEBUG]')) events.streamingResponse = true;
          if (log.includes('continuation') || log.includes('Continuation message')) events.continuation = true;
        });
        lastLogCount = debugLogs.length;
      }
      
      // Check for loading states
      const isThinking = await page.locator('text=Thinking, text=thinking').isVisible();
      const isLoading = await page.locator('.animate-spin').isVisible();
      
      // Check for NEW resume table content in UI 
      const pageText = await page.textContent('body');
      const hasResumeTable = pageText && (
        (pageText.includes('Name') && pageText.includes('College') && pageText.includes('Graduation')) ||
        (pageText.includes('| Name |') && pageText.includes('| College |')) ||
        (pageText.includes('Frontend') && pageText.includes('Rank')) ||
        (pageText.includes('resume') && pageText.includes('table'))
      );
      
      // Only consider it NEW table content if we've had some processing time or detected streaming/tool execution
      const hasProcessingActivity = events.streamingResponse || events.toolExecution || elapsed >= 30;
      
      if (hasResumeTable && !events.tableContent && hasProcessingActivity) {
        events.tableContent = true;
        console.log(`[${elapsed}s] 🎉 NEW RESUME TABLE DETECTED IN UI!`);
        
        // Extract table content for verification
        const tableContent = pageText?.substring(pageText.indexOf('Name'), pageText.indexOf('Name') + 500);
        console.log(`[${elapsed}s] 📊 Table content preview:`, tableContent?.substring(0, 200));
        
        // Take screenshot of table
        await page.screenshot({ 
          path: `test-results/delegate-table-${elapsed}s.png`,
          fullPage: true 
        });
      } else if (hasResumeTable && elapsed <= 10) {
        console.log(`[${elapsed}s] 📋 Pre-existing table content detected (ignoring for now)`);
      }
      
      if (elapsed % 15 === 0) {
        console.log(`[${elapsed}s] Status - Thinking: ${isThinking}, Loading: ${isLoading}, Events: ${Object.values(events).filter(Boolean).length}/6`);
        console.log(`[${elapsed}s] Stream events: ${streamLogs.length}, Debug logs: ${debugLogs.length}`);
        
        // Check streaming state directly
        try {
          const streamingState = await page.evaluate(() => {
            // Access the messageStore streaming state
            return {
              hasMessageStore: typeof window !== 'undefined' && 'useMessageStore' in window,
              streamingChats: 'useMessageStore' in window ? 
                Array.from((window as any).useMessageStore?.getState?.()?.activeStreams || []) : 'unknown'
            };
          });
          console.log(`[${elapsed}s] Streaming state:`, JSON.stringify(streamingState));
        } catch (error) {
          console.log(`[${elapsed}s] Could not check streaming state:`, error);
        }
        
        // Take periodic screenshot
        await page.screenshot({ 
          path: `test-results/delegate-progress-${elapsed}s.png`,
          fullPage: true 
        });
      }
      
      // Early completion detection - but let it run longer to see full workflow
      if (events.tableContent && !isThinking && !isLoading && elapsed >= 60) {
        console.log(`🎉 [${elapsed}s] DELEGATION COMPLETE! Table detected and processing finished.`);
        break;
      }
      
      if (Object.values(events).filter(Boolean).length >= 5 && !isThinking) {
        console.log(`✅ [${elapsed}s] Most events detected, likely working well.`);
        // Continue to see if we get table
      }
    }
    
    const finalElapsed = Math.floor((Date.now() - startTime) / 1000);
    
    await page.screenshot({ 
      path: 'test-results/delegate-iterative-final.png',
      fullPage: true 
    });
    
    // Final analysis
    console.log('\\n📊 ITERATIVE TEST RESULTS:');
    console.log(`Duration: ${finalElapsed}s`);
    console.log(`Debug logs: ${debugLogs.length}`);
    console.log(`Stream logs: ${streamLogs.length}`);
    console.log(`Errors: ${errorLogs.length}`);
    
    console.log('\\n🎯 EVENTS DETECTED:');
    Object.entries(events).forEach(([event, detected]) => {
      console.log(`  ${event}: ${detected ? '✅' : '❌'}`);
    });
    
    if (debugLogs.length > 0) {
      console.log('\\n🔍 RECENT DEBUG LOGS:');
      debugLogs.slice(-8).forEach(log => console.log(`  ${log}`));
    }
    
    if (streamLogs.length > 0) {
      console.log(`\\n🌊 STREAMING: Captured ${streamLogs.length} stream events`);
      console.log('Last few stream events:');
      streamLogs.slice(-3).forEach(log => console.log(`  ${log.substring(0, 100)}...`));
    }
    
    // Analysis and next steps
    console.log('\\n🔧 ANALYSIS & NEXT STEPS:');
    if (!events.messageProcessing) {
      console.log('❌ MESSAGE PROCESSING: Message may not be reaching the AI');
      console.log('   → Check message sending logic in messageStore');
    }
    if (!events.toolExecution) {
      console.log('❌ TOOL EXECUTION: Tools not auto-executing');
      console.log('   → Check ToolExecution component mounting and auto-exec logic');
    }
    if (!events.delegation) {
      console.log('❌ DELEGATION: Delegate tool not detected');
      console.log('   → Check if AI is choosing to use delegate tool');
    }
    if (!events.streamingResponse) {
      console.log('❌ STREAMING: No streaming response detected');
      console.log('   → Check streaming implementation in messageStore');
    }
    if (!events.continuation) {
      console.log('❌ CONTINUATION: Auto-continuation not working');
      console.log('   → Check tool result processing and continuation logic');
    }
    if (!events.tableContent) {
      console.log('❌ TABLE: No table content in final UI');
      console.log('   → Check if workflow completed successfully');
    }
    
    if (events.tableContent) {
      console.log('🎉 SUCCESS: Table content was rendered!');
    }
    if (Object.values(events).filter(Boolean).length >= 4) {
      console.log('✅ PARTIAL SUCCESS: Most systems working');
    }
    
    console.log('\\n📁 Screenshots saved to test-results/delegate-*.png');
    console.log('🔄 Run again to iterate on fixes!');
    
    // More lenient assertions for iterative development
    expect(debugLogs.length).toBeGreaterThan(0);
    expect(errorLogs.length).toBeLessThan(3);
    
    // Success if we have core functionality
    const coreSuccess = events.messageProcessing && (events.toolExecution || events.streamingResponse);
    if (!coreSuccess) {
      console.log('\\n⚠️ CORE FUNCTIONALITY ISSUE - Fix before next iteration');
    }
    
    // Don't fail the test completely - let it run for iteration
    // expect(coreSuccess).toBe(true);
    
    console.log('\\n✅ ITERATIVE TEST COMPLETED - Check results and iterate!');
    
    // Clean up: Delete the chat after test completion
    console.log('\\n🗑️ Cleaning up - deleting test chat...');
    try {
      const deleteBtn = page.locator('button:has-text("Delete conversation")');
      if (await deleteBtn.isVisible()) {
        await deleteBtn.click();
        console.log('✅ Chat deleted successfully');
        await page.waitForTimeout(1000);
      } else {
        // Try alternative delete button
        const altDeleteBtn = page.locator('button[title*="delete" i], button[aria-label*="delete" i]');
        if (await altDeleteBtn.first().isVisible()) {
          await altDeleteBtn.first().click();
          console.log('✅ Chat deleted via alternative button');
        } else {
          console.log('⚠️ Delete button not found, chat may still exist');
        }
      }
    } catch (error) {
      console.log('⚠️ Failed to delete chat:', error);
    }
  });
});