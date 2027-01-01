// Workflow W1 in a real browser (docs/testing.md §8), at desktop and at phone width.
import { expect, test } from '@playwright/test';
import { PASSWORD } from './settings.js';

const freeSeats = (page) => page.getByRole('checkbox', { name: /^Stalls, .*, free$/ });
/** "Stalls, row A, seat 3, RON 90, free" → "Stalls, row A, seat 3" */
const seatOf = async (checkbox) => (await checkbox.getAttribute('aria-label')).split(', ').slice(0, 3).join(', ');
const heading = (page, name) => page.getByRole('heading', { level: 1, name, exact: true });

/** The codes printed next to the QR codes, without the spaces. */
async function shownCodes(page) {
  const shown = await page.getByText('Ticket code').locator('xpath=following-sibling::p[1]').allTextContents();
  return shown.map((code) => code.replaceAll(' ', ''));
}

/** The seat map may scroll inside its box, the page itself may not (W1.7). */
async function expectNoSideScroll(page) {
  const extra = await page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    return scrollWidth - clientWidth;
  });
  expect(extra, `${page.url()} is wider than the screen`).toBeLessThanOrEqual(0);
}

async function logIn(page, email) {
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: /^Account menu for/ })).toBeVisible();
}

async function openEvent(page, title) {
  await page.goto('/');
  await page.getByLabel('Event name').fill(title);
  await page.getByRole('button', { name: 'Show events' }).click();
  // Exactly one event left: the filter works, and the others are gone.
  await expect(page.getByText('1 event', { exact: true })).toBeVisible();
  await expectNoSideScroll(page);
  await page.getByRole('link', { name: new RegExp(title) }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(title);
}

test('E2E-1: log in, find an event, pick seats, pay and get the tickets', async ({ page }) => {
  await logIn(page, 'attendee@example.com');
  await openEvent(page, 'Chamber orchestra');

  const seats = [];
  for (const n of [1, 2]) {
    const seat = freeSeats(page).first();
    seats.push(await seatOf(seat));
    await seat.click();
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(n);
  }
  await expect(page.getByText('Total RON 180')).toBeVisible();
  await expectNoSideScroll(page);
  await page.getByRole('button', { name: 'Checkout', exact: true }).click();

  await test.step('the checkout counts down', async () => {
    await expect(heading(page, 'Checkout')).toBeVisible();
    for (const seat of seats) await expect(page.getByText(seat, { exact: true })).toBeVisible();
    const timer = page.getByRole('timer');
    await expect(timer).toHaveText(/^(5:00|4:\d\d)$/);
    const before = await timer.textContent();
    await expect(timer).not.toHaveText(before);
    await expectNoSideScroll(page);
  });

  await page.getByRole('button', { name: 'Pay RON 180' }).click();

  const codes = await test.step('two tickets appear', async () => {
    await expect(heading(page, 'Reservation confirmed')).toBeVisible();
    await expect(page.getByRole('img', { name: 'QR code' })).toHaveCount(2);
    await expectNoSideScroll(page);
    return shownCodes(page);
  });

  await test.step('the server stored the same', async () => {
    const id = page.url().split('/').at(-1);
    const answer = await page.request.get(`/api/v1/reservations/${id}`);
    const { reservation } = await answer.json();
    expect(reservation.status).toBe('CONFIRMED');
    expect(reservation.totalCents).toBe(18000);
    expect(reservation.seats.map(({ code }) => code)).toEqual(codes);
    expect(
      reservation.seats.map((s) => `${s.sectionName}, row ${s.rowLabel}, seat ${s.seatNumber}`).sort(),
    ).toEqual([...seats].sort());
  });

  await test.step('the tickets are found again later, from the menu', async () => {
    await page.goto('/');
    await page.getByRole('button', { name: /^Account menu for/ }).click();
    await page.getByRole('menuitem', { name: 'Your tickets' }).click();
    await expect(heading(page, 'Your tickets')).toBeVisible();
    await page.getByLabel('Event name').fill('chamber');
    await page.getByLabel('Status').selectOption('Valid');
    await page.getByRole('button', { name: 'Show tickets' }).click();
    await expect(page).toHaveURL(/q=chamber&status=VALID/);
    for (const seat of seats) await expect(page.getByRole('link', { name: seat })).toBeVisible();
    await expectNoSideScroll(page);

    const opened = [];
    for (const seat of seats) {
      await page.getByRole('link', { name: seat }).click();
      await expect(heading(page, 'Your ticket')).toBeVisible();
      await expect(page.getByRole('img', { name: 'QR code' })).toHaveCount(1);
      await expectNoSideScroll(page);
      opened.push((await shownCodes(page))[0]);
      await page.goBack();
    }
    expect(opened.sort()).toEqual([...codes].sort());
  });

  await test.step('the seats are taken', async () => {
    await openEvent(page, 'Chamber orchestra');
    for (const seat of seats) {
      await expect(page.getByRole('checkbox', { name: new RegExp(`^${seat}, .*, taken$`) })).toBeVisible();
    }
  });
});

test('E2E-2: two people want the same seat, one gets it and the other can pick again', async ({ browser }) => {
  const people = await Promise.all(
    ['attendee@example.com', 'organizer@example.com'].map(async (email) => {
      const page = await (await browser.newContext()).newPage();
      await logIn(page, email);
      await openEvent(page, 'A play in one act');
      return page;
    }),
  );
  const wanted = await seatOf(freeSeats(people[0]).first());
  for (const page of people) {
    await page.getByRole('checkbox', { name: new RegExp(`^${wanted}, .*, free$`) }).click();
  }
  await Promise.all(people.map((page) => page.getByRole('button', { name: 'Checkout', exact: true }).click()));

  const refusal = (page) => page.getByText('Somebody else was faster. No longer free: 1 place.');
  await Promise.all(people.map((page) => expect(heading(page, 'Checkout').or(refusal(page))).toBeVisible()));
  const winners = [];
  for (const page of people) if (await heading(page, 'Checkout').isVisible()) winners.push(page);
  expect(winners).toHaveLength(1);

  const loser = people.find((page) => page !== winners[0]);
  await expect(refusal(loser)).toBeVisible();
  await expect(loser.getByRole('checkbox', { name: new RegExp(`^${wanted}, .*, in checkout$`) })).toBeVisible();
  await freeSeats(loser).first().click();
  await loser.getByRole('button', { name: 'Checkout', exact: true }).click();
  await expect(heading(loser, 'Checkout')).toBeVisible();

  // Leaves nothing open: one person may have only two checkouts at a time.
  for (const page of people) {
    await page.getByRole('button', { name: 'Cancel checkout' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel checkout' }).click();
    await expect(heading(page, 'Checkout cancelled')).toBeVisible();
    await page.context().close();
  }
});
