import { defineConfig } from 'vitest/config';

// Resolve workspace packages (@colony/sdk) to their TypeScript sources, no build needed.
export default defineConfig({
  resolve: { conditions: ['colony-source'] },
  ssr: { resolve: { conditions: ['colony-source'] } },
});
