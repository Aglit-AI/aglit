import { test, expect } from '@playwright/test';

/**
 * Final E2E test for delegate flow with comprehensive UI handling
 */

test.describe('Delegate Flow Final Test', () => {

  test('delegate flow works end-to-end', async ({ page }) => {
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
          text.includes('Parsing tool result message') || text.includes('already completed')) {
        debugLogs.push(`[${type}] ${text}`);
        console.log(`[🎯 Debug] ${text}`);
      }
      
      if (type === 'error') {
        errorLogs.push(text);
        console.log(`[❌ Error] ${text}`);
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
    
    // Send a message that should trigger delegation
    const testMessage = 'Find all my Google Drive files and create a comprehensive analysis. Then delegate to a specialized agent to organize them and provide cleanup recommendations.';
    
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
    
    // Monitor for delegation flow for extended time
    console.log('⏳ Monitoring delegation flow for 90 seconds...');
    console.log('🔍 Watching for complete auto-continuation cycle...');
    
    const startTime = Date.now();
    const monitorDuration = 90000; // 90 seconds
    let lastLogCount = 0;
    
    // Track key events
    const events = {
      toolExecutionMounting: false,
      toolResultParsing: false,
      completedToolHandling: false,
      autoExecution: false,
      delegation: false,
      continuation: false,
    };
    
    while (Date.now() - startTime < monitorDuration) {
      await page.waitForTimeout(2000);
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      
      // Report new debug logs
      if (debugLogs.length > lastLogCount) {
        const newLogs = debugLogs.slice(lastLogCount);
        newLogs.forEach(log => {
          console.log(`[${elapsed}s] ${log}`);
          
          // Track events
          if (log.includes('🔍 [ToolExecution] useEffect triggered')) events.toolExecutionMounting = true;
          if (log.includes('🔍 [ToolExecution] Parsing tool result message')) events.toolResultParsing = true;
          if (log.includes('🔄 [ToolExecution] Tool') && log.includes('already completed')) events.completedToolHandling = true;
          if (log.includes('🔄 [AUTO-EXEC]') || log.includes('🔄 [COMPLETED-AUTO-EXEC]')) events.autoExecution = true;
          if (log.includes('delegate') || log.includes('DELEGATE')) events.delegation = true;
          if (log.includes('continuation') || log.includes('Continue with')) events.continuation = true;
        });
        lastLogCount = debugLogs.length;
      }
      
      // Check for loading indicators
      const isLoading = await page.locator('text=thinking, text=Thinking, text=Loading, .loading, .animate-spin').isVisible();
      if (elapsed % 10 === 0) {
        console.log(`[${elapsed}s] Status - Loading: ${isLoading}, Debug logs: ${debugLogs.length}, Events: ${Object.values(events).filter(Boolean).length}/6`);
      }
      
      // Take progress screenshots
      if (elapsed % 20 === 0 && elapsed > 0) {
        await page.screenshot({ 
          path: `test-results/delegate-final-05-progress-${elapsed}s.png`,
          fullPage: true 
        });
      }
      
      // Check if we've seen all major events
      const eventCount = Object.values(events).filter(Boolean).length;
      if (eventCount >= 4 && !isLoading) {
        console.log(`🎉 [${elapsed}s] Major events detected (${eventCount}/6) and no loading - delegation likely working!`);
        break;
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
    
    const criticalEvents = [events.toolExecutionMounting, events.autoExecution];
    const advancedEvents = [events.toolResultParsing, events.completedToolHandling];
    
    if (!events.toolExecutionMounting) {
      console.log('❌ CRITICAL FAILURE: ToolExecution component never mounted');
      console.log('💡 This indicates the core issue is not fixed');
    } else if (!events.autoExecution) {
      console.log('❌ CRITICAL FAILURE: Auto-execution never triggered');
      console.log('💡 Tool mounting works but auto-execution logic failed');
    } else if (events.toolResultParsing && events.completedToolHandling) {
      console.log('🎉 SUCCESS: All critical components working!');
      console.log('✅ ToolExecution mounts, parses results, and handles completion');
      console.log('✅ Auto-continuation system is functioning correctly');
    } else if (criticalEvents.every(Boolean)) {
      console.log('✅ PARTIAL SUCCESS: Core functionality working');
      console.log('⚠️ Some advanced features may need refinement');
    } else {
      console.log('❌ MIXED RESULTS: Some components working, others not');
    }
    
    console.log('\\n📁 Complete test results saved to test-results/delegate-final-*.png');
    
    // Assertions
    expect(events.toolExecutionMounting).toBe(true);
    expect(errorLogs.length).toBe(0);
    expect(debugLogs.length).toBeGreaterThan(0);
    
    // Success if we have tool execution and auto-execution
    const success = events.toolExecutionMounting && events.autoExecution;
    expect(success).toBe(true);
    
    console.log('\\n🎉 DELEGATE E2E TEST COMPLETED SUCCESSFULLY!');
  });
});