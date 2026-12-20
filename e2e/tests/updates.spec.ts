import { expect, test } from '@playwright/test';

/**
 * Build info and update checks. In CI, Colony was installed with `install.sh --build` from the
 * checkout (first-run.sh), so the image carries the commit it was built from. A dev run
 * (./dev) has none, and the checks below say so instead.
 */
test('the footer, Admin → About and Admin → Updates show what this Colony was built from', async ({
  page,
}) => {
  await page.goto('/');
  const version = await (await page.request.get('/api/v1/version')).json();
  const footer = page.locator('footer.app-footer');
  // A release shows its number; a build from a clone (0.0.0-dev) the date of its commit.
  await expect(footer).toContainText(
    !String(version.version).endsWith('-dev')
      ? `Colony ${version.version}`
      : version.commitDate
        ? 'Colony build of'
        : 'Colony development build',
  );
  if (version.sha) {
    const link = footer.getByRole('link', { name: version.shortSha });
    await expect(link).toHaveAttribute(
      'href',
      `https://github.com/${version.repo}/commit/${version.sha}`,
    );
  }

  await page.goto('/admin/about');
  await expect(page.getByText(version.sha ?? 'Not recorded').first()).toBeVisible();

  await page.goto('/admin/updates');
  // The exact command for this install, with a copy button and the backup reminder.
  const upgrade = page.getByLabel('2. Upgrade');
  await expect(upgrade).toContainText(
    version.installType === 'release'
      ? 'docker compose pull'
      : 'git pull && ./deploy/install.sh --build --dir',
  );
  await expect(page.getByText('Back up the database first')).toBeVisible();

  // Checking gives an answer or a reason, never a bare failure.
  await page.getByRole('button', { name: 'Check now' }).click();
  await expect(page.getByText(/Last checked/)).toBeVisible({ timeout: 30_000 });
  await expect(
    page
      .getByText(
        /Up to date|commits? behind|is available|GitHub doesn’t show|rate limit|Couldn’t reach GitHub|doesn’t know|isn’t on GitHub/,
      )
      .first(),
  ).toBeVisible();

  // Every update is listed under History (a fresh install has none yet).
  const history = page.locator('colony-card[heading="Update history"]');
  await expect(history).toBeVisible();
  await expect(
    history.getByText(/No updates recorded yet|Updated|Rolled back|Failed/).first(),
  ).toBeVisible();

  // The check is in the activity log.
  const log = await (await page.request.get('/api/v1/activity?action=update.check')).json();
  expect(log.items.length).toBeGreaterThan(0);
});
