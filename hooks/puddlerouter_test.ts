/**
 * Tests for the UserPromptSubmit hook, run against a fake `swamp`.
 *
 * Each test feeds the hook the JSON Claude Code sends on stdin. The fake
 * swamp records its arguments and the turn file's text, then answers as told
 * by FAKE_SWAMP_REPLY (a reply action), FAKE_SWAMP_WOULD and
 * FAKE_SWAMP_WOULD_TEXT (what live mode would do, for shadow mode),
 * FAKE_SWAMP_REASON, FAKE_SWAMP_CONFIDENCE, FAKE_SWAMP_FAIL or
 * FAKE_SWAMP_HANG.
 *
 * Run with: make test
 */
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";

const HOOK = new URL("./puddlerouter.sh", import.meta.url).pathname;

const FAKE_SWAMP = `#!/usr/bin/env bash
log="$FAKE_SWAMP_LOG"
printf '%s\\n' "$*" >> "$log.args"
for arg in "$@"; do
  case "$arg" in turnFile=*) cat "\${arg#turnFile=}" > "$log.turn" ;; esac
done
[ -n "\${FAKE_SWAMP_HANG:-}" ] && sleep 30
case "$*" in *recipes-sync*) [ -n "\${FAKE_SWAMP_SYNC_HANG:-}" ] && sleep 30 ;; esac
case "$*" in *puddlerouter-split*)
  for arg in "$@"; do
    case "$arg" in turnFile=*) cat "\${arg#turnFile=}" > "$log.split" ;; esac
  done
  [ -n "\${FAKE_SWAMP_SPLIT_HANG:-}" ] && sleep 30
  exit 0 ;;
esac
[ -n "\${FAKE_SWAMP_FAIL:-}" ] && { echo boom >&2; exit 1; }
case "$1 $2" in
  "workflow run") echo '{"id":"run-1","status":"succeeded"}' ;;
  "workflow history")
    jq -n --arg a "$FAKE_SWAMP_REPLY" --arg t "$FAKE_SWAMP_TEXT" \\
      --arg w "\${FAKE_SWAMP_WOULD:-$FAKE_SWAMP_REPLY}" \\
      --arg wt "\${FAKE_SWAMP_WOULD_TEXT-$FAKE_SWAMP_TEXT}" \\
      --arg r "\${FAKE_SWAMP_REASON:-}" \\
      --argjson c "\${FAKE_SWAMP_CONFIDENCE:-null}" \\
      '{reply: {action: $a, text: $t, wouldAction: $w, wouldText: $wt,
                reason: $r, confidence: $c}}' ;;
esac
`;

interface HookRun {
  code: number;
  stdout: string;
  stderr: string;
  /** One line per swamp call. */
  calls: string[];
  /** The turn file's text as swamp saw it, if it was called. */
  turn?: string;
  /** Milliseconds the hook took to exit. */
  ms: number;
}

async function waitFor(path: string, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      await Deno.stat(path);
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  return false;
}

