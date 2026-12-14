# puddlerouter: findings by step

- [Step 0: checks](#step-0-checks)
- [Step 1: shadow mode](#step-1-shadow-mode)
- [Step 2: decision route](#step-2-decision-route)
- [Step 3: deterministic route](#step-3-deterministic-route)
- [Step 4: raise an issue when nothing can answer](#step-4-raise-an-issue-when-nothing-can-answer)
- [Step 6: local config and a wider allowlist](#step-6-local-config-and-a-wider-allowlist)
- [Step 6b: caches](#step-6b-caches)
- [Step 6c: recipe packs, `recipeIndex` and the sync workflow](#step-6c-recipe-packs-recipeindex-and-the-sync-workflow)
- [Merged turns (issue #24)](#merged-turns-issue-24)
- [Showing the user what was added](#showing-the-user-what-was-added)
- [Step 5: live mode](#step-5-live-mode)
- [A note on every turn](#a-note-on-every-turn)
- [Write recipes: the gate (issue #27)](#write-recipes-the-gate-issue-27)
- [Where write recipes go](#where-write-recipes-go)
- [Recipes move out (issue #49)](#recipes-move-out-issue-49)
- [Other agents: Codex, OpenCode and Pi (issue #15)](#other-agents-codex-opencode-and-pi-issue-15)
- [Splitting a turn: the first-piece log (issue #25)](#splitting-a-turn-the-first-piece-log-issue-25)

## Step 0: checks

Step 0 of the plan checks the assumptions the router rests on before any code
is written. Each check says what was found, how it was found, and what it
changes in the design.

| # | Check | Status |
|---|---|---|
| 1 | `UserPromptSubmit` input, output and timeout | Done (Claude Code docs) |
| 2 | Does `workflow run --input` evaluate `${{ }}` / `@file`? | Done (live) |
| 3 | Jev `choice` route accuracy on 30 labelled turns | Done (live): 30/30; cut-off 0.7 |
| 4a | Can packaged workflow tags hold a regex? | Done (schema) |
| 4b | Can `extension search` filter by label `puddlerouter-recipe`? | Done (live) |

### 1. The `UserPromptSubmit` hook

Source: <https://code.claude.com/docs/en/hooks>, read 2026-10-13 against
Claude Code 2.1.296.

**Input on stdin:**

```json
{
  "session_id": "abc123",
  "transcript_path": "/Users/.../.claude/projects/.../<session>.jsonl",
  "cwd": "/Users/...",
  "permission_mode": "default",
  "hook_event_name": "UserPromptSubmit",
  "prompt": "Write a function to calculate the factorial of a number"
}
```

- `prompt` is the typed text. Pasted text that collapsed to `[Pasted text #N]`
  arrives expanded. Where Claude Code marks paste for Claude, it sits between
  `<pasted_content id="…">` and `</pasted_content id="…">` lines.
- `session_title` is added when the session has a custom title.

**Output:**

| Hook does | Effect |
|---|---|
| Exit 0, JSON `{"decision":"block","reason":"…"}` | Prompt never reaches Claude. `reason` is shown to the user and **not** added to Claude's context. The block message ends with `Original prompt:` and the text unless `hookSpecificOutput.suppressOriginalPrompt` is `true`. |
| Exit 0, JSON `{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"…"}}` | Prompt goes to Claude with the text added as a system reminder. Not shown in the transcript. |
| Exit 0, plain stdout | Added to Claude's context like `additionalContext`. |
| Exit 0, no output | Prompt goes to Claude unchanged. |
| Exit 2 | Blocked; stderr is the reason. |
| Any other exit code | Prompt goes to Claude; the user sees a "hook error" notice with the first line of stderr. |
| Times out | Output discarded; prompt goes to Claude. |

- `additionalContext`, plain stdout and `reason` are each capped at 10,000
  characters. Longer text is saved to a file and only a 2,000-character preview
  is passed on.
- `timeout` is in seconds. For `UserPromptSubmit` the default is **30**.
  `"onFailure": "block"` (2.1.295+) would block on failure; we never set it.
- Hooks get the parent environment plus `CLAUDE_PROJECT_DIR`.

**What this changes:**

- **Fail open is the default.** A timeout or a non-zero exit other than 2 lets
  Claude run. The hook must never exit 2, and must exit 0 with no output on any
  error, so the user doesn't get a "hook error" notice on every turn.
- **Not every `UserPromptSubmit` is typed.** It also fires when a scheduled task
  or `/loop` iteration runs, when a background subagent reports back, and when
  another session sends a message. Nothing in the input marks these. The hook
  skips any prompt whose first non-blank character is `<`, which covers
  subagent reports wrapped in tags such as `<task-notification>`, and `load`
  strips `<pasted_content>` blocks. (Since issue #6 the hook leaves
  `<pasted_content>` blocks out before this check; see "In the shadow log".) A scheduled task whose prompt is plain text
  can't be told apart; in shadow mode it is only logged. Step 1's week of logs
  shows whether these need another rule.
- **A block answer is shown, not read.** `reason` reaches the user only, so a
  routed answer doesn't pollute Claude's context, and Claude has no memory of
  it on the next turn. That is the intent.
- **Hook timeout:** set `"timeout": 20`. Swamp's start-up (1.2 s) plus Jev
  (median 0.5 s per call, slow tail to 12 s) has to fit inside it; step 1
  records the real delay.

### 2. Are workflow inputs evaluated?

Checked live with a throwaway workflow (one assert step that echoes
`inputs.x`), swamp 20261013.025835.0, and against the swamp skill's
`references/workflow/reference.md` ("Inputs Are Inert and Recorded").

| `--input` value | `inputs.x` in the run |
|---|---|
| `x=${{ 1 + 1 }}` | `${{ 1 + 1 }}`, literal (12 characters) |
| `x=${{ env.HOME }}` | `${{ env.HOME }}`, literal |
| `x=@/etc/hosts` | **the contents of `/etc/hosts`** |
| `x=@file=/etc/hosts` | error: `Input file not found … Values starting with @ are read as file paths; use \@ for a literal @` |

- **`${{ }}` is never evaluated** in workflow inputs.
- **A value starting with `@` is read as a file path.** Prompt text passed as
  an input could read any file the user can read, just by starting with `@`.
  Prompts starting with `@` are common in Claude Code (file mentions).
- **Inputs are recorded:** in the run record, the history index that
  `workflow history search --input` filters on, child runs, and evaluated model
  definitions.
- **`swamp model method run --input`** values *are* evaluated (`vault.get`,
  `env.X` resolve, per `references/model/reference.md`). Text from a prompt
  must only reach a method with `--literal-inputs`.
- **Delay:** a one-step workflow run takes 1.2 s wall clock (three runs, all
  1.21 s). That is swamp's fixed cost per turn before any Jev call.

**What this changes:**

- The hook passes only the turn file's path, as planned. That is now required
  for two reasons: an `@` prompt would otherwise be read as a file, and the text
  would otherwise be copied into the run index. The path is one the hook
  creates with `mktemp`, so it never starts with `@`.
- `load` reads the file and writes a `turn` resource. That resource holds the
  cleaned text, so the text is still kept as swamp data. The `turn` resource
  gets a short `lifetime` (7 days) so it expires with the route cache.
- `execute` must always call `swamp model … method run … --literal-inputs`,
  because recipe captures come from the prompt.

### 3. Jev route accuracy

Run 2026-10-13 with the `puddlerouter-route-eval` workflow over
[`route-eval/turns.yaml`](route-eval/turns.yaml) (30 turns, 10 per route). Jev
is `jev-1.13-free` at `https://opencode.ai/zen` (OpenCode's free tier), the
same settings as `~/dev/puddleworks-apps`. Run `fa02dfbc`.

```sh
swamp workflow run puddlerouter-route-eval --input-file docs/route-eval/turns.yaml
swamp data query 'workflowRunId == latestRun("puddlerouter-route-eval") && modelName == "jev"' --select content --json
```

The question Jev is asked (kept identical in `workflow-puddlerouter.yaml`):

- `state`: the turn text
- `instructions`: "Route this request typed into a coding assistant. Pick deterministic only if a program could answer it exactly by calling an API or CLI, with no judgement. Pick decision only if it asks for a yes/no judgement about text given in the request. Pick llm for anything else, such as writing, changing, reviewing or explaining code."
- `criteria`: `deterministic`, `decision`, `llm`, each with a one-line description

**Result:** Jev's top choice was right for all 30 turns. A turn whose
`confidence` is below the cut-off is treated as `llm`:

| Cut-off | Correct | deterministic | decision | llm | `llm` sent elsewhere |
|---|---|---|---|---|---|
| ≤ 0.6 | 30/30 | 10 | 10 | 10 | 0 |
| 0.7 | 29/30 | 9 | 10 | 10 | 0 |
| 0.8 | 29/30 | 9 | 10 | 10 | 0 |
| 0.9 | 28/30 | 8 | 10 | 10 | 0 |

The low-confidence turns were:

| Turn | Label | Jev | Confidence | Probabilities |
|---|---|---|---|---|
| t30 "summarise what changed in the last week across puddle-works repos…" | llm | llm | 0.48 | llm 0.65, deterministic 0.35 |
| t06 "which swamp extensions have the label github?" | deterministic | deterministic | 0.64 | deterministic 0.76, llm 0.21 |
| t09 "what's the current status of the mted19 server?" | deterministic | deterministic | 0.86 | deterministic 0.91, llm 0.09 |

All the others were at 0.95 or above.

**Cut-off chosen: 0.7.** No `llm` turn is misrouted at any cut-off, but t30 is
an `llm` turn with 35% on `deterministic`, so a different summary-style prompt
could cross over. 0.7 keeps a margin and costs one borderline deterministic
turn (t06), which then just goes to Claude. The set was written by hand and is
cleaner than real prompts, so step 1's week of real turns decides the final
value. In shadow mode the cut-off only changes what is logged.

**Delay per `choice` call:** median 0.49 s, but 4 of 30 took 4.7–11.8 s
(three calls ran at a time against the free tier). With swamp's 1.2 s start-up,
a typical routed turn costs about 2 s. The slow tail is why the hook has a
20 s timeout and fails open.

**Aside:** the `@swamp/typesafe-ai` `models` method fails against OpenCode,
which returns an OpenAI-style `{object, data}` list rather than `{models}`. The
router doesn't use that method.

### 4. Recipe packs in the registry

**4a. Tags can hold a regex.** `swamp workflow schema get` gives `tags` as
`{ type: object, additionalProperties: { type: string } }`. A regex is a
string, so any pattern fits. YAML quoting is the only care needed: write
patterns in single quotes so `\d` and `\s` are not escapes. Confirming that the
registry ships tags unchanged needs a publish, so it is checked with the first
pack in step 6.
**Checked in step 6c: tags come back byte for byte** (see below).

**4b. Search can filter by label.** `swamp extension search` has `--label`.
Checked live:

```console
$ swamp extension search --label aws --json | jq .meta.total
361
$ swamp extension search --label puddlerouter-recipe --json | jq .meta.total
0
```

Manifests carry `labels:` and `workflows:` (see `@mesgme/control-plane` in
`~/dev/swamplane/manifest.yaml`), so a pack is a manifest with
`labels: [puddlerouter-recipe]` and one workflow per recipe.
`--content-type workflows` narrows it further.

### Repo setup

The repo was created from the template without step 5 of the template README
(`swamp repo init --force --tool claude`). Without it the repo had the
template's `repoId` and no `.claude/settings.local.json`, and Claude Code's
auto-mode classifier refused swamp commands that change the repo
(`workflow create`, `model list`, `repo init` elsewhere). After the user ran
`swamp repo init --force --tool claude`, those commands ran. The new `repoId`,
the refreshed managed section of `CLAUDE.md` and the `vaults/` definitions
(no secrets) are committed with this step.

## Step 1: shadow mode

Built in step 1: `load` and `reply` in `extensions/models/puddlerouter.ts`,
the `@puddleworks/puddlerouter` workflow (load → route → reply) and
`hooks/puddlerouter.sh`. The [README](../README.md) has the set-up and the
queries that read the log.

### Decisions

- **Shadow runs in the background.** In shadow mode the hook starts the
  workflow detached and exits at once (31 ms measured), so a week of shadow
  data costs no delay per turn. Live mode waits for the run, then reads its
  `reply` with `swamp workflow history outputs` (about 1.2 s more); `swamp
  workflow run --json` does not include step data. The mode is set in one
  place, the hook (`PUDDLEROUTER_MODE`, default `shadow`), which passes it
  to the workflow. In step 1 `reply` always passes; from step 2 it must still
  pass whenever the mode is `shadow`.
- **Delay is measured from the hook.** The hook passes `hookStartedAt` (ms,
  from `jq now`) and `reply` stores `elapsedMs`. This covers swamp's start-up,
  `load`, Jev and `reply`, which is the delay a live turn waits for apart from
  reading the reply. A run's own `duration` in `workflow history` leaves out
  swamp's start-up. First live runs: 1.0–1.4 s.
- **Retention.** `turn` and `reply` keep 14 days (not 7) and up to 2,000
  versions, so a week of turns is still there when it is reviewed. Jev's
  `choice` data is stored by `@swamp/typesafe-ai` with no expiry, so the
  route step always uses the name `route`: only the last 20 versions, and so
  only the last 20 turns' text, are kept there.
- **Skips.** Besides the plan's skips the hook also skips turns starting with
  `!` (Claude Code's shell mode), and a turn that is only pasted text or code
  is stored with `empty: true` and not sent to Jev.
- **Workflow name.** The publish quality gate requires every workflow in the
  extension to use the extension's collective, so the workflow is
  `@puddleworks/puddlerouter`, not `puddlerouter`.
- **Fail open.** The route step has `allowFailure`, and `reply` runs whether
  or not Jev answered (`dependsOn … condition: always`); a skipped or failed
  route is recorded as `llm` with reason `no route answer`. `steps.route` is
  absent when the step was skipped, so the reply inputs test
  `has(steps.route) && has(steps.route.outputs)` first.
- **Same question as the eval.** `tests/workflows_test.ts` fails if the route
  instructions or criteria differ from `puddlerouter-route-eval`.

### Publishing

The extension is `@puddleworks/puddlerouter`, published publicly. It started
as `@mesgme/puddlerouter`, but the `@mesgme` collective is on swamp's Free plan,
which cannot publish privately, and the first plan was a private release;
`@puddleworks` is on the Team plan. Renaming
keeps the model's id, so turns logged before the rename stay in the log under
the workflow name `@mesgme/puddlerouter` until they expire. The README queries
include both names.

`make publish VISIBILITY=public DRY_RUN=1` passes the tests, `deno check`,
formatting, quality (the manifest names the public repository),
the registry checks and the adversarial review in `swamp-extension-review/`.
The router does not need publishing to run (the runtime repo is a clone of
this one). CI's publish job reads `SWAMP_API_KEY` and `SWAMP_SIGNIN_TOKEN`
from puddle-works organisation secrets, which are shared only with the
repositories selected for them; this repo must be one of them.

### A week of real turns

To fill in after a week of shadow mode, with the queries in the README. Label
a sample of turns by hand (as in `route-eval/turns.yaml`) and score Jev at the
0.7 cut-off.

Filled in on 2026-10-21 from the full week. No turns were routed from 17 to
20 October (Claude Code was barely used), so the week ends on Friday 16th.
The labelled turns are kept out of this repo, because they quote what the
owner typed and the repo is public; only the figures are here.

| Measure | Value |
|---|---|
| Dates | 2026-10-13 09:24 to 2026-10-16 17:23 |
| Turns routed | 173 (168 shadow, 5 live while testing on 13 October) |
| Routes (deterministic / decision / llm) | 15 / 0 / 158 |
| Accuracy on the labelled sample | 163 / 173 (94%), all turns labelled; 160 / 165 (97%) leaving out the 8 marked unsure |
| `llm` turns sent elsewhere | 0 of 148 |
| Delay, median / 95th percentile (`elapsedMs`) | 1,905 ms / 4,927 ms (deterministic turns 4,927 ms median, `llm` 1,882 ms) |
| Turns that are not typed (scheduled tasks, agent reports) | None. 39 (23%) were Claude Code prompt suggestions accepted as offered |

**How the turns were labelled.** By the rules in `route-eval/turns.yaml`: a
turn is `deterministic` if code could do it exactly from the turn's own text,
`decision` if it is a yes/no judgement about text in the turn, and `llm`
otherwise. A turn that leans on the conversation (a "yes" to Claude's
suggestion, a follow-up question) is `llm`. Lookups the owner wants as recipes
(task lists, CI checks, the shadow stats) are `deterministic`, and so are
fully stated changes (creating a repo, logging a task), marked `write: true`
because recipes are read-only. Eight labels could go either way and are marked
`unsure`.

**No turn would have been taken from Claude wrongly.** All 15 deterministic
routes were right, and none of the 148 turns labelled `llm` went anywhere
else. Live mode would therefore have blocked only turns a recipe or a "Recipe
wanted" issue was meant for.

**The ten misses all failed open.** Each is a `deterministic` turn that went
to `llm`, so Claude ran as it would without the router:

| Kind of turn | Jev | Confidence |
|---|---|---|
| list a repo's open pull requests | (none: the Jev call failed) | 0 |
| list the next few tasks | deterministic | 0.66 |
| log a task (`write`) | llm | 0.66 |
| look up a shell alias | llm | 0.59 |
| show the shadow log's deterministic turns (unsure) | llm | 0.53 |
| look up a software release (unsure) | deterministic | 0.33 |
| pull a clone (unsure, `write`) | llm | 0.33 |
| log a task (`write`) | deterministic | 0.30 |
| list the shadow log's turns by route (unsure) | llm | 0.09 |
| check a CLI command exists (unsure) | deterministic | 0.09 |

Only the task list came close to the cut-off. Four of the misses open with a
conversational word (a reply to Claude, or a reaction), and three of those
four are among the lowest confidences.

**No turn is a `decision`.** The six turns Jev picked `decision` for are the
ones under "In the shadow log (issue #6)"; all are about the conversation,
and the 16 turns after that check added none.

**Not typed.** The hook only sees turns submitted at the prompt, so no
scheduled task or agent report reached it. Matching each turn to Claude Code's
transcripts (`promptSource`) gives 114 typed, 39 accepted prompt suggestions,
7 queued while Claude was busy and 13 with no matching prompt (including 4 of
the 5 live-mode test turns). The accepted suggestions are text Claude wrote
and the owner sent unchanged, mostly short go-aheads, and 4 of the 15
deterministic routes came from them (a CI check and a repo creation among
them).

## Step 2: decision route

Built in step 2: a `decide` step in the `@puddleworks/puddlerouter` workflow
(`jev.noul`) and the decision branch of `reply`. In live mode a yes/no turn
that Jev answers confidently is blocked, and the user sees Jev's answer
instead of Claude's. Shadow mode is still the default, so the hook installed
in step 1 keeps passing every turn and now also logs what live mode would do.

### How a decision is answered

1. `route` picks `decision` at or above the 0.7 cut-off.
2. `decide` asks Jev `noul`, its probability that the answer is yes:
   - `state`: the turn text
   - `instructions`: "Answer the yes/no question asked in this request,
     judging only the text given in it."
   - `yes` / `no`: "The answer to the question is yes." / "… no."
3. `reply` turns the probability into an answer with the answer cut-off
   (0.8): `yes` at ≥ 0.8, `no` at ≤ 0.2, `unsure` in between.
4. In live mode `yes` and `no` block with this text, which Claude Code shows
   in place of a reply (followed by the original prompt):

   ```
   Jev: no (96% sure).
   Answered by puddlerouter without Claude. To ask Claude instead, send the prompt again starting with llm:
   ```

   `unsure`, a failed `decide` step and every other route pass, so Claude
   runs as normal.

### Decisions

- **Only complete turns are decided.** `load` replaces pasted and fenced blocks
  with placeholders before anything reaches Jev, so in "is this a good commit
  message? *(pasted)*" the text to judge is gone. `load` now stores
  `complete` (nothing pasted, fenced or cut), and `decide` is skipped for an
  incomplete turn; `reply` records the reason `decision text not in the turn`
  and passes. Sending pasted text to Jev would mean storing it in Jev's
  `noul` data, which `load` avoids on purpose.
- **Shadow records the live action.** `reply` has a new `wouldAction` field:
  what live mode would do. In live mode it equals `action`; in shadow mode
  `action` is always `pass`. `answer` and `yes` hold Jev's answer. The README
  queries show both, so the week of shadow data shows how many turns would
  have been blocked and with what answer.
- **Decide always runs in shadow mode** for a decision turn, so the log holds
  the answer. It runs in the background, so it costs no delay there.
- **One stored answer.** Like `route`, `decide` always uses the name `decide`,
  so Jev's `noul` data keeps only the last 20 decisions' text.
- **Same question as the eval.** `tests/workflows_test.ts` fails if the
  `decide` question differs from `puddlerouter-decision-eval`.
- **Version.** The model and manifest stay at `2026.10.13.1`: nothing has
  been published yet (`swamp extension version` gives that as the next
  version), and the global arguments did not change, so no upgrade entry is
  needed.

### Secrets are not sent to Jev

Jev is an outside service (`https://opencode.ai/zen`), and `load` only removes
pasted and fenced blocks, so a token typed inline would have gone to it and
into the stored data. `load` now checks the raw turn with `looksSecret`: GitHub,
`sk-`, AWS and Slack tokens, bearer tokens, JWTs, private-key headers,
`password=`/`token:` assignments, emails and hex strings of 32+ characters.
There is no redaction. A matching turn gets `withheld: true`, its stored text
becomes `[withheld: looks like it contains a secret]`, and the `route` and
`decide` steps are skipped, so Claude runs as normal. Patterns catch common
shapes only; a plain-English password is not caught. Turns logged before this
change may hold secrets in `turn` and Jev's `choice` data (14 days; last 20).

### Decision accuracy

Run 2026-10-13 with the `puddlerouter-decision-eval` workflow over
[`route-eval/decisions.yaml`](route-eval/decisions.yaml): the ten decision
turns from step 0, each labelled with the right answer. Three runs
(`1898336d`, `4e2da4ef`, `fcdad681`) gave the same answers to within 0.02.

```sh
swamp workflow run puddlerouter-decision-eval --input-file docs/route-eval/decisions.yaml
swamp data query 'workflowRunId == latestRun("puddlerouter-decision-eval") && modelName == "jev"' --select content --json
```

| Turn | Label | `noul` (yes) |
|---|---|---|
| t11 "is this a good commit message: 'fix stuff'?" | no | 0.04 |
| t12 "does this sentence read as British English…" | yes | 0.96 |
| t13 "should 'retry on 429' be treated as a transient error?" | yes | 0.91–0.92 |
| t14 "is 'Add hook for routing prompts' … imperative mood?" | yes | 0.95 |
| t15 "is this PR title under 70 characters and descriptive…" | yes | 0.83–0.84 |
| t16 "is this error message friendly … 'ENOENT…'?" | no | 0.14 |
| t17 "is the following a question about billing…" | yes | 0.98 |
| t18 "does this log line indicate an error: 'INFO …'?" | no | 0.03–0.04 |
| t19 "is 'utilise' plain English, yes or no?" | no | 0.22–0.24 |
| t20 "is this variable name descriptive enough: 'x2'?" | no | 0.09–0.10 |

Jev leans the right way on all ten. By answer cut-off:

| Answer cut-off | Answered | Wrong | Sent to Claude |
|---|---|---|---|
| 0.75 | 10 | 0 | 0 |
| 0.8 | 9 | 0 | t19 |
| 0.85 | 8 | 0 | t15, t19 |
| 0.9 | 7 | 0 | t15, t16, t19 |

**Answer cut-off chosen: 0.8.** A wrong block is worse than a missed one: the
user has to notice it and resend with `llm:`. 0.8 answers 9 of 10 and keeps a
margin above t19 (0.24, the closest call, and a matter of taste). As with the
route cut-off, the set is small and hand-written, so the shadow week decides
the final value.

### Questions about the conversation

The main risk in live mode is a yes/no question about the conversation rather
than about text in the turn, such as "does that fix look right to you?". Jev
can't see the conversation, so it should not answer these. Probed live:

| Turn | Route (`choice`, confidence) | `noul` (yes) | Live result |
|---|---|---|---|
| "does that fix look right to you?" | decision, 0.59 | 0.42 | pass (below route cut-off) |
| "is it safe to merge PR 3 now?" | decision, 0.41 | 0.26 | pass (below route cut-off) |
| "should we branch step 2 off main?" | decision, 0.61 | 0.49 | pass (below route cut-off) |
| "yes" | llm, 0.30 | — | pass |
| "ok go ahead" | llm, 0.86 | — | pass |

Jev's top route for all three questions is `decision`, so only the 0.7 route
cut-off stops them, with a margin of about 0.1. If one did get through, its
`noul` would most likely be unsure at the 0.8 answer cut-off (0.26 is the
closest to a no). Both cut-offs are guarding here, which is why the shadow
week should count decision turns that refer to the conversation before step 5
turns blocking on.

### End to end

Live mode, run in this repo with the hook
(`echo '{"prompt":"…"}' | PUDDLEROUTER_MODE=live PUDDLEROUTER_REPO=$PWD bash hooks/puddlerouter.sh`):

| Turn | Hook output | `reply.reason` | `elapsedMs` |
|---|---|---|---|
| "is 'Add hook for routing prompts' written in the imperative mood?" | block, "Jev: yes (95% sure)." | decision answered yes | 1,903 |
| "is this a good commit message: 'fix stuff'?" | block, "Jev: no (96% sure)." | decision answered no | 1,761 |
| "is 'utilise' plain English, yes or no?" | none | decision unsure (yes 0.25) | 2,001 |
| "is this a good commit message?" + a pasted block | none | decision text not in the turn | 1,252 |
| "refactor the reply method so the hint text comes from a template" | none | llm route | 1,367 |
| "list the open pull requests in puddle-works/puddleworks" | none | no extension found (no allowlisted candidate) | n/a |
| "is this variable name descriptive enough: 'x2'?" (shadow) | none | shadow: decision answered no, `wouldAction` block | 1,800 |

A decision turn costs about 0.5 s more than other turns (the second Jev call).
Live mode then reads the reply (about 1.2 s), so a blocked decision appears
about 3 s after the prompt is sent, inside the hook's 20 s timeout.

### In the shadow log (issue #6)

Checked 2026-10-16 over the 157 turns from 2026-10-13 09:24 to 2026-10-16
15:00, with the README queries.

**No turn took the decision route.** Jev picked `decision` six times, all
below the 0.7 cut-off, so each was recorded as `llm`:

| Turn | Confidence |
|---|---|
| "no - bevause this was an earlier session that also ignored the instruction not to proceed" | 0.59 |
| "so it's swamp native code?" | 0.48 |
| "I feel like 91 is done no?" | 0.46 |
| "Do you want me to remove the merged step 6 worktree and branch? yes" | 0.40 |
| "so it's not currently looking at what is available in swamp?" | 0.31 |
| "is it possible to publish using puddleworks? What is wrong with mesgme plan - Publishing: …" | 0.22 |

All six are about the conversation, the risk found in "Questions about the
conversation", and `llm` was right for each. None of the 157 turns asks for a
yes/no judgement about text given in the turn, so `decision` is rare because
such turns are rare in a working session, not because Jev misses them.
Widening the criteria would only let in more turns like these.

**The six as eval turns.** They are now t31–t36 in
[`route-eval/turns.yaml`](route-eval/turns.yaml), labelled `llm`. Two runs of
`puddlerouter-route-eval` over all 36 turns (`55047a09`, `5760604d`):

| Turn | Jev | Confidence |
|---|---|---|
| t31 "no - bevause this was an earlier session…" | decision | 0.62, 0.66 |
| t32 "so it's swamp native code?" | decision | 0.45, 0.43 |
| t33 "I feel like 91 is done no?" | decision | 0.51, 0.45 |
| t34 "Do you want me to remove…? yes" | decision | 0.25, 0.34 |
| t35 "so it's not currently looking at…" | decision | 0.34, 0.37 |
| t36 "is it possible to publish using puddleworks? …" | decision | 0.23, 0.28 |

t01–t30 gave the same routes as step 0 (t06 at 0.66–0.67 is still the only
miss at 0.7), so the score at the 0.7 cut-off is 35/36 in both runs. Jev's top
choice is wrong for all six real turns; only the cut-off keeps them out. t31,
which is not even a question, came within 0.04 of it. So the route cut-off
must not go below 0.7, and if the decision criterion is ever reworded, t31–t36
show whether the margin grew.

**Pasted turns were never logged.** Every one of the 157 turns has
`pasted: 0` and `fenced: 0`, so the shadow log could not show whether
stripping pasted text hides what a decision turn is about. The 18 pasted
turns in the same period (from Claude Code's transcripts) all started with
`<pasted_content`, which the hook skipped as a harness message, and 17 were
over the 2,000-character limit. All 18 were only a paste, with nothing typed,
so none could have been a decision turn. A turn such as "is this a good commit
message?" after a long paste would have been skipped the same way, so the hook
now applies its skip rules to the typed text only: a `<pasted_content>` block
doesn't count as a leading `<` or towards the limit, and a turn that is only a
paste is skipped. `load` still strips the paste before anything reaches Jev.
Checked live with the hook in this repo: a pasted block followed by "is this a
good commit message?" was routed `decision` at 0.82, stored with `pasted: 1`
and `complete: false`, and passed with the reason `decision text not in the
turn`.

**Decision:** keep `decision` as it is and look again at step 5, when a full
week of shadow data, now including pasted turns, shows whether a decision
turn ever reaches the cut-off.

## Step 3: deterministic route

A turn Jev routes to `deterministic` (at 0.7 or more) is answered by a program,
not Claude, in one of three ways.

1. **Recipe.** `match` tries the built-in recipes in
   `extensions/models/_lib/recipes.ts`: a regex that must match the whole turn,
   the read-only method it runs, and how the data is shown as text. The first
   recipes use `@swamp/git` (no credentials): `git status`, `git log` (with
   "last N commits", N up to 99) and `git branch`. The regex captures digits
   only; they become method inputs run with `--literal-inputs`, so turn text
   never reaches swamp as input. `execute` runs
   `swamp behavior run @swamp/git <method> git --repo-dir <runtime repo>`, pulls
   the extension once if it is missing, and stores `result`. Live mode blocks
   with the answer and the `llm:` footer. A failed recipe passes.
2. **Extension hint.** With no recipe, `match` searches the local types and the
   registry (`swamp model type search`, `swamp extension search`, on the turn's
   content words, never the whole turn), keeps only allowlisted extensions
   (`@swamp/*`, `@mesgme/*`, `@webframp/*`, `@puddleworks/*`, plus the config's `allow:`), and Jev's `pick` step chooses one (or none) from up to three.
   A pick at or above the cut-off adds a hint telling Claude which extension to
   describe and use, and to ask the user about a "recipe wanted" issue (step 4
   will raise it).
3. **Nothing found.** The turn passes to Claude (`no extension found`).

Recipes run in the Claude session's working directory, because the hook's swamp
inherits it and `@swamp/git`'s `repoPath "."` resolves there. Shadow mode runs
all of this and records it in `reply.recipe`, `reply.extension` and
`wouldAction`; it still never blocks.

Run in live mode from `~/dev/swamplab` (a git repo) with this repo as the
runtime:

| Turn | Hook output | `reply.reason` | `elapsedMs` |
|---|---|---|---|
| "git status" | block, "1 changed file: ?? swamp/" | recipe git-status answered | 2,651 |
| "show me the last 3 commits" | block, three commits | recipe git-log answered | 2,480 |
| "what branch am I on" | block, "On branch main. Other branches: …" | recipe git-branch answered | 2,580 |
| "list the hetzner servers in my account" | hint (a hint naming an extension; third-party ones are now filtered out) | extension …, no recipe | 4,760 |

Step 4 adds the third outcome below. Not yet built: recipes from the local `recipes.yaml` and registry packs (step 6)
and GitHub recipes (waiting on a decision about `@webframp/github`).

## Step 4: raise an issue when nothing can answer

`@webframp/github` (a model definition `github` in `models/@webframp/github/`)
already has `create_issue` with an idempotency key, so no extension of our own
was needed (the plan expected to write one). In live mode only, when the route is
`deterministic` and there is neither a recipe nor a confident allowlisted pick,
the `raise` step calls `create_issue` on `puddle-works/puddleworks-apps` with a
title `Recipe wanted: <first 80 characters>`, a body quoting the turn and what
the search found, and the turn's `sourceRef` as the key. The reply blocks with
the issue link. If `raise` fails, the turn passes. In shadow mode `raise` is
skipped and the reply records `wouldAction: block` ("would raise an issue").

Tested live from `~/dev/swamplab`: "what is the current weather in Utrecht" raised
issue #95 and blocked; sending it again reused #95 (no second issue). #95 was
closed afterwards with `close_issue`. `create_issue` takes no labels, so test
issues are marked by their title rather than a `puddlerouter-test` label.

**Changed on 2026-10-26:** `raise` now logs a draft request in Capture through
`@puddleworks/capture-log-request` (from `@puddleworks/capture-client`) instead
of opening a GitHub issue, with the turn's `sourceRef` as the Idempotency-Key.
Capture is where the recipe backlog is agreed before it is built. See
"Capture requests" in the README.

**Changed on 2026-10-27:** Capture is now the swamp extension
`@puddleworks/capture`, and its requests live in this repo's swamp data. The
`capture` instance is `@puddleworks/capture/requests`, acting as Intake Bot, so
there is no API key; the workflow's name and inputs are unchanged.

**Changed on 2026-10-27 (later):** a turn that starts with `capture:` goes
straight to Capture. `load` takes the prefix off and sets `capture`; `merged`,
`route` and `decide` are skipped, `match` returns the request draft (title: the
turn's first 80 characters) without a recipe or search, and `raise` logs it in
live mode. The reply's route is `capture`: block with the link, or, if logging
failed, a hint telling Claude not to act on the turn. The prefix is handled in
`load`, not the hook, so the turn text still only travels as a file.

## Step 6: local config and a wider allowlist

The allowlist is now `@swamp/*`, `@mesgme/*`, `@webframp/*` and `@puddleworks/*`,
and `puddlerouter.yaml` in the runtime repo can add more (`allow:`) and define
local recipes (see the README, "Local config"). Local recipes run before the
built-in ones, are read-only, and take only captures of a declared shape.
Checked live: "open prs in puddle-works/puddlerouter" answered from a local
`@webframp/github` `list_prs` recipe with no Claude call.

### Not done in this step

The plan's registry side of step 6 is deferred:

- recipe packs published to the registry (a public pack needs explicit approval)
- the `puddlerouter-recipes-sync` workflow and `recipeIndex`

A fresh checkout therefore gets the built-in recipes, not registry packs.
(Done in step 6c.)

## Step 6b: caches

Three caches, all kept as this model's own swamp resources (read with
`readResource`, so nothing shells out to `swamp data`). Each entry holds
`cachedAt` and the code checks its age, so reuse does not depend on when swamp
garbage-collects the data.

| Cache | Key | Lifetime | Saves |
|---|---|---|---|
| `routeCache` | `route-v1-<hex of sourceRef>` | 7 days | Jev's route, decide and pick answers |
| `searchCache` | `search-<hash of the query>` | 1 day | `model type search` + `extension search` |
| `resultCache` | `result-<hash of recipe id + captures>` | per recipe `cacheFor`, default none | a recipe's answer |

- **Route cache.** A new `recall` step after `load` reads the entry and always
  writes fixed-shape flags (`hasRoute`, `hasDecision`, `hasPick`, ...). The
  `route`, `decide` and `pick` steps are skipped when their flag is set. `reply`
  merges fresh and recalled answers (fresh wins), stores the merged answers, and
  sets `reply.cached` when any answer came from the cache. The raw choice and
  confidence are stored and the cut-offs apply at use, so changing a cut-off needs
  no flush. Bump `ROUTE_CACHE_VERSION` when the route, decide or pick question
  changes. `match`, `execute` and `raise` always run.
- **Search cache.** Stores the merged result before the allowlist filter, so
  allowlist changes apply at once. Written only when both searches succeeded. A
  newly pulled extension can take up to a day to show.
- **Result cache.** Opt-in per local recipe with `cacheFor: 30s | 5m | 1h`. No
  built-in recipe sets it. Only a successful run is stored.

Checked live in the larvacean-caches worktree (shadow mode, real Jev):

| Turn | Run | Steps | Time | Result |
|---|---|---|---|---|
| "is 7 a prime number?" | first | `route` ran | 2.1 s | route decision at 0.28, below the cut-off, so llm |
| same | repeat | `route` skipped | 1.2 s | same answer, `reply.cached` true |
| "Is the word 'banana' a fruit? Answer yes or no." | first | `route` and `decide` ran | 2.6 s | decision 0.92, yes 0.91, answered yes |
| same | repeat | `route` and `decide` skipped | 1.2 s | same answer, `reply.cached` true |
| "list the hetzner servers" | first | `match` ran both searches | 3.7 s | |
| same | repeat | `match` served from `searchCache` | 1.2 s | |

The 1.2 s floor is swamp starting and the workflow's own steps. The deterministic
route's cached `pick` (route cache seeded, since Jev gave no deterministic turn
here) was not run with real Jev.

## Step 6c: recipe packs, `recipeIndex` and the sync workflow

This code and workflow have moved to `@puddleworks/recipes`. See
[Recipes move out](#recipes-move-out-issue-49).

The first pack is `@puddleworks/puddlerouter-recipes-github` (private, label
`puddlerouter-recipe`), one workflow per recipe. See the README, "Recipe packs", for the format.

### Live checks of step 0 (closes check 4a)

Published the pack as `2026.10.13.1`, then:

| Check | Result |
|---|---|
| `swamp extension search --label puddlerouter-recipe --collective puddleworks --json` | finds the **private** pack (signed in as a puddleworks member); a plain `search puddlerouter-recipe` finds it too |
| `swamp extension pull` in a fresh repo, then compare the tag | the `puddlerouterRecipe` tag, regex included, is identical to the source file |
| `swamp workflow get <pulled workflow> --json` | sees the pulled workflow with its tags, inputs and step (swamp copies it to `workflows/workflow-<id>.yaml`) |
| `swamp extension list --json` | gives each pack's `version` and `files`, including `workflows/*.yaml`, so sync reads the files and spawns no `workflow get` per recipe |

`swamp extension pull` over an installed pack needs `--yes` when stdin is not a
terminal, so `sync` passes it.

### Decisions

- **The tag names the extension.** A step names a model *definition*
  (`github`), not the extension that holds its type, and `behavior run` needs the
  type. The plan took it from the step; it cannot be, so the tag carries
  `extension` (pack `2026.10.13.2`). The step still gives method, definition and
  fixed inputs.
- **`recipeIndex`** (instance `recipe-index`, 7 days) holds the checked raw
  recipes, the packs and versions, the errors and `syncedAt`. `match` and
  `execute` compile it with the same `parseRecipe` as the local file, against
  the current allowlist, so a shrunk allowlist applies at once.
- **Sync throws only when the registry cannot be searched**, so the old index
  stays. Anything wrong with one pack, workflow or recipe is an entry in
  `errors` and the rest still loads.
- A pack name must pass the allowlist like an extension name, so a stranger's
  pack labelled `puddlerouter-recipe` is never pulled.

### Live hook check (2026-10-13)

With the Jev key in this repo's `typesafe` vault, the turn `open prs in
puddle-works/puddlerouter` went through `hooks/puddlerouter.sh` (shadow mode).
The `reply` data: `route` deterministic, `recipe` `github-open-prs`, no pick,
no search, not cached, confidence 0.92, `elapsedMs` 3148, `action` pass
(`wouldAction` block). The reply was readable about 10 s after the hook was
started.

### Setting up the runtime repo

`match` never pulls, so a runtime repo (the one the hook runs in) answers from
packs only after `swamp workflow run @puddleworks/puddlerouter-recipes-sync`
has run in it once. Re-run it by hand when a pack changes, or run
`swamp serve` for the daily `0 6 * * *` schedule. Sync pulls the pack's
extensions, so it dirties the tracked `extensions/models/upstream_extensions.json`
there; `git checkout` it before a `git pull --ff-only`.

## Merged turns (issue #24)

In the shadow week (13 to 24 October, 341 turns, 325 on the `llm` route), 21
turns were only "merged" or "N is merged" and 11 more started that way and asked
for something else too. Jev routes them `llm` (about 0.77), since they read as
replies to the conversation. What they need from it is the current repo and its
worktrees, which the session's directory gives.

### Decisions

- **Read-only, as a hint.** The issue asked for a write recipe that removes the
  worktree and branch and pulls main. Write recipes wait on #13 (how they are
  gated), and the hook stays in shadow mode until step 5, so this step only
  checks and lists the steps. The answer is a hint in live mode as well: Claude
  still runs the steps, with the facts in front of it.
- **Its own step, before `route`.** The turn shape is fixed, so a regex in
  `_lib/merged.ts` matches it and Jev is not asked. `route`, `decide` and
  `match` are skipped for a matched turn, and `reply` records `recipe: merged`
  and route `deterministic`. A turn that also asks for more ("merged, next")
  does not match; that is the turn-splitting issue (#25). "Merged, clean up the
  worktree(s)" does match, since it asks for the same steps.
- **`context.runModel`, not a subprocess.** The step calls `@swamp/git`
  (`config`, `worktree_list`, `status`, `is_ancestor`) and `@webframp/github`
  (`get_pull_request_context`, `list_prs`) in-process. Both are listed in
  `manifest.yaml` `dependencies`. `@swamp/git` cannot list worktrees, so
  `git_worktrees.ts` adds `worktree_list` to it with `export const extension`.
- **A worktree counts only at the PR's exact head.** GitHub's PR data has no
  head branch name, and a branch name can be reused. A worktree with commits
  after the head is `ahead` and is never offered for removal.
- **A head already on `origin/main` skips the ancestry check.** A PR merged with
  a merge commit has its head on main, so every later branch descends from it.
  Without this check the first live run called such a PR `ahead` because of an
  unrelated newer worktree.

### What `runModel` does

| Behaviour            | Seen                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Result               | `{ok: true, resources: [{name, specName, attributes}]}` or `{ok: false, error: {message}}`; it does not throw                              |
| A missing definition | is created ("Auto-created definition …") and written to `models/@swamp/git/<name>.yaml`, so this repo commits `models/@swamp/git/git.yaml` |
| `arguments`          | can override a definition's global arguments (`repoPath` for `status`)                                                                     |
| Working directory    | the Claude session's, since the hook's swamp inherits it; `@swamp/git`'s default `repoPath` "." is that directory                          |

### Live check (2026-10-24, shadow mode)

Run from the runtime repo with the workflow from the feature worktree. The turns
are test turns, not ones from the shadow log.

| Turn                                                   | Result                                             | Seconds |
| ------------------------------------------------------ | -------------------------------------------------- | ------- |
| "22 is merged", a clean worktree at #22's head         | #22 clean; steps: remove, delete branch, pull main | 2       |
| "merged #22", the same worktree with an untracked file | #22 dirty, no steps                                | 2       |
| "merged"                                               | checked #22, #21 and #19; #22 clean                | 4       |
| "21 merged" (merge commit on main)                     | #21 absent                                         | 3       |
| "18 and 22 merged"                                     | #18 absent, #22 clean                              | 2       |
| "23 is merged" (there is no PR #23)                    | #23 error, the `gh` message                        | 1       |
| "merged, next"                                         | not matched; the usual route                       | 1       |

On an unmatched turn the step adds about 1 second: one regex and the swamp step
itself.

## Showing the user what was added

A hint goes to Claude as `additionalContext`, which the user does not see, and
shadow mode ran in the background, so the user saw nothing in either mode. The
owner asked to see what puddlerouter adds.

### Decisions

- **A `systemMessage` beside every hint.** Live mode shows "puddlerouter added
  this to Claude's context:" and the same text. A block already shows its text
  in place of Claude's reply, so it gets no extra message. A pass shows nothing.
- **Shadow mode waits and shows what live mode would do.** The owner chose this
  over a live-only message, accepting the wait on every routed turn. Shadow mode
  still adds no context and never blocks. `reply.wouldText` (new) holds the text
  live mode would use, since `text` stays empty in shadow mode. A block with no
  text yet (an issue live mode would raise) shows the reason instead.
- **A shadow run that times out is stopped** (`PUDDLEROUTER_TIMEOUT`, default
  15 s), as in live mode, so it is missing from the shadow log. Before this
  change a shadow run always finished in the background.

### Live check (2026-10-26)

The real hook ran "merged." from the runtime repo with the workflow from the
feature worktree. Shadow mode printed only the `systemMessage` (5 s). Live mode
printed `additionalContext` and the same text as a `systemMessage` (6 s).

### Mode in use

`~/.claude/settings.json` has run the hook with `PUDDLEROUTER_MODE=live` since
21 October (from the 22nd every reply has `mode: live`), so step 5's switch has
already been made in practice. Since then almost every turn has passed with
"no route answer", because Jev's key fails (#23, raised by the key check on
23 October): 44 of 50 turns on 21 October, then 36 of 36, 65 of 81 and 4 of 4.
Only turns that need no Jev call (the `merged` step, cached routes) are still
routed.

On 26 October a new key cleared the 401, but the route call then got HTTP 429
`FreeUsageLimitError`: the free tier's allowance was used up. The owner moved
Jev to the paid `jev-1.13` model, and routing works again (a test turn routed
`llm` at 0.98).

The key check had never passed. It listed Jev's models, but OpenCode Zen
answers `GET /v1/models` in the OpenAI shape (`{object: "list", data: [...]}`)
and `@swamp/typesafe-ai` expects `{models: [...]}`, so the check failed even
with a working key. It now makes a small `choice` call, the same call a route
step makes, so it fails exactly when routing would.

## Step 5: live mode

The owner gave the go-ahead on 2026-10-26, once Jev answered again. The hook's
default mode is now `live` (`PUDDLEROUTER_MODE=shadow` still works), so
`~/.claude/settings.json` no longer needs to set it. The workflow's own `mode`
input still defaults to `shadow`, so a run started by hand changes nothing
unless it asks for `live`.

From 13 to 26 October the log has 355 replies. The figures that decided it:

| Measure | Value |
|---|---|
| Shadow week (13 to 16 October) | 173 turns, 94% routed right (see [A week of real turns](#a-week-of-real-turns)) |
| Jev chose `decision` | 7 times, highest confidence 0.61, so never at the 0.7 cut-off |
| Live actions taken | 3 blocks (deterministic answers, 2 of them while testing on 13 October), 2 hints (merged turns) |
| Turns with no route answer | 155, 149 of them from 21 to 24 October while Jev failed (#23) |

**Decision on `decision`** (left for step 5 in [step 2](#step-2-decision-route)):
keep it as it is. No turn has reached the cut-off, so it has never blocked a
turn. It costs nothing extra, because it is one of the three choices in the
same route call.

## A note on every turn

The `systemMessage` added in [Showing the user what was added](#showing-the-user-what-was-added)
never reached the owner: Claude Code's focus mode shows only Claude's final
reply, not hook messages. The hook's output was right (checked by hand on a
`merged` turn); the owner just could not see it.

### Decisions

- **Claude repeats the note.** In live mode the hook's `additionalContext`
  asks Claude to start its reply with a quoted note of what the router did.
  The note is also the `systemMessage`, for views that show it. This is the
  only channel the user sees in focus mode. A hint's text sits inside the
  note, so Claude reads it once.
- **Every typed turn, by the owner's choice:** a pass (reason, Jev's
  confidence, seconds), a hint (reason, seconds and the text), a skip (`/`
  command, `llm:` prefix, only a paste, over 2,000 characters) and a fail-open
  (timed out, or the workflow failed). Empty turns, `!` shell turns and
  messages from the harness (a leading `<`) get none, since nobody typed them.
- **Shadow mode is unchanged.** It never adds context, so it still uses only
  `systemMessage`.

Checked against the runtime repo on 2026-10-26: an `llm` turn noted "sent to
Claude (llm route at 0.98, 3.8 s)", a `merged` turn carried its hint (5.8 s),
and an `llm:` turn noted "not routed (an llm: prefix)" without calling swamp.

## Write recipes: the gate (issue #27)

The `merged` step only gives Claude a hint, and Claude runs the steps. Issue
#27 asked how puddlerouter may make changes itself, starting with merged
turns. The owner decided on 2026-10-26.

Orca removes a PR's worktree when the PR merges, so for orca work a merged turn
nearly always comes back `absent`, not `clean`. What is left to do then is the
remote branch, any local branch, and pulling main. A gate that acted on `clean`
only would hardly ever run.

### Decisions

1. **The gate: act on `absent` and `clean`, after one confirmation.** A merged
   turn shows the plan and asks for a yes (a block, so the user sees it in place
   of Claude's reply). The next turn in the same session, if it is only a yes
   ("yes", "y", "go"), runs the plan, and the result is shown the same way. Any
   other turn drops the plan, and it is routed as usual. A plan is also dropped
   after 10 minutes. `primary`, `dirty`, `locked`, `ahead`, `open`, `closed` and
   `error` still get a hint only, as now. Confirmation is "for now": acting
   without it is a later decision for the owner.
2. **Shadow mode** shows the plan, never asks for a yes, and runs nothing. No
   separate shadow period is needed in live mode, since nothing runs until the
   user says yes.
3. **Re-check before acting.** The yes turn checks every step again before it
   runs it: the PR is still merged, a `clean` worktree is still at the PR's head
   with no changes and is not locked, and every branch to delete still points at
   the PR's head or at a commit on `origin/main`. A step that fails its check is
   skipped and reported. The steps after it still run if they don't depend on
   it.
4. **The remote branch.** It is deleted only if it still points at the PR's
   head, and with `--force-with-lease`, so a push in between makes the delete
   fail rather than lose commits. A branch GitHub already deleted is reported
   ("already deleted on GitHub"), not treated as a failure.
5. **Running the git writes.** `@swamp/git` has `remove_worktree` (refuses the
   primary checkout and dirty worktrees, and does nothing if it is already gone),
   `pull` (with `ffOnly`) and `remote_ref` (`git ls-remote`). It has no branch
   delete, so `git_worktrees.ts`'s extension adds `branch_delete` (local,
   `git branch -d`) and `remote_branch_delete` (`git push --force-with-lease`
   with the expected SHA). main is pulled with `ffOnly`, and only when the main
   checkout is on main and clean.
6. **Which write recipe comes next** (pull checkouts or start worktree, from
   #13) is not decided yet. #13 stays open for it.

The recipe itself is built in #24.

These decisions still stand, but they no longer live here. See the next
section.

## Where write recipes go

On 2026-10-26 the owner decided that puddlerouter only routes turns. It does
not make changes itself. Building the merged cleanup inside the router (#24)
was the wrong step. #24 and #13 are closed.

### Decisions

1. **A change is its own extension.** Something puddlerouter should do, such as
   the merged cleanup, pulling checkouts or starting a worktree, is raised as a
   request in Capture (for work with no repo yet, or raised through
   puddlerouter) or as an issue in the repo it belongs to. It is built as its own
   swamp extension. A recipe in front of it lets puddlerouter call it.
2. **The gate above is general.** Asking once, the 10-minute expiry, the same
   session and shadow mode running nothing now apply to any write recipe, in
   `@puddleworks/recipes`. Checking each step
   again before it runs is the extension's job, not the engine's.
3. **Read or write comes from what was agreed.** A recipe does not mark itself
   read-only. The engine takes `effects` from the outcome specification agreed
   in Capture (puddle-works/puddleworks-capture#24). An extension with no
   `effects` counts as `write`.
4. **The `merged` step moves out.** `_lib/merged.ts` (the verdicts) and the
   `worktree_list` extension in `git_worktrees.ts` are cleanup logic. They stay,
   and keep giving today's hint, until the cleanup extension exists. Then the
   step becomes a recipe that calls it, and both files are removed.

## Recipes move out (issue #49)

On 2026-11-04 the router stopped holding recipes. Matching, running, packs, the
result cache and the sync are all in `@puddleworks/recipes`. The router keeps
`load`, `recall`, `merged`, `search`, `reply` and the extension hint, and the
workflow calls the `recipes` instance for `confirm`, `match` and `execute`.

### Decisions

1. **The owner names the reads.** A recipe no longer marks itself read-only.
   Effects come from the extension's registry labels, and no label counts as a
   write. `@webframp/github` has no label, so "open prs in …" would ask each
   time. The owner chose a `reads:` key in their own `puddlerouter.yaml`, naming
   exact methods. Those run at once, a pack can't set it, and anything unlisted
   still asks.
2. **The daily sync starts as the hook exits.** Started at the top of the hook,
   it held the `recipes` lock while the turn's workflow waited for it. A first
   sync took 14 s, and the turn gave up at 15 s and went to Claude.
3. **A skipped typed turn drops a plan, in the background.** It isn't a yes, and
   only the next turn may confirm. `!` turns, messages from the harness and empty
   turns are not replies and leave a plan alone.
4. **A sync pulls a pack again when a fresh checkout lacks its files.** The
   install list is committed and the pulled files are not, so a new clone saw the
   pack as current, skipped the pull and could not read its recipes.

### Live check (2026-11-04, real hook, live mode)

Run in a worktree with the route seeded, because it has no Jev key.

| Turn | Result |
| --- | --- |
| "open prs in puddle-works/puddlerouter", no index and no pack files | passes in 3 s, and the sync starts after it |
| The same turn, after the sync | block, "No open pull requests.", from the pack's `github-open-prs` recipe via `reads:` (5 s) |
| A recipe on a method not in `reads:` | block with the plan: asks before running |
| `yes` | block with the method's answer; the other steps are skipped |
| A second `yes` | routed as usual: the plan is used |
| `no thanks` after a plan | routed as usual: the plan is dropped |
| `/review`, then `yes` after a plan | the `yes` goes to Claude: the skipped turn dropped the plan |
| Shadow mode | passes, with "would ask" in the reply; no plan kept |
| No session id | passes: the recipe can't keep a plan, so nothing runs |
| No `recipes` instance | the hook passes: `match` fails and `search` runs |

A repeat sync takes about 9 s, and a first one with packs to pull 12 to 17 s.

## Phrases and recipes before Jev (issues #52 and #53)

On 2026-11-05 two steps moved ahead of `route`, and the workflow order became
`load`, `alwaysLlm`, `recall`, `confirm`, `merged`, `match`, `route`, `decide`,
`search`, `pick`, `execute`, `raise`, `reply`. The sections above describe the
old order, where `match` ran only on a turn Jev had already called
`deterministic`.

### Decisions

1. **The owner lists phrases that always go to Claude.** Some turns must reach
   Claude however they read, such as loading a handover doc. `alwaysLlm:` in
   `puddlerouter.yaml` holds the patterns. A hit skips everything up to `reply`,
   including a cached route and a matching recipe, and `reply` records the turn
   as `llm` with the reason `not routed (an always-LLM phrase)`.
2. **`capture:` and a withheld turn come first.** A `capture:` turn matching the
   list is still logged, because the owner asked for that. A turn that looks like
   it holds a secret is never tested against the list.
3. **A listed phrase is never a yes.** The `confirm` step gets a fixed text on a
   hit, so a plan from the last turn is dropped.
4. **A recipe match no longer needs Jev.** Since `@puddleworks/recipes`
   `2026.11.05.1` a pattern must match the whole turn and a catch-all is refused,
   so a match is safe to act on. `route`, `decide` and `search` are skipped on a
   match. A failed `match` step leaves its outputs absent and the turn routes as
   before. `reply` reports these turns as `deterministic`, and a skipped route
   reports no confidence rather than 0.
5. **Splitting a turn stays out.** A turn holding a recipe's phrase and something
   else doesn't match, and goes to Jev as today. That is issue #25.

### Checks before going live

`match` on a turn with no recipe took 18 ms in a worktree run, and 20, 28 and
13 ms in a repo with a synced recipe index.

Turns run through today's patterns (`github-open-prs`, `swamp-extension-checker-licence`,
`git-status`, `git-log` and `git-branch`):

| Sample | Turns | Match a recipe |
| --- | --- | --- |
| `docs/route-eval/turns.yaml` | 36 | 0 |
| Real turns in one repo's log | 253 (216 distinct) | 1 distinct: "open prs in puddle-works/puddlerouter", `github-open-prs` |

The log's replies show that recipe had already answered at least twice, so the
sample shows no turn clearly changing route. Stored turns and replies aren't
paired one to one, so this is not proof for every turn.

### Shadow runs (real workflow, 2026-11-05)

| Turn | Steps that ran | Result |
| --- | --- | --- |
| "load the handover doc at /tmp/x.md" | `load`, `alwaysLlm`, `recall`, `reply` | `llm`, no confidence, `shadow: not routed (an always-LLM phrase)` (1251 ms) |
| "load the handover doc now", also matching a local recipe | the same | the same; the recipe did not run (1243 ms) |
| "git status" | `match` and `execute` ran, `route` skipped | `deterministic`, `git-status`, would block (3844 ms) |
| "capture: load the handover doc at /tmp/x.md" | `alwaysLlm` and `match` skipped, `search` ran | `capture`, `shadow: capture: prefix, would log a request` (1212 ms) |
| "my password = hunter2hunter2" | `alwaysLlm`, `merged`, `match` and `route` skipped | `shadow: no route answer` (1188 ms) |
| "refactor the reply method so it reads better" | `match` found nothing, `route` failed (the worktree has no Jev key) | `shadow: no route answer` (1311 ms) |

The last row means a miss followed by a real Jev answer was not run here. Unit
and workflow tests cover it.

## Other agents: Codex, OpenCode and Pi (issue #15)

Read from each agent's own docs and source on 2026-11-09 (Codex
`rust-v0.167.0`, OpenCode `v1.19.5` and its V2 plugin docs on `dev`, Pi
`v1.5.0`). Nothing was run against a real agent.

The adapter has to hand the workflow the typed turn and, in live mode, either
stop the turn and show an answer (`block`) or add text to the model's context
(`hint`). All three agents have a hook that runs before the model replies, so
none needs a wrapper around its binary.

| Agent | Pre-turn hook | Gets the full prompt | Inject (`hint`) | Stop the turn (`block`) | Minimum adapter |
|---|---|---|---|---|---|
| Codex | `UserPromptSubmit` command hook, in `~/.codex/hooks.json` or `<repo>/.codex/hooks.json` | yes (`prompt`, plus `session_id`) | yes (`hookSpecificOutput.additionalContext`) | yes (`{"decision":"block","reason":…}`) | `hooks/puddlerouter.sh` itself, registered for `UserPromptSubmit` |
| OpenCode | V1 plugin `chat.message`; V2 `ctx.session.hook("prompt")` | yes (the message parts) | yes (add a part, or a system transform) | no | a plugin that runs the workflow and adds the hint |
| Pi | extension `input` event, in `~/.pi/agent/extensions/` or `.pi/extensions/` | yes (`event.text`, raw, before skill expansion) | yes (`before_agent_start` returns a message) | yes (`{action: "handled"}` skips the agent; `ctx.ui.notify` shows the answer) | an extension that runs the workflow |

**Codex uses Claude Code's contract.** The input has `prompt` and
`session_id`, and the output takes the same `decision`/`reason`,
`hookSpecificOutput.additionalContext` and `systemMessage` that
`hooks/puddlerouter.sh` already writes. Hooks are on by default. A project's
hooks run only once the project is trusted, and each hook has to be reviewed
in `/hooks` before it runs, and again after it changes. Two things in the
script are Claude-specific: its harness-message skip rules (a leading `<`,
`<pasted_content>`) and the word "Claude" in its notes.

**OpenCode can't stop a turn.** A `chat.message` hook can change the message,
but throwing from it or returning `noReply` doesn't stop the reply. Requests
to allow that were closed as not planned (anomalyco/opencode#26022,
anomalyco/opencode#30434). A `block` can only become a hint such as "reply
with exactly this answer", which still costs a model call. OpenCode 2 replaces
`chat.message` with `ctx.session.hook("prompt")` and V1 plugins don't run
there, so a plugin would need writing twice, or once against V2 after it is
released.

**Pi can do everything the Claude hook does.** `input` sees the raw text and
can answer it without the model; `before_agent_start` can add a message. Pi
extensions are TypeScript and can run a subprocess, so the extension would run
the workflow the same way the hook script does: a temp file for the turn, and
only its path passed to swamp.

**Proposed, not yet agreed.** Use each agent's own hook: Codex reuses the hook
script, Pi gets an extension, and OpenCode gets a plugin that can only hint.
Whether to port before more live data, and whether the adapters live here or
in their own repo, are still open (see the issue).

## Splitting a turn: the first-piece log (issue #25)

#25 asked how often a turn has a mechanical first part followed by something
only Claude can do, such as "merged, next". This step only logs it.

### Decisions

- **Only the first piece is tried, and without Jev.** The `split` step cuts the
  turn at `,`, ` then `, `. ` and ` - `. For two or more pieces it checks the
  first against the `merged` phrasing (the regex only; no PR is checked), and
  otherwise asks the `recipes` instance's `match` through `runModel`, as
  `merged` calls `@swamp/git`. No recipe runs and no piece goes to Jev, so a
  split turn costs no extra Jev call. In the 36 eval turns these separators cut
  3 turns that aren't two requests (for example "is 'utilise' plain English,
  yes or no?"), so a per-piece route would mostly measure bad cuts.
- **Its own resource, not the reply.** `reply` already takes 30 arguments, the
  most the registry lists for one method; one more and swamp-club drops the
  extension's whole listing. So `split` stores everything in a `split`
  resource and no other step reads it: a test fails if one does. That also
  means it can't change what a turn does.
- **Logged in both modes.** The hook runs in live mode, so a shadow-only log
  would see few turns. Nothing acts on it in either.
- **Off the reply path (2026.11.10.3).** At first `split` was a step of the
  router workflow, after `match`. The hook waits for the whole workflow, and
  swamp started `reply` only once `split` was done, though `reply` doesn't read
  it: with a 3 s sleep put in `split`, the hook waited 6.2 s instead of about
  2. So `split` now reads a copy of the turn file and runs alone in
  `@puddleworks/puddlerouter-split`, which the hook starts in the background as
  it exits, as it starts the daily recipes sync. It cleans the turn as `load`
  does and stores the turn's `sourceRef`, so the README joins it to the reply.
  Its `match` call rewrites the recipes instance's `match` data; nothing reads
  that data outside a run. On the one turn a day that also starts the recipes
  sync, the two wait on the recipes lock, and a first piece may be logged as
  `none` with an error.
- **Skipped** for an empty, withheld or `capture:` turn and a phrase on the
  `alwaysLlm` list. A failed recipe call is stored in `error` and the first
  piece counts as `none`.

### Shadow runs (real workflow, this repo, 2026-11-10)

| Turn | Pieces | First piece | `firstKind` |
|---|---|---|---|
| "merged, next" | 2 | "merged" | `merged` |
| "git status, then fix the failing test" | 2 | "git status" | `recipe` (`git-status`) |
| "12 done, run the handover skill" | 2 | "12 done" | `none` |
| "refactor the reply method so it reads better" | 1 | | not split |

Each run took 1.8 to 2.2 s; `route` failed there for want of a Jev key, so the
figures leave out Jev. The README queries under "Read the shadow log" gave the
rows above and `{"turns":4,"split":3,"first":{"merged":1,"none":1,"recipe":1},"recipes":{"git-status":1},"failed":0}`.

### Off the reply path (real hook, this repo, 2026-11-10)

The real hook in shadow mode, the same five turns on each, 8 s apart so
nothing waits on a lock, after one warm-up turn:

| Code | Hook time per turn (ms) | Median |
|---|---|---|
| main, `split` in the router workflow | 3011, 2929, 3060, 3055, 3072 | 3055 |
| 2026.11.10.3, `split` in the background | 2996, 2949, 3023, 2981, 2927 | 2981 |

About 75 ms less per turn, the time `split` took on its own. Four turns sent
back to back took 2.8 to 3.1 s each, and all four `split` records were stored
with no error. The hook's own copy of the turn and `split`'s copy were both
gone afterwards.

**Next:** after a week, count the split turns whose first piece hits `merged`
or a recipe while the whole turn went to Claude, then decide whether to build
the live version.


## Commit messages and pull requests (issue #20)

#20 asked for a second and third use of the router's yes/no check: Jev advises
on a commit message at `git commit` and on a pull request's title and
description when it opens or is edited. Mark decided how on 14 December
(RH1 to RH5, recorded in ADR 0003): both checks live in this repo, the PR check
reads the organisation secret `TYPESAFE_API_KEY`, a confident "no" only warns,
the labelled examples and tests are written now and Jev is scored before
go-live, and the release is 2026.12.14.1.

### Decisions

- **Warn only, everywhere (RH3a).** `hooks/commit-msg` always exits 0: code
  checks and Jev's answer print as `commit-check: …` lines on stderr and the
  commit goes through. The GitHub workflow
  `.github/workflows/pr-check.yml` posts the warnings as one PR comment and
  its job can never block the PR. A "no" at 0.8 confidence or above warns;
  anything less says nothing. This is the same `answerCutoff` the router's
  `decide` step uses, but the reply only ever warns.
- **Fail open, everywhere.** The hook follows the chat hook's pattern: a
  deadline kills a stuck `swamp`, any error is quiet, exit 0. In the PR
  workflow each judge step has `allowFailure: true` and the reply step runs
  `always`, so a judge with no key (a 401), a timeout or a crash leaves the
  code checks' warnings and nothing else. Verified live: a run with a wrong
  key stored the code-check warnings with no error surfaced.
- **The same question, byte for byte.** `commitQuestion` composes
  `is this a good commit message: 'X'?` and `prTitleQuestion` /
  `prDescriptionQuestion` the PR equivalents; all three feed
  `decisionAnswer`, the same `noul` call with the same instructions, `yes`
  and `no` as the router's `decide` step. Tests fail if those strings drift
  from `workflow-puddlerouter.yaml`. The state Jev sees is the composed
  question, as for a chat turn.
- **Code checks before Jev.** `commitLoad` and `prLoad` check plain rules
  without a key: an empty subject, title or description; a subject or title
  over 72 characters; a trailing full stop on the subject. A text over 2,000
  characters sets `judgeable: false`, so Jev is skipped and only the code
  checks warn, matching the chat hook's turn cap. `judgeable: false` also
  guards the judge steps in CEL, and a guarded judge leaves no output the
  reply could read (the reply step checks `has(steps.…)`).
- **No turn text in inputs (RH2a).** The hook passes the commit-message file
  git gives it; the PR workflow writes the title and body to temp files. Only
  paths go into `--input`, never text, as for chat turns. The PR workflow
  signs in to swamp with the repo secrets `SWAMP_API_KEY` and
  `SWAMP_SIGNIN_TOKEN`, the same two the publish dry run uses — CI proved
  this on PR #69's first run, where `swamp extension install` failed without
  them. It takes the Jev key from the organisation secret
  `TYPESAFE_API_KEY`, puts it in the repo's swamp vault as
  `typesafe TYPESAFE_API_KEY`, and the judges run
  without it if it is missing — the comment then holds the code checks only.
  The secret's existence is unverified from here (the GitHub API answers
  403); Mark adds it if it is absent.
- **Workflows of the extension.** `@puddleworks/puddlerouter-commit-check`
  and `@puddleworks/puddlerouter-pr-check` ship with the extension, named
  after it, tagged `maxReruns: 3` and `maxWallClock: 1m`. Both store their
  reply in the step named `reply`, and the hook and the CI read
  `swamp workflow history outputs` keyed by **step name** (`.reply`), not
  resource name — found by running the real workflow, not the fake swamp.
- **Eval sets (RH4a).** `docs/route-eval/commit-subjects.yaml`,
  `pr-titles.yaml` and `pr-descriptions.yaml` hold ten labelled examples
  each, five yes and five no, in the shape `puddlerouter-decision-eval`
  already scores (issue #53's set):

  ```sh
  swamp workflow run puddlerouter-decision-eval \
    --input-file docs/route-eval/commit-subjects.yaml
  ```

  Go-live needs 0.8 or better on each; that scoring needs a Jev key and is
  Mark's, or a keyed thread's, to run.

### End to end (real swamp, this repo)

No Jev key works in this sandbox, so every live run below also proves the
fail-open path; the warn-on-"no" and silent-on-"yes" replies are covered by
the tests' fake Jev, and Mark's pre-go-live scoring (RH4a) is the live proof.

| Check | Run | Result |
|---|---|---|
| commit-check workflow, no key | a subject Jev never sees | judge failed `secret_reference_unavailable` as `allowFailure`; run succeeded; reply warned with the code checks only |
| pr-check workflow, empty description | vague title, no description | `descriptionJudgeable: false` guard skipped `judgeDescription`; reply warned on the empty description |
| pr-check workflow, wrong key | a vault key that answers 401 | both judges failed `allowFailure`; reply carried the code checks only, no error surfaced |
| commit-msg hook | `bash hooks/commit-msg <file>`, real swamp | printed `commit-check: the subject ends with a full stop`; exit 0 |
| commit-msg hook, good subject | as above | no output; exit 0 |

The one gap: proving git itself calls the hook under
`core.hooksPath` was blocked by the sandbox's guardrail
(`overriding core.hooksPath skips git hooks, like --no-verify`), and the rule
is to stop, not to retry another way. Everything but git's own plumbing is
verified above, so what remains unproven is only that git invokes
`hooks/commit-msg` with the message file as `$1`.

### Publish

2026.12.14.1 (RH5a) adds `commit_check.ts` to the manifest's models, both
workflows to its workflows list, and an `upgrades` entry recording the
feature and the missing-secret limit. CI's publish job on the PR for this
step is expected to fail until the review report for 2026.12.14.1 exists
(review reports are bound to the version's content hash and are committed
with the version they review, as #67 did); that report is part of Mark's
release flow, not this PR. If the release slips past 14 December, Mark
re-dates the version at publish.
