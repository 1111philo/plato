// Admin tables (#362, #385, #386): combined filters, the Columns dialog, User ID.
import { test, expect } from '@playwright/test';
import { login, expectAccessible } from '../helpers.js';
import { ADMIN, LEARNER } from '../fixtures.js';

const headers = (page, table) => page.getByRole('table', { name: table }).getByRole('columnheader').allInnerTexts();

test('Users: combine filters by keyboard, see them as chips, clear them', async ({ page }) => {
  await login(page, ADMIN);
  await page.goto('/plato/users');
  const table = page.getByRole('table', { name: 'Users and invites' });
  await expect(table).toBeVisible();
  const total = await table.getByRole('row').count();

  await page.getByRole('button', { name: /^Filters/ }).focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await expectAccessible(page, { label: 'users filters menu' });
  await menu.getByRole('menuitemcheckbox', { name: /^Learner/ }).click();
  await menu.getByRole('menuitemcheckbox', { name: /^Signed up/ }).click();
  await expect(menu).toBeVisible(); // stays open while choosing
  await page.keyboard.press('Escape');

  const chips = page.getByRole('list', { name: 'Filters on' });
  await expect(chips).toContainText('Role: Learner');
  await expect(chips).toContainText('Status: Signed up');
  await expect(page.getByRole('button', { name: /^Filters 2 on/ })).toBeVisible();
  await expect(table.getByRole('row').filter({ hasText: 'Educator' })).toHaveCount(0);
  await expect(table.getByRole('row').filter({ hasText: LEARNER.email })).toHaveCount(1);
  await expect(page.getByRole('status').filter({ hasText: /^\d+ of \d+ people$/ })).toBeVisible();

  await chips.getByRole('button', { name: 'Remove the Role filter' }).click();
  await expect(chips).not.toContainText('Role:');
  await chips.getByRole('button', { name: 'Clear all' }).click();
  await expect(page.getByRole('list', { name: 'Filters on' })).toHaveCount(0);
  await expect(table.getByRole('row')).toHaveCount(total);
});

test('Users: choose and order columns; the User ID column shows the account id; layout persists', async ({ page }) => {
  // The e2e server has single sign-on on (global-setup.js), which adds a Sign-in
  // column (tests/sso-admin.spec.js). This test is about the columns without it.
  await page.route('**/v1/auth/sso/providers', (route) => route.fulfill({ json: { providers: [] } }));
  await login(page, ADMIN);
  await page.goto('/plato/users');
  await expect(page.getByRole('table', { name: 'Users and invites' }).getByRole('cell', { name: /^usr_/ }).first()).toBeVisible();
  expect((await headers(page, 'Users and invites')).at(-2)).toMatch(/User ID/);

  await page.getByRole('button', { name: 'Columns' }).click();
  const dialog = page.getByRole('dialog', { name: 'Users table columns' });
  await expectAccessible(page, { include: '[role=dialog]', label: 'columns dialog' });
  await dialog.getByRole('checkbox', { name: 'Email' }).uncheck();
  await dialog.getByRole('checkbox', { name: 'Organization' }).check(); // a custom field, hidden by default
  const up = dialog.getByRole('button', { name: 'Move User ID up' });
  await up.click();
  await expect(up).toBeFocused();
  await expect(dialog.getByRole('status')).toHaveText('Moved User ID up.');
  await dialog.getByRole('button', { name: 'Done' }).click();

  let cols = await headers(page, 'Users and invites');
  expect(cols.some((c) => /^Email/.test(c))).toBe(false);
  expect(cols.some((c) => /Organization/.test(c))).toBe(true);
  expect(cols.findIndex((c) => /User ID/.test(c))).toBeLessThan(cols.findIndex((c) => /Organization/.test(c)));

  await page.reload();
  cols = await headers(page, 'Users and invites');
  expect(cols.some((c) => /^Email/.test(c))).toBe(false);

  await page.getByRole('button', { name: 'Columns' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reset' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  cols = await headers(page, 'Users and invites');
  expect(cols.some((c) => /^Email/.test(c))).toBe(true);
});

test('Lessons: the Columns dialog shows the hidden Lesson ID column', async ({ page }) => {
  await login(page, ADMIN);
  await page.goto('/plato/lessons');
  await page.getByRole('button', { name: 'Columns' }).click();
  await page.getByRole('dialog', { name: 'Lessons table columns' }).getByRole('checkbox', { name: 'Lesson ID' }).check();
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('table', { name: 'Lessons' }).getByRole('cell', { name: 'getting-started', exact: true })).toBeVisible();
  await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('plato:columns:lessons:v1')) localStorage.removeItem(k); });
});

