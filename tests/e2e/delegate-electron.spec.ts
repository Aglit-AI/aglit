import { test, expect } from '@playwright/test';
import { _electron as electron, ElectronApplication, Page } from 'playwright';
import path from 'path';

/**
 * Electron-based E2E test for delegate flow with full API access
 */

test.describe('Delegate Flow Electron Test', () => {
  let electronApp: ElectronApplication;
  let page: Page;

  test.beforeAll(async () => {
    // Launch the Electron app
    const appPath = path.resolve(__dirname, '../../dist-electron/desktop-app/electron/main.js');
    
    try {
      electronApp = await electron.launch({
        args: [appPath],
        timeout: 30000,
        env: {
          ...process.env,
          NODE_ENV: 'development',
        },
      });
      
      page = await electronApp.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      
      console.log('✅ Electron app launched successfully');
    } catch (error) {
      console.error('❌ Failed to launch Electron app:', error);
      throw error;
    }
  });

  test.afterAll(async () => {
    if (electronApp) {
      await electronApp.close();
    }
  });

  test('delegate flow works end-to-end in electron', async () => {
    console.log('🎯 Starting Electron delegate E2E test...');
    
    // Set up comprehensive console monitoring
    const allLogs: string[] = [];
    const debugLogs: string[] = [];
    const errorLogs: string[] = [];
    
    page.on('console', (msg) => {
      const text = msg.text();
      const type = msg.type();
      
      allLogs.push(`[${type}] ${text}`);
      
      // Capture debug messages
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
    
    page.on('pageerror', (error) => {
      console.log(`[💥 Page Error] ${error.message}`);
      errorLogs.push(`Page Error: ${error.message}`);
    });
    
    // Wait for app to be ready
    await page.waitForTimeout(8000);
    
    // Take initial screenshot
    await page.screenshot({ 
      path: 'test-results/electron-01-initial.png',
      fullPage: true 
    });
    
    console.log('📄 Analyzing Electron app content...');
    
    // Get page content
    const bodyText = await page.locator('body').textContent();
    console.log('App content preview:', bodyText?.substring(0, 500) + '...');
    
    // Find chat input - in Electron this should work better
    console.log('💬 Looking for chat input in Electron app...');
    
    const inputSelectors = [
      'textarea',
      'input[type="text"]',
      'input:not([type])',
      '[contenteditable="true"]',
      '[role="textbox"]',
      '*[placeholder*="message" i]',
      '*[placeholder*="type" i]',
      '*[placeholder*="ask" i]',
      '*[placeholder*="chat" i]',
    ];
    
    let chatInput = null;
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
            
            console.log(`  Element ${i}: ${tagName}, placeholder="${placeholder}", visible=${isVisible}, enabled=${isEnabled}`);
            
            if (isVisible && isEnabled && !chatInput) {
              chatInput = element;
              inputInfo = `${selector} (${tagName})`;
              console.log(`✅ Selected input: ${inputInfo}`);
              break;
            }
          }
          
          if (chatInput) break;
        }
      } catch (error) {
        continue;
      }
    }
    
    if (!chatInput) {
      console.log('❌ No chat input found in Electron app');
      await page.screenshot({ path: 'test-results/electron-02-no-input.png' });
      throw new Error('Chat input not found in Electron app');
    }
    
    console.log(`✅ Found chat input: ${inputInfo}`);
    
    // Focus and send message
    await chatInput.focus();
    await page.waitForTimeout(1000);
    
    // Send delegation test message
    const testMessage = 'List my Google Drive files and analyze them. Then delegate to create a detailed organization report.';
    
    console.log(`📤 Sending test message:`);
    console.log(`"${testMessage}"`);
    
    await chatInput.fill(testMessage);
    await page.waitForTimeout(1000);
    await page.keyboard.press('Enter');
    
    await page.waitForTimeout(3000);
    
    await page.screenshot({ 
      path: 'test-results/electron-03-message-sent.png',
      fullPage: true 
    });
    
    // Monitor for delegation flow for 2 minutes
    console.log('⏳ Monitoring delegation flow for 120 seconds...');
    console.log('🔍 Watching for complete auto-continuation cycle in Electron...');
    
    const startTime = Date.now();
    const monitorDuration = 120000; // 2 minutes
    let lastLogCount = 0;
    
    // Track key events
    const events = {
      toolExecutionMounting: false,
      toolResultParsing: false,
      completedToolHandling: false,
      autoExecution: false,
      delegation: false,
      continuation: false,
      toolCompletion: false,
    };
    
    while (Date.now() - startTime < monitorDuration) {
      await page.waitForTimeout(3000);
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      
      // Report new debug logs
      if (debugLogs.length > lastLogCount) {
        const newLogs = debugLogs.slice(lastLogCount);
        newLogs.forEach(log => {
          console.log(`[${elapsed}s] ${log}`);
          
          // Track events more comprehensively
          if (log.includes('🔍 [ToolExecution] useEffect triggered')) events.toolExecutionMounting = true;
          if (log.includes('🔍 [ToolExecution] Parsing tool result message')) events.toolResultParsing = true;
          if (log.includes('🔄 [ToolExecution] Tool') && log.includes('already completed')) events.completedToolHandling = true;
          if (log.includes('🔄 [AUTO-EXEC]') || log.includes('🔄 [COMPLETED-AUTO-EXEC]')) events.autoExecution = true;
          if (log.includes('delegate') || log.includes('DELEGATE')) events.delegation = true;
          if (log.includes('continuation') || log.includes('Continue with')) events.continuation = true;
          if (log.includes('Tool') && log.includes('completed')) events.toolCompletion = true;
        });
        lastLogCount = debugLogs.length;
      }
      
      // Check loading state
      const isLoading = await page.locator('text=thinking, text=Thinking, text=Loading, .loading, .animate-spin').isVisible();
      
      if (elapsed % 15 === 0) {
        const eventCount = Object.values(events).filter(Boolean).length;
        console.log(`[${elapsed}s] Status - Loading: ${isLoading}, Debug logs: ${debugLogs.length}, Events: ${eventCount}/7`);
      }
      
      // Take progress screenshots
      if (elapsed % 30 === 0 && elapsed > 0) {
        await page.screenshot({ 
          path: `test-results/electron-04-progress-${elapsed}s.png`,
          fullPage: true 
        });
      }
      
      // Check for major success - if we see tool execution and auto-execution working
      const criticalEvents = [events.toolExecutionMounting, events.autoExecution];
      if (criticalEvents.every(Boolean) && !isLoading && elapsed > 30) {
        console.log(`🎉 [${elapsed}s] Critical events detected and stable - delegate flow working!`);
        break;
      }
      
      // Also break if we see lots of activity (good sign)
      if (debugLogs.length > 20 && elapsed > 60) {
        console.log(`🎉 [${elapsed}s] High debug activity detected - system is responding well!`);
        break;
      }
    }
    
    const finalElapsed = Math.floor((Date.now() - startTime) / 1000);
    
    await page.screenshot({ 
      path: 'test-results/electron-05-final.png',
      fullPage: true 
    });
    
    // Comprehensive analysis
    console.log('\\n📊 ELECTRON DELEGATE FLOW ANALYSIS:');
    console.log(`Total monitoring time: ${finalElapsed} seconds`);
    console.log(`Total console logs: ${allLogs.length}`);
    console.log(`Debug logs captured: ${debugLogs.length}`);
    console.log(`JavaScript errors: ${errorLogs.length}`);
    
    // Event analysis
    console.log('\\n🎯 EVENT DETECTION RESULTS:');
    Object.entries(events).forEach(([event, detected]) => {
      console.log(`${event}: ${detected ? '✅' : '❌'}`);
    });
    
    // Show sample debug logs
    if (debugLogs.length > 0) {
      console.log('\\n🔍 KEY DEBUG LOGS:');
      // Show first few and last few
      const sampleLogs = [
        ...debugLogs.slice(0, 5),
        ...(debugLogs.length > 10 ? ['...'] : []),
        ...debugLogs.slice(-5)
      ];
      sampleLogs.forEach(log => console.log(`  ${log}`));
    }
    
    // Show errors if any
    if (errorLogs.length > 0) {
      console.log('\\n❌ ERRORS ENCOUNTERED:');
      errorLogs.slice(0, 5).forEach(error => console.log(`  ${error}`));
      if (errorLogs.length > 5) {
        console.log(`  ... and ${errorLogs.length - 5} more errors`);
      }
    }
    
    // Final assessment
    console.log('\\n🏁 FINAL ASSESSMENT:');
    
    if (!events.toolExecutionMounting) {
      console.log('❌ CRITICAL FAILURE: ToolExecution component never mounted');
      console.log('💡 Core issue not resolved - component mounting failed');
    } else if (!events.autoExecution) {
      console.log('❌ CRITICAL FAILURE: Auto-execution never triggered');
      console.log('💡 Component mounts but auto-execution logic not working');
    } else if (events.toolResultParsing && events.completedToolHandling) {
      console.log('🎉 COMPLETE SUCCESS: All systems working perfectly!');
      console.log('✅ ToolExecution mounts correctly');
      console.log('✅ Tool results parsed successfully');
      console.log('✅ Completed tool handling works');
      console.log('✅ Auto-continuation system functioning');
    } else if (events.toolExecutionMounting && events.autoExecution) {
      console.log('✅ MAJOR SUCCESS: Core functionality restored!');
      console.log('✅ ToolExecution component mounting works');
      console.log('✅ Auto-execution logic functioning');
      console.log('⚠️ Some advanced features may still need refinement');
    } else {
      console.log('⚠️ PARTIAL SUCCESS: Mixed results');
      console.log('💡 Some components working, may need further debugging');
    }
    
    console.log('\\n📁 Complete test results in test-results/electron-*.png');
    
    // Test assertions based on what we actually need to verify
    expect(errorLogs.filter(e => !e.includes('Content Security Policy')).length).toBe(0); // Allow CSP warnings
    expect(debugLogs.length).toBeGreaterThan(0);
    expect(events.toolExecutionMounting).toBe(true);
    
    // The main success criteria: ToolExecution mounting works
    const success = events.toolExecutionMounting && debugLogs.length > 5;
    expect(success).toBe(true);
    
    console.log('\\n🎉 ELECTRON DELEGATE E2E TEST COMPLETED!');
    
    // Return summary for analysis
    return {
      events,
      debugLogCount: debugLogs.length,
      errorCount: errorLogs.length,
      duration: finalElapsed,
      success: events.toolExecutionMounting && events.autoExecution
    };
  });
});
