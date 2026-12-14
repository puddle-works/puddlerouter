/**
 * Tests for the commit and pull request checks (issue #20).
 *
 * The checks reuse the router's yes/no decision question (Jev noul) outside
 * chat: on a commit's subject line (the commit-msg hook) and on a pull
 * request's title and description (the GitHub pr-check workflow). Code does
 * the checks that do not need a judge — empty text, subjects and titles over
 * 72 characters, a trailing full stop — and Jev answers the same composed
 * question for each piece of text, with the decide step's instructions.
 * The replies warn only and fail open: Jev not answering or being unsure
 * adds no warning.
 *
 * Run with: make test
 */
import { assert, assertEquals } from "jsr:@std/assert@1";
import { parse } from "jsr:@std/yaml@1";
import {
  buildCommitReply,
  buildPrReply,
  commitQuestion,
  commitSubject,
  commitWarnings,
  loadCommitCheck,
  loadPrCheck,
  MAX_SUBJECT,
  prDescriptionQuestion,
  prDescriptionWarnings,
  prTitleQuestion,
  prTitleWarnings,
} from "./commit_check.ts";

// ---- the composed questions (the router's decision question) ----

Deno.test("asks the good-commit-message question with the subject as it is", () => {
  assertEquals(
    commitQuestion("fix stuff"),
    "is this a good commit message: 'fix stuff'?",
  );
  assertEquals(
    commitQuestion("Fix the race between the split log and the reply"),
    "is this a good commit message: 'Fix the race between the split log and the reply'?",
  );
});

Deno.test("asks the descriptive-title and what-and-why questions", () => {
  assertEquals(
    prTitleQuestion("Add commit message checks"),
    "is this pull request title descriptive: 'Add commit message checks'?",
  );
  assertEquals(
    prDescriptionQuestion("Adds a hook. Closes #20."),
    "does this pull request description say what changed and why: 'Adds a hook. Closes #20.'?",
  );
});

// ---- the subject of a raw commit message ----

Deno.test("takes the subject as the first line that is not a comment or blank", () => {
  assertEquals(commitSubject("Fix the race\n\nThe split log wrote late."), "Fix the race");
  assertEquals(
    commitSubject(
      "\n# Please enter the commit message for your changes.\n# Lines starting with '#' are removed.\n  Add the hook  \nbody\n",
    ),
    "Add the hook",
  );
  assertEquals(commitSubject("# only comments\n"), "");
});

// ---- the code checks ----

Deno.test("warns on an empty subject, a long one, and one ending in a full stop", () => {
  assertEquals(commitWarnings(""), ["the commit message has no subject line"]);
  assertEquals(commitWarnings("x".repeat(MAX_SUBJECT)), []);
  assertEquals(commitWarnings("x".repeat(MAX_SUBJECT + 1)), [
    `the subject is ${MAX_SUBJECT + 1} characters; 72 is the limit`,
  ]);
  assertEquals(commitWarnings("Fix it."), ["the subject ends with a full stop"]);
  const stopped = `${"x".repeat(MAX_SUBJECT + 1)}.`;
  assertEquals(commitWarnings(stopped), [
    `the subject is ${stopped.length} characters; 72 is the limit`,
    "the subject ends with a full stop",
  ]);
  assertEquals(commitWarnings("Fix the crash on an empty turn"), []);
});

Deno.test("warns on an empty or long title, and an empty description", () => {
  assertEquals(prTitleWarnings(""), ["the pull request has no title"]);
  assertEquals(prTitleWarnings("x".repeat(MAX_SUBJECT + 1)), [
    `the title is ${MAX_SUBJECT + 1} characters; 72 is the limit`,
  ]);
  assertEquals(prTitleWarnings("Use the decision check on commits"), []);
  assertEquals(prDescriptionWarnings(""), [
    "the pull request has no description; say what changed and why",
  ]);
  assertEquals(prDescriptionWarnings("Adds a hook because."), []);
});

// ---- load ----

Deno.test("load reads a commit message, code-checks the subject and stores Jev's question", () => {
  const check = loadCommitCheck(
    "# template comment\nFix the race\n\nBecause the split log can write late.",
  );
  assertEquals(check.subject, "Fix the race");
  assertEquals(check.question, commitQuestion("Fix the race"));
  assertEquals(check.warnings, []);
  assertEquals(check.judgeable, true);
});

Deno.test("load marks an empty or over-long subject unjudgeable and still warns", () => {
  const empty = loadCommitCheck("\n# comment only\n");
  assertEquals(empty.subject, "");
  assertEquals(empty.warnings, ["the commit message has no subject line"]);
  assertEquals(empty.judgeable, false);
  const long = loadCommitCheck("x".repeat(2001));
  assertEquals(long.judgeable, false);
  assertEquals(long.warnings, ["the subject is 2001 characters; 72 is the limit"]);
});

