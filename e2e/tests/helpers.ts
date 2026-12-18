import type { Page } from '@playwright/test';

/** Session saved by first-run.spec.ts (signed-in admin) for the specs that run after it. */
export const AUTH_FILE = '.auth/admin.json';

/** Click a <colony-button> by its visible text (the real <button> is in its shadow root). */
export const buttonOf = (page: Page) => (name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
