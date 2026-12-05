// Composing while the coach replies, and the send-key preference (#247).
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { login, expectAccessible } from '../helpers.js';
import { ADMIN, LEARNER, LESSONS } from '../fixtures.js';
import { DB_PATH } from '../playwright.config.js';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

test('the learner can write the next message while the coach replies, and sends it after', async ({ page }) => {
  await login(page, LEARNER);
  await page.goto(`/lessons/${LESSONS[0].id}`);
  await expect(page.getByText(/Welcome! In this lesson/)).toBeVisible({ timeout: 20_000 });
  const composer = page.getByRole('textbox', { name: 'Your message' }).last();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveAccessibleDescription(/Enter to send/);

  await composer.fill('MOCK_SLOW here is my first example');
  await composer.press(`${MOD}+Enter`);
  // The reply streams for ~2 s; the composer stays editable meanwhile.
  await expect(composer).toBeEnabled();
  await composer.fill('My next thought');
  await expect(composer).toHaveAccessibleDescription('Send when the reply finishes');
  await expect(page.getByRole('button', { name: 'Send' }).last()).toBeDisabled();
  await composer.press(`${MOD}+Enter`); // blocked, the draft stays
  await expect(composer).toHaveValue('My next thought');

  await expect(page.getByText(/Can you give a specific example/).first()).toBeVisible({ timeout: 20_000 });
  await expect(composer).toHaveAccessibleDescription(/Enter to send/);
  await composer.press(`${MOD}+Enter`);
  await expect(composer).toHaveValue('');
  await expect(page.locator('[data-chat-message="user"]', { hasText: 'My next thought' })).toHaveCount(1);
});

test('choosing Enter to send in Settings applies to the chat', async ({ page }) => {
  await login(page, LEARNER);
  await page.goto('/settings');
  const chat = page.locator('[data-slot=card]', { has: page.getByText('Send a message with') });
  await chat.getByRole('radio', { name: /^Enter/ }).check();
  await expect(chat.getByRole('status')).toHaveText('Saved.');
  // Replies show as they stream in; there's no typing-animation option.
  await expect(chat.getByRole('checkbox', { name: /Show coach replies instantly/ })).toHaveCount(0);
  await expectAccessible(page, { label: 'settings chat preferences' });

  await page.goto(`/lessons/${LESSONS[0].id}`);
  const composer = page.getByRole('textbox', { name: 'Your message' }).last();
  await expect(composer).toBeEnabled({ timeout: 20_000 });
  await expect(composer).toHaveAccessibleDescription('Enter to send, Shift+Enter for a new line');
  await composer.fill('Line one');
  await composer.press('Shift+Enter');
  await composer.pressSequentially('line two');
  await expect(composer).toHaveValue('Line one\nline two');
  await composer.press('Enter');
  await expect(composer).toHaveValue('');
  await expect(page.locator('[data-chat-message="user"]', { hasText: 'line two' })).toHaveCount(1);

  // Back to the default for the specs that follow.
  await page.goto('/settings');
  await page.getByRole('radio', { name: /^(⌘|Ctrl)\+Enter/ }).check();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
});

