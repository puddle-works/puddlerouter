# 0001: Publish puddlerouter under the MIT licence

## Status

Accepted, 10 December 2026.

## Context

puddlerouter is public in the swamp registry, and its repository has had an MIT
LICENSE file since it was created. Its manifest did not say so, though, and had
no labels. So Harvester's assessment of version 2026.11.10.3 reported "no
licence" and "no labels", two things that may stop another team adopting it
(issue #66). The other public @puddleworks extensions declare `license: MIT` and
a `labels:` list in their manifests.

## Decision

Keep the MIT licence, with the same copyright line as the other puddle-works
repositories ("Copyright (c) 2026 puddle-works"). Declare it in the manifest as
`license: MIT`, and add the labels `puddleworks`, `claude-code` and `routing`.

## Consequences

- The registry shows the licence and labels from the next published version,
  so a new Harvester assessment of that version should no longer report them.
- Anyone may use, change and share puddlerouter, as the MIT terms allow.
- The labels describe the extension. It is not labelled `puddlerouter-recipe`,
  because it is the router itself, not a recipe pack it calls.

Update, 2026-12-22: since 2026.12.22.1 it is labelled `puddlerouter-recipe`,
because it now ships a recipe of its own, `puddlerouter-stats`.
