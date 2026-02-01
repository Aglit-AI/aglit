const { DesktopService } = require('../packages/desktop-app/dist-electron/desktop-app/electron/main.js');

(async () => {
  const service = new DesktopService();
  console.time('openApplication');
  try {
    const result = await service.openApplicationWithAutomation({
      bundleId: 'org.freecad.FreeCAD',
      waitForLaunch: true,
      activate: false,
      timeoutMs: 3000,
    });
    console.timeEnd('openApplication');
    console.log(result);
  } catch (error) {
    console.timeEnd('openApplication');
    console.error('Error', error);
  }
})();
