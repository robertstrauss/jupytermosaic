/**
 * Configuration for Playwright using default from @jupyterlab/galata
 */
const baseConfig = require('@jupyterlab/galata/lib/playwright-config');

module.exports = {
  ...baseConfig,
  webServer: process.env.MOSAIC_TEST_URL
    ? undefined
    : {
        command: 'jlpm start',
        url: 'http://localhost:8888/lab',
        timeout: 120 * 1000,
        reuseExistingServer: !process.env.CI
      }
};
