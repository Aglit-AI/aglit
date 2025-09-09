import { test, expect } from '@playwright/test';
import { chromium, Browser, Page } from 'playwright';

/**
 * E2E test that connects to the running development server
 * This will test the actual live application at http://localhost:5173
 * 
 * Prerequisites: Run `npm run dev` first
 */

test.describe('Connect to Development Server', () => {
  let browser: Browser;
  let page: Page;

  test.beforeAll(async () => {
    // Connect to the running development server directly
    browser = await chromium.launch({ headless: false, slowMo: 1000 });
    page = await browser.newPage();
    
    console.log('🌐 Connecting to development server at http://localhost:5173');
    
    try {
      await page.goto('http://localhost:5173', { waitUntil: 'domcontentloaded', timeout: 10000 });
      console.log('✅ Connected to development server');
    } catch (error) {
      console.error('❌ Failed to connect to development server');
      console.error('💡 Make sure `npm run dev` is running');
      throw error;
    }
  });

  test.afterAll(async () => {
    if (browser) {
      await browser.close();
    }
  });

  test('debug auto-continuation in live development environment', async () => {
    console.log('🔍 Starting live development auto-continuation debug...');
    
    // Set up comprehensive console monitoring
    const consoleLogs: string[] = [];
    const debugLogs: string[] = [];
    const errorLogs: string[] = [];
    
    page.on('console', (msg) => {
      const text = msg.text();
      const type = msg.type();
      
      consoleLogs.push(`[${type}] ${text}`);
      
      // Capture our specific debug messages
      if (text.includes('🔍') || text.includes('🔄') || text.includes('🚀') || 
          text.includes('ToolExecution') || text.includes('AUTO-EXEC') || 
          text.includes('SEND-MESSAGE') || text.includes('Processing tool') ||
          text.includes('AutoExecute config') || text.includes('DELEGATE') ||
          text.includes('useEffect triggered') || text.includes('Early return')) {
        debugLogs.push(`[${type}] ${text}`);
        console.log(`[🔍 Live Debug] ${text}`);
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
    
    // Wait for React app to load
    await page.waitForTimeout(3000);
    
    // Take initial screenshot
    await page.screenshot({ 
      path: 'test-results/dev-01-initial.png',
      fullPage: true 
    });
    
    // Check what's loaded
    const bodyText = await page.locator('body').textContent();
    console.log('\n📄 Live app content preview:');
    console.log(bodyText?.substring(0, 500) + '...');
    
    // Navigate to chat if needed - look for common UI elements
    const navigationElements = [
      'a[href*="chat" i]',
      'button:has-text("New Chat")',
      'button:has-text("Start Chat")', 
      'button:has-text("Chat")',
      '[data-testid*="chat"]',
      '.nav-item:has-text("Chat")',
    ];
    
    console.log('\n🧭 Looking for navigation to chat...');
    for (const selector of navigationElements) {
      try {
        const element = page.locator(selector);
        if (await element.isVisible()) {
          console.log(`📍 Clicking navigation: ${selector}`);
          await element.click();
          await page.waitForTimeout(2000);
          break;
        }
      } catch (error) {
        continue;
      }
    }
    
    await page.screenshot({ 
      path: 'test-results/dev-02-after-nav.png',
      fullPage: true 
    });
    
    // Look for chat input with extensive selectors
    const chatSelectors = [
      'textarea[placeholder*="message" i]',
      'textarea[placeholder*="type" i]', 
      'textarea[placeholder*="ask" i]',
      'textarea[placeholder*="chat" i]',
      'input[placeholder*="message" i]',
      'input[placeholder*="type" i]',
      'input[placeholder*="ask" i]',
      'input[placeholder*="chat" i]',
      'textarea',
      'input[type="text"]',
      '[contenteditable="true"]',
      '[role="textbox"]',
      '.chat-input',
      '.message-input',
      '#chat-input',
      '#message-input',
      'div[data-slate-editor]', // Slate.js editor
    ];
    
    let chatInput = null;
    console.log('\n💬 Searching for chat input...');
    
    for (const selector of chatSelectors) {
      try {
        const elements = page.locator(selector);
        const count = await elements.count();
        
        if (count > 0) {
          console.log(`Found ${count} elements matching: ${selector}`);
          
          for (let i = 0; i < count; i++) {
            const element = elements.nth(i);
            const isVisible = await element.isVisible();
            const isEnabled = await element.isEnabled();
            
            if (isVisible && isEnabled) {
              chatInput = element;
              console.log(`✅ Using chat input: ${selector} (index ${i})`);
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
      console.log('❌ No chat input found. Checking all interactive elements...');
      
      // List all potentially interactive elements
      const allInteractive = page.locator('input, textarea, [contenteditable], [role="textbox"]');
      const count = await allInteractive.count();
      
      console.log(`Found ${count} interactive elements:`);
      for (let i = 0; i < Math.min(count, 10); i++) {
        const el = allInteractive.nth(i);
        const tagName = await el.evaluate(el => el.tagName);
        const placeholder = await el.getAttribute('placeholder');
        const role = await el.getAttribute('role');
        const className = await el.getAttribute('class');
        const isVisible = await el.isVisible();
        
        console.log(`${i}: ${tagName} placeholder="${placeholder}" role="${role}" class="${className}" visible=${isVisible}`);
      }
      
      await page.screenshot({ path: 'test-results/dev-03-no-input.png' });
      return;
    }
    
    console.log('✅ Found chat input, proceeding with test...');
    
    await page.screenshot({ 
      path: 'test-results/dev-04-found-input.png',
      fullPage: true 
    });
    
    // Focus and clear the input
    await chatInput.focus();
    await chatInput.fill('');
    
    // Send a test message that should trigger tool execution
    const testMessage = 'List my Google Drive files';
    console.log(`📤 Sending test message: "${testMessage}"`);
    
    await chatInput.fill(testMessage);
    await page.keyboard.press('Enter');
    
    // Wait for the message to appear
    await page.waitForTimeout(2000);
    
    await page.screenshot({ 
      path: 'test-results/dev-05-message-sent.png',
      fullPage: true 
    });
    
    // Monitor for auto-continuation for 20 seconds
    console.log('⏳ Monitoring auto-continuation for 20 seconds...');
    console.log('🔍 Watching for debug logs...');
    
    const startTime = Date.now();
    const monitorDuration = 20000;
    let lastLogCount = 0;
    
    while (Date.now() - startTime < monitorDuration) {
      await page.waitForTimeout(1000);
      
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      
      // Report new debug logs
      if (debugLogs.length > lastLogCount) {
        const newLogs = debugLogs.slice(lastLogCount);
        newLogs.forEach(log => console.log(`[${elapsed}s] ${log}`));
        lastLogCount = debugLogs.length;
      }
      
      // Check for loading/thinking indicators
      const loadingSelectors = [
        'text="thinking"', 'text="Thinking"', 'text="Loading"',
        '.loading', '.animate-spin', '[data-loading="true"]'
      ];
      
      for (const selector of loadingSelectors) {
        try {
          if (await page.locator(selector).isVisible()) {
            console.log(`🔄 [${elapsed}s] Still showing: ${selector}`);
            break;
          }
        } catch (error) {
          continue;
        }
      }
      
      // Take periodic screenshots
      if (elapsed % 5 === 0) {
        await page.screenshot({ 
          path: `test-results/dev-06-monitor-${elapsed}s.png`,
          fullPage: true 
        });
      }
    }
    
    console.log('\n📊 COMPREHENSIVE DEBUG ANALYSIS:');
    console.log(`Total console messages: ${consoleLogs.length}`);
    console.log(`Debug messages: ${debugLogs.length}`);
    console.log(`Error messages: ${errorLogs.length}`);
    
    // Categorize debug messages
    const categories = {
      toolExecutionInit: debugLogs.filter(log => log.includes('🔍 [ToolExecution] useEffect triggered')),
      toolExecutionEarly: debugLogs.filter(log => log.includes('Early return')),
      toolExecutionProcessing: debugLogs.filter(log => log.includes('Processing tool:')),
      autoExecuteConfig: debugLogs.filter(log => log.includes('AutoExecute config')),
      toolStart: debugLogs.filter(log => log.includes('🚀 [TOOL-EXECUTION]')),
      autoExec: debugLogs.filter(log => log.includes('🔄 [AUTO-EXEC]') && !log.includes('CACHED')),
      cachedAutoExec: debugLogs.filter(log => log.includes('🔄 [CACHED-AUTO-EXEC]')),
      sendMessage: debugLogs.filter(log => log.includes('🔄 [SEND-MESSAGE]')),
      delegate: debugLogs.filter(log => log.includes('DELEGATE')),
    };
    
    console.log('\n📈 Debug Categories:');
    Object.entries(categories).forEach(([name, logs]) => {
      console.log(`${name}: ${logs.length}`);
      if (logs.length > 0) {
        console.log(`  Latest: ${logs[logs.length - 1]}`);
      }
    });
    
    // Show errors if any
    if (errorLogs.length > 0) {
      console.log('\n❌ JavaScript Errors:');
      errorLogs.slice(-5).forEach(error => console.log(`  ${error}`));
    }
    
    // Final diagnosis
    console.log('\n🎯 ROOT CAUSE ANALYSIS:');
    
    if (categories.toolExecutionInit.length === 0) {
      console.log('🚨 CRITICAL: ToolExecution useEffect never triggered');
      console.log('💡 This means the ToolExecution component is not mounting when tools complete');
    } else if (categories.toolExecutionEarly.length > 0) {
      console.log('🚨 CRITICAL: ToolExecution useEffect triggering but exiting early');
      console.log('💡 Check the early return conditions: chatId, agentConfig, currentTool');
      console.log(`   Early returns: ${categories.toolExecutionEarly.length}`);
    } else if (categories.autoExecuteConfig.length === 0) {
      console.log('🚨 CRITICAL: Never reached autoExecute config check');
      console.log('💡 Issue in the logic before configuration check');
    } else if (categories.toolStart.length === 0) {
      console.log('🚨 CRITICAL: Auto-execute configured but never started');
      console.log('💡 Check shouldAutoExecute logic and executionStarted flag');
    } else if (categories.autoExec.length === 0 && categories.cachedAutoExec.length === 0) {
      console.log('🚨 CRITICAL: Tool execution started but never completed');
      console.log('💡 Check handleApproveAction or tool execution pipeline');
    } else if (categories.sendMessage.length === 0) {
      console.log('🚨 CRITICAL: Tool completed but continuation message never sent');
      console.log('💡 Check sendMessage call in auto-execution completion handler');
    } else {
      console.log('✅ All debug stages present - issue may be in message processing or AI response');
    }
    
    await page.screenshot({ 
      path: 'test-results/dev-07-final.png',
      fullPage: true 
    });
    
    console.log('\n📁 Debug complete. Check test-results/ for screenshots and analysis.');
  });
});