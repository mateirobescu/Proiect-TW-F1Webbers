// An admin closes sign-up for the whole site and opens it again (docs/testing.md §8, FR-M4).
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { expectNoSideScroll, heading, logIn } from './steps.js';

test('E2E-4: while sign-up is closed, visitors cannot create an account', async ({ page, browser }) => {
  const visitor = await (await browser.newContext()).newPage();
  /** Presses the button, reads the question and confirms it. */
  async function press(action) {
    await page.getByRole('button', { name: action }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByRole('heading', { name: `${action}?` })).toBeVisible();
    await dialog.getByRole('button', { name: action }).click();
    await expect(dialog).toBeHidden();
  }

  await test.step('a visitor is already filling in the form', async () => {
    await visitor.goto('/');
    await visitor.getByRole('link', { name: 'Sign up' }).click();
    await visitor.getByLabel('First name').fill('Vera');
    await visitor.getByLabel('Last name').fill('Visitor');
    await visitor.getByLabel('E-mail').fill(`${randomUUID()}@example.com`);
    await visitor.getByLabel('Password', { exact: true }).fill('a-long-enough-password');
    await visitor.getByLabel('Confirm password').fill('a-long-enough-password');
  });

  await test.step('the admin closes sign-up', async () => {
    await logIn(page, 'admin@example.com');
    await page.getByRole('button', { name: /^Account menu for/ }).click();
    await page.getByRole('menuitem', { name: 'Manage accounts' }).click();
    await expect(page.getByText('Anybody who visits the site can create an account.')).toBeVisible();
    await expectNoSideScroll(page);
    await press('Close sign-up');
    await expect(page.getByText('Nobody can create an account.', { exact: false })).toBeVisible();
    await expectNoSideScroll(page);
  });

  try {
    await test.step('the form is refused and says why', async () => {
      await visitor.getByRole('button', { name: 'Create account' }).click();
      await expect(heading(visitor, 'Sign-up is closed')).toBeVisible();
      await expectNoSideScroll(visitor);
    });

    await test.step('nothing offers it any more', async () => {
      await visitor.goto('/');
      await expect(visitor.getByRole('banner').getByRole('link', { name: 'Log in' })).toBeVisible();
      await expect(visitor.getByRole('link', { name: /Sign up|Create an account/ })).toHaveCount(0);
      await visitor.goto('/login');
      await expect(visitor.getByText('New accounts cannot be created at the moment.')).toBeVisible();
      await visitor.goto('/register');
      await expect(heading(visitor, 'Sign-up is closed')).toBeVisible();
    });

    await test.step('who has an account can still log in', () => logIn(visitor, 'attendee@example.com'));
  } finally {
    await test.step('the admin opens it again', async () => {
      await page.reload();
      await press('Open sign-up');
      await expect(page.getByText('Anybody who visits the site can create an account.')).toBeVisible();
    });
  }

  await test.step('the audit log has both', async () => {
    await page.goto('/admin/audit');
    await expect(page.getByText('Sign-up opened', { exact: true }).last()).toBeVisible();
    await expect(page.getByText('Sign-up closed', { exact: true }).last()).toBeVisible();
  });
  await visitor.context().close();
});
