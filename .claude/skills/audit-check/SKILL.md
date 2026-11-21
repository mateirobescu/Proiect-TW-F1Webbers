---
name: audit-check
description: Verify the AUD package: every critical change writes an audit entry atomically, the audit log is immutable, and ticket history can be reconstructed. Use after adding or changing any state-changing endpoint or the audit schema.
---

# audit-check

Context: package AUD requires recording important events with actor, time, target, action and outcome; reconstructing an object's history; and preventing ordinary users from modifying audit records. Our rules are FR-U1 to FR-U6 and INV-5 in docs/requirements.md.

## Checks (read the code, then run tests)
1. Coverage of actions. List every endpoint/service function that changes state. Compare against the audited actions in FR-U1 (user and role changes; event create/publish/update/cancel; hold created/expired; reservation confirmed/cancelled; ticket issued/cancelled; payment requested/succeeded/failed/refunded). Report any missing.
2. Atomicity. The audit insert must be inside the same database transaction as the change it records. Flag any audit write that happens after commit or outside the transaction, and any change that can commit without its audit row.
3. Rejected attempts. Critical rejections (confirm after expiry, unauthorized cancel, invalid transition) are recorded with outcome REJECTED and a reason. A rejection must not roll back its own audit entry.
4. Fields. Each entry has id, occurred_at, actor type and id (`system` for expiry), action, target type and id, outcome, reason, request id, small details JSON. No passwords, tokens or card data in details.
5. Immutability.
   - No route or service can update or delete audit rows.
   - The application's database role has no UPDATE/DELETE privilege on the audit table.
   - A test attempts both an API-level and a SQL-level modification and expects failure.
6. Reconstruction. A test drives a full ticket lifecycle (hold, confirm, cancel; and a separate expiry path) and rebuilds the timeline from audit rows alone, then compares with the expected sequence, actors and times.
7. Access. Owner, event organizer and admin can read history; other users cannot (404 or 403 per policy).

## Report
List each check as pass/fail with file and line evidence and the test that proves it. For failures, give the smallest fix. Note honest limits for the AUD ADR, for example that a database superuser can still alter rows, so the log is tamper-resistant against the application, not tamper-proof.
