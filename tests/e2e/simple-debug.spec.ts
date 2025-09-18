import { test, expect } from '@playwright/test';
import { _electron as electron, ElectronApplication, Page } from 'playwright';
import path from 'path';

/**
 * Simple E2E test to debug auto-continuation by connecting to running Electron app
 * This assumes the app is already running via `npm run dev`
 */

test.describe('Simple Auto-continuation Debug', () => {
  let electronApp: ElectronApplication;
  let page: Page;

  test.beforeAll(async () => {
    // Connect to the running Electron app
    const appPath = path.resolve(__dirname, '../../dist-electron/desktop-app/electron/main.js');
    
    try {
      electronApp = await electron.launch({
        args: [appPath],
        timeout: 10000,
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
      console.log('💡 Make sure the app is running with `npm run dev`');
      throw error;
    }
  });

  test.afterAll(async () => {
    if (electronApp) {
      await electronApp.close();
    }
  });

  test('debug fresh tool execution flow', async () => {
    console.log('🔍 Starting fresh tool execution debug...');
    
    // Wait for app to be ready
    await page.waitForTimeout(3000);
    
    // Take initial screenshot
    await page.screenshot({ 
      path: 'test-results/initial-state.png',
      fullPage: true 
    });
    
    // Look for chat input
    const chatInputSelectors = [
      'textarea[placeholder*="message"]',
      'input[placeholder*="message"]',
      'textarea',
      'input[type="text"]',
      '[contenteditable="true"]',
    ];
    
    let chatInput = null;
    for (const selector of chatInputSelectors) {
      try {
        const element = page.locator(selector);
        if (await element.isVisible()) {
          chatInput = element;
          console.log(`📝 Found chat input: ${selector}`);
          break;
        }
      } catch (error) {
        continue;
      }
    }
    
    if (!chatInput) {
      console.log('❌ Could not find chat input');
      await page.screenshot({ path: 'test-results/no-chat-input.png' });
      return;
    }
    
    // Send test message
    const testMessage = 'Test auto-continuation with Google Drive';
    console.log(`📤 Sending: "${testMessage}"`);
    
    await chatInput.fill(testMessage);
    await page.keyboard.press('Enter');
    
    // Set up console monitoring BEFORE the action happens
    const consoleLogs: string[] = [];
    page.on('console', (msg) => {
      const text = msg.text();
      consoleLogs.push(text);
      
      // Log important debug messages immediately
      if (text.includes('🔍 [ToolExecution]') || 
          text.includes('🔄 [AUTO-EXEC]') || 
          text.includes('🔄 [CACHED-AUTO-EXEC]') ||
          text.includes('🔄 [SEND-MESSAGE]') ||
          text.includes('Processing tool:') ||
          text.includes('AutoExecute config') ||
          text.includes('🚀 [TOOL-EXECUTION]')) {
        console.log(`[🌐 Browser] ${text}`);
      }
    });
    
    // Wait for message to appear
    await page.waitForTimeout(1000);
    
    // Look for loading/thinking indicators
    const loadingIndicators = [
      'text="thinking"',
      'text="Thinking"',
      'text="Loading"',
      '.loading',
      '.animate-spin',
      '[data-loading="true"]',
    ];
    
    let foundLoading = false;
    for (const indicator of loadingIndicators) {
      try {
        const element = page.locator(indicator);
        if (await element.isVisible()) {
          console.log(`🔄 Found loading indicator: ${indicator}`);
          foundLoading = true;
          break;
        }
      } catch (error) {
        continue;
      }
    }
    
    if (foundLoading) {
      console.log('⏳ Waiting 10 seconds to see if auto-continuation works...');
      await page.waitForTimeout(10000);
      
      // Check if still loading after 10 seconds
      let stillLoading = false;
      for (const indicator of loadingIndicators) {
        try {
          if (await page.locator(indicator).isVisible()) {
            console.log(`🚨 STUCK: Still showing loading after 10 seconds: ${indicator}`);
            stillLoading = true;
            break;
          }
        } catch (error) {
          continue;
        }
      }
      
      if (!stillLoading) {
        console.log('✅ Loading completed - auto-continuation seems to be working!');
      }
    } else {
      console.log('⚠️ No loading indicators found - checking console logs...');
      await page.waitForTimeout(5000);
    }
    
    // Analyze console logs
    console.log('\n📊 DEBUG ANALYSIS:');
    console.log(`Total console messages: ${consoleLogs.length}`);
    
    const toolExecutionLogs = consoleLogs.filter(log => log.includes('🔍 [ToolExecution]'));
    const autoExecLogs = consoleLogs.filter(log => log.includes('🔄 [AUTO-EXEC]'));
    const sendMessageLogs = consoleLogs.filter(log => log.includes('🔄 [SEND-MESSAGE]'));
    const cachedExecLogs = consoleLogs.filter(log => log.includes('🔄 [CACHED-AUTO-EXEC]'));
    
    console.log(`ToolExecution logs: ${toolExecutionLogs.length}`);
    console.log(`Auto-exec logs: ${autoExecLogs.length}`);
    console.log(`Send message logs: ${sendMessageLogs.length}`);
    console.log(`Cached exec logs: ${cachedExecLogs.length}`);
    
    // Print relevant logs
    if (toolExecutionLogs.length > 0) {
      console.log('\n🔍 ToolExecution logs:');
      toolExecutionLogs.forEach(log => console.log(`  ${log}`));
    }
    
    if (autoExecLogs.length > 0) {
      console.log('\n🔄 Auto-exec logs:');
      autoExecLogs.forEach(log => console.log(`  ${log}`));
    }
    
    if (cachedExecLogs.length > 0) {
      console.log('\n💾 Cached exec logs:');
      cachedExecLogs.forEach(log => console.log(`  ${log}`));
    }
    
    // Final diagnosis
    console.log('\n🔬 DIAGNOSIS:');
    if (toolExecutionLogs.length === 0) {
      console.log('❌ ToolExecution component was never triggered - this is the root cause!');
      console.log('💡 The component needs to be rendered when tools complete execution');
    } else if (autoExecLogs.length === 0 && cachedExecLogs.length === 0) {
      console.log('❌ Auto-execution logic was never triggered - configuration issue or logic bug');
    } else if (sendMessageLogs.length === 0) {
      console.log('❌ Send message was never called - continuation message not sent');
    } else {
      console.log('✅ All debug logs present - issue may be elsewhere in the message flow');
    }
    
    // Take final screenshot
    await page.screenshot({ 
      path: 'test-results/final-debug-state.png',
      fullPage: true 
    });
    
    // Print some of the console logs for context
    console.log('\n📝 Recent console messages:');
    consoleLogs.slice(-10).forEach((log, i) => {
      console.log(`${i + 1}. ${log}`);
    });
  });
});