test('Users: search the Filters menu, then sort by two columns from the keyboard', async ({ page }) => {
  await login(page, ADMIN);
  await page.goto('/plato/users');
  const table = page.getByRole('table', { name: 'Users and invites' });
  await expect(table).toBeVisible();

  await page.getByRole('button', { name: /^Filters/ }).focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu');
  const search = page.getByRole('searchbox', { name: 'Search filters' });
  await expect(search).toBeFocused();
  await page.keyboard.type('learn');
  await expect(menu.getByRole('menuitemcheckbox', { name: /^Learner/ })).toBeVisible();
  await expect(menu.getByRole('menuitemcheckbox', { name: /^Signed up/ })).toHaveCount(0);
  await expectAccessible(page, { label: 'users filters menu, searched' });
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitemcheckbox', { name: /^Learner/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('list', { name: 'Filters on' })).toContainText('Role: Learner');
  await page.getByRole('list', { name: 'Filters on' }).getByRole('button', { name: 'Clear all' }).click();

  const role = table.getByRole('columnheader', { name: /^Role/ });
  const name = table.getByRole('columnheader', { name: /^Name/ });
  await role.getByRole('button').focus();
  await page.keyboard.press('Enter');
  await name.getByRole('button').focus();
  await page.keyboard.press('Shift+Enter');
  await expect(role).toHaveAttribute('aria-sort', 'ascending');
  await expect(page.getByRole('status').filter({ hasText: /^Sorted by role, ascending, then last name, ascending\.$/ })).toHaveCount(1);
  await expect(name.getByRole('button')).toHaveAccessibleDescription(/Shift\+Enter/);
});

test('Users: Download CSV exports the columns shown, for the people shown', async ({ page }) => {
  await page.route('**/v1/auth/sso/providers', (route) => route.fulfill({ json: { providers: [] } }));
  await login(page, ADMIN);
  await page.goto('/plato/users');
  const table = page.getByRole('table', { name: 'Users and invites' });
  await expect(table).toBeVisible();
  await page.getByRole('textbox', { name: 'Search users' }).fill(LEARNER.email);
  await expect(page.getByRole('status').filter({ hasText: /^1 of \d+ people$/ })).toBeVisible();

  const columns = (await headers(page, 'Users and invites')).map((h) => h.replace(/[↑↓↕\d]/g, '').trim()).filter((h) => h && h !== 'Actions');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).click()]);
  const csv = (await (await download.createReadStream()).toArray()).join('').replace(/^﻿/, '');
  const [header, ...rows] = csv.split('\r\n');
  // One row: the search. Columns: the table's, with Name as First/Last and Role as Role/Status.
  expect(rows).toHaveLength(1);
  expect(rows[0]).toContain(LEARNER.email);
  const expected = columns.flatMap((c) => ({ Name: ['First Name', 'Last Name'], Role: ['Role', 'Status'], Completed: ['Lessons Completed', 'Lessons Available'], 'Last active': ['Last Active'], 'Date added': ['Date Added'] }[c] || [c]));
  expect(header.split(',')).toEqual(expected);
});

test('Dashboard: filters count only the people who match, and stay for this admin next time', async ({ page }) => {
  await login(page, ADMIN);
  await page.goto('/plato');
  const status = page.getByRole('status').filter({ hasText: /^Counting \d+ of \d+ people$/ });
  await expect(status).toBeVisible();
  const all = await status.innerText();

  await page.getByRole('button', { name: /^Filters/ }).focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await expectAccessible(page, { label: 'dashboard filters menu' });
  await menu.getByRole('menuitemcheckbox', { name: /^Learner/ }).click();
  await page.keyboard.press('Escape');
  // The filter is saved for this admin from here on: always clear it, so
  // other tests see the dashboard unfiltered.
  try {
    const chips = page.getByRole('list', { name: 'Filters on' });
    await expect(chips).toContainText('Role: Learner');
    await expect(page.getByRole('button', { name: /^Filters 1 on/ })).toBeVisible();
    await expect(status).not.toHaveText(all);
    await expectAccessible(page, { label: 'dashboard, filtered' });
    // Saved for this admin: still on after a reload.
    await page.reload();
    await expect(page.getByRole('list', { name: 'Filters on' })).toContainText('Role: Learner');
  } finally {
    await page.getByRole('list', { name: 'Filters on' }).getByRole('button', { name: 'Clear all' }).click();
    await expect(page.getByRole('list', { name: 'Filters on' })).toHaveCount(0);
    await expect(status).toHaveText(all);
  }
  await page.reload();
  await expect(page.getByRole('list', { name: 'Filters on' })).toHaveCount(0);
});
