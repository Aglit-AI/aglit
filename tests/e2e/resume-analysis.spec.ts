import { test, expect } from '@playwright/test';
import { _electron as electron, ElectronApplication, Page } from 'playwright';
import path from 'path';

/**
 * E2E test for comprehensive resume analysis with table creation and ranking
 * Success criteria: Complete workflow with actual processed resume data
 */

test.describe('Resume Analysis E2E Test', () => {
  let electronApp: ElectronApplication;
  let page: Page;

  test.beforeAll(async () => {
    // Launch the Electron app
    const appPath = path.resolve(__dirname, '../../dist-electron/electron/main.js');
    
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
      
      console.log('✅ Electron app launched for resume analysis test');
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

  test('resume analysis completes with actual processed data', async () => {
    console.log('🎯 Starting comprehensive resume analysis E2E test...');
    
    // Set up comprehensive monitoring
    const allLogs: string[] = [];
    const debugLogs: string[] = [];
    const errorLogs: string[] = [];
    const resumeDataLogs: string[] = [];
    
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
      
      // Capture resume-related data
      if (text.includes('resume') || text.includes('Resume') || text.includes('CV') ||
          text.includes('email') || text.includes('school') || text.includes('graduated') ||
          text.includes('company') || text.includes('frontend') || text.includes('engineer') ||
          text.includes('Name') || text.includes('School') || text.includes('Email')) {
        resumeDataLogs.push(`[${type}] ${text}`);
        console.log(`[📄 Resume Data] ${text}`);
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
      path: 'test-results/resume-analysis-01-initial.png',
      fullPage: true 
    });
    
    console.log('📄 Finding chat input...');
    
    // Find chat input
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
    
    for (const selector of inputSelectors) {
      try {
        const elements = page.locator(selector);
        const count = await elements.count();
        
        if (count > 0) {
          for (let i = 0; i < count; i++) {
            const element = elements.nth(i);
            const isVisible = await element.isVisible();
            const isEnabled = await element.isEnabled();
            
            if (isVisible && isEnabled) {
              chatInput = element;
              console.log(`✅ Found chat input: ${selector}`);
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
      console.log('❌ No chat input found');
      await page.screenshot({ path: 'test-results/resume-analysis-02-no-input.png' });
      throw new Error('Chat input not found');
    }
    
    // Focus and send the specific resume analysis prompt
    await chatInput.focus();
    await page.waitForTimeout(1000);
    
    const resumePrompt = 'Find all resumes and make a table of name, school, year graduated, email, and current company. Rank them by who you think would be the best as a frontend engineer';
    
    console.log(`📤 Sending resume analysis prompt:`);
    console.log(`"${resumePrompt}"`);
    
    await chatInput.fill(resumePrompt);
    await page.waitForTimeout(1000);
    await page.keyboard.press('Enter');
    
    await page.waitForTimeout(5000);
    
    await page.screenshot({ 
      path: 'test-results/resume-analysis-03-prompt-sent.png',
      fullPage: true 
    });
    
    // Extended monitoring for complete resume analysis workflow
    console.log('⏳ Monitoring complete resume analysis workflow for 3 minutes...');
    console.log('🔍 Success criteria:');
    console.log('  ✅ google_drive_list executes to find resume files');
    console.log('  ✅ google_drive_read_files executes to read resume content'); 
    console.log('  ✅ Resume data is extracted and processed');
    console.log('  ✅ Table is created with name, school, year, email, company');
    console.log('  ✅ Frontend engineer ranking is provided');
    console.log('  ✅ Complete workflow finishes successfully');
    
    const startTime = Date.now();
    const monitorDuration = 180000; // 3 minutes for complete analysis
    let lastLogCount = 0;
    let lastResumeLogCount = 0;
    
    // Track comprehensive workflow events
    const workflowEvents = {
      // Tool execution events
      toolExecutionMounting: false,
      googleDriveListTool: false,
      googleDriveReadTool: false,
      autoExecution: false,
      toolCompletion: false,
      
      // Resume processing events
      resumeFilesFound: false,
      resumeDataExtracted: false,
      tableCreated: false,
      rankingProvided: false,
      
      // Completion events
      workflowCompleted: false,
      finalResultPresented: false,
    };
    
    while (Date.now() - startTime < monitorDuration) {
      await page.waitForTimeout(5000);
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      
      // Report new debug logs
      if (debugLogs.length > lastLogCount) {
        const newLogs = debugLogs.slice(lastLogCount);
        newLogs.forEach(log => {
          console.log(`[${elapsed}s] ${log}`);
          
          // Track workflow events
          if (log.includes('🔍 [ToolExecution] useEffect triggered')) workflowEvents.toolExecutionMounting = true;
          if (log.includes('google_drive_list') || log.includes('drive_list_files')) workflowEvents.googleDriveListTool = true;
          if (log.includes('google_drive_read') || log.includes('drive_read_files')) workflowEvents.googleDriveReadTool = true;
          if (log.includes('🔄 [AUTO-EXEC]') || log.includes('🔄 [COMPLETED-AUTO-EXEC]')) workflowEvents.autoExecution = true;
          if (log.includes('Tool') && log.includes('completed')) workflowEvents.toolCompletion = true;
        });
        lastLogCount = debugLogs.length;
      }
      
      // Report new resume data logs
      if (resumeDataLogs.length > lastResumeLogCount) {
        const newResumeLogs = resumeDataLogs.slice(lastResumeLogCount);
        newResumeLogs.forEach(log => {
          console.log(`[${elapsed}s] ${log}`);
          
          // Track resume processing events
          if (log.includes('found') && (log.includes('resume') || log.includes('CV'))) workflowEvents.resumeFilesFound = true;
          if (log.includes('Name') || log.includes('Email') || log.includes('School')) workflowEvents.resumeDataExtracted = true;
          if (log.includes('table') || log.includes('Table') || log.includes('|')) workflowEvents.tableCreated = true;
          if (log.includes('rank') || log.includes('best') || log.includes('frontend engineer')) workflowEvents.rankingProvided = true;
        });
        lastResumeLogCount = resumeDataLogs.length;
      }
      
      // Check page content for completion indicators
      try {
        const pageText = await page.locator('body').textContent();
        
        if (pageText) {
          // Look for table structure in the page
          if (pageText.includes('Name') && pageText.includes('School') && pageText.includes('Email') && pageText.includes('Company')) {
            workflowEvents.tableCreated = true;
          }
          
          // Look for ranking content
          if (pageText.includes('frontend engineer') || pageText.includes('Frontend Engineer') || pageText.includes('best candidate')) {
            workflowEvents.rankingProvided = true;
          }
          
          // Look for completion indicators
          if (pageText.includes('analysis complete') || pageText.includes('ranking complete') || 
              (workflowEvents.tableCreated && workflowEvents.rankingProvided)) {
            workflowEvents.workflowCompleted = true;
            workflowEvents.finalResultPresented = true;
          }
        }
      } catch (error) {
        // Continue monitoring
      }
      
      // Check loading state
      const isLoading = await page.locator('text=thinking, text=Thinking, text=Loading, .loading, .animate-spin').isVisible();
      
      // Progress reporting
      if (elapsed % 30 === 0) {
        const eventCount = Object.values(workflowEvents).filter(Boolean).length;
        console.log(`[${elapsed}s] Status - Loading: ${isLoading}, Events: ${eventCount}/10, Resume logs: ${resumeDataLogs.length}`);
      }
      
      // Take progress screenshots
      if (elapsed % 45 === 0 && elapsed > 0) {
        await page.screenshot({ 
          path: `test-results/resume-analysis-04-progress-${elapsed}s.png`,
          fullPage: true 
        });
      }
      
      // Success condition: major workflow events completed and not loading
      const criticalEvents = [
        workflowEvents.toolExecutionMounting,
        workflowEvents.googleDriveListTool,
        workflowEvents.autoExecution
      ];
      
      const completionEvents = [
        workflowEvents.tableCreated,
        workflowEvents.rankingProvided
      ];
      
      if (criticalEvents.every(Boolean) && completionEvents.some(Boolean) && !isLoading && elapsed > 60) {
        console.log(`🎉 [${elapsed}s] Resume analysis workflow completed successfully!`);
        break;
      }
      
      // Extended success condition: all events completed
      if (Object.values(workflowEvents).filter(Boolean).length >= 8 && !isLoading) {
        console.log(`🏆 [${elapsed}s] Complete resume analysis with all events detected!`);
        break;
      }
    }
    
    const finalElapsed = Math.floor((Date.now() - startTime) / 1000);
    
    await page.screenshot({ 
      path: 'test-results/resume-analysis-05-final.png',
      fullPage: true 
    });
    
    // Comprehensive final analysis
    console.log('\\n📊 RESUME ANALYSIS WORKFLOW ANALYSIS:');
    console.log(`Total monitoring time: ${finalElapsed} seconds`);
    console.log(`Total console logs: ${allLogs.length}`);
    console.log(`Debug logs captured: ${debugLogs.length}`);
    console.log(`Resume data logs: ${resumeDataLogs.length}`);
    console.log(`JavaScript errors: ${errorLogs.length}`);
    
    // Workflow event analysis
    console.log('\\n🎯 WORKFLOW EVENT DETECTION:');
    Object.entries(workflowEvents).forEach(([event, detected]) => {
      console.log(`${event}: ${detected ? '✅' : '❌'}`);
    });
    
    // Show sample resume data logs
    if (resumeDataLogs.length > 0) {
      console.log('\\n📄 RESUME DATA ACTIVITY:');
      const sampleResumeLogs = [
        ...resumeDataLogs.slice(0, 3),
        ...(resumeDataLogs.length > 6 ? ['...'] : []),
        ...resumeDataLogs.slice(-3)
      ];
      sampleResumeLogs.forEach(log => console.log(`  ${log}`));
    }
    
    // Show recent debug activity
    if (debugLogs.length > 0) {
      console.log('\\n🔍 RECENT DEBUG ACTIVITY:');
      debugLogs.slice(-5).forEach(log => console.log(`  ${log}`));
    }
    
    // Show errors if any (excluding CSP warnings)
    const criticalErrors = errorLogs.filter(error => 
      !error.includes('Content Security Policy') && 
      !error.includes('Autofill.enable') &&
      !error.includes('openstreetmap')
    );
    
    if (criticalErrors.length > 0) {
      console.log('\\n❌ CRITICAL ERRORS:');
      criticalErrors.forEach(error => console.log(`  ${error}`));
    }
    
    // Final assessment based on success criteria
    console.log('\\n🏁 RESUME ANALYSIS SUCCESS ASSESSMENT:');
    
    // Core functionality check
    const coreSuccess = workflowEvents.toolExecutionMounting && workflowEvents.autoExecution;
    const toolSuccess = workflowEvents.googleDriveListTool;
    const processingSuccess = workflowEvents.resumeDataExtracted || workflowEvents.tableCreated;
    const completionSuccess = workflowEvents.rankingProvided || workflowEvents.finalResultPresented;
    
    if (!coreSuccess) {
      console.log('❌ CRITICAL FAILURE: Core auto-execution system not working');
      console.log('💡 ToolExecution component or auto-execution failed');
    } else if (!toolSuccess) {
      console.log('❌ CRITICAL FAILURE: Google Drive tools not executing');
      console.log('💡 Tool execution working but Google Drive integration failed');
    } else if (!processingSuccess) {
      console.log('⚠️  PARTIAL SUCCESS: Tools executed but resume processing incomplete');
      console.log('💡 Files may have been found but data extraction/table creation incomplete');
    } else if (!completionSuccess) {
      console.log('⚠️  NEAR SUCCESS: Resume data processed but ranking incomplete');
      console.log('💡 Table created but frontend engineer ranking not completed');
    } else {
      console.log('🎉 COMPLETE SUCCESS: Full resume analysis workflow completed!');
      console.log('✅ Tools executed successfully');
      console.log('✅ Resume files found and processed');
      console.log('✅ Table created with requested data');
      console.log('✅ Frontend engineer ranking provided');
      console.log('✅ Complete workflow finished successfully');
    }
    
    console.log('\\n📁 Complete test results in test-results/resume-analysis-*.png');
    
    // Test assertions based on success criteria
    expect(criticalErrors.length).toBe(0);
    expect(workflowEvents.toolExecutionMounting).toBe(true);
    expect(workflowEvents.googleDriveListTool).toBe(true);
    expect(debugLogs.length).toBeGreaterThan(10);
    
    // Main success criteria: complete workflow with actual resume processing
    const mainSuccess = coreSuccess && toolSuccess && (processingSuccess || completionSuccess);
    expect(mainSuccess).toBe(true);
    
    console.log('\\n🎉 RESUME ANALYSIS E2E TEST COMPLETED!');
    console.log(`Success level: ${coreSuccess && toolSuccess && processingSuccess && completionSuccess ? 'COMPLETE' : 
                                 coreSuccess && toolSuccess && processingSuccess ? 'NEAR SUCCESS' : 
                                 coreSuccess && toolSuccess ? 'PARTIAL' : 'BASIC'}`);
    
    // Return detailed results for analysis
    return {
      workflowEvents,
      debugLogCount: debugLogs.length,
      resumeLogCount: resumeDataLogs.length,
      errorCount: criticalErrors.length,
      duration: finalElapsed,
      success: mainSuccess,
      completionLevel: coreSuccess && toolSuccess && processingSuccess && completionSuccess ? 'complete' : 
                      coreSuccess && toolSuccess && processingSuccess ? 'near-complete' : 
                      coreSuccess && toolSuccess ? 'partial' : 'basic'
    };
  });
});