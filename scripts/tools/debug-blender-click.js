#!/usr/bin/env node

/**
 * Debug helper that opens Blender, captures a desktop view, and issues a click
 * using the compiled Desktop tools (no MCP server required).
 *
 * Usage:
 *   node scripts/debug-blender-click.js
 */

const path = require('path');

require('reflect-metadata');
const { container } = require('tsyringe');

const ROOT = path.resolve(__dirname, '..', '..');
const DIST_ROOT = path.join(ROOT, 'packages', 'desktop-app', 'api', 'dist');

const { FileStorageManager } = require(path.join(
  DIST_ROOT,
  'services',
  'core',
  'file-storage-manager'
));
const storageManager = new FileStorageManager();
container.registerInstance('StorageManager', storageManager);
console.log('[debug] StorageManager registered:', container.isRegistered('StorageManager'));
const { DesktopService } = require(path.join(
  DIST_ROOT,
  'services',
  'core',
  'desktop-automation-service'
));
const { DesktopViewTool } = require(path.join(
  DIST_ROOT,
  'services',
  'tool',
  'first-party-providers',
  'desktop',
  'tools',
  'view-application'
));
const { DesktopClickTool } = require(path.join(
  DIST_ROOT,
  'services',
  'tool',
  'first-party-providers',
  'desktop',
  'tools',
  'click'
));
const { DesktopOpenTool } = require(path.join(
  DIST_ROOT,
  'services',
  'tool',
  'first-party-providers',
  'desktop',
  'tools',
  'open-application'
));

const AGENT_ID = 'debug-blender-agent';
const SESSION_ID = `debug-blender-session-${Date.now()}`;
const BLENDER_BUNDLE = 'org.blenderfoundation.blender';

async function main() {
  const desktopService = new DesktopService(storageManager);
  const openTool = new DesktopOpenTool(desktopService);
  const viewTool = new DesktopViewTool(desktopService);
  const clickTool = new DesktopClickTool(desktopService);

  const context = {
    id: `debug-${Date.now().toString(36)}`,
    agentId: AGENT_ID,
    sessionId: SESSION_ID,
  };

  console.log('🚀 Launching Blender via desktop tool...');
  const openResult = await openTool.execute(
    {
      bundleId: BLENDER_BUNDLE,
      appName: 'Blender',
      waitForLaunch: true,
      activate: true,
    },
    context
  );
  if (openResult.isError) {
    console.error('❌ Failed to open Blender:', openResult);
    process.exit(1);
  }
  console.log('✅ Blender open tool result:', summarize(openResult));

  console.log('📸 Capturing Blender window via desktop view...');
  const viewResult = await viewTool.execute(
    {
      appId: BLENDER_BUNDLE,
      format: 'png',
    },
    context
  );
  if (viewResult.isError) {
    console.error('❌ Desktop view failed:', viewResult);
    process.exit(1);
  }

  const viewMeta = viewResult._meta || {};
  const windows = Array.isArray(viewMeta.windows) ? viewMeta.windows : [];
  if (windows.length === 0) {
    console.error('❌ No windows detected in view result. Meta:', viewMeta);
    process.exit(1);
  }

  const targetWindow = windows[0];
  const { windowId, bounds } = targetWindow;
  if (!windowId || !bounds) {
    console.error('❌ Missing windowId/bounds in view result:', targetWindow);
    process.exit(1);
  }
  console.log(
    `✅ View captured window ${windowId} with bounds x:${bounds.x}, y:${bounds.y}, w:${bounds.width}, h:${bounds.height}`
  );

  const targetX = Math.round(bounds.width / 2);
  const targetY = Math.round(bounds.height / 3);
  console.log(`🖱️ Attempting click at window coords (${targetX}, ${targetY})...`);

  const clickResult = await clickTool.execute(
    {
      appId: BLENDER_BUNDLE,
      windowId,
      x: targetX,
      y: targetY,
      clickType: 'left',
    },
    context
  );

  if (clickResult.isError) {
    console.error('❌ Desktop click tool failed:', clickResult);
    process.exit(1);
  }

  console.log('✅ Desktop click tool result:', summarize(clickResult));
  console.log('🔎 Full click metadata:', JSON.stringify(clickResult._meta, null, 2));
}

function summarize(result) {
  const text =
    Array.isArray(result.content) && result.content[0] && result.content[0].type === 'text'
      ? result.content[0].text
      : 'No text content';
  return text.split('\n')[0];
}

main().catch(error => {
  console.error('❌ Debug script failed:', error);
  process.exit(1);
});
