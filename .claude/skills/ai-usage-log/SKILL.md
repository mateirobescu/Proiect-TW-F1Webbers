---
name: ai-usage-log
description: Record AI-assisted work for the course deliverables in docs/ai-usage.md, including each student's significant engineering case. Use after finishing a notable feature, bug fix, or when the user says to log AI usage.
---

# ai-usage-log

The course requires a concise AI tool usage summary and one significant engineering case per student: requirement, agent contribution, inspection, issue/limitation or verification, correction, outcome. Full transcripts are not required. Each student must be able to explain their code paths and tests, so the log must be written from what really happened, never embellished.

## File
docs/ai-usage.md, with two parts:

1. Tool summary: tools and models used, what each was used for (design, scaffolding, tests, debugging, docs), rules the team follows (review every diff, run tests independently, no secrets in prompts).
2. Engineering cases: one section per student, appended as work happens.

## Case template
```markdown
### <Student name>: <short title>
- **Date / branch / commits:** ...
- **Requirement:** what had to be built or fixed (cite FR-/INV- ids).
- **Agent contribution:** what the AI proposed or wrote.
- **Inspection:** what the student reviewed in the diff, and what was checked independently (tests run, queries, manual checks).
- **Issue or limitation found:** what was wrong, risky or missing in the agent's output.
- **Correction:** what the student changed or asked to change, and why.
- **Outcome:** result, verification evidence (test names, numbers), what remains uncertain.
```

## Procedure
1. Ask whose case this is and which work it covers; do not attribute work to a student without them saying so.
2. Gather facts from git log, the diff and test results rather than memory. Ask the student for the parts only they know (what they inspected, what they disagreed with).
3. Draft the entry, mark anything unverified as such, and let the student edit it.
4. Do not include secrets, personal data or full chat transcripts.

Good case candidates: a CON race found and fixed at the database level, an audit atomicity bug, an authorization gap caught in review, a migration that needed correcting.
