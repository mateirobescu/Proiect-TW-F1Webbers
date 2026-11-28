import { randomUUID } from 'node:crypto';

/** Section `A` with rows A (4) and B (4), and a standing pit `P` for 3. */
export const tinyLayout = () => ({
  version: 1,
  sections: [
    {
      id: 'A',
      name: 'Stalls',
      type: 'SEATED',
      price: 5000,
      rows: [{ label: 'A', seats: 4, offset: 0 }, { label: 'B', seats: 4, offset: 0 }],
    },
    { id: 'P', name: 'Pit', type: 'STANDING', price: 3000, capacity: 3 },
  ],
});

/** A valid event body. The fake clock of the tests starts at 2027-01-15. */
export const newEvent = (overrides = {}) => ({
  title: `Concert ${randomUUID().slice(0, 8)}`,
  description: 'An evening of tests',
  venue: 'Sala Palatului, București',
  startsAt: '2027-03-01T17:00:00.000Z',
  layout: tinyLayout(),
  ...overrides,
});

/** Creates an event through the API and, unless told otherwise, publishes it. */
export async function makeEvent(agent, { publish = true, ...overrides } = {}) {
  const created = await agent.post('/api/v1/events').send(newEvent(overrides));
  if (created.status !== 201) throw new Error(`Create failed: ${JSON.stringify(created.body)}`);
  if (!publish) return created.body.event;
  const published = await agent.post(`/api/v1/events/${created.body.event.id}/publish`);
  if (published.status !== 200) throw new Error(`Publish failed: ${JSON.stringify(published.body)}`);
  return published.body.event;
}
