const { DesktopService } = require('../packages/desktop-app/dist-electron/desktop-app/electron/main.js');
(async () => {
  const service = new DesktopService();
  const apps = (await service.listRunningApplications()) ?? [];
  console.log('running count', apps.length);
  console.log(apps.slice(0, 3));
})();
