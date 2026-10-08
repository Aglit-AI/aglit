#!/usr/bin/env node
// Simulator QA is disabled to keep the managed VM responsive. Use the attached
// physical phone through the registered host iPhone bridge instead.
const guidance = `Simulator mobile QA is disabled.
Check the attached phone: pnpm --filter @aglit-ai/desktop-app run iphone:status
Start physical-phone HMR: pnpm --dir packages/mobile-app run dev:physical-ios
Capture and control the phone through the existing host iPhone bridge.`;

if (process.argv.includes('--help')) {
  console.log(guidance);
} else {
  console.error(guidance);
  process.exitCode = 1;
}
