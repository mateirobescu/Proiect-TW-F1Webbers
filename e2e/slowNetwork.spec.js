// Slow, failing and lost answers in a real browser (requirements.md, W1.7).
import { expect, test } from '@playwright/test';
import { freeSeats, heading, logIn, openEvent } from './steps.js';

const EVENT = 'A play in one act';
const TOO_LATE = 'The server did not answer in time. Please try again.';

test('W1.7: a slow page says that it is loading, and a broken one can be loaded again', async ({ page }) => {
  await logIn(page, 'attendee@example.com');
  await openEvent(page, EVENT);

  await test.step('while the seats are on their way', async () => {
    let letGo;
    const released = new Promise((resolve) => (letGo = resolve));
    await page.route('**/seats', async (route) => {
      await released;
      await route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } } });
    });
    await page.reload();
    await expect(page.getByText('Loading event…')).toBeVisible();
    letGo();
  });

  await test.step('after an error', async () => {
    await expect(page.getByRole('alert')).toContainText('Could not load this event');
    await page.unroute('**/seats');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(freeSeats(page).first()).toBeVisible();
  });

  await test.step('while the server looks up who is logged in', async () => {
    let letGo;
    const released = new Promise((resolve) => (letGo = resolve));
    await page.route('**/auth/me', async (route) => {
      await released;
      await route.continue();
    });
    await page.goto('/reservations');
    await expect(page.getByText('Loading…', { exact: true })).toBeVisible();
    letGo();
    await expect(heading(page, 'Your reservations')).toBeVisible();
  });
});

test('W1.7: after a lost answer, trying again neither holds nor charges twice', async ({ page }) => {
  // The clock of the page, so that nobody has to wait for the time limit.
  await page.clock.install();
  await logIn(page, 'attendee@example.com');
  await openEvent(page, EVENT);
  await freeSeats(page).first().click();

  const checkout = page.getByRole('button', { name: 'Checkout', exact: true });
  await test.step('the seat is held, but the answer never comes', async () => {
    let arrived;
    const done = new Promise((resolve) => (arrived = resolve));
    await page.route('**/reservations', async (route) => arrived(await route.fetch()), { times: 1 });
    await checkout.click();
    expect((await done).status()).toBe(201);

    await page.clock.fastForward(15_000);
    await expect(checkout).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByText(TOO_LATE)).toBeHidden();
    await page.clock.fastForward(5_000);
    await expect(page.getByText(TOO_LATE)).toBeVisible();
    await expect(checkout).toHaveAttribute('aria-disabled', 'false');
  });

  await test.step('trying again opens the same checkout', async () => {
    await checkout.click();
    await expect(heading(page, 'Checkout')).toBeVisible();
    const held = await (await page.request.get('/api/v1/reservations?status=HELD')).json();
    expect(held.data.map(({ id }) => id)).toEqual([page.url().split('/').at(-1)]);
  });

  await test.step('the payment goes through, but the connection breaks', async () => {
    const pay = page.getByRole('button', { name: /^Pay RON/ });
    await page.route(
      '**/confirm',
      async (route) => {
        expect((await route.fetch()).status()).toBe(200);
        await route.abort();
      },
      { times: 1 },
    );
    await pay.click();
    await expect(page.getByText('Cannot reach the server. Please try again.')).toBeVisible();
    await pay.click();
    await expect(heading(page, 'Reservation confirmed')).toBeVisible();
  });

  await test.step('there was one hold and one payment', async () => {
    const id = page.url().split('/').at(-1);
    const { history } = await (await page.request.get(`/api/v1/reservations/${id}/history`)).json();
    const times = (action) => history.entries.filter((entry) => entry.action === action).length;
    expect([times('HOLD_CREATED'), times('PAYMENT_SUCCEEDED'), times('RESERVATION_CONFIRMED')]).toEqual([1, 1, 1]);
  });
});
