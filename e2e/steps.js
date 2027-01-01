// What several end-to-end tests do.
import { expect } from '@playwright/test';
import { PASSWORD } from './settings.js';

export const freeSeats = (page, section = 'Stalls') =>
  page.getByRole('checkbox', { name: new RegExp(`^${section}, .*, free$`) });
export const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });

/** The seat map may scroll inside its box, the page itself may not (W1.7). */
export async function expectNoSideScroll(page) {
  const extra = await page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    return scrollWidth - clientWidth;
  });
  expect(extra, `${page.url()} is wider than the screen`).toBeLessThanOrEqual(0);
}

export async function logIn(page, email) {
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: /^Account menu for/ })).toBeVisible();
}

/** Looks for events by name, on the start page. */
export async function search(page, title) {
  await page.goto('/');
  await page.getByLabel('Event name').fill(title);
  await page.getByRole('button', { name: 'Show events' }).click();
}

export async function openEvent(page, title) {
  await search(page, title);
  // Exactly one event left: the filter works, and the others are gone.
  await expect(page.getByText('1 event', { exact: true })).toBeVisible();
  await expectNoSideScroll(page);
  await page.getByRole('link', { name: new RegExp(title) }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(title);
}
