---
name: adr
description: Create or review an architectural decision record in docs/adr/. Use when making a design decision, writing the CON or AUD package ADR, or recording why a technology was chosen.
---

# adr

The course requires, per package, a concise ADR with: problem, alternatives, selection, experiment/test, limitations. Complexity for its own sake is not rewarded; a theoretical write-up alone is insufficient, so every ADR must point at an executable test or measurement.

## Where and how
- One file per decision: docs/adr/NNNN-short-title.md (next free four-digit number).
- Package ADRs (CON, AUD) also get a short summary page in docs/packages/, linking to the ADR and the tests.
- Keep each ADR to about one page. Write in English.

## Template
```markdown
# NNNN. Title

- Status: proposed | accepted | superseded by NNNN
- Date: YYYY-MM-DD
- Deciders: names

## Problem
What must be solved, which requirement or invariant it protects (cite FR-/INV- ids in docs/requirements.md).

## Alternatives
For each option: how it works, strengths, weaknesses. Include the rejected ones honestly
(e.g. SQLite, optimistic version column, advisory locks, application-level mutex).

## Decision
What we chose and the one-paragraph reason.

## Experiment / test
The reproducible evidence: test file paths, commands to run, measured results
(numbers, environment recorded). Not a description of intent.

## Limitations
What this does not solve, residual risks, what we would revisit at larger scale.
```

## Procedure
1. Ask for the decision and which requirement it serves if not obvious.
2. Draft from what is actually in the code and tests; read them rather than guessing. If the evidence does not exist yet, set status proposed and list the missing experiment as a TODO instead of inventing results.
3. Cross-check against docs/requirements.md section 11 so the ADR does not contradict a recorded decision (D1-D7). Update that table if the decision changes.
4. Link the ADR from the relevant docs (docs/architecture.md, docs/packages/).

Decisions already made that deserve ADRs: PostgreSQL instead of SQLite (D5), seat rows from a JSON layout (D1), lazy expiry plus sweeper (D4), payment-provider interface with mock and Stripe adapters (D2), server-side sessions (D3).
