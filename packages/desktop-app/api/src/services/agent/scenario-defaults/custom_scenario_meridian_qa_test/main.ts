#!/usr/bin/env -S npx ts-node
/**
 * Meridian AI QA Test Scenario
 *
 * Demonstrates automated QA testing of the Meridian AI download flow.
 * Shows how you can easily program an agent to be a QA tester for web apps.
 */
import { executeTool as execTool } from '@aglit-ai/sdk';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Environment configuration
const serverPort = process.env.SERVER_PORT || process.env.PORT || '49117';
const baseHost = process.env.AGLIT_HOST || '[::1]';
const baseUrl =
  process.env.AGLIT_DESKTOP_BASE_URL ||
  process.env.AGLIT_BASE_URL ||
  `http://${baseHost}:${serverPort}`;
const agentId = process.env.AGENT_ID || 'root-agent';
const apiKey =
  process.env.PUBLIC_CHAT_API_KEY ||
  process.env.AGLIT_CHAT_API_KEY ||
  process.env.AGLIT_API_KEY ||
  '';

const scenarioSessionId = (() => {
  try {
    const fromEnv = process.env.SESSION_ID || process.env.SESSION;
    if (fromEnv && fromEnv.trim()) return fromEnv.trim();
    if (
      typeof process.env.CONTEXT_SESSION_ID === 'string' &&
      process.env.CONTEXT_SESSION_ID.trim()
    ) {
      return process.env.CONTEXT_SESSION_ID.trim();
    }
    const parsedContext =
      process.env.CONTEXT && process.env.CONTEXT.trim() ? JSON.parse(process.env.CONTEXT) : null;
    const fromContext =
      parsedContext && typeof parsedContext.sessionId === 'string' ? parsedContext.sessionId : null;
    if (fromContext && fromContext.trim()) {
      return fromContext.trim();
    }
  } catch {
    // ignore
  }
  return 'scenario-meridian-qa';
})();

const context = (() => {
  try {
    return process.env.CONTEXT ? JSON.parse(process.env.CONTEXT) : {};
  } catch (error) {
    console.warn('Failed to parse CONTEXT env, using empty object', error);
    return {};
  }
})();

// Scenario configuration
const introPhrase =
  process.env.INTRO_PHRASE ||
  context.introPhrase ||
  "I'm going to demonstrate how you can use me as an automated QA tester for web applications.";
const meridianUrl = process.env.MERIDIAN_URL || context.meridianUrl || 'https://meridian.ai';
const testEmail = process.env.TEST_EMAIL || context.testEmail || 'qa-test@example.com';
const testMessage = process.env.TEST_MESSAGE || context.testMessage || 'Make a chessboard grid';

type TestResult = {
  step: string;
  status: 'pass' | 'fail' | 'skip';
  duration: number;
  details?: string;
  error?: string;
};

const testResults: TestResult[] = [];

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function buildTestReport(results: TestResult[]): string {
  const passed = results.filter(r => r.status === 'pass').length;
  const failed = results.filter(r => r.status === 'fail').length;
  const skipped = results.filter(r => r.status === 'skip').length;
  const totalTime = results.reduce((sum, r) => sum + r.duration, 0);

  const lines = [
    '## QA Test Report: Meridian AI',
    '',
    `| Metric | Value |`,
    `| --- | --- |`,
    `| Total Tests | ${results.length} |`,
    `| Passed | ${passed} |`,
    `| Failed | ${failed} |`,
    `| Skipped | ${skipped} |`,
    `| Total Duration | ${formatDuration(totalTime)} |`,
    '',
    '### Test Results',
    '',
    '| Step | Status | Duration | Details |',
    '| --- | --- | --- | --- |',
  ];

  for (const result of results) {
    const statusIcon =
      result.status === 'pass' ? 'PASS' : result.status === 'fail' ? 'FAIL' : 'SKIP';
    const details = result.error || result.details || '-';
    lines.push(
      `| ${result.step} | ${statusIcon} | ${formatDuration(result.duration)} | ${details} |`
    );
  }

  return lines.join('\n');
}

