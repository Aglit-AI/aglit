/**
 * Smoke test that loads the compiled LinuxDesktopAutomation class and verifies
 * that RobotJS is available when running inside a Linux container.
 */
const path = require('path');

async function main() {
  if (process.platform !== 'linux') {
    console.log('[linux-automation-smoke] Skipping test (platform is not linux).');
    return;
  }

  // Use the compiled API bundle so we don't need ts-node inside the container.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { LinuxDesktopAutomation } = require(path.resolve(
    __dirname,
    '../packages/desktop-app/api/dist/services/tool/first-party-providers/desktop/platforms/linux/LinuxDesktopAutomation.js'
  ));

  const automation = new LinuxDesktopAutomation();
  const available = await automation.isAvailable();
  console.log(`[linux-automation-smoke] isAvailable = ${available}`);

  if (!available) {
    throw new Error('LinuxDesktopAutomation is not available (RobotJS missing?).');
  }

  console.log(`[linux-automation-smoke] automation method = ${automation.getAutomationMethod()}`);
}

main().catch(error => {
  console.error('[linux-automation-smoke] Failed:', error);
  process.exit(1);
});
