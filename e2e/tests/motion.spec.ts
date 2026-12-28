import { expect, test, type WebSocketRoute } from '@playwright/test';
import { apiOf, AUTH_FILE, ensureHello } from './helpers.js';

/**
 * A number in a widget counts to its new value on the board, and jumps there with reduced
 * motion. The new value is a live message changed on its way to the page.
 */
for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`a widget's number with motion: ${reducedMotion}`, async ({ browser }) => {
    const context = await browser.newContext({ storageState: AUTH_FILE, reducedMotion });
    const page = await context.newPage();
    let socket: WebSocketRoute | undefined;
    let last: { topic: string; data: { count: number } } | undefined;
    await page.routeWebSocket(/\/api\/v1\/live/, (ws) => {
      socket = ws;
      ws.connectToServer().onMessage((m) => {
        const msg = JSON.parse(String(m)) as { topic: string; data?: { count?: number } };
        if (typeof msg.data?.count === 'number') last = msg as typeof last;
        ws.send(m);
      });
    });

    await page.goto('/');
    await ensureHello(page);
    const api = await apiOf(page);
    const board = await api('POST', '/boards', { name: `Motion ${reducedMotion}` });
    await api('PUT', `/boards/${board.id as number}/content`, {
      revision: board.revision,
      items: [
        {
          id: 'greeting',
          kind: 'widget',
          widget: 'hello.greeting',
          options: { name: 'Ada' },
          layout: { lg: { x: 0, y: 0, w: 3, h: 2 } },
        },
      ],
    });
    await page.goto(`/b/${board.slug as string}`);
    const number = page.locator('colony-hello-greeting colony-stat .num');
    await expect(number).toHaveText(/^\d+$/);

    // Every number shown from now on, at each frame.
    await page.evaluate(() => {
      const seen = new Set<string>();
      (window as unknown as { seen: Set<string> }).seen = seen;
      const look = () => {
        const widget = document.querySelector('colony-hello-greeting');
        const stat = widget?.shadowRoot?.querySelector('colony-stat');
        seen.add(stat?.shadowRoot?.querySelector('.num')?.textContent ?? '');
        requestAnimationFrame(look);
      };
      look(); // the old number now, not at the next frame: the new one may be there by then
    });
    const to = last!.data.count + 500;
    socket!.send(JSON.stringify({ ...last, data: { ...last!.data, count: to } }));
    // Counting takes 0.6 s. The new text is there at once, before the first frame draws it.
    await page.waitForTimeout(1500);
    await expect(number).toHaveText(String(to));
    const seen = await page.evaluate(() => (window as unknown as { seen: Set<string> }).seen.size);
    if (reducedMotion === 'reduce') expect(seen).toBe(2);
    else expect(seen).toBeGreaterThan(4);

    await api('DELETE', `/boards/${board.id as number}`);
    await context.close();
  });
}
