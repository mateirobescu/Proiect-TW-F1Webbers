---
name: spec-check
description: Audit the project against the course specs and docs/requirements.md. Use before a milestone (M1/M2/M3) or when asked "what are we missing", "are we compliant", or "what is untested".
---

# spec-check

Compare what the repository contains with what the course and our own requirements demand, and report gaps. Read-only: do not edit anything unless asked.

## Sources of truth
- docs/specs/00-general-specifications.md (mandatory functionality, quality, security, milestones, minimum docs)
- docs/specs/01-architectural-challenges.md (CON and AUD packages)
- docs/specs/topic-event-ticketing.md (topic rules and acceptance criteria)
- docs/requirements.md (our FR-*, INV-*, W*.* acceptance rows, decisions D1-D7)

## Procedure
1. Ask which milestone to check if the user did not say (M1, M2, M3). Only report items due by that milestone as gaps; list later items separately as "upcoming".
2. Build a checklist from the milestone table in the general spec plus the minimum docs list: docs/requirements.md, docs/architecture.md, docs/adr/, docs/testing.md, docs/capacity.md, docs/ai-usage.md, docs/packages/, plus README.md, .env.example, lockfile.
3. For every invariant INV-* in docs/requirements.md, find (a) where it is enforced (migration constraint, index, trigger, guarded query) and (b) a test that exercises it. Search the code and tests; do not assume.
4. For every workflow acceptance row (W1.1 ... W4.3), find a test that covers it. Tests should reference the id in the test name or a comment, so grep for it.
5. For CON and AUD, check the required verification in the packages spec is present as an executable test, not just prose.
6. Check requirement coverage of: roles and server-side authorization, state machine transitions (valid, invalid, repeated, unauthorized), filtering/sorting/pagination, validation and consistent error envelope, external integration contract.
7. If a coverage report exists, compare against thresholds (70% statements, 60% branches) and list documented exclusions.

## Report format
A table per area: item, status (done / partial / missing), evidence (file path with line), and the smallest next step. End with the three highest-risk gaps. Never mark something done without pointing at the file that proves it. If the repository has no code yet, say so and report only documentation gaps.
