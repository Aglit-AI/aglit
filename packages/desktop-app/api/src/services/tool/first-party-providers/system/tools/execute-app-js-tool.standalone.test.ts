/**
 * Standalone test for execute_app_js tool
 *
 * Run with dev server active:
 *   pnpm run dev  # In one terminal
 *   npx tsx packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/execute-app-js-tool.standalone.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';

async function main() {
  const harness = new TestHarness();

  console.log('🔍 Checking server availability...');
  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with: pnpm run dev');
    process.exit(1);
  }

  console.log('✅ Server is available');

  // Create a test agent
  console.log('\n📦 Creating test agent...');
  const agent = await harness.createTestAgent({
    id: 'execute-app-js-standalone-test',
    name: 'Execute App JS Test',
    shortDescription: 'Test agent for execute_app_js',
    provider: 'claude',
    toolIds: ['p1_system'],
    systemPrompt: 'Test agent for execute_app_js tool.',
  });
  console.log(`   Created agent: ${agent.id}`);

  try {
    // Test 1: Get document title
    console.log('\n📝 Test 1: Get document title');
    const titleResult = await harness.executeTool(
      'p1_system',
      { action: 'execute_app_js', code: 'return document.title;' },
      agent.id
    );
    console.log('   Result:', titleResult.success ? '✅ Success' : '❌ Failed');
    console.log('   Title:', titleResult.rawResult?._meta?.result);

    // Test 2: Count buttons on page
    console.log('\n📝 Test 2: Count buttons on page');
    const buttonResult = await harness.executeTool(
      'p1_system',
      {
        action: 'execute_app_js',
        code: `
          const buttons = document.querySelectorAll('button');
          return {
            count: buttons.length,
            samples: Array.from(buttons).slice(0, 5).map(b =>
              b.textContent?.trim().slice(0, 30) || b.getAttribute('aria-label') || '[no text]'
            )
          };
        `,
      },
      agent.id
    );
    console.log('   Result:', buttonResult.success ? '✅ Success' : '❌ Failed');
    const buttonData = buttonResult.rawResult?._meta?.result;
    console.log(`   Button count: ${buttonData?.count}`);
    console.log(`   Sample buttons:`, buttonData?.samples);

    // Test 3: Find primary action buttons (Chat/Speak)
    console.log('\n📝 Test 3: Find Chat/Speak buttons');
    const primaryResult = await harness.executeTool(
      'p1_system',
      {
        action: 'execute_app_js',
        code: `
          const buttons = Array.from(document.querySelectorAll('button'));
          const chatButtons = buttons.filter(b => {
            const text = (b.textContent || '').toLowerCase();
            const label = (b.getAttribute('aria-label') || '').toLowerCase();
            return text.includes('chat') || text.includes('speak') ||
                   label.includes('chat') || label.includes('speak');
          });
          return chatButtons.map(b => ({
            text: b.textContent?.trim().slice(0, 50),
            ariaLabel: b.getAttribute('aria-label'),
            disabled: b.disabled,
            visible: b.offsetParent !== null,
            rect: (() => {
              const r = b.getBoundingClientRect();
              return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
            })()
          }));
        `,
      },
      agent.id
    );
    console.log('   Result:', primaryResult.success ? '✅ Success' : '❌ Failed');
    console.log(
      '   Chat/Speak buttons:',
      JSON.stringify(primaryResult.rawResult?._meta?.result, null, 2)
    );

    // Test 4: Click a Chat button
    console.log('\n📝 Test 4: Find and click a Chat button');
    const clickResult = await harness.executeTool(
      'p1_system',
      {
        action: 'execute_app_js',
        code: `
          const buttons = Array.from(document.querySelectorAll('button'));
          const chatButton = buttons.find(b => {
            const text = (b.textContent || '').toLowerCase();
            const label = (b.getAttribute('aria-label') || '').toLowerCase();
            return (text.includes('chat') || label.includes('chat')) &&
                   !b.disabled &&
                   b.offsetParent !== null;
          });

          if (chatButton) {
            console.log('Found chat button:', chatButton.textContent?.trim());
            chatButton.click();
            return {
              clicked: true,
              button: chatButton.textContent?.trim() || chatButton.getAttribute('aria-label')
            };
          }

          return { clicked: false, reason: 'No visible, enabled Chat button found' };
        `,
      },
      agent.id
    );
    console.log('   Result:', clickResult.success ? '✅ Success' : '❌ Failed');
    console.log('   Click result:', JSON.stringify(clickResult.rawResult?._meta?.result, null, 2));
    if (clickResult.rawResult?._meta?.consoleLogs?.length > 0) {
      console.log('   Console logs:', clickResult.rawResult._meta.consoleLogs);
    }

    // Test 5: Discover all interactive elements
    console.log('\n📝 Test 5: Discover interactive elements summary');
    const discoverResult = await harness.executeTool(
      'p1_system',
      {
        action: 'execute_app_js',
        code: `
          const clickables = document.querySelectorAll('button, a[href], [role="button"]');
          const inputs = document.querySelectorAll('input, textarea, select');
          const dialogs = document.querySelectorAll('[role="dialog"], .dialog, [class*="modal"]');

          return {
            summary: {
              clickableElements: clickables.length,
              inputElements: inputs.length,
              openDialogs: dialogs.length
            },
            topLevelButtons: Array.from(clickables)
              .filter(el => el.tagName === 'BUTTON' && el.offsetParent !== null)
              .slice(0, 10)
              .map(b => ({
                text: b.textContent?.trim().slice(0, 40),
                ariaLabel: b.getAttribute('aria-label')
              }))
          };
        `,
      },
      agent.id
    );
    console.log('   Result:', discoverResult.success ? '✅ Success' : '❌ Failed');
    console.log('   Discovery:', JSON.stringify(discoverResult.rawResult?._meta?.result, null, 2));

    console.log('\n✅ All tests completed!');
  } finally {
    // Cleanup
    await harness.cleanup();
  }
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
