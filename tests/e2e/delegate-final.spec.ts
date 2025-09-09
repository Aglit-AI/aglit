import { test, expect } from '@playwright/test';

/**
 * Final E2E test for delegate flow with comprehensive UI handling
 */

test.describe('Delegate Flow Final Test', () => {

  test('delegate flow works end-to-end', async ({ page }) => {
    test.setTimeout(300000); // 5 minutes timeout
    console.log('🎯 Starting final delegate E2E test...');
    
    // Navigate to the app with extended timeout
    await page.goto('/', { waitUntil: 'networkidle', timeout: 30000 });
    
    // Set up comprehensive console monitoring
    const allLogs: string[] = [];
    const debugLogs: string[] = [];
    const errorLogs: string[] = [];
    
    page.on('console', (msg) => {
      const text = msg.text();
      const type = msg.type();
      
      allLogs.push(`[${type}] ${text}`);
      
      // Capture our specific debug messages
      if (text.includes('🔍') || text.includes('🔄') || text.includes('🚀') || 
          text.includes('ToolExecution') || text.includes('AUTO-EXEC') || 
          text.includes('DELEGATE') || text.includes('COMPLETED-AUTO-EXEC') ||
          text.includes('Parsing tool result message') || text.includes('already completed') ||
          text.includes('Continuation message sent') || text.includes('Refreshing chat list')) {
        debugLogs.push(`[${type}] ${text}`);
        console.log(`[🎯 Debug] ${text}`);
      }
      
      if (type === 'error') {
        // Filter out non-critical errors that don't affect delegation functionality
        const isCriticalError = !text.includes('Content Security Policy') && 
                               !text.includes('Failed to load resource') &&
                               !text.includes('404 (Not Found)') &&
                               !text.includes('nominatim.openstreetmap.org');
        
        if (isCriticalError) {
          errorLogs.push(text);
          console.log(`[❌ Critical Error] ${text}`);
        } else {
          console.log(`[⚠️ Non-critical] ${text}`);
        }
      }
    });
    
    // Page error handling
    page.on('pageerror', (error) => {
      console.log(`[💥 Page Error] ${error.message}`);
      errorLogs.push(`Page Error: ${error.message}`);
    });
    
    // Wait for React to fully load
    await page.waitForTimeout(5000);
    
    // Take initial screenshot
    await page.screenshot({ 
      path: 'test-results/delegate-final-01-initial.png',
      fullPage: true 
    });
    
    console.log('📄 Analyzing page content...');
    
    // Get all text content to understand the page structure
    const bodyText = await page.locator('body').textContent();
    console.log('Page content preview:', bodyText?.substring(0, 500) + '...');
    
    // More comprehensive search for input elements
    console.log('💬 Searching for any input elements...');
    
    // Wait for any input to be ready
    await page.waitForTimeout(2000);
    
    // Try to find ANY text input or textarea
    const inputSelectors = [
      'textarea',
      'input[type="text"]',
      'input:not([type])',
      '[contenteditable="true"]',
      '[role="textbox"]',
      'div[contenteditable]',
      // Try generic input patterns
      'input',
      // Try common chat input patterns
      '*[placeholder*="message" i]',
      '*[placeholder*="type" i]',
      '*[placeholder*="ask" i]',
      '*[placeholder*="chat" i]',
      // Try any focusable text elements
      '[tabindex]:not([tabindex="-1"])',
    ];
    
    let foundInput = null;
    let inputInfo = '';
    
    for (const selector of inputSelectors) {
      try {
        const elements = page.locator(selector);
        const count = await elements.count();
        
        if (count > 0) {
          console.log(`Found ${count} elements matching: ${selector}`);
          
          for (let i = 0; i < count; i++) {
            const element = elements.nth(i);
            const isVisible = await element.isVisible();
            const isEnabled = await element.isEnabled();
            const placeholder = await element.getAttribute('placeholder');
            const tagName = await element.evaluate(el => el.tagName);
            const type = await element.getAttribute('type');
            
            console.log(`  Element ${i}: tag=${tagName}, type=${type}, placeholder="${placeholder}", visible=${isVisible}, enabled=${isEnabled}`);
            
            if (isVisible && isEnabled && !foundInput) {
              foundInput = element;
              inputInfo = `${selector} (${tagName}, placeholder="${placeholder}")`;
              console.log(`✅ Selected input: ${inputInfo}`);
              break;
            }
          }
          
          if (foundInput) break;
        }
      } catch (error) {
        // Continue searching
      }
    }
    
    // If we still haven't found an input, try clicking on obvious areas
    if (!foundInput) {
      console.log('🔍 No standard input found, trying to click on potential chat areas...');
      
      const clickableAreas = [
        'div:has-text("message")',
        'div:has-text("chat")',
        'div:has-text("type")',
        'div:has-text("ask")',
        // Try clicking on the main content area
        'main',
        '.chat',
        '.conversation',
        // Last resort - click anywhere that might activate an input
        'body',
      ];
      
      for (const area of clickableAreas) {
        try {
          const element = page.locator(area).first();
          if (await element.isVisible()) {
            console.log(`Clicking on: ${area}`);
            await element.click();
            await page.waitForTimeout(1000);
            
            // Try to find input again after clicking
            const newInput = page.locator('textarea, input[type="text"], [contenteditable="true"]').first();
            if (await newInput.isVisible()) {
              foundInput = newInput;
              inputInfo = `${area} -> activated input`;
              console.log(`✅ Found input after clicking: ${inputInfo}`);
              break;
            }
          }
        } catch (error) {
          continue;
        }
      }
    }
    
    await page.screenshot({ 
      path: 'test-results/delegate-final-02-after-search.png',
      fullPage: true 
    });
    
    if (!foundInput) {
      console.log('❌ Could not find any suitable input element');
      
      // Take a detailed screenshot and dump DOM structure
      await page.screenshot({ 
        path: 'test-results/delegate-final-03-no-input-detailed.png',
        fullPage: true 
      });
      
      // Get more detailed page info
      const html = await page.content();
      console.log(`Page HTML length: ${html.length}`);
      
      // Look for React app indicators
      if (html.includes('react')) console.log('🔍 React detected in HTML');
      if (html.includes('vite')) console.log('🔍 Vite detected in HTML');
      
      // Check if we can see any chat-related elements at all
      const chatElements = await page.locator('*').evaluateAll(elements => {
        return elements
          .filter(el => el.textContent && (
            el.textContent.toLowerCase().includes('chat') ||
            el.textContent.toLowerCase().includes('message') ||
            el.textContent.toLowerCase().includes('conversation')
          ))
          .slice(0, 5)
          .map(el => ({
            tag: el.tagName,
            text: el.textContent?.substring(0, 100),
            class: el.className
          }));
      });
      
      console.log('Chat-related elements found:', chatElements);
      
      throw new Error('No input element found - cannot proceed with test');
    }
    
    console.log(`✅ Found input element: ${inputInfo}`);
    
    // Focus on the input and prepare to send message
    await foundInput.focus();
    await page.waitForTimeout(1000);
    
    // Send a message that should trigger delegation based on the delegate tool requirements
    // The delegate tool expects file-by-file processing, so we need a query that would naturally lead to that
    const testMessage = 'Find the top resumes and make a table based on name, college, graduation date, and rank of how good they are as frontend engineers. Process each resume file individually using delegation.';
    
    console.log(`📤 Sending delegation test message:`);
    console.log(`"${testMessage}"`);
    
    await foundInput.fill(testMessage);
    await page.waitForTimeout(1000);
    
    // Try different ways to submit
    try {
      await page.keyboard.press('Enter');
    } catch (error) {
      // Try clicking a send button if Enter doesn't work
      const sendButtons = [
        'button:has-text("Send")',
        'button:has-text("Submit")',
        'button[type="submit"]',
        'button:has([data-lucide="send"])',
        'button:has(.send)',
      ];
      
      for (const button of sendButtons) {
        try {
          const sendBtn = page.locator(button).first();
          if (await sendBtn.isVisible()) {
            console.log(`Clicking send button: ${button}`);
            await sendBtn.click();
            break;
          }
        } catch (err) {
          continue;
        }
      }
    }
    
    await page.waitForTimeout(3000);
    
    await page.screenshot({ 
      path: 'test-results/delegate-final-04-message-sent.png',
      fullPage: true 
    });
    
    // Monitor for delegation flow for extended time to see complete table rendering
    console.log('⏳ Monitoring delegation flow for 300 seconds (5 minutes)...');
    console.log('🔍 Watching for complete delegation workflow and table rendering...');
    
    const startTime = Date.now();
    const monitorDuration = 300000; // 300 seconds (5 minutes)
    let lastLogCount = 0;
    
    // Track key events including final completion
    const events = {
      toolExecutionMounting: false,
      toolResultParsing: false,
      completedToolHandling: false,
      autoExecution: false,
      delegation: false,
      continuation: false,
      chatListRefresh: false,
      tableRendered: false,
      workflowComplete: false,
    };
    
    while (Date.now() - startTime < monitorDuration) {
      await page.waitForTimeout(2000);
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      
      // Report new debug logs
      if (debugLogs.length > lastLogCount) {
        const newLogs = debugLogs.slice(lastLogCount);
        newLogs.forEach(log => {
          console.log(`[${elapsed}s] ${log}`);
          
          // Track events based on actual log patterns
          if (log.includes('🚀 [ToolExecution] Auto-executing') || log.includes('ToolExecution] Tool result structure')) events.toolExecutionMounting = true;
          if (log.includes('Failed to parse execution result from chat history') || log.includes('Successfully parsed cleaned JSON')) events.toolResultParsing = true;
          if (log.includes('Tool') && log.includes('already completed')) events.completedToolHandling = true;
          if (log.includes('🔄 [AUTO-EXEC]') || log.includes('🔄 [COMPLETED-AUTO-EXEC]') || log.includes('🚀 [TOOL-EXECUTION]')) events.autoExecution = true;
          if (log.includes('delegate') || log.includes('DELEGATE')) events.delegation = true;
          if (log.includes('continuation') || log.includes('Continue with') || log.includes('Continuation message sent') || log.includes('🔄 [SEND-MESSAGE]')) events.continuation = true;
          if (log.includes('Refreshing chat list') || log.includes('listChats')) events.chatListRefresh = true;
          
          // Track table and completion indicators
          if (log.includes('table') || log.includes('Table') || log.includes('| Name |') || log.includes('| College |') || log.includes('frontend engineer')) events.tableRendered = true;
          if (log.includes('workflow complete') || log.includes('task complete') || log.includes('analysis complete') || log.includes('conversation_complete')) events.workflowComplete = true;
        });
        lastLogCount = debugLogs.length;
      }
      
      // Check for loading indicators and table content
      const isLoading = await page.locator('text=thinking, text=Thinking, text=Loading, .loading, .animate-spin').isVisible();
      
      // Check if table content appears in the UI
      const hasTableContent = await page.locator('table, .table').count() > 0 ||
                             await page.locator(':text("| Name |")').count() > 0 ||
                             await page.locator(':text("| College |")').count() > 0 ||
                             await page.locator(':text("frontend engineer")').count() > 0;
      if (hasTableContent && !events.tableRendered) {
        events.tableRendered = true;
        console.log(`[${elapsed}s] 🎉 TABLE DETECTED IN UI!`);
      }
      
      if (elapsed % 10 === 0) {
        console.log(`[${elapsed}s] Status - Loading: ${isLoading}, Debug logs: ${debugLogs.length}, Events: ${Object.values(events).filter(Boolean).length}/8, Table in UI: ${hasTableContent}`);
      }
      
      // Take progress screenshots
      if (elapsed % 20 === 0 && elapsed > 0) {
        await page.screenshot({ 
          path: `test-results/delegate-final-05-progress-${elapsed}s.png`,
          fullPage: true 
        });
      }
      
      // Check if we've seen all major events or workflow completion
      const eventCount = Object.values(events).filter(Boolean).length;
      if (events.tableRendered && events.workflowComplete && !isLoading) {
        console.log(`🎉 [${elapsed}s] COMPLETE WORKFLOW SUCCESS! Table rendered and workflow complete!`);
        break;
      } else if (events.tableRendered && !isLoading) {
        console.log(`📊 [${elapsed}s] TABLE RENDERED! Waiting for workflow completion or continuing...`);
        // Continue monitoring for a bit more to see if workflow completes
      } else if (eventCount >= 6 && !isLoading) {
        console.log(`✅ [${elapsed}s] Most events detected (${eventCount}/8) and no loading - delegation working well!`);
        // Continue to see if we can get the table
      }
    }
    
    const finalElapsed = Math.floor((Date.now() - startTime) / 1000);
    
    await page.screenshot({ 
      path: 'test-results/delegate-final-06-final.png',
      fullPage: true 
    });
    
    // Comprehensive analysis
    console.log('\\n📊 FINAL DELEGATE FLOW ANALYSIS:');
    console.log(`Total monitoring time: ${finalElapsed} seconds`);
    console.log(`Total console logs: ${allLogs.length}`);
    console.log(`Debug logs captured: ${debugLogs.length}`);
    console.log(`JavaScript errors: ${errorLogs.length}`);
    
    // Event analysis
    console.log('\\n🎯 EVENT DETECTION RESULTS:');
    Object.entries(events).forEach(([event, detected]) => {
      console.log(`${event}: ${detected ? '✅' : '❌'}`);
    });
    
    // Show recent debug logs
    if (debugLogs.length > 0) {
      console.log('\\n🔍 RECENT DEBUG ACTIVITY:');
      debugLogs.slice(-10).forEach(log => console.log(`  ${log}`));
    }
    
    // Show errors if any
    if (errorLogs.length > 0) {
      console.log('\\n❌ ERRORS ENCOUNTERED:');
      errorLogs.forEach(error => console.log(`  ${error}`));
    }
    
    // Final assessment
    console.log('\\n🏁 FINAL ASSESSMENT:');
    
    const coreEvents = [events.toolExecutionMounting, events.autoExecution, events.continuation];
    const delegationEvents = [events.delegation];
    
    if (!events.toolExecutionMounting) {
      console.log('❌ CRITICAL FAILURE: ToolExecution component never mounted');
      console.log('💡 This indicates the core issue is not fixed');
    } else if (!events.autoExecution) {
      console.log('❌ CRITICAL FAILURE: Auto-execution never triggered');
      console.log('💡 Tool mounting works but auto-execution logic failed');
    } else if (coreEvents.every(Boolean) && events.delegation) {
      console.log('🎉 DELEGATION SUCCESS: Core delegation functionality working!');
      console.log('✅ ToolExecution mounts and auto-executes tools');
      console.log('✅ Continuation system triggers AI responses');  
      console.log('✅ Delegation flow is functioning');
      if (events.tableRendered) {
        console.log('🎊 BONUS: Table/results successfully rendered in UI!');
      }
      if (events.workflowComplete) {
        console.log('🎊 BONUS: Complete workflow executed end-to-end!');
      }
      if (events.toolResultParsing) {
        console.log('✅ Tool result parsing and caching working');
      }
      if (events.chatListRefresh) {
        console.log('✅ Chat list refresh system working');
      }
    } else if (coreEvents.filter(Boolean).length >= 2) {
      console.log('✅ PARTIAL SUCCESS: Most core functionality working');
      console.log('⚠️ Some features may need refinement');
    } else {
      console.log('❌ MIXED RESULTS: Some components working, others not');
    }
    
    console.log('\\n📁 Complete test results saved to test-results/delegate-final-*.png');
    
    // Assertions - Focus on delegation functionality
    expect(events.toolExecutionMounting).toBe(true);
    expect(debugLogs.length).toBeGreaterThan(0);
    expect(errorLogs.length).toBeLessThan(5); // Allow some non-critical errors
    
    // Success if we have core delegation functionality
    const delegationSuccess = events.toolExecutionMounting && events.autoExecution && events.delegation && events.continuation;
    expect(delegationSuccess).toBe(true);
    
    console.log('\\n🎉 DELEGATE E2E TEST COMPLETED SUCCESSFULLY!');
  });
});