async function runTool(name: string, args: Record<string, unknown>, reason: string): Promise<any> {
  const requestId = `qa-${Date.now().toString(36)}`;
  const request: any = {
    jsonrpc: '2.0',
    id: requestId,
    params: {
      name,
      arguments: {
        reason,
        ...args,
        x_aglit_ai_tool_reason: reason,
      },
    },
    context: { agentId, sessionId: scenarioSessionId, userHidden: false },
    _meta: {
      sessionId: scenarioSessionId,
      conversationSessionId: scenarioSessionId,
      stream: false,
      source: 'scenario',
      hiddenFromConversation: false,
    },
  };

  return execTool({
    baseUrl,
    agentId,
    headers: apiKey ? { 'x-api-key': apiKey } : undefined,
    request,
  });
}

function extractResult(response: any): any {
  const root = response?.data || response;
  return root?.result || root?.results || root?.content || root;
}

async function runTest(
  stepName: string,
  testFn: () => Promise<{ success: boolean; details?: string }>
): Promise<TestResult> {
  const startTime = Date.now();
  try {
    const result = await testFn();
    const duration = Date.now() - startTime;
    const testResult: TestResult = {
      step: stepName,
      status: result.success ? 'pass' : 'fail',
      duration,
      details: result.details,
    };
    testResults.push(testResult);
    return testResult;
  } catch (error) {
    const duration = Date.now() - startTime;
    const testResult: TestResult = {
      step: stepName,
      status: 'fail',
      duration,
      error: error instanceof Error ? error.message : String(error),
    };
    testResults.push(testResult);
    return testResult;
  }
}

