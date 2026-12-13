# 0002: Ship defaults that are safe for any adopter

## Status

Accepted, 11 December 2026.

## Context

puddlerouter is public and MIT licensed (ADR 0001), so other teams can install
it. An independent review of 2026.12.10.1 found two defaults that only made
sense for puddle-works' own setup:

- The daily key check raised its "Jev's API key check failed" issue in
  `puddle-works/puddlerouter` unless told otherwise, and the hook never told
  it otherwise. An adopter whose Jev key expired would open public issues in
  our repo, under their own GitHub login.
- The search allowlist trusted `@mesgme/*`, the owner's personal scope, for
  every adopter.

## Decision

- The key check's `repo` input defaults to empty, and its raise step is
  skipped without one. The hook passes `PUDDLEROUTER_KEY_CHECK_REPO` as `repo`
  only when it is shaped `owner/name`.
- `DEFAULT_ALLOWLIST` is `@swamp/*`, `@webframp/*` and `@puddleworks/*`: swamp's
  own scope and the scopes this package already depends on. A personal scope
  goes in the runtime repo's `puddlerouter.yaml` under `allow:`.

## Consequences

- An adopter's failed key check raises no issue until they name their own
  repo. The failure is still in swamp's run history.
- puddle-works' own setup changes: to keep today's behaviour, set
  `PUDDLEROUTER_KEY_CHECK_REPO=puddle-works/puddlerouter` where the hook runs,
  and add `allow: ['@mesgme/*']` to the runtime repo's `puddlerouter.yaml`.
  Until then, no key-check issue is raised and no `@mesgme` extension is
  offered to Jev's pick.
