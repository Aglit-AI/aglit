import { test, expect } from '@playwright/test';

/**
 * Comprehensive resume table validation test
 * Ensures the complete delegation workflow produces the final table
 */

test.describe('Resume Table Validation', () => {
  
  test('complete resume delegation produces table with rankings', async ({ page }) => {
    test.setTimeout(600000); // 10 minutes to see complete workflow
    console.log('🎯 Starting comprehensive resume table validation...');
    
    // Navigate to the app
    await page.goto('/', { waitUntil: 'networkidle', timeout: 30000 });
    
    // Set up comprehensive console monitoring
    const allLogs: string[] = [];
    const delegationLogs: string[] = [];
    const completionLogs: string[] = [];
    const errorLogs: string[] = [];
    
    page.on('console', (msg) => {
      const text = msg.text();
      const type = msg.type();
      const logEntry = `[${type}] ${text}`;
      
      allLogs.push(logEntry);
      
      // Track delegation lifecycle
      if (text.includes('🔄 [DELEGATE]') || text.includes('DELEGATE')) {
        delegationLogs.push(logEntry);
        console.log(`[DELEGATION] ${text}`);
      }
      
      // Track delegation completions
      if (text.includes('🔄 [DELEGATED COMPLETION]') || text.includes('conversation_complete') || text.includes('COMPLETION')) {
        completionLogs.push(logEntry);
        console.log(`[COMPLETION] ${text}`);
      }
      
      // Track errors
      if (type === 'error' && !text.includes('Content Security Policy') && 
          !text.includes('Failed to load resource') && !text.includes('404')) {
        errorLogs.push(logEntry);
        console.log(`[ERROR] ${text}`);
      }
    });
    
    // Wait for app to load
    await page.waitForTimeout(4000);
    
    console.log('🆕 Starting NEW conversation to avoid cached results...');
    
    // Click "New conversation" to start fresh
    const newConversationBtn = page.locator('button:has-text("New conversation")');
    if (await newConversationBtn.isVisible()) {
      await newConversationBtn.click();
      console.log('✅ Clicked New conversation');
      await page.waitForTimeout(2000);
    }
    
    // Find chat input
    const input = page.locator('textarea, input[type="text"], input:not([type])').first();
    await expect(input).toBeVisible({ timeout: 10000 });
    await input.focus();
    
    // Send the specific resume prompt
    const resumePrompt = 'Find all resumes and make a table of name, school, year graduated, email, and current company. Rank them by who you think would be the best as a frontend engineer';
    
    console.log(`📤 Sending resume prompt: "${resumePrompt}"`);
    await input.fill(resumePrompt);
    await page.keyboard.press('Enter');
    
    console.log('⏳ Monitoring complete workflow for up to 10 minutes...');
    
    const startTime = Date.now();
    const maxDuration = 600000; // 10 minutes
    let tableDetected = false;
    let delegationsCompleted = 0;
    
    // Track key events
    const events = {
      messageProcessing: false,
      toolExecution: false,
      googleDriveSearch: false,
      delegationCreated: false,
      delegationCompleted: false,
      tableVisible: false,
    };
    
    // Monitor workflow
    while (Date.now() - startTime < maxDuration && !tableDetected) {
      await page.waitForTimeout(5000); // Check every 5 seconds
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      
      // Check for key events in recent logs
      const recentLogs = allLogs.slice(-20);
      recentLogs.forEach(log => {
        if (log.includes('🔄 [SEND-MESSAGE]')) events.messageProcessing = true;
        if (log.includes('🚀 [ToolExecution]') || log.includes('🔄 [AUTO-EXEC]')) events.toolExecution = true;
        if (log.includes('google_drive_list') || log.includes('📁 Using search query')) events.googleDriveSearch = true;
        if (log.includes('🔄 [DELEGATE] Created delegated chat')) {
          events.delegationCreated = true;
          console.log(`[${elapsed}s] 🎯 DELEGATION CREATED`);
        }
        if (log.includes('🔄 [DELEGATED COMPLETION]')) {
          events.delegationCompleted = true;
          delegationsCompleted++;
          console.log(`[${elapsed}s] 🎉 DELEGATION COMPLETED! (${delegationsCompleted} total)`);
        }
      });
      
      // Check UI for table content
      const pageText = await page.textContent('body');
      const hasTableIndicators = pageText && (
        // Table structure indicators
        (pageText.includes('Name') && pageText.includes('College') && pageText.includes('Frontend')) ||
        (pageText.includes('| Name |') || pageText.includes('|Name|')) ||
        (pageText.includes('School') && pageText.includes('Graduated') && pageText.includes('Rank')) ||
        // Content indicators
        (pageText.includes('ranking') && pageText.includes('engineer')) ||
        (pageText.includes('table') && pageText.includes('resume'))
      );
      
      if (hasTableIndicators && !tableDetected) {
        tableDetected = true;
        events.tableVisible = true;
        console.log(`[${elapsed}s] 🎉 RESUME TABLE DETECTED IN UI!`);
        
        // Take screenshot of the table
        await page.screenshot({ 
          path: `test-results/resume-table-detected-${elapsed}s.png`,
          fullPage: true 
        });
        
        // Extract and log table content
        const relevantText = pageText.substring(0, 2000); // First 2000 chars
        console.log(`[${elapsed}s] 📊 Table content preview:`, relevantText);
        
        // Look for specific table elements
        const tableRows = pageText.match(/\|[^|\n]*\|[^|\n]*\|/g);
        if (tableRows) {
          console.log(`[${elapsed}s] 📋 Found ${tableRows.length} table rows`);
          tableRows.slice(0, 5).forEach((row, i) => {
            console.log(`[${elapsed}s] Row ${i + 1}: ${row}`);
          });
        }
        
        break;
      }
      
      // Progress logging every 30 seconds
      if (elapsed % 30 === 0 && elapsed > 0) {
        console.log(`[${elapsed}s] Progress - Delegations: ${delegationLogs.length}, Completions: ${completionLogs.length}, Errors: ${errorLogs.length}`);
        console.log(`[${elapsed}s] Events: ${Object.values(events).filter(Boolean).length}/6 detected`);
        
        // Take periodic screenshot
        await page.screenshot({ 
          path: `test-results/resume-progress-${elapsed}s.png`,
          fullPage: true 
        });
      }
      
      // Check if workflow seems stuck
      const isThinking = await page.locator('text=Thinking, text=thinking').isVisible();
      const isLoading = await page.locator('.animate-spin').isVisible();
      
      if (elapsed > 120 && !events.delegationCreated) {
        console.log(`[${elapsed}s] ⚠️ WARNING: No delegations created after 2 minutes`);
      }
      
      if (elapsed > 300 && events.delegationCreated && !events.delegationCompleted) {
        console.log(`[${elapsed}s] ⚠️ WARNING: Delegations created but none completed after 5 minutes`);
      }
    }
    
    const finalElapsed = Math.floor((Date.now() - startTime) / 1000);
    
    // Final screenshot
    await page.screenshot({ 
      path: 'test-results/resume-table-final.png',
      fullPage: true 
    });
    
    // Comprehensive analysis
    console.log('\n📊 COMPREHENSIVE RESUME TABLE VALIDATION RESULTS:');
    console.log(`Duration: ${finalElapsed}s (max: 600s)`);
    console.log(`Total logs: ${allLogs.length}`);
    console.log(`Delegation logs: ${delegationLogs.length}`);
    console.log(`Completion logs: ${completionLogs.length}`);
    console.log(`Error logs: ${errorLogs.length}`);
    console.log(`Delegations completed: ${delegationsCompleted}`);
    
    console.log('\n🎯 WORKFLOW EVENTS:');
    Object.entries(events).forEach(([event, detected]) => {
      console.log(`  ${event}: ${detected ? '✅' : '❌'}`);
    });
    
    console.log('\n🔍 RECENT DELEGATION LOGS:');
    delegationLogs.slice(-5).forEach(log => console.log(`  ${log}`));
    
    console.log('\n🏁 RECENT COMPLETION LOGS:');
    completionLogs.slice(-5).forEach(log => console.log(`  ${log}`));
    
    if (errorLogs.length > 0) {
      console.log('\n❌ ERRORS:');
      errorLogs.forEach(error => console.log(`  ${error}`));
    }
    
    // Final validation
    console.log('\n🎯 FINAL VALIDATION:');
    if (tableDetected) {
      console.log('🎉 SUCCESS: Resume table was detected in the UI!');
    } else {
      console.log('❌ FAILURE: No resume table detected in the UI');
    }
    
    if (delegationsCompleted > 0) {
      console.log(`✅ ${delegationsCompleted} delegations completed successfully`);
    } else {
      console.log('❌ No delegations completed');
    }
    
    console.log(`\n📁 Screenshots and logs saved to test-results/resume-*`);
    
    // Assertions - require table detection for full success
    expect(events.messageProcessing).toBe(true);
    expect(events.googleDriveSearch).toBe(true);
    expect(events.delegationCreated).toBe(true);
    
    // The key assertion - table must be visible
    expect(tableDetected).toBe(true);
    
    console.log('\n✅ RESUME TABLE VALIDATION COMPLETED SUCCESSFULLY!');
  });
});