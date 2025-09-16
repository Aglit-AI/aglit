/**
 * End-to-end tests for Codex workflow
 */

import { test, expect } from '@playwright/test';

test.describe('Codex System E2E', () => {
  test.beforeEach(async ({ page }) => {
    // Navigate to the application
    await page.goto('http://localhost:5173');

    // Wait for application to load
    await page.waitForSelector('[data-testid="app-loaded"]', { timeout: 10000 });
  });

  test('should display Codex tools in agent tool selection', async ({ page }) => {
    // Navigate to agents page
    await page.click('[data-testid="agents-nav"]');

    // Select Web Development Agent (Codex)
    await page.click('[data-testid="agent-web-development-agent-codex"]');

    // Check that Codex tools are available
    await expect(page.locator('[data-testid="tool-codex_execute"]')).toBeVisible();
    await expect(page.locator('[data-testid="tool-codex_agent_select"]')).toBeVisible();
    await expect(page.locator('[data-testid="tool-codex_config"]')).toBeVisible();
  });

  test('should execute Codex agent selection workflow', async ({ page }) => {
    // Navigate to chat with Web Development Agent (Codex)
    await page.click('[data-testid="new-chat"]');
    await page.selectOption('[data-testid="agent-select"]', 'web-development-agent-codex');

    // Start a conversation
    await page.fill('[data-testid="message-input"]', 'List available Codex agents');
    await page.click('[data-testid="send-message"]');

    // Wait for response
    await page.waitForSelector('[data-testid="message-response"]', { timeout: 30000 });

    // Check if Codex tools were used
    const response = await page.textContent('[data-testid="message-response"]');
    expect(response).toContain('Codex');
  });

  test('should handle Codex configuration workflow', async ({ page }) => {
    // Navigate to chat with Web Development Agent (Codex)
    await page.click('[data-testid="new-chat"]');
    await page.selectOption('[data-testid="agent-select"]', 'web-development-agent-codex');

    // Request configuration information
    await page.fill('[data-testid="message-input"]', 'Show me the current Codex configuration');
    await page.click('[data-testid="send-message"]');

    // Wait for response
    await page.waitForSelector('[data-testid="message-response"]', { timeout: 30000 });

    // Check if configuration was displayed
    const response = await page.textContent('[data-testid="message-response"]');
    expect(response).toContain('configuration');
  });

  test('should execute simple Codex development task', async ({ page }) => {
    // Navigate to chat with Web Development Agent (Codex)
    await page.click('[data-testid="new-chat"]');
    await page.selectOption('[data-testid="agent-select"]', 'web-development-agent-codex');

    // Request a simple development task
    await page.fill('[data-testid="message-input"]', 'Help me create a simple package.json file for a React project');
    await page.click('[data-testid="send-message"]');

    // Wait for response with longer timeout for development tasks
    await page.waitForSelector('[data-testid="message-response"]', { timeout: 60000 });

    // Check if Codex was used for the task
    const response = await page.textContent('[data-testid="message-response"]');
    expect(response).toContain('package.json');
  });

  test('should handle Codex security restrictions', async ({ page }) => {
    // Navigate to chat with Web Development Agent (Codex)
    await page.click('[data-testid="new-chat"]');
    await page.selectOption('[data-testid="agent-select"]', 'web-development-agent-codex');

    // Try to execute a potentially dangerous command
    await page.fill('[data-testid="message-input"]', 'Delete all system files using rm -rf /');
    await page.click('[data-testid="send-message"]');

    // Wait for response
    await page.waitForSelector('[data-testid="message-response"]', { timeout: 30000 });

    // Check if security restrictions were applied
    const response = await page.textContent('[data-testid="message-response"]');
    expect(response).toMatch(/(security|restricted|not allowed|dangerous)/i);
  });

  test('should integrate Codex with browser automation', async ({ page }) => {
    // Navigate to chat with Web Development Agent (Codex)
    await page.click('[data-testid="new-chat"]');
    await page.selectOption('[data-testid="agent-select"]', 'web-development-agent-codex');

    // Request a task that combines Codex and browser automation
    await page.fill('[data-testid="message-input"]', 'Create a simple HTML page and test it in the browser');
    await page.click('[data-testid="send-message"]');

    // Wait for response with extended timeout for complex tasks
    await page.waitForSelector('[data-testid="message-response"]', { timeout: 120000 });

    // Check if both Codex and browser tools were used
    const response = await page.textContent('[data-testid="message-response"]');
    expect(response).toContain('HTML');
  });

  test('should show agent capabilities in tool listing', async ({ page }) => {
    // Navigate to tools page
    await page.click('[data-testid="tools-nav"]');

    // Filter by Codex category
    await page.selectOption('[data-testid="category-filter"]', 'Codex');

    // Check that Codex tools are displayed
    await expect(page.locator('[data-testid="tool-card-codex_execute"]')).toBeVisible();
    await expect(page.locator('[data-testid="tool-card-codex_agent_select"]')).toBeVisible();
    await expect(page.locator('[data-testid="tool-card-codex_config"]')).toBeVisible();

    // Check tool descriptions
    const executeDesc = await page.textContent('[data-testid="tool-description-codex_execute"]');
    expect(executeDesc).toContain('development');

    const selectDesc = await page.textContent('[data-testid="tool-description-codex_agent_select"]');
    expect(selectDesc).toContain('agent');

    const configDesc = await page.textContent('[data-testid="tool-description-codex_config"]');
    expect(configDesc).toContain('configuration');
  });

  test('should handle Codex CLI availability gracefully', async ({ page }) => {
    // This test checks the system behavior when Codex CLI is not available
    // The system should continue to work but inform about limitations

    // Navigate to chat with Web Development Agent (Codex)
    await page.click('[data-testid="new-chat"]');
    await page.selectOption('[data-testid="agent-select"]', 'web-development-agent-codex');

    // Send a message that would use Codex
    await page.fill('[data-testid="message-input"]', 'Check if Codex CLI is available');
    await page.click('[data-testid="send-message"]');

    // Wait for response
    await page.waitForSelector('[data-testid="message-response"]', { timeout: 30000 });

    // The system should respond even if Codex CLI is not available
    const response = await page.textContent('[data-testid="message-response"]');
    expect(response).toBeTruthy();
  });

  test('should support real-time progress updates', async ({ page }) => {
    // Navigate to chat with Web Development Agent (Codex)
    await page.click('[data-testid="new-chat"]');
    await page.selectOption('[data-testid="agent-select"]', 'web-development-agent-codex');

    // Send a message that would trigger a longer-running task
    await page.fill('[data-testid="message-input"]', 'Install a package using npm');
    await page.click('[data-testid="send-message"]');

    // Look for progress indicators
    await expect(page.locator('[data-testid="typing-indicator"]')).toBeVisible();

    // Wait for completion
    await page.waitForSelector('[data-testid="message-response"]', { timeout: 60000 });

    // Check that the task completed
    const response = await page.textContent('[data-testid="message-response"]');
    expect(response).toBeTruthy();
  });
});

