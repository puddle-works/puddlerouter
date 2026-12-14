/**
 * Tests for the commit-msg hook, run against a fake `swamp`.
 *
 * Each test writes a commit message to a file and runs the hook with that
 * file's path, as git does. The fake swamp records its arguments and the
 * message file's text, then answers as told by FAKE_SWAMP_REPLY (the reply
 * action, warn or pass) and FAKE_SWAMP_TEXT (the warning lines), or fails or
 * hangs with FAKE_SWAMP_FAIL or FAKE_SWAMP_HANG.
 *
 * The hook only ever advises: a warning is printed and the exit code is
 * still 0, so no commit is ever blocked (issue #20).
 *
 * Run with: make test
 */
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";

const HOOK = new URL("./commit-msg", import.meta.url).pathname;

const FAKE_SWAMP = `#!/usr/bin/env bash
log="$FAKE_SWAMP_LOG"
printf '%s\\n' "$*" >> "$log.args"
for arg in "$@"; do
  case "$arg" in messageFile=*) cat "\${arg#messageFile=}" > "$log.msg" ;; esac
done
[ -n "\${FAKE_SWAMP_HANG:-}" ] && sleep 30
[ -n "\${FAKE_SWAMP_FAIL:-}" ] && { echo boom >&2; exit 1; }
case "$1 $2" in
  "workflow run") echo '{"id":"run-1","status":"succeeded"}' ;;
  "workflow history")
    jq -n --arg a "\${FAKE_SWAMP_REPLY:-pass}" --arg t "\${FAKE_SWAMP_TEXT:-}" \\
      '{reply: {action: $a, text: $t}}' ;;
esac
`;

interface HookRun {
  code: number;
  stdout: string;
  stderr: string;
  /** One line per swamp call. */
  calls: string[];
  /** The message file's text as swamp saw it, if it was called. */
  msg?: string;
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

async function runCommitHook(
  message: string | null,
  env: Record<string, string> = {},
  opts: { waitForSwamp?: boolean } = {},
): Promise<HookRun> {
  const dir = await Deno.makeTempDir({ prefix: "puddlerouter-commit-test" });
  try {
    const fake = `${dir}/swamp`;
    await Deno.writeTextFile(fake, FAKE_SWAMP);
    await Deno.chmod(fake, 0o755);
    const log = `${dir}/log`;
    const msgFile = `${dir}/COMMIT_EDITMSG`;
    if (message !== null) await Deno.writeTextFile(msgFile, message);
    const started = Date.now();
    const child = new Deno.Command("bash", {
      args: message === null ? [HOOK] : [HOOK, msgFile],
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
      env: {
        PUDDLEROUTER_SWAMP: fake,
        PUDDLEROUTER_REPO: dir,
        FAKE_SWAMP_LOG: log,
        TMPDIR: dir,
        ...env,
      },
    }).spawn();
    const out = await child.output();
    const ms = Date.now() - started;
    if (opts.waitForSwamp) await waitFor(`${log}.msg`, 3000);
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
      msg: await read(`${log}.msg`),
      ms,
    };
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

/** Nothing on stdout, and no warnings on stderr. */
function assertSilentPass(run: HookRun) {
  assertEquals(run.code, 0);
  assertEquals(run.stdout, "");
  assertEquals(run.stderr, "");
}

Deno.test("passes the workflow the message file's path, never the message text", async () => {
  const message = "Fix the race between the split log and the reply";
  const run = await runCommitHook(message, {}, { waitForSwamp: true });
  assertSilentPass(run);
  assertEquals(run.calls.length, 2);
  const call = run.calls[0];
  assertMatch(
    call,
    /^workflow run @puddleworks\/puddlerouter-commit-check --repo-dir \S+ --input messageFile=\S+ --json$/,
  );
  assert(!call.includes(message), "the message text must not be an argument");
  assertEquals(run.msg, message);
  assertEquals(
    run.calls[1],
    `workflow history outputs run-1 --repo-dir ${
      call.split(" ")[4]
    } --json`,
  );
});

Deno.test("prints a confident no as a warning on stderr and still exits 0", async () => {
  const run = await runCommitHook("fix stuff", {
    FAKE_SWAMP_REPLY: "warn",
    FAKE_SWAMP_TEXT: "Jev says this is not a good commit message (96% sure)",
  });
  assertEquals(run.code, 0);
  assertEquals(run.stdout, "");
  assertEquals(
    run.stderr,
    "commit-check: Jev says this is not a good commit message (96% sure)\n",
  );
});

Deno.test("prints every warning as its own prefixed line", async () => {
  const run = await runCommitHook("Some updates to various files.", {
    FAKE_SWAMP_REPLY: "warn",
    FAKE_SWAMP_TEXT:
      "the subject ends with a full stop\nJev says this is not a good commit message (94% sure)",
  });
  assertEquals(run.code, 0);
  assertEquals(
    run.stderr,
    "commit-check: the subject ends with a full stop\n" +
      "commit-check: Jev says this is not a good commit message (94% sure)\n",
  );
});

Deno.test("says nothing when the reply passes", async () => {
  const run = await runCommitHook("Add a commit-msg hook that asks Jev", {
    FAKE_SWAMP_REPLY: "pass",
  }, { waitForSwamp: true });
  assertSilentPass(run);
  assertEquals(run.calls.length, 2);
});

Deno.test("fails open silently when swamp fails", async () => {
  const run = await runCommitHook("Fix the crash", { FAKE_SWAMP_FAIL: "1" });
  assertSilentPass(run);
});

Deno.test("fails open silently when swamp hangs past the timeout", async () => {
  const run = await runCommitHook("Fix the crash", {
    PUDDLEROUTER_COMMIT_TIMEOUT: "1",
    FAKE_SWAMP_HANG: "1",
  });
  assertSilentPass(run);
  assert(run.ms < 4000, `took ${run.ms} ms`);
});

Deno.test("fails open silently when swamp is not installed", async () => {
  const run = await runCommitHook("Fix the crash", {
    PUDDLEROUTER_SWAMP: "/nonexistent/swamp",
  });
  assertSilentPass(run);
});

Deno.test("exits 0 without a message file", async () => {
  const run = await runCommitHook(null);
  assertSilentPass(run);
  assertEquals(run.calls, []);
});

Deno.test("PUDDLEROUTER_COMMIT_CHECK=off skips the check", async () => {
  const run = await runCommitHook("Fix the crash", {
    PUDDLEROUTER_COMMIT_CHECK: "off",
  });
  assertSilentPass(run);
  assertEquals(run.calls, []);
});
