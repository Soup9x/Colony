import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Inside the Colony repo, use the SDK's TypeScript sources (no SDK build needed).
  resolve: { conditions: ['colony-source'] },
  ssr: { resolve: { conditions: ['colony-source'] } },
});
