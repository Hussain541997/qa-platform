const { defineConfig } = require('cypress');

module.exports = defineConfig({
  e2e: {
    baseUrl: process.env.BASE_URL || 'http://localhost:3000',
    specPattern: 'cypress/e2e/**/*.{cy,spec}.{js,jsx,ts,tsx}',
    supportFile: 'cypress/support/e2e.js',
    // Per-project toggles injected via QA_* env vars by the backend.
    video: process.env.QA_VIDEO !== 'off',
    screenshotOnRunFailure: process.env.QA_SCREENSHOT !== 'off',
    defaultCommandTimeout: 10000,
    pageLoadTimeout: 30000,
    chromeWebSecurity: false
  }
});
