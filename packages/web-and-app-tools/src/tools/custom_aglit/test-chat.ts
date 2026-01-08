#!/usr/bin/env npx tsx
/**
 * Test script for Aglit desktop app automation
 * Uses view action to find UI elements and navigate to launch a chat with Lucas
 */
import { createIpcFetch } from '@aglit-ai/sdk';

// Generate a session ID for this test run
const testSessionId = `test-chat-${Date.now()}`;

// Create IPC fetch with longer timeout (30 seconds for view operations)
const ipcFetch = createIpcFetch({ timeoutMs: 30000 });

async function callTool(toolName: string, args: Record<string, unknown>) {
  console.log(`      [callTool] Starting ${toolName}...`);
  const request = {
    jsonrpc: '2.0' as const,
    id: `${toolName}-${Date.now()}`,
    params: {
      name: toolName,
      arguments: {
        ...args,
        x_aglit_tool_reason: 'Test automation',
      },
    },
    context: {
      sessionId: testSessionId,
      agentId: 'root-agent',
    },
  };

  console.log(`      [callTool] Making IPC request...`);
  const response = await ipcFetch('http://localhost/agents/root-agent/tools/execute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });

  console.log(`      [callTool] Got response, parsing JSON...`);
  const data = await response.json();
  console.log(`      [callTool] Done`);
  return data;
}

async function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getAppId(): string {
  return process.env.AGLIT_USER_DATA_PATH?.includes('aglit-ai-dev')
    ? 'com.github.Electron'
    : 'ai.aglit.desktop';
}

async function viewApp() {
  const appId = getAppId();
  const result: any = await callTool('p1_desktop', {
    action: 'view',
    appId
  });

  // The response has result.content[0].text containing a JSON string
  // Parse that JSON to get the actual window/vision data
  let elements: any[] = [];
  let windows: any[] = [];

  let selectedWindow: any = null;

  try {
    const content = result?.result?.content || [];
    console.log(`   Content items: ${content.length}`);
    // Find all text content and try to parse each
    for (const item of content) {
      if (item.type === 'text' && item.text) {
        console.log(`   Text length: ${item.text.length}`);
        try {
          // Sometimes there's trailing content after the JSON
          // Try parsing as-is first, then try trimming to last }
          let jsonText = item.text.trim();
          let parsed: any;
          try {
            parsed = JSON.parse(jsonText);
          } catch {
            // Try trimming everything after last }
            const lastBrace = jsonText.lastIndexOf('}');
            if (lastBrace > 0) {
              jsonText = jsonText.slice(0, lastBrace + 1);
              parsed = JSON.parse(jsonText);
            } else {
              throw new Error('No valid JSON found');
            }
          }
          console.log(`   Parsed windows: ${parsed.windows?.length || 0}`);
          if (parsed.windows && parsed.windows.length > 0) {
            windows = parsed.windows;
            // Find the main "Aglit AI" window, not DevTools
            selectedWindow = windows.find((w: any) =>
              w.title === 'Aglit AI'
            ) || windows.find((w: any) =>
              !w.title?.includes('Developer Tools') && w.isFrontmost
            ) || windows.find((w: any) =>
              !w.title?.includes('Developer Tools')
            ) || windows[0];

            console.log(`   All windows: ${windows.map((w: any) => w.title).join(', ')}`);

            console.log(`   Selected window: ${selectedWindow?.title}`);
            console.log(`   Vision elements: ${selectedWindow?.vision?.e?.length || 0}`);

            if (selectedWindow?.vision?.e) {
              elements = selectedWindow.vision.e;
            }
            break;
          }
        } catch (e: any) {
          console.log(`   JSON parse error: ${e.message}`);
        }
      }
    }
  } catch (e) {
    console.log('   Failed to parse view response:', e);
  }

  return { elements, windows, window: selectedWindow, raw: result };
}

async function clickElement(element: any, window?: any) {
  const appId = getAppId();
  if (element.center) {
    await callTool('p1_desktop', {
      action: 'click',
      appId,
      x: element.center.x,
      y: element.center.y
    });
  } else if (element.b) {
    // bounds format: [x, y, width, height] at 2x Retina scale
    // Convert to screen coordinates (divide by 2) and add to center
    const centerX = (element.b[0] + element.b[2] / 2) / 2;
    const centerY = (element.b[1] + element.b[3] / 2) / 2;

    // Add window offset if provided
    const windowX = window?.bounds?.x || 0;
    const windowY = window?.bounds?.y || 0;

    await callTool('p1_desktop', {
      action: 'click',
      appId,
      x: windowX + centerX,
      y: windowY + centerY
    });
  }
}

async function typeText(text: string) {
  const appId = getAppId();
  await callTool('p1_desktop', {
    action: 'type',
    appId,
    text
  });
}

function findElement(elements: any[], ...searchTerms: string[]): any | null {
  for (const term of searchTerms) {
    const termLower = term.toLowerCase();
    const found = elements.find((e: any) => {
      const label = (e.l || e.label || e.t || '').toLowerCase();
      return label.includes(termLower);
    });
    if (found) return found;
  }
  return null;
}

async function testChat() {
  console.log('=== Aglit Desktop Chat Test ===\n');
  console.log('App ID:', getAppId());
  console.log('');

  // 1. Open the app
  console.log('1. Opening Aglit app...');
  try {
    await callTool('p1_desktop', {
      action: 'open',
      appId: getAppId()
    });
    console.log('   OK');
  } catch (e: any) {
    console.log('   FAILED:', e.message);
    return;
  }

  await sleep(1000);

  // 2. View the app to find elements
  console.log('2. Viewing app UI...');
  let view = await viewApp();
  console.log(`   Found ${view.elements.length} elements`);

  if (view.elements.length === 0) {
    console.log('   Raw response structure:');
    console.log('   ', JSON.stringify(view.raw, null, 2).slice(0, 2000));
    return;
  }

  // Show all elements for debugging
  console.log('   Elements:');
  view.elements.slice(0, 20).forEach((e: any, i: number) => {
    const label = e.l || e.label || e.t || '(no label)';
    const type = e.k || e.type || '';
    console.log(`     [${i}] "${label}" (${type})`);
  });

  // Get the window for coordinate transforms
  const window = view.window;

  // 3. Find and click on Agents/App page
  console.log('3. Looking for Agents page...');
  const agentsBtn = findElement(view.elements, 'agents', 'apps', 'home');
  if (agentsBtn) {
    console.log(`   Found: "${agentsBtn.l || agentsBtn.t || agentsBtn.label}"`);
    await clickElement(agentsBtn, window);
    await sleep(1000);
    view = await viewApp();
    console.log(`   Refreshed view: ${view.elements.length} elements`);
  } else {
    console.log('   Not found, continuing...');
  }

  // 4. Find search bar
  console.log('4. Looking for search bar...');
  const searchBar = findElement(view.elements, 'search', 'find agent', 'filter');
  if (searchBar) {
    console.log(`   Found: "${searchBar.l || searchBar.t || searchBar.label}"`);
    await clickElement(searchBar, view.window);
    await sleep(500);
  } else {
    console.log('   Not found');
  }

  // 5. Type "Lucas" to search for agent
  console.log('5. Typing "Lucas"...');
  await typeText('Lucas');
  await sleep(1000);

  // 6. View again to find Lucas in results
  console.log('6. Looking for Lucas agent...');
  view = await viewApp();
  const lucasAgent = findElement(view.elements, 'lucas');
  if (lucasAgent) {
    console.log(`   Found: "${lucasAgent.l || lucasAgent.t || lucasAgent.label}"`);
    await clickElement(lucasAgent, view.window);
    await sleep(1000);
  } else {
    console.log('   Not found in elements:');
    view.elements.slice(0, 10).forEach((e: any) => {
      console.log(`     - "${e.l || e.t || e.label}"`);
    });
  }

  // 7. Find and click voice/chat button
  console.log('7. Looking for voice/chat button...');
  view = await viewApp();
  const voiceBtn = findElement(view.elements, 'voice', 'speak', 'chat', 'start');
  if (voiceBtn) {
    console.log(`   Found: "${voiceBtn.l || voiceBtn.t || voiceBtn.label}"`);
    await clickElement(voiceBtn, view.window);
    await sleep(1000);
  } else {
    console.log('   Not found');
  }

  // 8. Type "hello world"
  console.log('8. Typing "hello world"...');
  await typeText('hello world');

  // 9. Press Enter to submit
  console.log('9. Submitting...');
  await typeText('\r');

  console.log('\n=== Test Complete ===');
}

testChat().catch(e => {
  console.error('Test error:', e.message);
  process.exit(1);
});
