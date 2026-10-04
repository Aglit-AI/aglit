module.exports = {
  testDir: __dirname,
  testMatch: 'NewChatComposer.startup.integration.spec.cjs',
  workers: 1,
  retries: 0,
  timeout: 10000,
  use: {
    headless: true,
    browserName: 'chromium',
    channel: process.env.AGLIT_PLAYWRIGHT_CHANNEL || undefined,
  },
  reporter: 'list',
};
