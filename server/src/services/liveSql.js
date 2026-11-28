/*
 * What the clock says about stored rows, as SQL. A hold past its time counts as
 * EXPIRED from that moment, even if nothing has stored it yet (FR-R4).
 * Both need the bind parameter `$now`.
 */

/**
 * A ticket blocks its seat while it is VALID, or HELD by a hold that has not run
 * out. Needs `t` (tickets). The reservation is looked up for HELD tickets only:
 * they are few, and joining it for every ticket was the main cost of the event
 * list (docs/capacity.md).
 */
export const LIVE_TICKET = `(t.status = 'VALID' OR (t.status = 'HELD'
  AND (SELECT r.expires_at FROM reservations r WHERE r.id = t.reservation_id) > $now))`;

/** The status of a reservation at `$now`. Needs `r` (reservations). */
export const STATUS_NOW = `CASE WHEN r.status = 'HELD' AND r.expires_at <= $now THEN 'EXPIRED' ELSE r.status END`;
