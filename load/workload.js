import http from 'node:http';
import { performance } from 'node:perf_hooks';

/** What people do, in percent (requirements §9.5). */
export const MIX = { browse: 70, detail: 15, hold: 10, confirm: 4, cancel: 1 };

/** Small seeded generator (mulberry32), so every run asks for the same things. */
function randomFrom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A bare HTTP client: `fetch` would cost several times the CPU on the machine we measure. */
export function createHttpClient(port) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity });
  const request = (method, path, { cookie, body } = {}) =>
    new Promise((resolve) => {
      const payload = body && JSON.stringify(body);
      const headers = {
        ...(cookie && { cookie }),
        ...(payload && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
      };
      const options = { agent, port, host: '127.0.0.1', method, path: `/api/v1${path}`, headers, timeout: 15_000 };
      const req = http.request(options, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString();
          resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null });
        });
        res.on('error', () => resolve({ status: 0, body: null }));
      });
      req.on('timeout', () => req.destroy());
      req.on('error', () => resolve({ status: 0, body: null }));
      req.end(payload);
    });
  return { request, close: () => agent.destroy() };
}

/**
 * One simulated client. It picks actions by `MIX`; seats are chosen from the seat
 * map it saw last, so it can be too late, like a person.
 *
 * @param {{
 *   seed: number, http: ReturnType<typeof createHttpClient>, eventIds: string[],
 *   held: object[], bought: object[], nextVisitor: () => string,
 *   record: (action: string, ms: number, status: number, requests: number) => void,
 * }} options `eventIds` with the most popular first; `nextVisitor` returns the cookie of
 *   somebody who has not bought anything yet. `held` and `bought` are reservations to go on
 *   with; all clients share them, so that the mix is right from the first seconds on.
 */
export function createClient({ seed, http: { request }, eventIds, held, bought, nextVisitor, record }) {
  const random = randomFrom(seed);
  const below = (n) => Math.floor(random() * n);
  let seen;

  function browse() {
    const query = { sort: 'startsAt', order: 'asc' };
    const kind = random();
    if (kind < 0.25) query.page = 2 + below(5);
    else if (kind < 0.35) query.q = ['concert', 'play', 'lecture', 'festival'][below(4)];
    else if (kind < 0.4) query.sort = 'price';
    else if (kind < 0.45) query.availableOnly = 'true';
    return request('GET', `/events?${new URLSearchParams(query)}`);
  }

  async function detail() {
    // Popular events get most of the visits: a tenth of all go to the first one or two.
    const id = eventIds[Math.floor(eventIds.length * random() ** 3)];
    const [event, map] = await Promise.all([request('GET', `/events/${id}`), request('GET', `/events/${id}/seats`)]);
    if (event.status !== 200 || map.status !== 200) return event.status === 200 ? map : event;
    seen = {
      id,
      free: map.body.seats.filter(({ state }) => state === 'FREE').map((seat) => seat.id),
      standing: event.body.event.layout.sections.find(({ type }) => type === 'STANDING')?.id,
    };
    return map;
  }

  async function hold() {
    const cookie = nextVisitor();
    const quantity = 1 + below(4);
    const from = below(Math.max(1, seen.free.length - quantity));
    const standing = seen.standing && random() < 0.4;
    const body = {
      seatIds: standing ? [] : seen.free.slice(from, from + quantity),
      places: standing ? [{ sectionId: seen.standing, quantity }] : [],
    };
    const answer = await request('POST', `/events/${seen.id}/reservations`, { cookie, body });
    if (answer.status === 201) held.push({ cookie, id: answer.body.reservation.id });
    return answer;
  }

  async function confirm() {
    const reservation = held.shift();
    const answer = await request('POST', `/reservations/${reservation.id}/confirm`, reservation);
    if (answer.status === 200) bought.push(reservation);
    return answer;
  }

  function cancel() {
    const { id, cookie } = (random() < 0.5 && bought.length > 0 ? bought : held.length > 0 ? held : bought).shift();
    return request('POST', `/reservations/${id}/cancel`, { cookie });
  }

  const actions = { browse, detail, hold, confirm, cancel };

  function choose() {
    let roll = random() * 100;
    const name = Object.keys(MIX).find((action) => (roll -= MIX[action]) < 0);
    // Nobody can choose seats before seeing them, or pay before holding some.
    if (name === 'hold' && !(seen?.free.length > 0)) return 'detail';
    if (name === 'confirm' && held.length === 0) return 'detail';
    if (name === 'cancel' && held.length + bought.length === 0) return 'detail';
    return name;
  }

  /** @param {number} [since] When it should have started, if the client is late. */
  return async function act(since = performance.now()) {
    const name = choose();
    const { status } = await actions[name]();
    record(name, performance.now() - since, status, name === 'detail' ? 2 : 1);
  };
}
