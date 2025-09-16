import { test, expect } from '@playwright/test';

test('Evaluation Tab Integration Test', async ({ page }) => {
  console.log('[EVALUATION TAB TEST] Starting evaluation tab integration test...');

  // Step 1: Navigate to the application
  await page.goto('http://localhost:5173');
  console.log('[EVALUATION TAB TEST] ✅ Navigated to application');

  // Step 2: Wait for page to load
  await page.waitForSelector('text=Good morning', { timeout: 10000 });
  console.log('[EVALUATION TAB TEST] ✅ Home page loaded');

  // Step 3: Go to Agents page
  try {
    const agentsLink = page.locator('text=Agents', 'a[href="/agents"]', '[href="/agents"]');
    await agentsLink.first().click();
    console.log('[EVALUATION TAB TEST] ✅ Clicked Agents link');
  } catch (error) {
    console.log('[EVALUATION TAB TEST] ⚠️ Could not find Agents link, trying navigation...');
    await page.goto('http://localhost:5173/agents');
  }

  // Step 4: Wait for Agents page to load
  await page.waitForTimeout(3000);
  console.log('[EVALUATION TAB TEST] ✅ Agents page loaded');

  // Step 5: Find and click on an agent to see its details
  const agentSelectors = [
    'button:has-text("Browser Explorer")',
    'button:has-text("Executive Assistant")',
    'button:has-text("Default Agent")',
    '[data-testid*="agent"]',
    '.agent-card',
    'button:has-text("Agent")'
  ];

  let agentFound = false;
  for (const selector of agentSelectors) {
    try {
      const element = page.locator(selector);
      if (await element.isVisible({ timeout: 2000 })) {
        await element.first().click();
        console.log(`[EVALUATION TAB TEST] ✅ Clicked agent: ${selector}`);
        agentFound = true;
        break;
      }
    } catch (error) {
      continue;
    }
  }

  if (!agentFound) {
    console.log('[EVALUATION TAB TEST] ❌ No agent found to click');
    await page.screenshot({ path: 'evaluation-tab-no-agent.png', fullPage: true });
    throw new Error('No agent found to test evaluation tab');
  }

  // Step 6: Wait for agent details page to load
  await page.waitForTimeout(2000);

  // Step 7: Look for and click the Evaluation tab
  const evaluationTabSelectors = [
    'button:has-text("Evaluation")',
    '[data-tab="evaluation"]',
    'text=Evaluation',
    'button:has([title*="Evaluation"])',
    'tab[aria-label*="Evaluation"]'
  ];

  let evaluationTabFound = false;
  for (const selector of evaluationTabSelectors) {
    try {
      const element = page.locator(selector);
      if (await element.isVisible({ timeout: 2000 })) {
        await element.click();
        console.log(`[EVALUATION TAB TEST] ✅ Clicked Evaluation tab: ${selector}`);
        evaluationTabFound = true;
        break;
      }
    } catch (error) {
      continue;
    }
  }

  if (!evaluationTabFound) {
    console.log('[EVALUATION TAB TEST] ❌ Evaluation tab not found');
    await page.screenshot({ path: 'evaluation-tab-not-found.png', fullPage: true });
    throw new Error('Evaluation tab not found');
  }

  // Step 8: Wait for evaluation content to load
  await page.waitForTimeout(2000);

  // Step 9: Take screenshot of the evaluation tab
  await page.screenshot({ path: 'evaluation-tab-view.png', fullPage: true });
  console.log('[EVALUATION TAB TEST] 📸 Evaluation tab screenshot saved');

  // Step 10: Check what content is displayed
  const pageContent = await page.textContent('body');
  const contentLower = pageContent?.toLowerCase() || '';

  console.log('[EVALUATION TAB TEST] === EVALUATION TAB CONTENT ANALYSIS ===');

  // Check for expected evaluation elements
  const hasScoreTrend = contentLower.includes('score trend');
  const hasEvaluationFeedback = contentLower.includes('evaluation feedback');
  const hasNoEvaluations = contentLower.includes('no evaluations yet');
  const hasChartIcon = contentLower.includes('barchart') || await page.locator('[data-testid*="chart"]').isVisible().catch(() => false);

  console.log(`Has Score Trend: ${hasScoreTrend}`);
  console.log(`Has Evaluation Feedback: ${hasEvaluationFeedback}`);
  console.log(`Has No Evaluations Message: ${hasNoEvaluations}`);
  console.log(`Has Chart Icon: ${hasChartIcon}`);

  // Check for actual evaluation data
  const hasEvaluationData = contentLower.includes('confidence score') ||
                           contentLower.includes('tools used') ||
                           contentLower.includes('feedback') ||
                           contentLower.includes('%');

  console.log(`Has Evaluation Data: ${hasEvaluationData}`);

  // Step 11: Create a conversation with evaluation to test the functionality
  if (hasNoEvaluations) {
    console.log('[EVALUATION TAB TEST] ⚠️ No existing evaluation data found.');
    console.log('[EVALUATION TAB TEST] 🔄 Creating a test conversation to generate evaluation data...');

    // Navigate to create a new chat with this agent
    try {
      const newChatButton = page.locator('button:has-text("New Chat")', 'button:has-text("Test")', '[aria-label*="new"]');
      if (await newChatButton.isVisible({ timeout: 2000 })) {
        await newChatButton.click();
        console.log('[EVALUATION TAB TEST] ✅ Started new chat for evaluation test');

        // Find input and send a message
        const inputSelectors = [
          'input[placeholder*="message"]',
          'textarea[placeholder*="message"]',
          'input[type="text"]',
          'textarea',
          '[contenteditable="true"]'
        ];

        let chatInput = null;
        for (const selector of inputSelectors) {
          try {
            const element = page.locator(selector);
            if (await element.isVisible({ timeout: 2000 })) {
              chatInput = element;
              console.log(`[EVALUATION TAB TEST] ✅ Found input: ${selector}`);
              break;
            }
          } catch (error) {
            continue;
          }
        }

        if (chatInput) {
          await chatInput.fill('Please complete this simple task and provide an evaluation: What is 2+2?');
          await page.keyboard.press('Enter');
          console.log('[EVALUATION TAB TEST] ✅ Sent test message for evaluation');

          // Wait for response
          await page.waitForTimeout(5000);

          // Go back to agent and evaluation tab
          await page.goto('http://localhost:5173/agents');
          await page.waitForTimeout(2000);

          // Click agent again
          for (const selector of agentSelectors) {
            try {
              const element = page.locator(selector);
              if (await element.isVisible({ timeout: 2000 })) {
                await element.first().click();
                break;
              }
            } catch (error) {
              continue;
            }
          }

          // Click evaluation tab again
          for (const selector of evaluationTabSelectors) {
            try {
              const element = page.locator(selector);
              if (await element.isVisible({ timeout: 2000 })) {
                await element.click();
                break;
              }
            } catch (error) {
              continue;
            }
          }

          await page.waitForTimeout(2000);
          await page.screenshot({ path: 'evaluation-tab-after-test.png', fullPage: true });
          console.log('[EVALUATION TAB TEST] 📸 Updated evaluation tab screenshot saved');
        }
      }
    } catch (error) {
      console.log('[EVALUATION TAB TEST] ⚠️ Could not create test conversation:', error);
    }
  }

  // Step 12: Final analysis
  console.log('[EVALUATION TAB TEST] === FINAL ANALYSIS ===');

  const finalContent = await page.textContent('body');
  const finalContentLower = finalContent?.toLowerCase() || '';

  const evaluationTabVisible = hasScoreTrend || hasEvaluationFeedback || hasNoEvaluations;
  const functionalityWorking = evaluationTabVisible && (hasEvaluationData || hasNoEvaluations);

  console.log(`Evaluation Tab Visible: ${evaluationTabVisible}`);
  console.log(`Functionality Working: ${functionalityWorking}`);

  // Log sample content for debugging
  const contentPreview = finalContent?.slice(0, 1000) || 'No content';
  console.log('[EVALUATION TAB TEST] Content Preview:', contentPreview);

  if (functionalityWorking) {
    console.log('[EVALUATION TAB TEST] ✅ SUCCESS: Evaluation tab is visible and functional');
  } else {
    console.log('[EVALUATION TAB TEST] ❌ FAIL: Evaluation tab not working as expected');
  }

  // Test passes if we can see the evaluation tab content
  expect(evaluationTabVisible).toBe(true);

  console.log('[EVALUATION TAB TEST] === TEST COMPLETED ===');
});