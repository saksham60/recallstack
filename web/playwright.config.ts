import { defineConfig, devices } from '@playwright/test';
import { loadEnvConfig } from '@next/env';

loadEnvConfig(process.cwd());

export default defineConfig({
  testDir: './e2e',
  testIgnore: [
    // npm pretest:e2e runs these checks via playwright.dsa-navigation.config.ts on port 3100.
    '**/dsa-navigation-production.spec.ts',
    '**/acquisition-unit.spec.ts',
    '**/acquisition.spec.ts',
    '**/product-intelligence.spec.ts',
    '**/dsa-progress-unit.spec.ts',
    '**/dsa-v3-live-component.spec.ts',
    '**/dsa-certification-unit.spec.ts',
    '**/dsa-report-unit.spec.ts',
    '**/dsa-python-contract-unit.spec.ts',
    '**/langsmith.spec.ts',
    '**/dsa-execution-unit.spec.ts',
    '**/dsa-execution-live.spec.ts',
    '**/dsa-execution-integration.spec.ts',
    '**/feed-reasonai.spec.ts',
    '**/demo-auth.spec.ts',
    '**/reasonai-auth.spec.ts',
    '**/dsa-reasonai-provider.spec.ts',
    '**/dsa-reasonai-streaming.spec.ts',
    '**/dsa-reasonai-agent.spec.ts',
    '**/reasonai-provider.spec.ts',
    '**/reasonai-persistence.spec.ts',
    '**/reasonai-conversation-state.spec.ts',
    '**/reasonai-runtime.spec.ts',
    '**/reasonai-state.spec.ts',
    '**/reasonai-transport.spec.ts',
    '**/system-design-disabled.spec.ts',
    '**/system-design-model.spec.ts',
    '**/system-design-reasonai-agent.spec.ts',
    '**/system-design-state.spec.ts',
    '**/system-design-export.spec.ts',
    '**/diagram-engine.spec.ts',
  ],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [{
    command: 'node scripts/e2e-dsa-catalog.mjs',
    url: 'http://127.0.0.1:4160/health',
    reuseExistingServer: process.env.PLAYWRIGHT_REUSE_EXISTING_SERVER === '1',
  }, {
    command: 'node scripts/e2e-reasonai-provider.mjs',
    url: 'http://127.0.0.1:4159/health',
    reuseExistingServer: process.env.PLAYWRIGHT_REUSE_EXISTING_SERVER === '1',
  }, {
    command: 'npm run dev',
    url: 'http://localhost:3000',
    reuseExistingServer: process.env.PLAYWRIGHT_REUSE_EXISTING_SERVER === '1',
    timeout: 120 * 1000,
    env: {
      DEMO_ACCESS_ENABLED: '0',
      E2E_BYPASS_AUTH: '1',
      DSA_API_BASE_URL: 'http://127.0.0.1:4160',
      REASONAI_V2_MODE: 'dsa',
      SYSTEM_DESIGN_ENABLED: '1',
      NEXT_PUBLIC_REALTIME_BASE_URL: 'http://realtime.test',
      REASONAI_BASE_URL: 'http://127.0.0.1:4159/v1',
      NEBIUS_API_KEY: 'e2e-placeholder',
    },
  }],
});
