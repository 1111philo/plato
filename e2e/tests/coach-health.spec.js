// Coach health (Admin Home) and the public GET /v1/health/agents it reads.
import { test, expect } from '@playwright/test';
import { login, expectAccessible } from '../helpers.js';
import { ADMIN } from '../fixtures.js';

test('the public agent-health report needs no sign-in and holds rates, never counts', async ({ request }) => {
  const res = await request.get('/v1/health/agents');
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(Object.keys(body.windows)).toEqual(['7d', '30d']);
  expect(body.signals.coach_tags_recovered).toBeTruthy();
  expect(JSON.stringify(body)).not.toMatch(/"(turns?|calls|started|completed|userId|lessonId|email)":/);
});

test('Admin Home shows Coach health as an accessible table', async ({ page }) => {
  await login(page, ADMIN);
  await page.goto('/plato');
  await expect(page.getByRole('heading', { name: 'Coach health' })).toBeVisible();
  const table = page.getByRole('table', { name: /Coach health over the last 7 and 30 days/ });
  await expect(table).toBeVisible();
  await expect(table.getByRole('columnheader', { name: '7 days' })).toBeVisible();
  await expect(table.getByRole('rowheader', { name: /hidden progress score/ })).toBeVisible();
  await expectAccessible(page, { label: 'Coach health' });
});
