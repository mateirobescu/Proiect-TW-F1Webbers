# Use of AI tools

## Summary

We used **Claude Code**, a coding agent that reads the repository, edits files and runs commands, with the models Claude Opus 5.6, Sonnet 5.5 and Sonnet 5.6. The agent wrote most of the code, the tests and these documents. We chose the topic, the packages and the features, decided the open questions, tried the application and sent work back.

| Work | What the agent did | What we did |
| :-- | :-- | :-- |
| Requirements and design | drafted requirements, architecture, test plan and decision records from the course specification | settled the decisions D1 to D7 ([requirements](requirements.md) §11), for example PostgreSQL instead of SQLite, and a seat map from a JSON layout |
| Code | wrote server, client and migrations, one feature at a time | asked for each feature, tried it in the browser, asked for changes: no PL/pgSQL, a checkout instead of a cart, at most 20 seats, another look, Enter submits a form |
| Tests | wrote and ran them, and removed guards to see them fail ([testing](testing.md) §6.3, §8) | tried the main features by hand |
| Measurements | wrote and ran the load test, found two slow queries ([capacity](capacity.md)) | – |
| Deployment | wrote the scripts and ran them over SSH | the server, the domain, the keys for Stripe, and the yes before every update |

**Rules we kept**

- Nothing is pushed or put on the server before one of us says so.
- Test results are reported as they are. What is not tested is listed in [testing.md](testing.md) §10.3.
- No real keys in the repository. Each feature was tested against a real database, not only read.
- The agent has standing instructions for this project in [.claude/skills](../.claude/skills): how to check the audit log, write race tests and record decisions.

## Engineering cases

One case per student: requirement, what the agent contributed, inspection, problem, correction, outcome.

### Robescu Matei-Gabriel: keeping tickets and reservations consistent without triggers

- **Requirement:** INV-4, the status of a ticket always matches its reservation, and INV-5, the application cannot change the audit log. Both must hold in the database, not only in the code ([requirements](requirements.md) §8).
- **Agent contribution:** the first schema (2026-12-06) used two PL/pgSQL functions and four triggers. One compared reservation and tickets at commit, the other refused changes to the audit log. The tests passed.
- **Inspection:** reading the migration, I asked why it needed a second language and whether the application could do this instead. The answer was yes, but then the database would no longer be the last guard. I had that version taken back and left the question open.
- **Problem:** the triggers were correct, but I did not want PL/pgSQL in the project. Moving the rule into the services was the easy way out, and weaker: one forgotten statement would leave a seat blocked.
- **Correction:** on 2026-12-26 I asked for a better way than these two. The result uses only declarations. A foreign key on `(reservation_id, reservation_status)` with `ON UPDATE CASCADE` copies the status to the tickets, and `tickets.status` is a generated column that nobody can set ([migration 0004](../server/src/db/migrations/0004-reservations-tickets-payments.js)). The audit log is protected by the rights of the database role ([migration 0005](../server/src/db/migrations/0005-audit-log.js)).
- **Outcome:** no triggers and no stored functions. [schema.test.js](../server/test/integration/schema.test.js) checks the cascade, that a ticket's status cannot be set alone, and that changes to the log are refused. The races CON-1 to CON-14 check INV-4 after every round.
- **What it costs:** the owner of the database can now edit the log, which `npm run audit:check` detects in most cases ([ADR 0002](adr/0002-aud-audit-trail.md)). The database no longer refuses a reservation without tickets. A change of status locks the whole reservation row, so payments must be written after that lock ([ADR 0001](adr/0001-con-seat-allocation.md)).

### Buzatu Mihai-Florian: a page that gives up on a server that does not answer

- **Requirement:** W1.7, on a slow network the page shows that it is loading, and after an error or a timeout the user can try again ([requirements](requirements.md) §5).
- **Agent contribution:** the agent had written the code that sends all requests of the page ([client.js](../client/src/api/client.js)), without a time limit.
- **Problem:** I had the agent write down what our tests do not cover ([testing](testing.md) §10.3). For that it tried a server that never answers. After 20 seconds the button was still spinning, with no message and no way to try again. All tests passed, because none of them covered this.
- **Correction:** the agent offered to push with the gap written down or to close it first. I chose to close it first. Every request now ends after 20 seconds with a message. That is longer than the 15 seconds the server itself may wait for a payment, so the page does not give up too early. Pages that need a login were empty during the login check; they now say that they are loading.
- **Inspection:** I tried the time limit myself. The agent put five mistakes into the code, one at a time, and each made the right test fail.
- **Outcome:** two browser tests, at desktop and phone width ([slowNetwork.spec.js](../e2e/slowNetwork.spec.js)). In one of them the answer is lost after the seats are held, and the connection breaks during the payment. Trying again gives one checkout and one payment.
- **What remains:** if the answer is lost while an organizer creates an event, trying again can leave a second draft, which can be deleted.

### Caraenache Stefan: an audit check that missed forgotten entries

- **Requirement:** FR-U1 and INV-5, every critical change writes its audit entry together with the change ([requirements](requirements.md) §4.8, §8). The weak point is a service that forgets to write one.
- **Agent contribution:** the agent wrote `npm run audit:check` ([auditCheck.js](../server/src/services/auditCheck.js)), which replays the audit log and compares the result with the stored data. On the demo data it found no differences.
- **Problem:** finding nothing does not prove that the check works. My tasks also included tests that break things on purpose. They made the services forget each action in turn, and the check missed three: event created, event published and payment succeeded. It looked only at where a story ended. A payment that is later refunded ends as "refunded", with or without the entry that it succeeded.
- **Correction:** the agent gave the replay a table of which step may follow which ([auditReplay.js](../server/src/domain/auditReplay.js)). A refund, a publication or a confirmation that does not fit what came before is now reported. So is an entry that the application adds a second time.
- **Inspection:** I checked the command myself. The fault tests check it again with every test run.
- **Outcome:** the tests now cause 51 faults, and the check finds each one: data changed without an entry, entries altered, removed or invented, and each of the 22 actions forgotten ([auditCheck.test.js](../server/test/audit/auditCheck.test.js)).
- **What remains:** the check cannot notice somebody who changes the log and the data so that they still match. A test records this limit.