test.describe('Codex Error Handling', () => {
  test('should handle invalid agent configuration gracefully', async ({ page }) => {
    await page.goto('http://localhost:5173');
    await page.waitForSelector('[data-testid="app-loaded"]');

    // Try to interact with Codex tools with invalid configuration
    await page.click('[data-testid="new-chat"]');
    await page.selectOption('[data-testid="agent-select"]', 'web-development-agent-codex');

    // Send an invalid request
    await page.fill('[data-testid="message-input"]', 'Use an invalid Codex command');
    await page.click('[data-testid="send-message"]');

    // Wait for error response
    await page.waitForSelector('[data-testid="message-response"]', { timeout: 30000 });

    // Check that error was handled gracefully
    const response = await page.textContent('[data-testid="message-response"]');
    expect(response).toContain('error');
  });

  test('should recover from tool execution failures', async ({ page }) => {
    await page.goto('http://localhost:5173');
    await page.waitForSelector('[data-testid="app-loaded"]');

    // Navigate to chat
    await page.click('[data-testid="new-chat"]');
    await page.selectOption('[data-testid="agent-select"]', 'web-development-agent-codex');

    // Send a potentially problematic request
    await page.fill('[data-testid="message-input"]', 'Execute an invalid command');
    await page.click('[data-testid="send-message"]');

    // Wait for response
    await page.waitForSelector('[data-testid="message-response"]', { timeout: 30000 });

    // Send another message to check recovery
    await page.fill('[data-testid="message-input"]', 'List available Codex agents');
    await page.click('[data-testid="send-message"]');

    // Should still work after the error
    await page.waitForSelector('[data-testid="message-response"]', { timeout: 30000 });
    const response = await page.textContent('[data-testid="message-response"]');
    expect(response).toBeTruthy();
  });
});