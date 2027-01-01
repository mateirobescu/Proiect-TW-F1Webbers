// An organizer's event from the first draft to the entrance (docs/testing.md §8, W3.1, W3.2, FR-C1).
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { expectNoSideScroll, freeSeats, heading, logIn, openEvent, search } from './steps.js';

/** The date and time as a `datetime-local` field wants them. */
function inTwoWeeks() {
  const day = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  return `${day}T18:30`;
}

test('E2E-3: an organizer draws an event, publishes it, sells a ticket and lets the guest in', async ({ page, browser }) => {
  const title = `Robotics fair ${randomUUID().slice(0, 8)}`;
  const visitor = await (await browser.newContext()).newPage();

  await test.step('a draft from a template', async () => {
    await logIn(page, 'organizer@example.com');
    await page.getByRole('button', { name: /^Account menu for/ }).click();
    await page.getByRole('menuitem', { name: 'Manage events' }).click();
    await expect(heading(page, 'Your events')).toBeVisible();
    await expectNoSideScroll(page);
    await page.getByRole('link', { name: 'New event' }).click();

    await page.getByLabel('Title').fill(title);
    await page.getByLabel('Venue').fill('Aula Magna, Iași');
    await page.getByLabel('Starts').fill(inTwoWeeks());
    await page.getByLabel('Start from').selectOption({ label: 'Lecture hall (112 places)' });
    await page.getByLabel('Price').fill('45');
    await expectNoSideScroll(page);
    await page.getByRole('button', { name: 'Create draft' }).click();
    await expect(heading(page, title)).toBeVisible();
    await expect(page.getByText('Draft', { exact: true })).toBeVisible();
  });

  await test.step('nobody else sees it yet', async () => {
    await search(visitor, title);
    await expect(visitor.getByText('No events match')).toBeVisible();
  });

  await test.step('published, everybody does', async () => {
    await page.getByRole('button', { name: 'Publish' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('112 places');
    await dialog.getByRole('button', { name: 'Publish' }).click();
    await expect(page.getByText('Published', { exact: true })).toBeVisible();

    await openEvent(visitor, title);
  });

  const code = await test.step('a visitor buys a seat', async () => {
    await logIn(visitor, 'attendee@example.com');
    await openEvent(visitor, title);
    await freeSeats(visitor, 'Main hall').first().click();
    await visitor.getByRole('button', { name: 'Checkout', exact: true }).click();
    await visitor.getByRole('button', { name: 'Pay RON 45' }).click();
    await expect(heading(visitor, 'Reservation confirmed')).toBeVisible();
    const answer = await visitor.request.get(`/api/v1/reservations/${visitor.url().split('/').at(-1)}`);
    return (await answer.json()).reservation.seats[0].code;
  });

  await test.step('the sale shows up', async () => {
    await page.getByRole('link', { name: 'Sales and reservations' }).click();
    await expect(page.getByText('1 of 112 sold, 0 in checkout, 111 free')).toBeVisible();
    await expect(page.getByText('Andrei Attendee', { exact: true })).toBeVisible();
    await expectNoSideScroll(page);
  });

  await test.step('the ticket lets one person in', async () => {
    await page.getByRole('link', { name: 'Check tickets' }).click();
    await expect(page.getByText('0 of 1 ticket used')).toBeVisible();
    for (const verdict of ['Let them in', 'Already used']) {
      await page.getByLabel('Or type the ticket code').fill(code);
      await page.getByRole('button', { name: 'Check', exact: true }).click();
      await expect(page.getByText(verdict, { exact: true })).toBeVisible();
      await expectNoSideScroll(page);
    }
    await expect(page.getByText('1 of 1 ticket used')).toBeVisible();
  });

  await test.step('the history tells it all', async () => {
    await page.getByRole('link', { name: 'Sales and reservations' }).click();
    await expect(page.getByRole('button', { name: /^Cancel the reservation of/ })).toBeHidden(); // used
    await page.getByRole('link', { name: 'History of the reservation of Andrei Attendee' }).click();
    await expect(heading(page, 'Reservation history')).toBeVisible();
    await expect(page.getByRole('listitem').locator('p:first-of-type')).toHaveText([
      'Checkout started',
      'Payment requested',
      'Payment received',
      'Reservation confirmed',
      'Ticket issued',
      'Ticket used at the entrance',
      'Entry refused',
    ]);
    await expectNoSideScroll(page);
  });
  await visitor.context().close();
});
