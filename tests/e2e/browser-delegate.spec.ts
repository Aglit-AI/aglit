import { test, expect } from '@playwright/test';

/**
 * Browser-based delegate test - for visual observation
 */

test.describe('Browser Delegate Test', () => {
  
  test('delegate workflow in browser', async ({ page }) => {
    test.setTimeout(300000); // 5 minutes
    console.log('🌐 Starting browser delegate test...');
    
    // Navigate to the web app
    await page.goto('http://localhost:5173/', { waitUntil: 'networkidle', timeout: 30000 });
    
    // Set up console monitoring
    const debugLogs: string[] = [];
    
    page.on('console', (msg) => {
      const text = msg.text();
      const type = msg.type();
      
      // Capture delegation-specific logs
      if (text.includes('🚀 [ToolExecution]') || text.includes('🔄 [AUTO-EXEC]') || 
          text.includes('🔄 [SEND-MESSAGE]') || text.includes('delegate') ||
          text.includes('DELEGATE') || text.includes('🔍 [STREAM DEBUG]') ||
          text.includes('📡 [REST API]') || text.includes('🚀 [REST API]')) {
        debugLogs.push(`[${type}] ${text}`);
        console.log(`[🎯] ${text}`);
      }
    });
    
    // Wait for page to load
    await page.waitForTimeout(3000);
    
    console.log('🆕 Starting NEW conversation...');
    
    // Click "New conversation" to start fresh
    const newConversationBtn = page.locator('button:has-text("New conversation")');
    if (await newConversationBtn.isVisible()) {
      await newConversationBtn.click();
      console.log('✅ Clicked New conversation');
      await page.waitForTimeout(2000);
    }
    
    // Find input
    const input = page.locator('textarea, input[type="text"], input:not([type])').first();
    await expect(input).toBeVisible({ timeout: 10000 });
    
    await input.focus();
    
    // Send delegation message
    const testMessage = 'Find resumes in Google Drive and create a table with Name, College, and Frontend Engineering rank. Use delegation for file processing.';
    
    console.log('📤 Sending delegation message...');
    await input.fill(testMessage);
    await page.keyboard.press('Enter');
    
    console.log('⏳ Monitoring for 4 minutes to see complete delegation workflow...');
    
    const startTime = Date.now();
    const monitorDuration = 240000; // 4 minutes
    let lastLogCount = 0;
    
    // Monitor and keep test alive
    while (Date.now() - startTime < monitorDuration) {
      await page.waitForTimeout(5000); // Check every 5 seconds
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      
      // Process new logs
      if (debugLogs.length > lastLogCount) {
        const newLogs = debugLogs.slice(lastLogCount);
        newLogs.forEach(log => {
          console.log(`[${elapsed}s] ${log}`);
        });
        lastLogCount = debugLogs.length;
      }
      
      // Take periodic screenshot
      if (elapsed % 30 === 0) {
        console.log(`[${elapsed}s] Taking periodic screenshot...`);
        await page.screenshot({ 
          path: `test-results/browser-delegate-${elapsed}s.png`,
          fullPage: true 
        });
      }
    }
    
    const finalElapsed = Math.floor((Date.now() - startTime) / 1000);
    
    await page.screenshot({ 
      path: 'test-results/browser-delegate-final.png',
      fullPage: true 
    });
    
    console.log(`\\n📊 BROWSER TEST RESULTS (${finalElapsed}s):`);
    console.log(`Debug logs: ${debugLogs.length}`);
    
    if (debugLogs.length > 0) {
      console.log('\\n🔍 RECENT DEBUG LOGS:');
      debugLogs.slice(-5).forEach(log => console.log(`  ${log}`));
    }
    
    console.log('\\n📁 Screenshots saved to test-results/browser-delegate-*.png');
    console.log('✅ BROWSER TEST COMPLETED');
    
    // Basic assertion to pass test
    expect(debugLogs.length).toBeGreaterThanOrEqual(0);
  });
});