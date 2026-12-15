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
  await expect(section.getByText('checks within their limits, last 7 days')).toBeVisible();
  await expect(section.getByText('Too early to say')).toBeVisible();
  await expect(section.getByRole('table')).toHaveCount(0);
  await expect(section.getByRole('link', { name: 'Every rate' })).toHaveAttribute('href', '/v1/health/agents');
  await expectAccessible(page, { label: 'Coach health' });
});
