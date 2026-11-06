#!/usr/bin/env node
// Run inside the existing managed guest, never through a host-specific VM launcher.
// Usage: node native-control-check.js --app <inventory-app-id> --window <window-id>
// Optional: --session <owned-chat-id> --type <approved-disposable-marker>
const { executeNativeControl, unwrapNativeControlResult } = require('@aglit-ai/sdk');
const args = process.argv.slice(2);
const option = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
const appId = option('--app');
const windowId = option('--window');
const sessionId = option('--session') || process.env.AGLIT_SESSION_ID;
const employeeId = process.env.AGLIT_EMPLOYEE_ID || 'root-agent';
async function main() {
  if (!sessionId || !appId || !windowId || !/^\d+$/.test(windowId)) throw new Error('Pass an owned acceptance chat session and its exact approved app/window from native inventory.');
  const call = async (operation, reason) => unwrapNativeControlResult(await executeNativeControl({
    toolName:'p1_codex_computer',employeeId,sessionId,args:{...operation,appId,windowId},reason,timeoutMs:60000,
  }));
  const before = await call({action:'view'},'Observe the exact approved native acceptance window');
  const marker = option('--type');
  if (marker) await call({action:'type',text:marker},'Type the approved marker into the disposable acceptance window');
  const after = marker ? await call({action:'view'},'Capture native input proof from the same window') : before;
  // Original capture is mirrored through the existing registry evidence pipeline.
  console.log(JSON.stringify({observed:true,inputDispatched:Boolean(marker),windowId,
    screenshotPath:after?.screenshotPath ?? after?.capturePath,
    streamId:after?.streamId,sessionId}));
}
main().catch(error => { console.error(error.message); process.exitCode=1; });
