/**
 * Tests for the own-model eval helpers.
 *
 * Run with: make test
 */
import { assertEquals } from "jsr:@std/assert@1";
import {
  type Answer,
  type Case,
  casesFromLog,
  casesFromSeed,
  keyProbs,
  promotable,
  score,
} from "./owneval.ts";

const turn = (sourceRef: string, text: string, extra = {}) => ({
  attributes: {
    text,
    sourceRef,
    empty: false,
    complete: true,
    withheld: false,
    loadedAt: "2026-10-13T10:00:00Z",
    ...extra,
  },
});
const reply = (
  sourceRef: string,
  choice: string,
  confidence: number,
  extra = {},
) => ({
  attributes: {
    sourceRef,
    choice,
    confidence,
    yes: null,
    repliedAt: "2026-10-13T10:00:01Z",
    ...extra,
  },
});

Deno.test("casesFromLog joins on sourceRef, skips withheld, and prefers human labels", () => {
  const cases = casesFromLog(
    [
      turn("a", "list open prs"),
      reply("a", "deterministic", 0.9),
      turn("b", "[withheld: looks like it contains a secret]", {
        withheld: true,
      }),
      reply("b", "llm", 0.9),
      turn("c", "fix the bug"),
      reply("c", "decision", 0.6),
      // A later reply for the same turn wins.
      reply("c", "llm", 0.95, { repliedAt: "2026-10-14T10:00:00Z" }),
      reply("orphan", "llm", 0.9),
    ],
    "labels:\n  - sourceRef: a\n    route: llm\n",
  );
  assertEquals(
    cases.map((c) => [c.id, c.label, c.labelSource, c.jev?.answer]),
    [
      ["a", "llm", "human", "deterministic"],
      ["c", "llm", "jev", "llm"],
    ],
  );
});

Deno.test("casesFromLog adds a decide case only for a complete turn Jev was asked", () => {
  const cases = casesFromLog([
    turn("d", "is 'x2' descriptive?"),
    reply("d", "decision", 0.9, { yes: 0.1 }),
    turn("e", "is this good? [pasted text]", { complete: false }),
    reply("e", "decision", 0.9, { yes: 0.9 }),
  ]);
  assertEquals(
    cases.filter((c) => c.task === "decide").map((c) => [c.id, c.label]),
    [["d-decide", "no"]],
  );
});

Deno.test("casesFromSeed reads route and answer labels", () => {
  const cases = casesFromSeed(
    "turns:\n  - id: t1\n    text: hi\n    route: llm\n  - id: t2\n    text: is it?\n    answer: 'no'\n",
  );
  assertEquals(cases.map((c) => [c.id, c.task, c.label]), [
    ["t1", "route", "llm"],
    ["t2-decide", "decide", "no"],
  ]);
});

Deno.test("keyProbs sums token variants and normalises over the keys", () => {
  const p = keyProbs([
    { token: "1", logprob: Math.log(0.3) },
    { token: " 1", logprob: Math.log(0.1) },
    { token: "3", logprob: Math.log(0.4) },
    { token: "hello", logprob: Math.log(0.2) },
  ], ["1", "2", "3"]);
  assertEquals(p["1"].toFixed(2), "0.50");
  assertEquals(p["3"].toFixed(2), "0.50");
});

const rc = (id: string, label: string, jev?: [string, number]): Case => ({
  id,
  task: "route",
  text: id,
  label,
  labelSource: "human",
  jev: jev ? { answer: jev[0], confidence: jev[1] } : null,
});
const ans = (id: string, probs: Record<string, number>): Answer => ({
  id,
  probs,
  ms: 1,
});

Deno.test("score applies the cut-off: a confident wrong route on an llm turn is unsafe, a low one fails open", () => {
  const cases = [rc("a", "llm"), rc("b", "deterministic"), rc("c", "llm")];
  const s = score(
    cases,
    [
      ans("a", { deterministic: 0.69, llm: 0.31 }), // below 0.7: llm, right
      ans("b", { deterministic: 0.6, llm: 0.4 }), // below 0.7: fails open
      ans("c", { decision: 0.71, llm: 0.29 }), // takes an llm turn
    ],
    0.7,
    0.8,
  );
  assertEquals([s.routeCorrect, s.failedOpen, s.llmSentElsewhere], [1, 1, 1]);
  assertEquals(promotable(s), false);
});

Deno.test("score counts an unsure decision as not answered, and a wrong one as wrong", () => {
  const d = (id: string, label: string): Case => ({
    id,
    task: "decide",
    text: id,
    label,
    labelSource: "human",
    jev: null,
  });
  const s = score(
    [d("x", "yes"), d("y", "no"), d("z", "no")],
    [
      ans("x", { yes: 0.79 }),
      ans("y", { yes: 0.15 }),
      ans("z", { yes: 0.85 }),
    ],
    0.7,
    0.8,
  );
  assertEquals([s.decideAnswered, s.decideWrong], [2, 1]);
});

Deno.test("promotable compares with Jev on the cases Jev answered only", () => {
  const cases = [
    rc("a", "deterministic", ["deterministic", 0.9]),
    rc("b", "deterministic", ["deterministic", 0.9]),
    rc("c", "deterministic"), // no Jev answer: does not count for the comparison
  ];
  const s = score(
    cases,
    [
      ans("a", { deterministic: 0.9 }),
      ans("b", { llm: 0.9 }),
      ans("c", { deterministic: 0.9 }),
    ],
    0.7,
    0.8,
  );
  assertEquals([s.jev.routeCorrect, s.jev.candidateCorrect], [2, 1]);
  assertEquals(promotable(s), false);
  assertEquals(promotable(s, 1), true);
});

Deno.test("promotable is false with no Jev answers to compare with", () => {
  const s = score([rc("a", "llm")], [ans("a", { llm: 1 })], 0.7, 0.8);
  assertEquals(promotable(s), false);
});