test('a send-key conflict preserves the other edit and lets the learner choose again', async ({ page, request }) => {
  const { accessToken } = await (await request.post('/v1/auth/login', { data: LEARNER })).json();
  const headers = { Authorization: `Bearer ${accessToken}` };
  const endpoint = '/v1/sync/preferences';
  const read = async () => (await request.get(endpoint + '?consistent=1', { headers })).json();
  const original = await read();
  await login(page, LEARNER);
  await page.goto('/settings');
  const chat = page.locator('[data-slot=card]', { has: page.getByText('Send a message with') });
  const enter = chat.getByRole('radio', { name: /^Enter/ });
  const mod = chat.getByRole('radio', { name: /^(⌘|Ctrl)\+Enter/ });
  const wasEnter = original.data?.sendKey === 'enter';
  const current = wasEnter ? enter : mod;
  const desired = wasEnter ? mod : enter;
  await expect(current).toBeChecked();

  // A second client changes a different preference after the radio choice is
  // made, but before its versioned write reaches the server.
  const submitted = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/v1/sync/preferences', async route => {
    if (route.request().method() === 'PUT') {
      submitted.resolve();
      await release.promise;
    }
    await route.continue();
  });
  const remote = { ...original.data, traceScopes: [...(original.data?.traceScopes || []), 'e2e-conflict'] };
  try {
    await desired.click();
    await submitted.promise;
    await expect(current).toBeDisabled();
    expect((await request.put(endpoint, { headers, data: { data: remote, version: original.version, conditional: true } })).ok()).toBe(true);
    release.resolve();
    await expect(chat.getByRole('status')).toContainText('Your settings changed elsewhere');
    await expect(current).toBeChecked();
    expect((await read()).data).toEqual(remote);

    await desired.check();
    await expect(chat.getByRole('status')).toHaveText('Saved.');
    expect((await read()).data).toEqual({ ...remote, sendKey: wasEnter ? 'mod-enter' : 'enter' });
    await page.reload();
    await expect(desired).toBeChecked();
  } finally {
    release.resolve();
    if (original.data) {
      const latest = await read();
      expect((await request.put(endpoint, { headers, data: { data: original.data, version: latest.version, conditional: true } })).ok()).toBe(true);
    } else {
      expect((await request.delete(endpoint, { headers })).ok()).toBe(true);
    }
  }
});

// #451 tester QA: a reply without its tags used to record nothing. The client
// asks for the tags in a second call.
test('a coach reply that comes back without its tags still records progress', async ({ page }) => {
  await login(page, LEARNER);
  await page.goto('/lessons/getting-started-behind');
  await expect(page.getByText(/Welcome! In this lesson/)).toBeVisible({ timeout: 20_000 });
  const composer = page.getByRole('textbox', { name: 'Your message' }).last();
  await composer.fill('MOCK_NOTAGS here is my answer');
  await composer.press(`${MOD}+Enter`);
  await expect(page.locator('[data-chat-message="assistant"]')).toHaveCount(2, { timeout: 20_000 });
  await expect(page.getByRole('button', { name: /^Overview \([1-9] of 3 Objectives\): lesson panel$/ }).first()).toBeVisible({ timeout: 20_000 });
});

// #438: the lesson panel's Overview tab (merged with "Your work"), by keyboard,
// with the checklist the coach fills in. The header button says how many are met.
test('the lesson panel shows the objectives met so far, where you are, and shared work', async ({ page }) => {
  await login(page, LEARNER);
  await page.goto(`/lessons/${LESSONS[2].id}`);
  await expect(page.getByText(/Welcome! In this lesson/)).toBeVisible({ timeout: 20_000 });
  const composer = page.getByRole('textbox', { name: 'Your message' }).last();
  await expect(composer).toHaveAccessibleDescription(/Enter to send/, { timeout: 20_000 });
  // One answer, so the coach (mock) checks off the first objective.
  await composer.fill('Here is an example');
  await composer.press(`${MOD}+Enter`);
  await expect(page.getByText(/Can you give a specific example/)).toBeVisible({ timeout: 20_000 });

  const open = page.getByRole('button', { name: 'Overview (1 of 4 Objectives): lesson panel' }).first();
  await expect(open).toHaveText('Overview (1 of 4 Objectives)');
  await expect(page.getByRole('button', { name: 'Your work' })).toHaveCount(0);
  await open.focus();
  await page.keyboard.press('Enter');
  const dialog = page.locator('#lesson-panel');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: LESSONS[2].name })).toBeFocused();
  await expect(open).toHaveAttribute('aria-expanded', 'true');
  const objectives = dialog.getByRole('list', { name: 'Objectives' }).getByRole('listitem');
  await expect(objectives).toHaveCount(4);
  await expect(objectives.first()).toContainText(', met');
  await expect(objectives.nth(1)).toContainText(', not yet');
  await expect(dialog.getByRole('heading', { name: 'What finished work looks like' })).toHaveCount(1);
  await expect(dialog.getByRole('heading', { name: 'Where you are' })).toBeVisible();
  await dialog.locator('summary', { hasText: 'Shared work' }).click();
  await expect(dialog.getByText(/Nothing shared yet/)).toBeVisible();
  await expectAccessible(page, { include: '#lesson-panel', label: 'lesson panel (started)' });
  await dialog.locator('summary', { hasText: 'Shared work' }).focus();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();

  // "Your progress" on the lessons page links here with ?view=overview.
  await page.goto(`/lessons/${LESSONS[2].id}?view=overview`);
  await expect(page.locator('#lesson-panel').getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true', { timeout: 20_000 });
});

