// The public GET /v1/health/agents report (read by the weekly agent-health
// workflow). It isn't on Admin Home: its signals are for maintainers.
import { test, expect } from '@playwright/test';
import { login } from '../helpers.js';
import { ADMIN } from '../fixtures.js';

test('the public agent-health report needs no sign-in and holds rates, never counts', async ({ request }) => {
  const res = await request.get('/v1/health/agents');
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(Object.keys(body.windows)).toEqual(['7d', '30d']);
  expect(body.signals.coach_tags_recovered).toBeTruthy();
  expect(JSON.stringify(body)).not.toMatch(/"(turns?|calls|started|completed|userId|lessonId|email)":/);
});

test('Admin Home doesn’t repeat the agent-health report', async ({ page }) => {
  await login(page, ADMIN);
  await page.goto('/plato');
  await expect(page.getByText('Active users')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Coach health' })).toHaveCount(0);
});
