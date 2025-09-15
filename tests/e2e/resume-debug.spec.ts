import { test, expect } from '@playwright/test';

/**
 * E2E test specifically for the resume prompt auto-continuation issue
 * Tests: "Find all resumes and make a table of name, school, year graduated, email, and current company"
 */

test.describe('Resume Auto-continuation Debug', () => {

  test('debug resume prompt auto-continuation flow', async ({ page }) => {
    console.log('🔍 Starting resume auto-continuation debug...');
    
    // Navigate to the app
    await page.goto('/', { waitUntil: 'networkidle', timeout: 15000 });
    
    // Set up comprehensive console monitoring
    const consoleLogs: string[] = [];
    const debugLogs: string[] = [];
    const errorLogs: string[] = [];
    const backendLogs: string[] = [];
    
    page.on('console', (msg) => {
      const text = msg.text();
      const type = msg.type();
      
      consoleLogs.push(`[${type}] ${text}`);
      
      // Capture ALL relevant debug messages for this specific flow
      if (text.includes('🔍') || text.includes('🔄') || text.includes('🚀') || 
          text.includes('ToolExecution') || text.includes('AUTO-EXEC') || 
          text.includes('SEND-MESSAGE') || text.includes('Processing tool') ||
          text.includes('AutoExecute config') || text.includes('DELEGATE') ||
          text.includes('useEffect triggered') || text.includes('Early return') ||
          text.includes('google_drive_list') || text.includes('Found cached result') ||
          text.includes('Successfully serialized') || text.includes('continuation') ||
          text.includes('shouldTriggerAI') || text.includes('buildModelRequest')) {
        debugLogs.push(`[${type}] ${text}`);
        console.log(`[🔍 Frontend] ${text}`);
      }
      
      // Capture backend-related logs
      if (text.includes('TOOL REGISTRY') || text.includes('MCP') || 
          text.includes('Tool execution result') || text.includes('DELEGATE TOOL')) {
        backendLogs.push(text);
        console.log(`[🔧 Backend] ${text}`);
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
    
    // Wait for React app to fully load
    await page.waitForTimeout(4000);
    
    // Take initial screenshot
    await page.screenshot({ 
      path: 'test-results/resume-01-initial.png',
      fullPage: true 
    });
    
    // Find chat interface
    console.log('\n💬 Looking for chat interface...');
    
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
      console.log('❌ No chat input found. Taking debug screenshot...');
      await page.screenshot({ path: 'test-results/resume-02-no-input.png' });
      return;
    }
    
    // Send the specific resume prompt
    const resumePrompt = 'Find all resumes and make a table of name, school, year graduated, email, and current company. Rank them by who you think would be the best as a frontend engineer';
    
    console.log(`\n📤 Sending resume prompt:`);
    console.log(`"${resumePrompt}"`);
    
    await chatInput.focus();
    await chatInput.fill(resumePrompt);
    await page.keyboard.press('Enter');
    
    await page.waitForTimeout(2000);
    await page.screenshot({ 
      path: 'test-results/resume-03-message-sent.png',
      fullPage: true 
    });
    
    // Monitor the complete flow for 30 seconds
    console.log('\n⏳ Monitoring complete auto-continuation flow for 30 seconds...');
    console.log('🔍 Watching for:');
    console.log('  - google_drive_list tool execution');
    console.log('  - ToolExecution component mounting');
    console.log('  - Auto-execution logic');
    console.log('  - Delegate tool execution');
    console.log('  - Continuation messages');
    
    const startTime = Date.now();
    const monitorDuration = 30000; // 30 seconds
    let lastDebugLogCount = 0;
    let toolExecutionDetected = false;
    let delegationDetected = false;
    let autoExecDetected = false;
    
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
          if (log.includes('🔥🔥🔥 DELEGATE TOOL')) delegationDetected = true;
          if (log.includes('🔄 [AUTO-EXEC]')) autoExecDetected = true;
        });
        lastDebugLogCount = debugLogs.length;
      }
      
      // Check for UI state changes
      const loadingVisible = await page.locator('text=thinking, text=Thinking, text=Loading, .loading, .animate-spin').isVisible();
      if (loadingVisible && elapsed % 5 === 0) {
        console.log(`🔄 [${elapsed}s] Still showing loading/thinking state`);
      }
      
      // Take progress screenshots every 10 seconds
      if (elapsed % 10 === 0 && elapsed > 0) {
        await page.screenshot({ 
          path: `test-results/resume-04-progress-${elapsed}s.png`,
          fullPage: true 
        });
      }
      
      // Check if delegation occurred (new chat created)
      if (delegationDetected && elapsed > 10) {
        console.log(`🔍 [${elapsed}s] Delegation detected, checking for new chats...`);
        
        // Look for refresh button and click it
        try {
          const refreshButton = page.locator('button[title*="refresh" i], button:has([data-lucide="refresh-cw"])').first();
          if (await refreshButton.isVisible()) {
            console.log(`🔄 [${elapsed}s] Clicking refresh to check for new chats`);
            await refreshButton.click();
            await page.waitForTimeout(2000);
          }
        } catch (error) {
          console.log(`⚠️ [${elapsed}s] Could not find refresh button`);
        }
      }
    }
    
    await page.screenshot({ 
      path: 'test-results/resume-05-final.png',
      fullPage: true 
    });
    
    // Comprehensive analysis
    console.log('\n📊 RESUME AUTO-CONTINUATION ANALYSIS:');
    console.log(`Monitoring duration: 30 seconds`);
    console.log(`Total console messages: ${consoleLogs.length}`);
    console.log(`Frontend debug messages: ${debugLogs.length}`);
    console.log(`Backend messages: ${backendLogs.length}`);
    console.log(`Error messages: ${errorLogs.length}`);
    
    // Key event detection
    console.log('\n🎯 KEY EVENTS DETECTED:');
    console.log(`ToolExecution component triggered: ${toolExecutionDetected}`);
    console.log(`Delegation detected: ${delegationDetected}`);
    console.log(`Auto-execution detected: ${autoExecDetected}`);
    
    // Categorize all debug messages for detailed analysis
    const detailedCategories = {
      // ToolExecution lifecycle
      toolExecutionInit: debugLogs.filter(log => log.includes('🔍 [ToolExecution] useEffect triggered')),
      toolExecutionEarly: debugLogs.filter(log => log.includes('Early return')),
      toolExecutionProcessing: debugLogs.filter(log => log.includes('Processing tool:')),
      toolExecutionConfig: debugLogs.filter(log => log.includes('AutoExecute config')),
      
      // Tool execution flow  
      toolStart: debugLogs.filter(log => log.includes('🚀 [TOOL-EXECUTION]')),
      autoExecFresh: debugLogs.filter(log => log.includes('🔄 [AUTO-EXEC]') && !log.includes('CACHED')),
      autoExecCached: debugLogs.filter(log => log.includes('🔄 [CACHED-AUTO-EXEC]')),
      toolSerialization: debugLogs.filter(log => log.includes('Successfully serialized')),
      
      // Message flow
      sendMessage: debugLogs.filter(log => log.includes('🔄 [SEND-MESSAGE]')),
      shouldTriggerAI: debugLogs.filter(log => log.includes('shouldTriggerAI')),
      buildModelRequest: debugLogs.filter(log => log.includes('buildModelRequest')),
      
      // Specific tools
      googleDriveList: debugLogs.filter(log => log.includes('google_drive_list')),
      delegate: debugLogs.filter(log => log.includes('delegate') || log.includes('DELEGATE')),
      
      // Cache handling
      cachedResults: debugLogs.filter(log => log.includes('Found cached result')),
      continuation: debugLogs.filter(log => log.includes('continuation')),
    };
    
    console.log('\n📈 DETAILED FLOW ANALYSIS:');
    Object.entries(detailedCategories).forEach(([name, logs]) => {
      console.log(`${name}: ${logs.length} events`);
      if (logs.length > 0 && logs.length <= 3) {
        logs.forEach(log => console.log(`  → ${log.substring(log.indexOf(']') + 2)}`));
      } else if (logs.length > 3) {
        console.log(`  → First: ${logs[0].substring(logs[0].indexOf(']') + 2)}`);
        console.log(`  → Last: ${logs[logs.length - 1].substring(logs[logs.length - 1].indexOf(']') + 2)}`);
      }
    });
    
    // Show backend logs if any
    if (backendLogs.length > 0) {
      console.log('\n🔧 BACKEND EVENTS:');
      backendLogs.slice(-5).forEach(log => console.log(`  → ${log}`));
    }
    
    // Show errors if any
    if (errorLogs.length > 0) {
      console.log('\n❌ JAVASCRIPT ERRORS:');
      errorLogs.forEach(error => console.log(`  → ${error}`));
    }
    
    // Final diagnosis specific to resume flow
    console.log('\n🎯 RESUME FLOW DIAGNOSIS:');
    
    if (detailedCategories.toolExecutionInit.length === 0) {
      console.log('🚨 CRITICAL: ToolExecution component never mounted');
      console.log('💡 The google_drive_list tool completed but UI component was not created');
      console.log('💡 This is the ROOT CAUSE of the auto-continuation failure');
    } else if (detailedCategories.toolExecutionEarly.length > 0) {
      console.log('🚨 CRITICAL: ToolExecution mounted but exited early');
      console.log('💡 Check missing dependencies: chatId, agentConfig, or currentTool');
    } else if (detailedCategories.autoExecFresh.length === 0 && detailedCategories.autoExecCached.length === 0) {
      console.log('🚨 CRITICAL: Auto-execution never triggered');
      console.log('💡 Check agentSpecificToolContext autoExecute configuration or shouldAutoExecute logic');
    } else if (detailedCategories.sendMessage.length === 0) {
      console.log('🚨 CRITICAL: Tool executed but continuation message never sent');
      console.log('💡 Check sendMessage call in tool completion handler');
    } else if (!delegationDetected) {
      console.log('🚨 ISSUE: Resume processing should trigger delegation but none detected');
      console.log('💡 May indicate delegate tool is not being used for complex tasks');
    } else {
      console.log('✅ All major components working - issue may be in specific logic or timing');
    }
    
    console.log('\n📁 Complete debug analysis saved to test-results/resume-*.png');
    console.log('🔍 This analysis shows exactly where the auto-continuation breaks in the resume flow');
  });
});