// #451 review H1/M10: a reply cut off at max_tokens isn't saved; the draft comes back.
test('a cut-off coach reply shows an error and gives the message back to retry', async ({ page }) => {
  await login(page, LEARNER);
  await page.goto(`/lessons/${LESSONS[1].id}`);
  const composer = page.getByRole('textbox', { name: 'Your message' }).last();
  await expect(composer).toHaveAccessibleDescription(/Enter to send/, { timeout: 20_000 });
  await composer.fill('MOCK_TRUNCATE my answer');
  await composer.press(`${MOD}+Enter`);
  await expect(page.getByRole('alert').filter({ hasText: 'The reply was cut off' })).toBeVisible({ timeout: 20_000 });
  await expect(composer).toHaveValue('MOCK_TRUNCATE my answer');
  await expect(page.locator('[data-chat-message="user"]', { hasText: 'MOCK_TRUNCATE' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Your message' }).last()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-chat-message="user"]', { hasText: 'MOCK_TRUNCATE' })).toHaveCount(0);
});

test('a failed turn comes back ahead of a draft typed meanwhile', async ({ page }) => {
  await login(page, LEARNER);
  await page.goto(`/lessons/${LESSONS[1].id}`);
  const composer = page.getByRole('textbox', { name: 'Your message' }).last();
  await expect(composer).toHaveAccessibleDescription(/Enter to send/, { timeout: 20_000 });
  await composer.fill('MOCK_SLOW MOCK_TRUNCATE my long answer');
  await composer.press(`${MOD}+Enter`);
  await composer.fill('ok');
  await expect(page.getByRole('alert').filter({ hasText: 'The reply was cut off' })).toBeVisible({ timeout: 20_000 });
  await expect(composer).toHaveValue('MOCK_SLOW MOCK_TRUNCATE my long answer\n\nok');
});

test('a late coach completion cannot overwrite progress refreshed from another client', async ({ page, request }) => {
  const learner = { email: `late-turn-${Date.now()}@example.com`, password: 'test-pass-123' };
  execFileSync(process.execPath, ['scripts/create-dev-user.js', learner.email, learner.password], {
    cwd: new URL('../../server/', import.meta.url),
    env: { ...process.env, DB_BACKEND: 'sqlite', SQLITE_PATH: DB_PATH }, stdio: 'ignore',
  });
  const session = await (await request.post('/v1/auth/login', { data: learner })).json();
  const headers = { Authorization: `Bearer ${session.accessToken}` };
  const lessonId = LESSONS[0].id;
  const row = key => '/v1/sync/' + encodeURIComponent(`${key}:${lessonId}`);
  const read = async key => (await request.get(row(key) + '?consistent=1', { headers })).json();
  const release = Promise.withResolvers();
  try {
    await login(page, learner);
    await page.goto(`/lessons/${lessonId}`);
    const composer = page.getByRole('textbox', { name: 'Your message' }).last();
    await expect(page.locator('[data-chat-message="assistant"]')).toHaveCount(1, { timeout: 20_000 });
    await expect(composer).toHaveAccessibleDescription(/Enter to send/, { timeout: 20_000 });
    const before = await read('lessonKB');
    const opener = await read('messages');
    const answer = 'MOCK_COMPLETE I applied both ideas to my own example.';
    const waiting = Promise.withResolvers();
    await page.route('**/v1/ai/messages', async route => {
      if (route.request().postDataJSON().stream) {
        waiting.resolve();
        await release.promise;
      }
      await route.continue();
    });
    await composer.fill(answer);
    await composer.press(`${MOD}+Enter`);
    await waiting.promise;

    const newer = { ...before.data, progress: 7, learnerPosition: 'Progress from the other client' };
    const saved = await request.put(row('lessonKB'), { headers, data: { data: newer, version: before.version, conditional: true } });
    expect(saved.ok()).toBe(true);
    // Foreground sync is throttled for five minutes. Wait for the lessons
    // request that follows loadAll(), so the new KB revision is in the tab.
    await page.clock.setFixedTime(new Date(Date.now() + 6 * 60_000));
    const refreshed = page.waitForRequest(req => req.method() === 'GET' && new URL(req.url()).pathname === '/v1/lessons');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await refreshed;
    release.resolve();

    await expect(page.getByRole('alert')).toContainText('This lesson changed while the coach was replying');
    await expect(composer).toHaveValue(answer);
    await expect(page.getByRole('progressbar').first()).toHaveAttribute('aria-valuenow', '70');
    await expect(page.locator('[data-chat-message="user"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Continue to next lesson/i })).toHaveCount(0);
    expect((await read('lessonKB')).data).toEqual(newer);
    expect((await read('messages')).data).toEqual(opener.data);
  } finally {
    release.resolve();
    await page.close();
    const admin = await (await request.post('/v1/auth/login', { data: ADMIN })).json();
    expect((await request.delete(`/v1/admin/users/${session.user.userId}`, { headers: { Authorization: `Bearer ${admin.accessToken}` } })).ok()).toBe(true);
  }
});

// Tester feedback on #451: after "Continue to Next Lesson" the previous
// lesson's chat showed in the next one. Same route, new :lessonGroupId; the
// next lesson here hasn't been started, the case where its opening reply
// was appended to the old messages.
test('moving to another lesson never shows the previous lesson’s chat', async ({ page }) => {
  await login(page, LEARNER);
  await page.goto(`/lessons/${LESSONS[0].id}`);
  const composer = page.getByRole('textbox', { name: 'Your message' }).last();
  await expect(composer).toHaveAccessibleDescription(/Enter to send/, { timeout: 20_000 });
  const oldText = 'A message only lesson one has';
  await composer.fill(oldText);
  await composer.press(`${MOD}+Enter`);
  await expect(page.locator('[data-chat-message="user"]', { hasText: oldText })).toBeVisible({ timeout: 20_000 });

  // Client-side navigation within the same route, like Continue to Next Lesson.
  await page.evaluate(() => {
    window.history.pushState({}, '', '/lessons/getting-started-behind');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page).toHaveURL(/\/lessons\/getting-started-behind$/);
  await expect(page.locator('[data-chat-message="assistant"]').first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(oldText, { exact: false })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'What plato does behind the scenes' }).first()).toBeVisible();
});

// #451 scale review H3: when the AI service is busy, Send waits out the
// server's retryAfter with a visible countdown, and the message comes back.
test('a busy AI service holds Send with a countdown and gives the message back', async ({ page }) => {
  test.setTimeout(60_000);
  await login(page, LEARNER);
  await page.goto('/lessons/getting-started-sharing');
  const composer = page.getByRole('textbox', { name: 'Your message' }).last();
  await expect(composer).toHaveAccessibleDescription(/Enter to send/, { timeout: 20_000 });
  await composer.fill('MOCK_THROTTLE my answer');
  await composer.press(`${MOD}+Enter`);
  // One quiet retry first (up to ~7.5 s), then the typed error.
  await expect(page.getByRole('alert').filter({ hasText: 'plato is busy right now' })).toBeVisible({ timeout: 20_000 });
  await expect(composer).toHaveValue('MOCK_THROTTLE my answer');
  await expect(page.getByTestId('send-cooldown')).toContainText(/You can send again in \d+ seconds?/);
  await expect(page.getByRole('status').filter({ hasText: /plato is busy\. You can send again in \d+ seconds\./ })).toBeAttached();
  await expect(page.getByRole('button', { name: 'Send' }).last()).toBeDisabled();
  await expect(composer).toHaveAccessibleDescription('Send when plato is ready again');
  await expectAccessible(page, { label: 'chat with send cooldown' });
  await expect(page.getByTestId('send-cooldown')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByRole('status').filter({ hasText: 'You can send again.' })).toBeAttached();
});