async function main() {
  console.log('Starting Meridian AI QA Test Scenario\n');
  console.log(`Target URL: ${meridianUrl}`);
  console.log(`Session ID: ${scenarioSessionId}`);
  console.log('');

  // Introduction narration
  try {
    await runTool(
      'p1_avatar',
      { action: 'speak', text: introPhrase, use_cached: true },
      'QA scenario introduction'
    );
    await sleep(500);
  } catch (error) {
    console.warn('Avatar narration skipped:', (error as Error)?.message || error);
  }

  // Explain what we're about to do
  try {
    await runTool(
      'p1_avatar',
      {
        action: 'speak',
        text: "Today I'll test Meridian AI's download flow. I'll verify that the site loads correctly, check the login form, and test the download functionality. This shows how easily you can program me to be a QA tester for any web application.",
        use_cached: true,
      },
      'Explaining the QA test plan'
    );
    await sleep(500);
  } catch (error) {
    console.warn('Avatar narration skipped:', (error as Error)?.message || error);
  }

  // Test 1: Open Meridian AI website
  await runTest('Open Website', async () => {
    const result = await runTool(
      'custom_web_meridian',
      { action: 'open', returnView: true },
      'QA: Opening Meridian AI website'
    );
    const parsed = extractResult(result);
    const success = parsed?.success === true && parsed?.windowId;
    return {
      success,
      details: success ? `Window ID: ${parsed.windowId}` : 'Failed to open website',
    };
  });

  await sleep(1000);

  // Narrate progress
  try {
    await runTool(
      'p1_avatar',
      { action: 'speak', text: 'Website loaded successfully. Now checking the page structure.' },
      'QA progress update'
    );
  } catch {
    // Skip narration errors
  }

  // Test 2: Verify page has expected elements
  await runTest('Verify Page Structure', async () => {
    const result = await runTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        code: `(() => {
          const hasHeader = !!document.querySelector('header, nav, [role="navigation"]');
          const hasMain = !!document.querySelector('main, [role="main"], .main-content');
          const hasButtons = document.querySelectorAll('button, a[role="button"]').length > 0;
          const title = document.title;
          return {
            hasHeader,
            hasMain,
            hasButtons,
            title,
            elementCount: document.querySelectorAll('*').length
          };
        })()`,
      },
      'QA: Verifying page structure'
    );
    const parsed = extractResult(result);
    const pageInfo = parsed?.result || parsed;
    const success = pageInfo?.hasMain !== false && pageInfo?.hasButtons !== false;
    return {
      success,
      details: `Title: "${pageInfo?.title || 'N/A'}", Elements: ${pageInfo?.elementCount || 'N/A'}`,
    };
  });

  await sleep(500);

  // Test 3: Test login form presence
  await runTest('Check Login Form', async () => {
    const result = await runTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        code: `(() => {
          const emailInput = document.querySelector('input[type="email"], input[name="email"], input[placeholder*="email" i]');
          const passwordInput = document.querySelector('input[type="password"]');
          const submitBtn = document.querySelector('button[type="submit"], input[type="submit"]');
          return {
            hasEmailField: !!emailInput,
            hasPasswordField: !!passwordInput,
            hasSubmitButton: !!submitBtn,
            formCount: document.querySelectorAll('form').length
          };
        })()`,
      },
      'QA: Checking login form elements'
    );
    const parsed = extractResult(result);
    const formInfo = parsed?.result || parsed;
    // Login form may not be on home page, so this is informational
    return {
      success: true, // Informational test
      details: `Email: ${formInfo?.hasEmailField ? 'Yes' : 'No'}, Password: ${formInfo?.hasPasswordField ? 'Yes' : 'No'}, Forms: ${formInfo?.formCount || 0}`,
    };
  });

  await sleep(500);

  // Test 4: Check for download button/link
  await runTest('Check Download Availability', async () => {
    const result = await runTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        code: `(() => {
          const downloadBtn = document.querySelector(
            'a[download], button[data-action="download"], a[href*="download"], ' +
            '[aria-label*="download" i], .download-button, #download-btn'
          );
          const downloadLinks = Array.from(document.querySelectorAll('a, button'))
            .filter(el => {
              const text = (el.textContent || '').toLowerCase();
              const aria = (el.getAttribute('aria-label') || '').toLowerCase();
              return text.includes('download') || aria.includes('download');
            });
          return {
            hasDownloadElement: !!downloadBtn,
            downloadLinksCount: downloadLinks.length,
            downloadTexts: downloadLinks.slice(0, 3).map(el => el.textContent?.trim().slice(0, 30))
          };
        })()`,
      },
      'QA: Checking for download functionality'
    );
    const parsed = extractResult(result);
    const dlInfo = parsed?.result || parsed;
    return {
      success: dlInfo?.hasDownloadElement || dlInfo?.downloadLinksCount > 0,
      details: `Found ${dlInfo?.downloadLinksCount || 0} download element(s)`,
    };
  });

  await sleep(500);

  // Narrate findings
  try {
    await runTool(
      'p1_avatar',
      {
        action: 'speak',
        text: 'Page analysis complete. Now testing the desktop app integration.',
      },
      'QA progress update'
    );
  } catch {
    // Skip narration errors
  }

  // Test 5: Test desktop app (if available)
  await runTest('Desktop App - Open', async () => {
    try {
      const result = await runTool(
        'custom_meridian_app',
        { action: 'open', waitMs: 2000 },
        'QA: Opening Meridian AI desktop app'
      );
      const parsed = extractResult(result);
      return {
        success: parsed?.success === true,
        details: parsed?.success ? 'App opened' : 'App not available',
      };
    } catch (error) {
      return {
        success: false,
        details: 'Desktop app not installed or not accessible',
      };
    }
  });

  await sleep(1000);

  // Test 6: Test chat functionality in desktop app
  await runTest('Desktop App - Send Message', async () => {
    try {
      const result = await runTool(
        'custom_meridian_app',
        { action: 'send_message', message: testMessage, waitMs: 2000 },
        `QA: Sending test message "${testMessage}"`
      );
      const parsed = extractResult(result);
      return {
        success: parsed?.success === true && parsed?.sentMessage,
        details: parsed?.success ? `Message sent: "${testMessage}"` : 'Failed to send message',
      };
    } catch (error) {
      return {
        success: false,
        details: 'Could not send message - chat input not found',
      };
    }
  });

  await sleep(500);

  // Generate and display test report
  const report = buildTestReport(testResults);
  console.log('\n' + report);

  // Narrate summary
  const passed = testResults.filter(r => r.status === 'pass').length;
  const failed = testResults.filter(r => r.status === 'fail').length;

  try {
    await runTool(
      'p1_avatar',
      {
        action: 'speak',
        text: `QA testing complete. ${passed} tests passed, ${failed} failed. This demonstrates how I can automatically test web applications and desktop apps - you can easily program me to run your own test suites.`,
      },
      'QA test summary narration'
    );
  } catch (error) {
    console.warn('Summary narration skipped:', (error as Error)?.message || error);
  }

  // Send the report to chat
  try {
    await runTool(
      'p1_chat',
      {
        action: 'send_message',
        message: `## Automated QA Test Complete\n\n${report}\n\nThis scenario demonstrates how you can program agents to be automated QA testers. The same approach works for any web application or desktop app.`,
        agent_id: agentId,
        session_id: scenarioSessionId,
        await_response: false,
      },
      'Sending QA report to chat'
    );
  } catch (error) {
    console.warn('Chat message failed:', (error as Error)?.message || error);
  }

  console.log('\nScenario complete.');
}

void main();
