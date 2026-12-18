import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  // templates/ holds files for `colony module create`; they're tested once copied.
  test: { exclude: [...configDefaults.exclude, 'templates/**'] },
});
