import { defineConfig } from '@playwright/test';

// Theme screenshots + contrast check. FE / API point at a running app (local dev or staging).
export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  workers: 2,
  reporter: [['list'], ['json', { outputFile: 'e2e-results/report.json' }]],
  use: { baseURL: process.env.FE || 'http://localhost:5173' },
});
