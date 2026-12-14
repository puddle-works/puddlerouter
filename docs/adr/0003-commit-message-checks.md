# 0003: Jev checks commit messages and pull requests

## Status

Accepted, 14 December 2026. Implemented in 2026.12.14.1 (issue #20).

## Context

Issue #20 asked for one more use of the router's yes/no check (Jev `noul`):
advising on commit messages and pull-request text, outside the chat the router
already serves. The quality gap is real but small — a bad commit subject or a
vague PR title is a few seconds of Jev to catch, and a wrong answer costs
nothing as long as it never blocks. Five decisions were needed: where the
checks live, how the PR check gets a key, whether Jev can block, what to
score before go-live, and which version ships it. Mark decided each on
14 December (RH1 to RH5).

## Decision

- **RH1(a): both checks live in the router's own repo.** The commit check is
  the `commit-msg` hook `hooks/commit-msg`; the PR check is the GitHub
  workflow `.github/workflows/pr-check.yml` running
  `@puddleworks/puddlerouter-pr-check`.
- **RH2(a): the PR check reads the organisation secret `TYPESAFE_API_KEY`**,
  the Jev key, put into the repo's swamp vault as
  `typesafe/TYPESAFE_API_KEY`, as the swamp publish secrets are.
- **RH3(a): a confident "no" only warns.** Neither check ever blocks a commit
  or a PR. Both fail open: an error, missing key or timeout leaves the commit
  or PR exactly as it was.
- **RH4(a): the labelled examples and tests are written now** in
  `docs/route-eval/` (10 commit subjects, 10 PR titles, 10 PR descriptions,
  five yes and five no each). Scoring Jev at 0.8 or higher happens before
  go-live, by Mark or a thread with the key.
- **RH5(a): version 2026.12.14.1**, dated the day it is released. If the
  release slips, the version is re-dated.

## Consequences

- A commit or PR gets a warning line or a comment it can ignore; nothing a
  machine or Jev says holds up the work. Both checks also run plain code
  checks (empty or over-length text, a trailing full stop) that need no key.
- The PR check cannot run Jev until the organisation secret exists; until
  then it posts the code checks only. Mark adds the secret. The workflow
  signs in to swamp with the repo secrets the publish dry run already uses
  (`SWAMP_API_KEY`, `SWAMP_SIGNIN_TOKEN`), so an adopter needs those two
  too.
- The extension gains a second and third workflow
  (`@puddleworks/puddlerouter-commit-check`,
  `@puddleworks/puddlerouter-pr-check`) and four methods
  (`commitLoad`, `commitReply`, `prLoad`, `prReply`), so the same composers
  and checks are reused byte-for-byte where the router's tests already pin
  them.
- Warn-only means Jev's answers can be watched in run history before anyone
  relies on them; the eval sets give the go-live score.
