/**
 * Puts neighbouring tickets for the same event together. The server sorts by
 * event, so each event appears once on a page.
 *
 * @param {Array<{ event: { id: string } }>} tickets
 * @returns {Array<{ event: object, tickets: object[] }>}
 */
export function byEvent(tickets) {
  const groups = [];
  for (const ticket of tickets) {
    if (groups.at(-1)?.event.id !== ticket.event.id) groups.push({ event: ticket.event, tickets: [] });
    groups.at(-1).tickets.push(ticket);
  }
  return groups;
}