async function runHook(
  prompt: string | null,
  env: Record<string, string> = {},
  opts: { waitForSwamp?: boolean; waitForCall?: boolean; stdin?: string } =
    {},
): Promise<HookRun> {
  const dir = await Deno.makeTempDir({ prefix: "puddlerouter-hook-test" });
  try {
    const fake = `${dir}/swamp`;
    await Deno.writeTextFile(fake, FAKE_SWAMP);
    await Deno.chmod(fake, 0o755);
    const log = `${dir}/log`;
    const stdin = opts.stdin ?? JSON.stringify({
      session_id: "abc123",
      transcript_path: "/tmp/t.jsonl",
      cwd: "/tmp",
      permission_mode: "default",
      hook_event_name: "UserPromptSubmit",
      prompt,
    });
    const started = Date.now();
    const child = new Deno.Command("bash", {
      args: [HOOK],
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
      env: {
        PUDDLEROUTER_SWAMP: fake,
        PUDDLEROUTER_REPO: dir,
        FAKE_SWAMP_LOG: log,
        FAKE_SWAMP_REPLY: "pass",
        FAKE_SWAMP_TEXT: "",
        TMPDIR: dir,
        PUDDLEROUTER_KEY_CHECK: "off",
        PUDDLEROUTER_RECIPES_SYNC: "off",
        PUDDLEROUTER_SPLIT: "off",
        // Most tests check shadow mode; the default is live (step 5).
        PUDDLEROUTER_MODE: "shadow",
        ...env,
      },
    }).spawn();
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(stdin));
    await writer.close();
    const out = await child.output();
    const ms = Date.now() - started;
    if (opts.waitForSwamp) await waitFor(`${log}.turn`, 3000);
    if (opts.waitForCall) await waitFor(`${log}.args`, 3000);
    // Let a detached run finish removing its turn file.
    await new Promise((r) => setTimeout(r, 200));
    const read = async (p: string) => {
      try {
        return await Deno.readTextFile(p);
      } catch {
        return undefined;
      }
    };
    const args = await read(`${log}.args`);
    return {
      code: out.code,
      stdout: new TextDecoder().decode(out.stdout),
      stderr: new TextDecoder().decode(out.stderr),
      calls: args ? args.trim().split("\n") : [],
      turn: await read(`${log}.turn`),
      ms,
    };
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

/** What live mode asks Claude to do with its note. */
const RELAY =
  "puddlerouter: the user's view does not show hook messages, so start your reply with this note exactly as written, then answer as normal:";

/** The note live mode shows the user, from its JSON output. */
function liveNote(run: HookRun): { note: string; context: string } {
  assertEquals(run.code, 0);
  const out = JSON.parse(run.stdout);
  assertEquals(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  const context: string = out.hookSpecificOutput.additionalContext;
  const quoted = (out.systemMessage as string).split("\n")
    .map((l) => l === "" ? ">" : `> ${l}`).join("\n");
  assertEquals(context, `${RELAY}\n\n${quoted}`);
  return { note: out.systemMessage, context };
}

function assertSilentPass(run: HookRun) {
  assertEquals(run.code, 0);
  assertEquals(run.stdout, "");
}

/** Text as Claude Code marks a paste in the prompt. */
function pasted(text: string, id = "ab12"): string {
  return `<pasted_content id="${id}">\n${text}\n</pasted_content id="${id}">`;
}

for (
  const [what, prompt, env] of [
    ["a slash command", "/review", {}],
    ["an llm: prefix", "LLM: list the open PRs", {}],
    ["a tagged message from the harness", "<task-notification>done", {}],
    ["a prompt that is only pasted text", `\n\n${pasted("## Continue")}\n`, {}],
    [
      "a tagged message after pasted text",
      `${pasted("notes")}\n<task-notification>done`,
      {},
    ],
    [
      "typed text over 2,000 characters beside a paste",
      `${pasted("notes")}\n${"a".repeat(2001)}`,
      {},
    ],
    ["a bash-mode prompt", "! ls", {}],
    ["an empty prompt", "   \n ", {}],
    ["a prompt over 2,000 characters", "a".repeat(2001), {}],
    ["anything when PUDDLEROUTER=off", "list the open PRs", {
      PUDDLEROUTER: "off",
    }],
  ] as Array<[string, string, Record<string, string>]>
) {
  Deno.test(`skips ${what} without calling swamp`, async () => {
    const run = await runHook(prompt, env);
    assertSilentPass(run);
    assertEquals(run.calls, []);
  });
}

Deno.test("does not count surrounding whitespace towards the limit", async () => {
  const run = await runHook(`  ${"a".repeat(2000)}  \n`, {}, {
    waitForSwamp: true,
  });
  assertSilentPass(run);
  assertEquals(run.calls.length, 2);
});

Deno.test("runs a turn that starts with pasted text", async () => {
  const prompt = `\n\n${
    pasted("fix stuff")
  }\n\nis this a good commit message?\n`;
  const run = await runHook(prompt, {}, { waitForSwamp: true });
  assertSilentPass(run);
  assertEquals(run.calls.length, 2);
  assertEquals(
    run.turn,
    `${pasted("fix stuff")}\n\nis this a good commit message?`,
  );
});

Deno.test("does not count pasted text towards the limit", async () => {
  const prompt = `is this a good summary? ${pasted("a".repeat(5000))}`;
  const run = await runHook(prompt, {}, { waitForSwamp: true });
  assertSilentPass(run);
  assertEquals(run.calls.length, 2);
  assertEquals(run.turn, prompt);
});

Deno.test("live mode is the default (step 5)", async () => {
  const run = await runHook("list the open PRs", { PUDDLEROUTER_MODE: "" }, {
    waitForSwamp: true,
  });
  assertMatch(run.calls[0], / --input mode=live /);
});

Deno.test("shadow mode runs the workflow with only the turn file's path", async () => {
  const prompt = "  is 'fix stuff' a good commit message? ${{ env.HOME }}\n";
  const run = await runHook(prompt, {}, { waitForSwamp: true });
  assertSilentPass(run);
  assertEquals(run.calls.length, 2);
  const call = run.calls[0];
  assertMatch(
    call,
    /^workflow run @puddleworks\/puddlerouter --repo-dir \S+ --input turnFile=\/\S+ --input mode=shadow --input hookStartedAt=\d{13} --input repoDir=\S+ --input sessionId=abc123 --json$/,
  );
  assert(
    !call.includes("fix stuff"),
    "the prompt text must not be an argument",
  );
  assertEquals(
    run.turn,
    "is 'fix stuff' a good commit message? ${{ env.HOME }}",
  );
});

Deno.test("shadow mode fails open when swamp hangs past the timeout", async () => {
  const run = await runHook("list the open PRs", {
    PUDDLEROUTER_TIMEOUT: "1",
    FAKE_SWAMP_HANG: "1",
  });
  assertSilentPass(run);
  assert(run.ms < 4000, `took ${run.ms} ms`);
});

Deno.test("shadow mode never blocks, but tells the user what live mode would answer", async () => {
  const run = await runHook("is this ok?", {
    FAKE_SWAMP_REPLY: "pass",
    FAKE_SWAMP_TEXT: "",
    FAKE_SWAMP_WOULD: "block",
    FAKE_SWAMP_WOULD_TEXT: "Jev: no (96% sure).",
  });
  assertEquals(run.code, 0);
  assertEquals(JSON.parse(run.stdout), {
    systemMessage:
      "puddlerouter (shadow mode) would answer this without Claude:\n\nJev: no (96% sure).",
  });
});

Deno.test("shadow mode adds no context, but shows the user the hint live mode would add", async () => {
  const run = await runHook("merged", {
    FAKE_SWAMP_REPLY: "pass",
    FAKE_SWAMP_TEXT: "",
    FAKE_SWAMP_WOULD: "hint",
    FAKE_SWAMP_WOULD_TEXT: "No worktree is at #26's head.",
  });
  assertEquals(run.code, 0);
  assertEquals(JSON.parse(run.stdout), {
    systemMessage:
      "puddlerouter (shadow mode) would add this to Claude's context:\n\nNo worktree is at #26's head.",
  });
});

Deno.test("shadow mode gives the reason when live mode would block with no text yet", async () => {
  const run = await runHook("list the hetzner servers", {
    FAKE_SWAMP_REPLY: "pass",
    FAKE_SWAMP_TEXT: "",
    FAKE_SWAMP_WOULD: "block",
    FAKE_SWAMP_WOULD_TEXT: "",
    FAKE_SWAMP_REASON: "shadow: no extension found, would log a request",
  });
  assertEquals(JSON.parse(run.stdout), {
    systemMessage:
      "puddlerouter (shadow mode) would answer this without Claude (no extension found, would log a request).",
  });
});

Deno.test("shadow mode prints nothing when live mode would pass", async () => {
  const run = await runHook("refactor the reply method", {
    FAKE_SWAMP_REPLY: "pass",
  });
  assertSilentPass(run);
});

Deno.test("an @ mention reaches swamp as file text, not as an @ argument", async () => {
  const run = await runHook("@/etc/hosts explain this", {}, {
    waitForSwamp: true,
  });
  assertSilentPass(run);
  assert(!run.calls[0].includes("=@"), run.calls[0]);
  assertEquals(run.turn, "@/etc/hosts explain this");
});

Deno.test("the turn file is removed after the run", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await runHook("list the open PRs", { TMPDIR: dir }, { waitForSwamp: true });
    const left = [...Deno.readDirSync(dir)].map((e) => e.name);
    assertEquals(left, []);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("live mode turns a block reply into a block decision", async () => {
  const run = await runHook("is this ok?", {
    PUDDLEROUTER_MODE: "live",
    FAKE_SWAMP_REPLY: "block",
    FAKE_SWAMP_TEXT: 'No: "fix stuff" says nothing.',
  });
  assertEquals(run.code, 0);
  assertEquals(JSON.parse(run.stdout), {
    decision: "block",
    reason: 'No: "fix stuff" says nothing.',
  });
  assertEquals(run.calls.length, 2);
  assertMatch(
    run.calls[0],
    / --input mode=live --input hookStartedAt=\d{13} --input repoDir=\S+ --input sessionId=abc123 --json$/,
  );
  assertEquals(
    run.calls[1],
    `workflow history outputs run-1 --repo-dir ${
      run.calls[0].split(" ")[4]
    } --json`,
  );
});

// Live mode asks Claude to start its reply with a note of what the router
// did, because the user's view may not show hook messages (focus mode).
Deno.test("live mode adds a hint and has Claude show it to the user", async () => {
  const run = await runHook("merged", {
    PUDDLEROUTER_MODE: "live",
    FAKE_SWAMP_REPLY: "hint",
    FAKE_SWAMP_TEXT: "No worktree is at the head of #30.\n\nNothing to do.",
    FAKE_SWAMP_REASON: "merged: no worktree at a merged head",
  });
  const { note } = liveNote(run);
  assertMatch(
    note,
    /^puddlerouter added this to Claude's context \(merged: no worktree at a merged head, \d+\.\d s\):\n\nNo worktree is at the head of #30\.\n\nNothing to do\.$/,
  );
});

Deno.test("live mode notes a pass reply with its reason and confidence", async () => {
  const run = await runHook("refactor the reply method", {
    PUDDLEROUTER_MODE: "live",
    FAKE_SWAMP_REPLY: "pass",
    FAKE_SWAMP_REASON: "llm route",
    FAKE_SWAMP_CONFIDENCE: "0.98",
  });
  assertMatch(
    liveNote(run).note,
    /^puddlerouter: sent to Claude \(llm route at 0\.98, \d+\.\d s\)$/,
  );
});

Deno.test("live mode notes a pass reply without a confidence", async () => {
  const run = await runHook("refactor the reply method", {
    PUDDLEROUTER_MODE: "live",
    FAKE_SWAMP_REPLY: "pass",
    FAKE_SWAMP_REASON: "no route answer",
  });
  assertMatch(
    liveNote(run).note,
    /^puddlerouter: sent to Claude \(no route answer, \d+\.\d s\)$/,
  );
});

Deno.test("live mode notes an always-LLM phrase like an llm: prefix", async () => {
  const run = await runHook("load the handover doc at /tmp/x.md", {
    PUDDLEROUTER_MODE: "live",
    FAKE_SWAMP_REPLY: "pass",
    FAKE_SWAMP_REASON: "not routed (an always-LLM phrase)",
  });
  assertEquals(
    liveNote(run).note,
    "puddlerouter: not routed (an always-LLM phrase)",
  );
});

Deno.test("live mode fails open with a note when swamp fails", async () => {
  const run = await runHook("is this ok?", {
    PUDDLEROUTER_MODE: "live",
    FAKE_SWAMP_FAIL: "1",
  });
  assertEquals(
    liveNote(run).note,
    "puddlerouter: the workflow failed, so this went to Claude as normal",
  );
  assertEquals(run.stderr, "");
});

Deno.test("live mode fails open with a note when swamp hangs past the timeout", async () => {
  const run = await runHook("is this ok?", {
    PUDDLEROUTER_MODE: "live",
    PUDDLEROUTER_TIMEOUT: "1",
    FAKE_SWAMP_HANG: "1",
  });
  assertEquals(
    liveNote(run).note,
    "puddlerouter: no answer within 1 s, so this went to Claude as normal",
  );
  assert(run.ms < 4000, `took ${run.ms} ms`);
});

// A plan needs the very next turn to be a yes, so a typed turn the workflow
// never sees still has to drop it.
const DROP_PLAN =
  /^behavior run recipes confirm --repo-dir (\S+) --input sessionId=abc123 --input text=\[skipped\] --input repoDir=\1$/;

for (
  const [what, prompt, why] of [
    ["a slash command", "/review", "a /command"],
    ["an llm: prefix", "llm: list the open PRs", "an llm: prefix"],
    ["a prompt that is only pasted text", pasted("## Continue"), "only a paste"],
    ["a prompt over 2,000 characters", "a".repeat(2001), "over 2,000 characters"],
  ]
) {
  Deno.test(`live mode notes that it skipped ${what}`, async () => {
    const run = await runHook(prompt, { PUDDLEROUTER_MODE: "live" }, {
      waitForCall: true,
    });
    assertEquals(liveNote(run).note, `puddlerouter: not routed (${why})`);
    assertEquals(run.calls.length, 1);
    assertMatch(run.calls[0], DROP_PLAN);
  });
}

for (
  const [what, prompt] of [
    ["a tagged message from the harness", "<task-notification>done"],
    ["a bash-mode prompt", "! ls"],
    ["an empty prompt", "   \n "],
  ]
) {
  Deno.test(`live mode says nothing for ${what}`, async () => {
    const run = await runHook(prompt, { PUDDLEROUTER_MODE: "live" });
    assertSilentPass(run);
    assertEquals(run.calls, []);
  });
}

Deno.test("fails open on input that is not JSON", async () => {
  const run = await runHook(null, {}, { stdin: "not json" });
  assertSilentPass(run);
  assertEquals(run.calls, []);
  assertEquals(run.stderr, "");
});

Deno.test("fails open when swamp is not installed", async () => {
  const run = await runHook("list the open PRs", {
    PUDDLEROUTER_SWAMP: "/nonexistent/swamp",
  });
  assertSilentPass(run);
  assertEquals(run.stderr, "");
});

Deno.test("the hook tells the workflow which repo recipes pull extensions into", async () => {
  const run = await runHook("git status", {}, { waitForSwamp: true });
  assertEquals(run.code, 0);
  assertMatch(run.calls[0], /--input repoDir=\S+/);
  assertMatch(run.calls[0], /--repo-dir (\S+) .*--input repoDir=\1(\s|$)/);
});

const KEY_CHECK = /^workflow run @puddleworks\/puddlerouter-key-check --repo-dir \S+$/;

Deno.test("starts the key check in the background on the first turn of the day", async () => {
  const state = await Deno.makeTempDir();
  try {
    const run = await runHook("/review", {
      PUDDLEROUTER_KEY_CHECK: "on",
      PUDDLEROUTER_STATE: state,
      FAKE_SWAMP_HANG: "1",
    }, { waitForCall: true });
    assertSilentPass(run);
    assert(run.ms < 2000, `took ${run.ms} ms`);
    assertEquals(run.calls.length, 1);
    assertMatch(run.calls[0], KEY_CHECK);
  } finally {
    await Deno.remove(state, { recursive: true });
  }
});

Deno.test("the key check raises its issue only in the repo the adopter names", async () => {
  const cases: [string | undefined, string | null][] = [
    [undefined, null],
    ["", null],
    ["acme/ops", "acme/ops"],
    ["@/etc/passwd", null],
    ["acme", null],
    ["acme/ops extra", null],
  ];
  for (const [repo, passed] of cases) {
    const state = await Deno.makeTempDir();
    try {
      const run = await runHook("/review", {
        PUDDLEROUTER_KEY_CHECK: "on",
        PUDDLEROUTER_STATE: state,
        ...(repo === undefined ? {} : { PUDDLEROUTER_KEY_CHECK_REPO: repo }),
      }, { waitForCall: true });
      assertEquals(run.calls.length, 1, `repo ${repo}`);
      if (passed === null) assertMatch(run.calls[0], KEY_CHECK);
      else {
        assertEquals(
          run.calls[0].replace(/--repo-dir \S+/, "--repo-dir R"),
          `workflow run @puddleworks/puddlerouter-key-check --repo-dir R --input repo=${passed}`,
        );
      }
    } finally {
      await Deno.remove(state, { recursive: true });
    }
  }
});

Deno.test("runs the key check at most once a day", async () => {
  const state = await Deno.makeTempDir();
  try {
    const env = { PUDDLEROUTER_KEY_CHECK: "on", PUDDLEROUTER_STATE: state };
    await runHook("/review", env, { waitForCall: true });
    const again = await runHook("/review", env);
    assertSilentPass(again);
    assertEquals(again.calls, []);
  } finally {
    await Deno.remove(state, { recursive: true });
  }
});

Deno.test("PUDDLEROUTER_KEY_CHECK=off skips the key check", async () => {
  const state = await Deno.makeTempDir();
  try {
    const run = await runHook("/review", { PUDDLEROUTER_STATE: state });
    assertSilentPass(run);
    assertEquals(run.calls, []);
  } finally {
    await Deno.remove(state, { recursive: true });
  }
});

// ---- the session id ----

function stdinWith(sessionId: unknown): string {
  return JSON.stringify({ session_id: sessionId, prompt: "list the open PRs" });
}

Deno.test("the session id reaches the workflow as an input", async () => {
  const run = await runHook("list the open PRs", {}, { waitForSwamp: true });
  assertMatch(run.calls[0], / --input sessionId=abc123 /);
});

for (
  const [what, id] of [
    ["an @ file reference", "@/etc/passwd"],
    ["spaces", "a b"],
    ["a flag", "--json x"],
    ["129 characters", "a".repeat(129)],
    ["a number", 42],
    ["nothing", null],
  ] as Array<[string, unknown]>
) {
  Deno.test(`a session id of ${what} is left out and the turn still runs`, async () => {
    const run = await runHook(null, {}, {
      stdin: stdinWith(id),
      waitForSwamp: true,
    });
    assertEquals(run.calls.length, 2);
    assert(!run.calls[0].includes("sessionId"), run.calls[0]);
    assertEquals(run.turn, "list the open PRs");
  });
}

Deno.test("a skipped turn does not wait for the plan to be dropped", async () => {
  const run = await runHook("/review", {
    PUDDLEROUTER_MODE: "live",
    FAKE_SWAMP_HANG: "1",
  }, { waitForCall: true });
  assert(run.ms < 2000, `took ${run.ms} ms`);
  assertEquals(
    liveNote(run).note,
    "puddlerouter: not routed (a /command)",
  );
});

Deno.test("shadow mode drops no plan for a skipped turn", async () => {
  const run = await runHook("/review");
  assertEquals(run.calls, []);
});

Deno.test("a skipped turn with no session id has no plan to drop", async () => {
  const run = await runHook(null, { PUDDLEROUTER_MODE: "live" }, {
    stdin: JSON.stringify({ prompt: "/review" }),
  });
  assertEquals(liveNote(run).note, "puddlerouter: not routed (a /command)");
  assertEquals(run.calls, []);
});

// ---- the split log (issue #25) ----

const SPLIT =
  /^workflow run @puddleworks\/puddlerouter-split --repo-dir (\S+) --input turnFile=\/\S+ --input repoDir=\1$/;

Deno.test("starts split in the background after the reply, from its own copy of the turn", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const log = `${dir}/log`;
    const run = await runHook("git status, then fix the test", {
      PUDDLEROUTER_SPLIT: "on",
      PUDDLEROUTER_MODE: "live",
      FAKE_SWAMP_REPLY: "block",
      FAKE_SWAMP_TEXT: "On branch main",
      FAKE_SWAMP_SPLIT_HANG: "1",
      FAKE_SWAMP_LOG: log,
      TMPDIR: dir,
    }, { waitForSwamp: true });
    // The reply is out at once, though split is still running.
    assert(run.ms < 2000, `took ${run.ms} ms`);
    assertEquals(JSON.parse(run.stdout).decision, "block");
    assert(await waitFor(`${log}.split`, 3000), "split never ran");
    assertEquals(
      await Deno.readTextFile(`${log}.split`),
      "git status, then fix the test",
    );
    const calls = (await Deno.readTextFile(`${log}.args`)).trim().split("\n");
    const split = calls.filter((c) => c.includes("puddlerouter-split"));
    assertEquals(split.length, 1);
    assertMatch(split[0], SPLIT);
    assert(!split[0].includes("git status"), "the turn text is not an argument");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("split's copy of the turn is removed once it has run", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const log = `${dir}/log`;
    await runHook("git status, then fix the test", {
      PUDDLEROUTER_SPLIT: "on",
      FAKE_SWAMP_LOG: log,
      TMPDIR: dir,
    }, { waitForSwamp: true });
    assert(await waitFor(`${log}.split`, 3000), "split never ran");
    await new Promise((r) => setTimeout(r, 300));
    const left = [...Deno.readDirSync(dir)].map((e) => e.name)
      .filter((n) => !n.startsWith("log"));
    assertEquals(left, []);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a skipped turn starts no split", async () => {
  const run = await runHook("/review", { PUDDLEROUTER_SPLIT: "on" });
  await new Promise((r) => setTimeout(r, 300));
  assertEquals(run.calls, []);
});

// ---- the daily recipes sync ----

const RECIPES_SYNC =
  /^workflow run @puddleworks\/recipes-sync --repo-dir (\S+) --input repoDir=\1$/;

Deno.test("starts the recipes sync in the background on the first turn of the day", async () => {
  const state = await Deno.makeTempDir();
  try {
    const run = await runHook("/review", {
      PUDDLEROUTER_RECIPES_SYNC: "on",
      PUDDLEROUTER_STATE: state,
      FAKE_SWAMP_HANG: "1",
    }, { waitForCall: true });
    assertSilentPass(run);
    assert(run.ms < 2000, `took ${run.ms} ms`);
    assertEquals(run.calls.length, 1);
    assertMatch(run.calls[0], RECIPES_SYNC);
  } finally {
    await Deno.remove(state, { recursive: true });
  }
});

Deno.test("on a routed turn the sync starts after the workflow, so it cannot hold up the turn", async () => {
  const state = await Deno.makeTempDir();
  try {
    const run = await runHook("open prs in a/b", {
      PUDDLEROUTER_RECIPES_SYNC: "on",
      PUDDLEROUTER_STATE: state,
      PUDDLEROUTER_MODE: "live",
      FAKE_SWAMP_REPLY: "block",
      FAKE_SWAMP_TEXT: "No open pull requests.",
      FAKE_SWAMP_SYNC_HANG: "1",
    });
    assertEquals(JSON.parse(run.stdout).reason, "No open pull requests.");
    assert(run.ms < 2000, `took ${run.ms} ms`);
    assertEquals(run.calls.length, 3);
    assertMatch(run.calls[0], /^workflow run @puddleworks\/puddlerouter /);
    assertMatch(run.calls[1], /^workflow history outputs /);
    assertMatch(run.calls[2], RECIPES_SYNC);
  } finally {
    await Deno.remove(state, { recursive: true });
  }
});

Deno.test("the sync still starts when the workflow fails", async () => {
  const state = await Deno.makeTempDir();
  try {
    const run = await runHook("open prs in a/b", {
      PUDDLEROUTER_RECIPES_SYNC: "on",
      PUDDLEROUTER_STATE: state,
      PUDDLEROUTER_MODE: "live",
      FAKE_SWAMP_FAIL: "1",
    });
    assertEquals(run.calls.length, 2);
    assertMatch(run.calls[1], RECIPES_SYNC);
  } finally {
    await Deno.remove(state, { recursive: true });
  }
});

Deno.test("runs the recipes sync at most once a day", async () => {
  const state = await Deno.makeTempDir();
  try {
    const env = { PUDDLEROUTER_RECIPES_SYNC: "on", PUDDLEROUTER_STATE: state };
    await runHook("/review", env, { waitForCall: true });
    const again = await runHook("/review", env);
    assertSilentPass(again);
    assertEquals(again.calls, []);
  } finally {
    await Deno.remove(state, { recursive: true });
  }
});

Deno.test("the key check and the recipes sync keep separate day stamps", async () => {
  const state = await Deno.makeTempDir();
  try {
    await runHook("/review", {
      PUDDLEROUTER_KEY_CHECK: "on",
      PUDDLEROUTER_STATE: state,
    }, { waitForCall: true });
    const run = await runHook("/review", {
      PUDDLEROUTER_RECIPES_SYNC: "on",
      PUDDLEROUTER_STATE: state,
    }, { waitForCall: true });
    assertEquals(run.calls.length, 1);
    assertMatch(run.calls[0], RECIPES_SYNC);
  } finally {
    await Deno.remove(state, { recursive: true });
  }
});

Deno.test("PUDDLEROUTER_RECIPES_SYNC=off skips the sync", async () => {
  const state = await Deno.makeTempDir();
  try {
    const run = await runHook("/review", { PUDDLEROUTER_STATE: state });
    assertSilentPass(run);
    assertEquals(run.calls, []);
  } finally {
    await Deno.remove(state, { recursive: true });
  }
});
