const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
  testDir: './tests/browser',
  outputDir: '.local/test-results',
  reporter: [['list'], ['html', { outputFolder: '.local/playwright-report', open: 'never' }]],
  workers: 1,
  timeout: 45000,
  use: {
    baseURL: process.env.STASH_TEST_URL || 'http://127.0.0.1:9998',
    viewport: { width: 1440, height: 1000 },
    trace: 'retain-on-failure',
  },
  globalSetup: require.resolve('./tests/browser/setup.cjs'),
});
