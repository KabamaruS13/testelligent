const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './integration',
  testMatch: '**/*.check.js',
  metadata: { kind: 'integration' },
});