Deno.test("load reads a pull request's title and description", () => {
  const check = loadPrCheck("Add commit checks", "");
  assertEquals(check.title, "Add commit checks");
  assertEquals(check.description, "");
  assertEquals(check.titleQuestion, prTitleQuestion("Add commit checks"));
  assertEquals(check.descriptionQuestion, prDescriptionQuestion(""));
  assertEquals(check.warnings, [
    "the pull request has no description; say what changed and why",
  ]);
  assertEquals(check.titleJudgeable, true);
  assertEquals(check.descriptionJudgeable, false);
});

Deno.test("load does not judge a description over the 2000-character cap, and does not warn for it", () => {
  const long = loadPrCheck("A good title", "x".repeat(2001));
  assertEquals(long.descriptionJudgeable, false);
  assertEquals(long.warnings, []);
});

// ---- reply ----

Deno.test("the commit reply warns only, and tolerates Jev not answering", () => {
  const untouched = buildCommitReply({
    subject: "Fix the crash",
    warnings: [],
    yes: null,
    answerCutoff: 0.8,
  });
  assertEquals(untouched.action, "pass");
  assertEquals(untouched.text, "");
  assertEquals(untouched.answer, null);

  const judged = buildCommitReply({
    subject: "fix stuff",
    warnings: [],
    yes: 0.05,
    answerCutoff: 0.8,
  });
  assertEquals(judged.action, "warn");
  assertEquals(
    judged.text,
    "Jev says this is not a good commit message (95% sure)",
  );
  assertEquals(judged.answer, "no");
});

Deno.test("the commit reply keeps the code checks' warnings first, then Jev's", () => {
  const reply = buildCommitReply({
    subject: "Some updates to various files.",
    warnings: ["the subject ends with a full stop"],
    yes: 0.04,
    answerCutoff: 0.8,
  });
  assertEquals(reply.action, "warn");
  assertEquals(
    reply.text,
    "the subject ends with a full stop\nJev says this is not a good commit message (96% sure)",
  );
});

Deno.test("the commit reply does not warn when Jev is unsure or says yes", () => {
  const unsure = buildCommitReply({
    subject: "Add the hook",
    warnings: [],
    yes: 0.5,
    answerCutoff: 0.8,
  });
  assertEquals(unsure.action, "pass");
  assertEquals(unsure.answer, "unsure");

  const yes = buildCommitReply({
    subject: "Add the hook",
    warnings: [],
    yes: 0.95,
    answerCutoff: 0.8,
  });
  assertEquals(yes.action, "pass");
  assertEquals(yes.answer, "yes");
});

Deno.test("the pull request reply warns on both pieces with code checks first", () => {
  const reply = buildPrReply({
    title: "misc fixes",
    description: "as discussed",
    warnings: ["the pull request has no description; say what changed and why"],
    titleYes: 0.03,
    descriptionYes: 0.02,
    answerCutoff: 0.8,
  });
  assertEquals(reply.action, "warn");
  assertEquals(
    reply.text,
    "the pull request has no description; say what changed and why\n" +
      "Jev says the title is not descriptive (97% sure)\n" +
      "Jev says the description does not say what changed and why (98% sure)",
  );
  assertEquals(reply.titleAnswer, "no");
  assertEquals(reply.descriptionAnswer, "no");
});

Deno.test("the pull request reply tolerates either judge not answering", () => {
  const reply = buildPrReply({
    title: "misc fixes",
    description: "Adds a hook, because turn text should not reach the router.",
    warnings: [],
    titleYes: null,
    descriptionYes: 0.06,
    answerCutoff: 0.8,
  });
  assertEquals(reply.action, "warn");
  assertEquals(
    reply.text,
    "Jev says the description does not say what changed and why (94% sure)",
  );
  assertEquals(reply.titleAnswer, null);
});

// ---- the labelled eval sets ----

interface Turn {
  id: string;
  text: string;
  answer: "yes" | "no";
}

async function evalTurns(file: string): Promise<Turn[]> {
  const doc = parse(
    await Deno.readTextFile(new URL(`../../docs/route-eval/${file}`, import.meta.url)),
  ) as { turns: Turn[] };
  return doc.turns;
}

Deno.test("each check question has ten labelled examples that match the question the checks ask", async () => {
  const sets = [
    ["commit-subjects.yaml", commitQuestion, /^is this a good commit message: '(.*)'\?$/],
    ["pr-titles.yaml", prTitleQuestion, /^is this pull request title descriptive: '(.*)'\?$/],
    [
      "pr-descriptions.yaml",
      prDescriptionQuestion,
      /^does this pull request description say what changed and why: '(.*)'\?$/,
    ],
  ] as const;
  for (const [file, compose, re] of sets) {
    const turns = await evalTurns(file);
    assertEquals(turns.length, 10, `${file} must have ten examples`);
    assertEquals(
      new Set(turns.map((t) => t.id)).size,
      10,
      `${file} has duplicate ids`,
    );
    for (const t of turns) {
      assert(t.answer === "yes" || t.answer === "no", `${file} ${t.id}: answer must be yes or no`);
      const m = re.exec(t.text);
      assert(m, `${file} ${t.id}: the text is not the question the check asks`);
      assertEquals(t.text, compose(m![1]), `${file} ${t.id}: does not round-trip`);
    }
  }
});
