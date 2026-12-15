// Coach health: the public GET /v1/health/agents report (the weekly
// agent-health workflow reads it) and its one-number card on Admin Home.
import { test, expect } from '@playwright/test';
import { login, expectAccessible } from '../helpers.js';
import { ADMIN } from '../fixtures.js';

test('the public agent-health report needs no sign-in and holds rates, never counts', async ({ request }) => {
  const res = await request.get('/v1/health/agents');
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(Object.keys(body.windows)).toEqual(['7d', '30d']);
  expect(body.signals.coach_tags_recovered).toBeTruthy();
  expect(body.status).toMatchObject({ state: 'unknown', measured: 0, within: 0, past: [] });
  expect(JSON.stringify(body)).not.toMatch(/"(turns?|calls|started|completed|userId|lessonId|email)":/);
});

test('Admin Home shows coach health as one number, not the itemized rates', async ({ page }) => {
  await login(page, ADMIN);
  await page.goto('/plato');
  const section = page.getByRole('region', { name: 'Coach health' });
  await expect(section).toBeVisible();
  await expect(section.getByText('Checks within their limits, last 7 days')).toBeVisible();
  await expect(section.getByText('Too early to say')).toBeVisible();
  await expect(section.getByRole('table')).toHaveCount(0);
  await expect(section.getByRole('link', { name: 'Every rate' })).toHaveAttribute('href', '/v1/health/agents');
  await expectAccessible(page, { label: 'Coach health' });
});

test('a report without a status (a cached copy from before it existed) says unavailable, never a blank card', async ({ page }) => {
  await page.route('**/v1/health/agents', (route) => route.fulfill({ json: { windows: { '7d': {}, '30d': {} }, signals: {} } }));
  await login(page, ADMIN);
  await page.goto('/plato');
  const section = page.getByRole('region', { name: 'Coach health' });
  await expect(section.getByText('Coach health is unavailable right now.')).toBeVisible();
});
