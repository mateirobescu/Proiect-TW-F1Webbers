import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signUp } from '../helpers/accounts.js';
import { openDatabase } from '../helpers/db.js';
import { makeEvent } from '../helpers/events.js';
import { pdfPages } from '../helpers/pdf.js';
import { anyPlaces } from '../helpers/reservations.js';
import { buildTestApp } from '../helpers/testApp.js';

const API = '/api/v1';
let db;
let app;
let clock;
let organizer;
let event;

beforeAll(async () => {
  db = openDatabase();
  ({ app, clock } = buildTestApp({ sequelize: db }));
  organizer = await signUp({ app, db, role: 'ORGANIZER' });
  event = await makeEvent(organizer.agent, { title: 'Rock night' });
});
afterAll(() => db.close());

const act = (user, id, action) => user.agent.post(`${API}/reservations/${id}/${action}`);
const file = (user, id, query = {}) => user.agent.get(`${API}/reservations/${id}/tickets.pdf`).query(query);
const refusal = (res) => [res.status, res.body.error?.code];
async function hold(user, quantity = 1) {
  const res = await user.agent.post(`${API}/events/${event.id}/reservations`).send(anyPlaces(quantity));
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.reservation.id;
}

describe('FR-T3: downloading tickets', () => {
  it('gives the owner a file with all tickets and their codes', async () => {
    const ana = await signUp({ app, db, firstName: 'Ana', lastName: 'Pop' });
    const id = await hold(ana, 2);
    const { seats } = (await act(ana, id, 'confirm')).body.reservation;

    const res = await file(ana, id);
    expect(res.status).toBe(200);
    expect(res.headers).toMatchObject({
      'content-type': 'application/pdf',
      'content-disposition': 'attachment; filename=tickets-rock-night.pdf',
      'cache-control': 'no-store',
    });
    const [page] = pdfPages(res.body);
    for (const { code } of seats) expect(page.replaceAll(' ', '')).toContain(code);
    expect(page.match(/Ana Pop/g)).toHaveLength(2);
    expect(page).toContain('Monday, 1 March 2027 at 19:00 EET');

    const elsewhere = await file(ana, id, { timeZone: 'UTC' });
    expect(pdfPages(elsewhere.body)[0]).toContain('at 17:00 UTC');
    for (const query of [{ timeZone: 'Mars/Base' }, { timeZone: '' }, { nope: 1 }]) {
      expect(refusal(await file(ana, id, query))).toEqual([400, 'VALIDATION_ERROR']);
    }
  });

  it('refuses tickets that are not valid', async () => {
    const dan = await signUp({ app, db });
    const [cancelled, expired] = [await hold(dan), await hold(dan)];
    expect(refusal(await file(dan, cancelled))).toEqual([409, 'INVALID_TRANSITION']);
    await act(dan, cancelled, 'confirm');
    await act(dan, cancelled, 'cancel');
    expect(refusal(await file(dan, cancelled))).toEqual([409, 'INVALID_TRANSITION']);
    clock.advance(300); // runs out, not swept
    expect(refusal(await file(dan, expired))).toEqual([409, 'INVALID_TRANSITION']);
  });

  it('INV-6: is for the owner only', async () => {
    const [ana, dan, admin] = await Promise.all([
      signUp({ app, db }),
      signUp({ app, db }),
      signUp({ app, db, role: 'ADMIN' }),
    ]);
    const id = await hold(ana);
    await act(ana, id, 'confirm');
    for (const user of [dan, organizer, admin]) expect(refusal(await file(user, id))).toEqual([404, 'NOT_FOUND']);
    expect(refusal(await file({ agent: request(app) }, id))).toEqual([401, 'UNAUTHENTICATED']);
    expect(refusal(await file(ana, randomUUID()))).toEqual([404, 'NOT_FOUND']);
    expect(refusal(await file(ana, 'nope'))).toEqual([400, 'VALIDATION_ERROR']);
  });
});
