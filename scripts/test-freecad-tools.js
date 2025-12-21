#!/usr/bin/env node

/**
 * Test script for FreeCAD desktop automation tools
 * Tests: open app, view windows, move window, click, menu selection
 */

const { spawn } = require('child_process');
const path = require('path');

// Path to the MCP stdio server
const mcpServerPath = path.join(__dirname, '../packages/desktop-app/dist-electron/standalone/mcp-stdio-server.js');

async function sendMCPRequest(toolName, args) {
  return new Promise((resolve, reject) => {
    console.log(`\n🔧 Calling tool: ${toolName}`);
    console.log(`📝 Args:`, JSON.stringify(args, null, 2));

    const mcp = spawn('node', [mcpServerPath], {
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';

    mcp.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    mcp.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    mcp.on('close', (code) => {
      if (code !== 0) {
        console.error(`❌ MCP server exited with code ${code}`);
        console.error('Stderr:', stderr);
        reject(new Error(`MCP server failed: ${stderr}`));
        return;
      }

      try {
        // Parse JSONRPC responses from stdout
        const lines = stdout.split('\n').filter(l => l.trim());
        for (const line of lines) {
          try {
            const response = JSON.parse(line);
            if (response.result) {
              console.log('✅ Result:', JSON.stringify(response.result, null, 2));
              resolve(response.result);
              return;
            }
          } catch (e) {
            // Skip non-JSON lines
          }
        }
        reject(new Error('No result found in MCP response'));
      } catch (error) {
        reject(error);
      }
    });

    // Send JSONRPC request
    const request = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: toolName,
        arguments: args
      }
    };

    mcp.stdin.write(JSON.stringify(request) + '\n');
    mcp.stdin.end();
  });
}

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function runTests() {
  console.log('🚀 Starting FreeCAD Desktop Automation Tests\n');

  try {
    // Test 1: Open FreeCAD
    console.log('\n📍 TEST 1: Open FreeCAD Application');
    await sendMCPRequest('p1_desktop_app', {
      action: 'open',
      appId: 'org.freecad.FreeCAD',
      waitForLaunch: true
    });
    await sleep(2000); // Wait for app to open

    // Test 2: View application windows
    console.log('\n📍 TEST 2: View FreeCAD Windows');
    const viewResult = await sendMCPRequest('p1_desktop_window', {
      action: 'view',
      appId: 'org.freecad.FreeCAD'
    });

    // Extract window info
    const windows = viewResult.content?.[0]?.text || '';
    console.log('Window info:', windows);

    // Parse window ID from output (looking for "Window ID 123")
    const windowIdMatch = windows.match(/Window ID (\d+)/);
    const windowId = windowIdMatch ? parseInt(windowIdMatch[1]) : null;

    // Parse bounds from output
    const boundsMatch = windows.match(/x:(-?\d+), y:(-?\d+), width:(\d+), height:(\d+)/);

    if (!windowId) {
      throw new Error('Could not find window ID in response');
    }

    console.log(`Found window ID: ${windowId}`);
    if (boundsMatch) {
      const [, x, y, width, height] = boundsMatch;
      console.log(`Current bounds: x:${x}, y:${y}, width:${width}, height:${height}`);

      // Test 3: Move window on-screen if it's off-screen
      if (parseInt(x) < 0) {
        console.log('\n📍 TEST 3: Move Window On-Screen');
        await sendMCPRequest('p1_desktop_window', {
          action: 'update_bounds',
          appId: 'org.freecad.FreeCAD',
          windowId: windowId,
          x: 50,
          y: 100,
          ensureVisible: true
        });
        await sleep(1000);

        // Verify window moved
        console.log('\n📍 Verify window moved:');
        await sendMCPRequest('p1_desktop_window', {
          action: 'view',
          appId: 'org.freecad.FreeCAD'
        });
      }
    }

    // Test 4: Get menu structure
    console.log('\n📍 TEST 4: Get Menu Structure');
    await sendMCPRequest('p1_desktop_window', {
      action: 'get_menu',
      appId: 'org.freecad.FreeCAD',
      maxDepth: 2
    });

    // Test 5: Select File > Open menu item
    console.log('\n📍 TEST 5: Select File > Open Menu');
    await sendMCPRequest('p1_desktop_window', {
      action: 'select_menu',
      appId: 'org.freecad.FreeCAD',
      menuPath: ['File', 'Open...']
    });
    await sleep(2000); // Wait for dialog to open

    console.log('\n✅ All tests completed successfully!');
  } catch (error) {
    console.error('\n❌ Test failed:', error.message);
    console.error(error.stack);
    process.exit(1);
  }
}

runTests();
