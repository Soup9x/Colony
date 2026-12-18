import { defineConfig } from 'drizzle-kit';

// Used only by `pnpm db:generate` at development time. Migrations are committed SQL files
// in core/migrations and are applied by the core itself on startup (src/db/migrate.ts).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './migrations',
});
