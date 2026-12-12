# AUD — Auditability and reconstruction

**Requirement:** record critical events with actor, time, target, action and outcome; rebuild a ticket's history; keep the records unchangeable by the application.

**Approach:** the service writes each entry in the same transaction as the change, and the API's database role can only insert and read. See [ADR 0002](../adr/0002-aud-audit-trail.md).

| Part | State on 2026-12-27 |
| :-- | :-- |
| `audit_log` table and role privileges (INV-5) | in place; tested in [schema.test.js](../../server/test/integration/schema.test.js) |
| Audit service | built; used by accounts, events, reservations and payments |
| History of a reservation or ticket | `GET /reservations/:id/history`, `GET /tickets/:id/history`; page linked from the reservation and from the organizer's list |
| Whole log for admins | `GET /admin/audit-log`; page `/admin/audit` |
| Scenarios AUD-1 to AUD-8 ([testing.md](../testing.md) §7) | all in [aud.test.js](../../server/test/audit/aud.test.js); 26 of 26 pass |

Run it with `npm run test:audit`.

Organizers open a history from the reservations of their event (`/organizer/events/:id/sales`), admins also from the audit log.
