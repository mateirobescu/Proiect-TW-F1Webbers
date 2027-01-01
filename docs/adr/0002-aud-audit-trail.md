# 0002. AUD: how the audit trail is written and protected

- Status: accepted on 2027-01-01 (built and tested)
- Date: 2026-12-27
- Deciders: Buzatu Mihai-Florian, Caraenache Stefan, Robescu Matei-Gabriel

## Problem

Every critical change must be recorded with actor, time, target, action and outcome (FR-U1 to U3). A ticket's life must be rebuilt from those records alone (FR-U5), and records must not be editable by the application (FR-U4, **INV-5**; [requirements](../requirements.md) §4.8).

## Alternatives

**Writing the entries**

| Option | Strength | Why not chosen |
| :-- | :-- | :-- |
| Log files | trivial | not committed with the change; hard to query; editable |
| Database triggers | cannot be forgotten | needs PL/pgSQL, which the team does not want; triggers do not see the actor or reason without extra plumbing, or rejected attempts at all |
| Outbox and background writer | keeps requests short | entries arrive late; one more process that can fail |
| Event sourcing | the log is the source of truth | far more complex than the requirement |
| **Service writes the row in the same transaction** | change and entry commit or roll back together | a developer can forget the call |

**Protecting the entries**

| Option | Strength | Why not chosen |
| :-- | :-- | :-- |
| Code discipline only | free | any bug or injection can rewrite history |
| Triggers that reject changes | also stop the owner role | needs PL/pgSQL; the owner can drop them anyway |
| Hash chain over entries | edits become detectable | writers must queue for the previous hash; more to verify and explain |
| External write-once storage | strong | extra service, against the reproducible local setup |
| **Role privileges** | enforced by the database, one `REVOKE` | does not bind the owner or a superuser |

## Decision

- `audit.record(tx, entry)` takes the caller's transaction, so no change commits without its entry.
- A rejected attempt is written in its own short transaction after the rollback, so the evidence survives.
- Expiry is recorded with the actor `system` (D6).
- The API connects as `app_runtime`, which has `INSERT` and `SELECT` only on `audit_log`. Migrations run as `app_owner`.
- The table has no foreign keys, so entries outlive the rows they describe.
- The content of a history is read from `audit_log` only, by `reservation_id` or target, **ordered by `id`**. Not by `occurred_at`: it comes from the clock of the API instance, and two instances can disagree. Writers insert the entry after they hold the row lock, which keeps ids of one reservation in the order of its changes.
- Ticket statuses change through a cascade ([0001](0001-con-seat-allocation.md)), so the service must still write the "ticket issued" and "ticket cancelled" entries itself.

## Experiment / test

**Done** ([schema.test.js](../../server/test/integration/schema.test.js)): the runtime role can insert and read; `UPDATE`, `DELETE` and `TRUNCATE` are refused; invalid actor, outcome or details are refused; ids increase.

**Done for accounts** ([auth.test.js](../../server/test/integration/auth.test.js), [admin.test.js](../../server/test/integration/admin.test.js)): sign-up, role change and deactivation write correct entries (AUD-1); if the entry fails, no account is created (AUD-2); an admin's refused attempt to change themselves is recorded (AUD-3).

**Done for reservations** ([reservations.test.js](../../server/test/integration/reservations.test.js), [con.test.js](../../server/test/concurrency/con.test.js)): a confirmed reservation leaves the expected seven entries in order; refused holds, confirmations and cancellations stay on record; an expiry is recorded as the system's. After every concurrent round, the number of entries per action equals what the tables say happened, so no change is missing its entry and none has two.

**Done for the package** ([aud.test.js](../../server/test/audit/aud.test.js), scenarios of [testing.md](../testing.md) §7):

| Scenario | What the test shows |
| :-- | :-- |
| AUD-1 | Each action of FR-U1 is performed once and must write exactly the expected entries. The test fails if an action in the shared list is never seen. Repeating a cancellation writes nothing. |
| AUD-2 | The audit insert is made to fail during a hold, a confirmation, a cancellation and an expiry. The change is gone each time, also when an earlier entry of the same change was already written. Trying the confirmation again charges once. |
| AUD-3 | Late confirmation, foreign cancellation, invalid transition and taken seat stay on record with reason, actor and request id. |
| AUD-4 | `UPDATE`, `DELETE` and `TRUNCATE` are refused by the database; no write route exists; only admins read the whole log. |
| AUD-5 | *Hold, confirm, cancel*, *hold, expire* and *declined payment, then cancelled event* are replayed from `audit_log` alone and end in the state the tables hold. |
| AUD-6 | Owner, organizer of the event and admin read a history; for others it does not exist (404). |
| AUD-7 | No password, hash, session token, e-mail or ticket code in the entries of a full scenario. |
| AUD-8 | Entries of one request share its id, are complete and in order. |

```bash
npm run db:up
npm run test:audit
```

Result on 2026-12-27: 26 of 26 tests pass in about 3 seconds (macOS, Node 26, PostgreSQL 17 in Docker).

**The whole log against the data, added on 2027-01-01:** `npm run audit:check` replays the entries of every reservation, event and account, and of the settings, and compares the end with the tables. On the demo data (200 reservations, 1,491 entries) it finds nothing and takes well under a second. [auditCheck.test.js](../../server/test/audit/auditCheck.test.js) then causes 51 faults, and each is found: 15 changes of data without an entry, 9 entries removed or altered by the owner, 5 invented ones, and each of the 22 actions forgotten by its service. With these the suite has 82 tests and takes about 18 seconds.

**Negative control**, done by hand on the same day: three faults were put into the services one at a time, and the suite failed each time. Entry written outside the transaction: AUD-2 fails. Cancelled tickets not recorded: AUD-1 and AUD-5 fail. History readable by everybody: AUD-6 fails.

## Limitations

- **Tamper-resistant against the application, not tamper-proof.** `app_owner` and superusers can change or delete entries. `npm run audit:check` detects that when log and data no longer fit together, and only when somebody runs it. It does not detect a change made in both places, a changed time, or a removed refusal: nothing in the tables says that those existed. A hash chain would detect these too.
- The runtime role can still **add** false entries, including with a chosen `id` or `occurred_at`. The check finds those that claim a change, not invented refusals. Column-level `INSERT` grants could narrow this; not done.
- Completeness depends on the service calling `audit.record`. AUD-1 and the audit check are the guards.
- If the process dies between a rollback and the write of its rejection entry, that entry is lost.
- Gaps in `id` are normal (rolled-back inserts) and prove nothing either way.
- Who may read a history is checked against the live reservation and event, and names of people are looked up in `users`. The log itself stores ids only, so a name shown is the present one.
- A history names an outsider who tried something (for example to cancel a foreign reservation) only to admins.
- No retention or archiving policy.
