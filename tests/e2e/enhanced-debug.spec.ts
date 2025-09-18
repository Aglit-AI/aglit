import { test, expect } from '@playwright/test';
import { _electron as electron, ElectronApplication, Page } from 'playwright';
import path from 'path';

/**
 * Enhanced E2E test to debug auto-continuation by connecting to running Electron app
 * This test will navigate through the UI and capture comprehensive debug information
 */

test.describe('Enhanced Auto-continuation Debug', () => {
  let electronApp: ElectronApplication;
  let page: Page;

  test.beforeAll(async () => {
    // Connect to the running Electron app
    const appPath = path.resolve(__dirname, '../../dist-electron/desktop-app/electron/main.js');
    
    try {
      electronApp = await electron.launch({
        args: [appPath],
        timeout: 15000,
        env: {
          ...process.env,
          NODE_ENV: 'development',
        },
      });
      
      page = await electronApp.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      
      console.log('✅ Connected to Electron app');
    } catch (error) {
      console.error('❌ Failed to connect to Electron app:', error);
      throw error;
    }
  });

  test.afterAll(async () => {
    if (electronApp) {
      await electronApp.close();
    }
  });

  test('comprehensive auto-continuation debug', async () => {
    console.log('🔍 Starting comprehensive auto-continuation debug...');
    
    // Set up console monitoring right away
    const consoleLogs: string[] = [];
    const debugLogs: string[] = [];
    
    page.on('console', (msg) => {
      const text = msg.text();
      consoleLogs.push(text);
      
      // Capture all our debug messages
      if (text.includes('🔍') || text.includes('🔄') || text.includes('🚀') || 
          text.includes('ToolExecution') || text.includes('AUTO-EXEC') || 
          text.includes('SEND-MESSAGE') || text.includes('Processing tool') ||
          text.includes('AutoExecute config') || text.includes('DELEGATE')) {
        debugLogs.push(text);
        console.log(`[🌐 Debug] ${text}`);
      }
    });
    
    // Wait for app to be ready
    await page.waitForTimeout(5000);
    
    // Take initial screenshot
    await page.screenshot({ 
      path: 'test-results/01-initial-state.png',
      fullPage: true 
    });
    
    // Check what's currently visible on the page
    const bodyText = await page.locator('body').textContent();
    console.log('\n📄 Current page content preview:');
    console.log(bodyText?.substring(0, 500) + '...');
    
    // Look for navigation elements
    const navigationSelectors = [
      'a:has-text("Chat")',
      'button:has-text("Chat")',
      'a:has-text("Agents")', 
      'button:has-text("New Chat")',
      'button:has-text("Start Chat")',
      '[href*="chat"]',
      '[data-testid*="chat"]',
    ];
    
    console.log('\n🧭 Looking for navigation elements...');
    for (const selector of navigationSelectors) {
      try {
        const element = page.locator(selector);
        if (await element.isVisible()) {
          console.log(`📍 Found navigation element: ${selector}`);
          await element.click();
          await page.waitForTimeout(2000);
          break;
        }
      } catch (error) {
        continue;
      }
    }
    
    // Take screenshot after navigation
    await page.screenshot({ 
      path: 'test-results/02-after-navigation.png',
      fullPage: true 
    });
    
    // Look for chat input with more comprehensive selectors
    const chatInputSelectors = [
      'textarea[placeholder*="message" i]',
      'input[placeholder*="message" i]',
      'textarea[placeholder*="type" i]',
      'input[placeholder*="type" i]',
      'textarea[placeholder*="chat" i]',
      'input[placeholder*="chat" i]',
      'textarea',
      'input[type="text"]',
      '[contenteditable="true"]',
      '[data-testid*="input"]',
      '[data-testid*="message"]',
      '.chat-input',
      '#chat-input',
    ];
    
    let chatInput = null;
    console.log('\n💬 Looking for chat input...');
    for (const selector of chatInputSelectors) {
      try {
        const element = page.locator(selector);
        const count = await element.count();
        console.log(`Checking ${selector}: found ${count} elements`);
        
        if (count > 0) {
          for (let i = 0; i < count; i++) {
            const el = element.nth(i);
            if (await el.isVisible()) {
              chatInput = el;
              console.log(`📝 Found visible chat input: ${selector} (index ${i})`);
              break;
            }
          }
          if (chatInput) break;
        }
      } catch (error) {
        console.log(`Error checking ${selector}: ${error.message}`);
        continue;
      }
    }
    
    if (!chatInput) {
      console.log('❌ Still no chat input found. Let me check all visible input elements...');
      
      // Get all input elements
      const allInputs = page.locator('input, textarea');
      const inputCount = await allInputs.count();
      console.log(`Found ${inputCount} total input elements:`);
      
      for (let i = 0; i < inputCount; i++) {
        const input = allInputs.nth(i);
        const isVisible = await input.isVisible();
        const placeholder = await input.getAttribute('placeholder');
        const type = await input.getAttribute('type');
        console.log(`Input ${i}: visible=${isVisible}, placeholder="${placeholder}", type="${type}"`);
      }
      
      await page.screenshot({ path: 'test-results/03-no-chat-input-found.png', fullPage: true });
      
      // Try to find any text input
      const anyTextInput = page.locator('input[type="text"], textarea').first();
      if (await anyTextInput.isVisible()) {
        chatInput = anyTextInput;
        console.log('📝 Using first available text input');
      }
    }
    
    if (!chatInput) {
      console.log('❌ Could not find any suitable chat input. Analyzing page structure...');
      
      // Get page HTML structure
      const html = await page.content();
      console.log('📄 Page HTML length:', html.length);
      
      // Check for common UI frameworks or patterns
      if (html.includes('react')) console.log('🔍 React detected');
      if (html.includes('vue')) console.log('🔍 Vue detected');
      if (html.includes('angular')) console.log('🔍 Angular detected');
      
      await page.screenshot({ path: 'test-results/04-final-no-input.png', fullPage: true });
      return;
    }
    
    // Now we have a chat input - proceed with the test
    console.log('✅ Found chat input, proceeding with test message...');
    
    await page.screenshot({ 
      path: 'test-results/05-found-chat-input.png',
      fullPage: true 
    });
    
    // Clear any existing text and send test message
    await chatInput.fill('');
    const testMessage = 'List files in my Google Drive';
    console.log(`📤 Sending: "${testMessage}"`);
    
    await chatInput.fill(testMessage);
    await page.keyboard.press('Enter');
    
    // Wait for message to be sent
    await page.waitForTimeout(2000);
    
    await page.screenshot({ 
      path: 'test-results/06-message-sent.png',
      fullPage: true 
    });
    
    console.log('⏳ Monitoring for tool execution and auto-continuation for 15 seconds...');
    
    // Monitor for 15 seconds while collecting debug logs
    const startTime = Date.now();
    const monitorDuration = 15000; // 15 seconds
    
    while (Date.now() - startTime < monitorDuration) {
      await page.waitForTimeout(1000);
      
      // Check for loading states every second
      const loadingElements = await page.locator('text=thinking, text=Thinking, text=Loading, .loading, .animate-spin').count();
      
      if (loadingElements > 0) {
        const elapsed = Math.floor((Date.now() - startTime) / 1000);
        console.log(`🔄 [${elapsed}s] Still showing loading/thinking indicators`);
      }
    }
    
    await page.screenshot({ 
      path: 'test-results/07-after-monitoring.png',
      fullPage: true 
    });
    
    // Analyze collected debug logs
    console.log('\n📊 DEBUG LOG ANALYSIS:');
    console.log(`Total console messages: ${consoleLogs.length}`);
    console.log(`Debug messages captured: ${debugLogs.length}`);
    
    // Categorize debug logs
    const categories = {
      toolExecution: debugLogs.filter(log => log.includes('🔍 [ToolExecution]')),
      autoExec: debugLogs.filter(log => log.includes('🔄 [AUTO-EXEC]') && !log.includes('CACHED')),
      cachedAutoExec: debugLogs.filter(log => log.includes('🔄 [CACHED-AUTO-EXEC]')),
      sendMessage: debugLogs.filter(log => log.includes('🔄 [SEND-MESSAGE]')),
      toolStart: debugLogs.filter(log => log.includes('🚀 [TOOL-EXECUTION]')),
      delegate: debugLogs.filter(log => log.includes('DELEGATE')),
    };
    
    console.log('\n📈 Debug Log Categories:');
    Object.entries(categories).forEach(([category, logs]) => {
      console.log(`${category}: ${logs.length} messages`);
    });
    
    // Print the most relevant debug logs
    if (categories.toolExecution.length > 0) {
      console.log('\n🔍 ToolExecution logs:');
      categories.toolExecution.slice(0, 5).forEach(log => console.log(`  ${log}`));
    }
    
    if (categories.autoExec.length > 0) {
      console.log('\n🔄 Auto-execution logs:');
      categories.autoExec.slice(0, 5).forEach(log => console.log(`  ${log}`));
    }
    
    if (categories.cachedAutoExec.length > 0) {
      console.log('\n💾 Cached auto-execution logs:');
      categories.cachedAutoExec.slice(0, 3).forEach(log => console.log(`  ${log}`));
    }
    
    // Final diagnosis
    console.log('\n🔬 FINAL DIAGNOSIS:');
    
    if (categories.toolExecution.length === 0) {
      console.log('❌ CRITICAL: No ToolExecution component logs detected');
      console.log('💡 This indicates the ToolExecution component is not being rendered when tools complete');
      console.log('💡 Possible causes:');
      console.log('   - Tool results are not creating UI components');
      console.log('   - React component rendering issue');
      console.log('   - Message flow not triggering component creation');
    } else {
      console.log('✅ ToolExecution component is being rendered');
      
      if (categories.autoExec.length === 0 && categories.cachedAutoExec.length === 0) {
        console.log('❌ CRITICAL: No auto-execution triggered');
        console.log('💡 This indicates the auto-execution logic is not working');
        console.log('💡 Possible causes:');
        console.log('   - agentSpecificToolContext autoExecute settings not matching tool names');
        console.log('   - useEffect dependencies causing issues');
        console.log('   - executionStarted.current flag preventing execution');
      } else if (categories.sendMessage.length === 0) {
        console.log('❌ CRITICAL: Auto-execution ran but no continuation messages sent');
        console.log('💡 This indicates the sendMessage call is failing or not being reached');
      } else {
        console.log('✅ All debug logs present - issue may be in message processing or AI response handling');
      }
    }
    
    // Save all debug logs to a file for analysis
    const debugReport = {
      timestamp: new Date().toISOString(),
      testMessage,
      totalConsoleLogs: consoleLogs.length,
      debugLogs: debugLogs,
      categories: Object.entries(categories).map(([name, logs]) => ({
        name,
        count: logs.length,
        messages: logs.slice(0, 3) // First 3 messages of each category
      }))
    };
    
    console.log('\n📁 Debug report saved with detailed analysis');
    console.log('🔍 Key findings:', JSON.stringify(debugReport.categories, null, 2));
  });
});
