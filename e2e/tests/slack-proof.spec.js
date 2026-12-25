// "Submit to plato" (#695): the lesson page's card for a submitted Slack post,
// and its admin setup. Slack is stubbed: these routes are the plugin's own.
import { test, expect } from '@playwright/test';
import { login, expectAccessible } from '../helpers.js';
import { ADMIN, LEARNER, LESSONS } from '../fixtures.js';

const POST = 'Hello all. I am here to learn to grow food on a small balcony, and supercalifragilisticexpialidocious_long_words_wrap.';

test('a learner sends their submitted post from the lesson, by keyboard', async ({ page }) => {
  let waiting = [{ id: 'C1-1.000100', expiresAt: Date.now() + 3600_000, evidence: { source: 'Slack post', ref: 'slack:C1:1.000100', postedAt: new Date().toISOString(), note: 'not a reply', text: POST } }];
  await page.route('**/v1/plugins/slack/proof?*', (route) => route.fulfill({ json: { enabled: true, items: waiting } }));
  await page.route('**/v1/plugins/slack/proof/*', (route) => { waiting = []; return route.fulfill({ json: { ok: true } }); });

  await login(page, LEARNER);
  await page.goto(`/lessons/${LESSONS[0].id}`);
  await expect(page.locator('[data-chat-message="assistant"]').first()).toBeVisible({ timeout: 20_000 });
  const card = page.getByRole('region', { name: 'Your Slack post, not sent yet' });
  await expect(card).toHaveCount(1);
  await expectAccessible(page, { label: 'lesson with a waiting Slack post' });

  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await card.getByRole('button', { name: 'Send to coach' }).focus();
  await page.keyboard.press('Enter');
  await expect(card).toHaveCount(0);
  await expect(page.getByRole('figure').filter({ hasText: 'grow food on a small balcony' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('figure').filter({ hasText: 'grow food on a small balcony' })).toBeVisible();
});

test('a post whose chat didn’t save stays waiting and isn’t added twice', async ({ page }) => {
  const waiting = [{ id: 'C1-2.000100', expiresAt: Date.now() + 3600_000, evidence: { source: 'Slack post', ref: 'slack:C1:2.000100', postedAt: new Date().toISOString(), note: 'not a reply', text: POST } }];
  await page.route('**/v1/plugins/slack/proof?*', (route) => route.fulfill({ json: { enabled: true, items: waiting } }));

  await page.clock.install();
  await login(page, LEARNER);
  await page.goto(`/lessons/${LESSONS[2].id}`);
  await expect(page.locator('[data-chat-message="assistant"]').first()).toBeVisible({ timeout: 20_000 });
  await page.route('**/v1/sync/messages*', (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 500, json: { error: 'no' } }) : route.fallback()));
  const send = page.getByRole('button', { name: 'Send to coach' });
  await send.click();
  await expect(page.getByRole('alert')).toContainText('couldn’t be saved', { timeout: 20_000 });
  await send.click();
  await expect(page.getByRole('alert')).toContainText('already sent that post');
  await expect(page.getByRole('figure').filter({ hasText: 'grow food on a small balcony' })).toHaveCount(1);

  // Leaving the lesson and coming back, without reloading the page.
  await page.evaluate(() => { history.pushState({}, '', '/lessons'); dispatchEvent(new PopStateEvent('popstate')); });
  await expect(send).toHaveCount(0);
  await page.goBack();
  await send.click();
  await expect(page.getByRole('alert')).toContainText('already sent that post');
  const post = page.getByRole('figure').filter({ hasText: 'grow food on a small balcony' });
  await expect(post).toHaveCount(1);

  // Back to the tab after a while: the app reloads its data, without the unsaved turn.
  await page.clock.fastForward('10:00');
  const reloaded = page.waitForResponse((r) => new URL(r.url()).pathname === '/v1/sync');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await reloaded;
  await send.click();
  await expect(post).toHaveCount(1);

  // A real reload forgets it, so it can be sent again.
  await page.unroute('**/v1/sync/messages*');
  await page.reload();
  await expect(post).toHaveCount(0);
  await send.click();
  await expect(post).toHaveCount(1);
});

test('a post can be retried after a failed send, and isn’t added twice while sending', async ({ page }) => {
  const text = 'Second post: my seedlings came up this morning.';
  const waiting = [{ id: 'C1-3.000100', expiresAt: Date.now() + 3600_000, evidence: { source: 'Slack post', ref: 'slack:C1:3.000100', postedAt: new Date().toISOString(), note: 'not a reply', text } }];
  await page.route('**/v1/plugins/slack/proof?*', (route) => route.fulfill({ json: { enabled: true, items: waiting } }));

  await login(page, LEARNER);
  await page.goto(`/lessons/${LESSONS[0].id}`);
  await expect(page.locator('[data-chat-message="assistant"]').first()).toBeVisible({ timeout: 20_000 });
  const send = page.getByRole('button', { name: 'Send to coach' });
  const post = page.getByRole('figure').filter({ hasText: 'seedlings came up' });

  let release;
  const held = new Promise((r) => { release = r; });
  let calls = 0;
  await page.route('**/v1/ai/messages', async (route) => {
    calls += 1;
    if (calls === 1) return route.fulfill({ status: 500, json: { error: 'no' } });
    await held;
    return route.fallback();
  });
  await send.click();
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 20_000 });
  await expect(post).toHaveCount(0);
  await send.click();
  await expect(post).toHaveCount(1);

  // Leave and come back while the coach is still answering.
  await page.evaluate(() => { history.pushState({}, '', '/lessons'); dispatchEvent(new PopStateEvent('popstate')); });
  await expect(send).toHaveCount(0);
  await page.goBack();
  await send.click();
  await expect(page.getByRole('alert')).toContainText('already sent that post');
  const saved = page.waitForRequest((r) => r.method() === 'PUT' && r.url().includes('/v1/sync/messages'));
  release();
  const body = (await saved).postData();
  expect(body.split('slack:C1:3.000100').length - 1).toBe(1);
});

test('an admin sees Submit to plato off, with what it needs', async ({ page }) => {
  await page.route('**/v1/admin/plugins', async (route) => {
    const res = await route.fetch();
    const list = await res.json();
    const slack = list.find((p) => p.id === 'slack');
    if (slack) { slack.enabled = true; slack.settings = { ...slack.settings, connected: true, workspaceName: 'Test' }; }
    await route.fulfill({ response: res, json: list });
  });
  await page.route('**/v1/plugins/slack/admin/channels', (route) => route.fulfill({ json: [{ id: 'C1', name: 'introductions' }] }));

  await login(page, ADMIN);
  await page.goto('/plato/plugins');
  const group = page.getByRole('group', { name: 'Submit to plato (experimental)' });
  if (!(await group.isVisible())) await page.getByRole('button', { name: /Slack/ }).first().click();
  await expect(group).toBeVisible();
  await group.getByRole('button', { name: 'Add a lesson channel' }).click();
  await expectAccessible(page, { label: 'Submit to plato setup' });
  // Turning it on with things missing is refused by the server.
  await group.getByRole('checkbox').check();
  await group.getByRole('button', { name: 'Save Submit to plato' }).click();
  await expect(group.getByRole('status')).toContainText('Still needed:');
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
