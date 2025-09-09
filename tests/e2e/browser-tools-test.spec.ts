import { test, expect } from '@playwright/test';

test.describe('Browser Tools Integration Test', () => {
  test('should show Browser Explorer agent and trigger browser tools', async ({ page }) => {
    // Navigate to the application
    await page.goto('http://localhost:5173');
    
    // Wait for the application to load
    await page.waitForLoadState('networkidle');
    
    // Look for agent selection or create a new chat
    await page.click('button:has-text("New Chat")');
    
    // Select Browser Explorer agent
    const agentDropdown = page.locator('[data-testid="agent-selector"]').or(page.locator('select')).first();
    await agentDropdown.click();
    await page.click('text=Browser Explorer');
    
    // Send a message that should trigger browser tools
    const chatInput = page.locator('[data-testid="chat-input"]').or(page.locator('textarea')).first();
    await chatInput.fill('Research the top 3 articles about AI on reddit.com');
    await chatInput.press('Enter');
    
    // Wait for the AI to propose tools (should show approval UI)
    await page.waitForTimeout(5000);
    
    // Look for tool execution proposals/approvals
    const toolProposal = page.locator('text=run_deep_research').or(page.locator('text=run_browser_agent'));
    
    if (await toolProposal.isVisible()) {
      console.log('✅ Tool proposal found - looking for approval buttons');
      
      // Look for approval buttons
      const approveButton = page.locator('button:has-text("Approve")').or(page.locator('button:has-text("Execute")'));
      if (await approveButton.isVisible()) {
        console.log('✅ Approval button found - clicking to execute');
        await approveButton.click();
        
        // Wait for tool execution to complete
        await page.waitForTimeout(10000);
        
        // Check for browser preview or results
        const browserPreview = page.locator('[data-testid="browser-preview"]').or(page.locator('text=Browser Preview'));
        if (await browserPreview.isVisible()) {
          console.log('✅ Browser preview found!');
          
          // Take a screenshot of the results
          await page.screenshot({ path: 'browser-tools-result.png' });
        } else {
          console.log('⚠️ No browser preview found after execution');
        }
      } else {
        console.log('⚠️ No approval button found');
      }
    } else {
      console.log('⚠️ No tool proposal found - AI might not be calling browser tools');
    }
    
    // Take a screenshot of the final state
    await page.screenshot({ path: 'browser-tools-final.png' });
    
    // Check if there are any error messages
    const errorMessages = await page.locator('text=error').or(page.locator('.error')).count();
    console.log(`Error messages found: ${errorMessages}`);
    
    // Check if browser tools are visible in the interface
    const browserTools = await page.locator('text=run_deep_research').or(page.locator('text=run_browser_agent')).count();
    console.log(`Browser tool references found: ${browserTools}`);
    
    expect(browserTools).toBeGreaterThan(0);
  });
});