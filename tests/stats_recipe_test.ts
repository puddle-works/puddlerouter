/**
 * Checks the shipped stats recipe: the turns it answers, what it shows, and
 * that its numbers are the README's totals query's. Every reply is made up.
 *
 * Run with: make test
 */
import { assert, assertEquals } from "jsr:@std/assert@1";
import { parse } from "jsr:@std/yaml@1.3.0";
import {
  model,
  type Stats,
  StatsSchema,
  summariseReplies,
} from "../extensions/models/puddlerouter.ts";

const FILE = "workflow-puddlerouter-stats-recipe.yaml";
const EMPTY = "The shadow log has no turns in the last seven days.";

interface Tag {
  id: string;
  extension: string;
  pattern: string;
  dataName: string;
  each: { path: string; line: string };
  template: string;
  empty: string;
  source: { url: string; version: number };
}

async function text(path: string): Promise<string> {
  return await Deno.readTextFile(new URL(`../${path}`, import.meta.url));
}

async function recipe() {
  const wf = parse(await text(`workflows/${FILE}`)) as {
    name: string;
    tags: Record<string, string>;
    jobs: Array<{ steps: Array<{ task: Record<string, unknown> }> }>;
  };
  const tag = JSON.parse(wf.tags.puddlerouterRecipe) as Tag;
  return { wf, tag, steps: wf.jobs.flatMap((j) => j.steps) };
}

/** Held to the whole turn, in any case, as @puddleworks/recipes compiles it. */
const wholeTurn = (source: string) => new RegExp(`^(?:${source})$`, "i");

const PHRASES = [
  "show me the stats for shadow running puddlerouter",
  "puddlerouter shadow stats",
  // What the example's router-stats entry answered.
  "router stats",
  "puddlerouter stats",
  "router statistics",
  "show router stats",
  "show me router stats",
  "show me the puddlerouter statistics",
  "what are the router stats",
  "the router stats",
  // The same words, put the other ways.
  "show me the puddlerouter shadow stats",
  "router shadow statistics",
  "stats for puddlerouter",
  "what are the stats for shadow running router",
  "show me the shadow stats for puddlerouter",
  "show me the stats for the shadow running puddlerouter",
  "stats for shadow-running puddlerouter",
  "stats for the router",
];

Deno.test("the stats recipe answers each phrasing, with closing punctuation or not", async () => {
  const pattern = wholeTurn((await recipe()).tag.pattern);
  for (const phrase of PHRASES) {
    for (const end of ["", "?", ".", "!"]) {
      assert(pattern.test(phrase + end), phrase + end);
      assert(pattern.test(phrase.toUpperCase() + end), phrase + end);
    }
  }
});

Deno.test("the stats recipe leaves other turns alone", async () => {
  const pattern = wholeTurn((await recipe()).tag.pattern);
  for (
    const turn of [
      "",
      "stats",
      "show me the stats",
      "shadow stats",
      "stats for shadow running",
      "stats for shadow running jev",
      "stats for the shadow running",
      "shadow stats for the desk",
      "router status",
      "puddlerouter shadow",
      "fix the router stats recipe",
      "puddlerouter shadow stats for yesterday",
      "why are the puddlerouter stats wrong",
      "show me the stats for shadow running puddlerouter and fix them",
      "router stats, then open prs",
    ]
  ) assert(!pattern.test(turn), turn);
});

Deno.test("the stats recipe runs stats over seven days, and nothing else", async () => {
  const { wf, tag, steps } = await recipe();
  assertEquals(wf.name, "@puddleworks/puddlerouter-stats");
  assertEquals(steps.length, 1);
  assertEquals(steps[0].task, {
    type: "model_method",
    modelIdOrName: "puddlerouter",
    methodName: "stats",
    inputs: { days: 7 },
  });
  assertEquals(tag.extension, "@puddleworks/puddlerouter");
  assertEquals(tag.dataName, "stats");
  // Not router-stats: the engine drops a pack recipe whose id the user's own
  // puddlerouter.yaml has, and people copied that entry from the example.
  assertEquals(tag.id, "puddlerouter-stats");
  assertEquals(tag.empty, EMPTY);
  // @puddleworks/recipes refuses a tag with a key it doesn't know.
  assertEquals(Object.keys(tag).sort(), [
    "dataName",
    "each",
    "empty",
    "extension",
    "id",
    "pattern",
    "source",
    "template",
  ]);
});

Deno.test("the stats recipe shows only fields stats stores", async () => {
  const { tag } = await recipe();
  const used = [...tag.template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  // Turns, turns per route, what live mode would have done, and the delay.
  for (const f of ["turns", "routeSplit", "actionSplit", "delay"]) {
    assert(used.includes(f), `${f} is not shown`);
  }
  for (const f of used) assert(f in StatsSchema.shape, `${f} is not stored`);
  assert(tag.each.path in StatsSchema.shape);
  assertEquals(tag.each, { path: "routes", line: "{route} {turns}" });
});

Deno.test("the manifest ships the stats recipe as a recipe pack", async () => {
  const manifest = parse(await text("manifest.yaml")) as {
    labels: string[];
    workflows: string[];
  };
  assert(manifest.workflows.includes(FILE));
  assert(manifest.labels.includes("puddlerouter-recipe"));
  // The label vouches for every method and workflow, and some of them write.
  assert(!manifest.labels.includes("effects-read"));
});

const DAY = 86_400_000;

/** Made-up replies; live ones did what live mode would do, as reply stores. */
function madeUpReplies(now: number): Record<string, unknown>[] {
  const reply = (daysAgo: number, over: Record<string, unknown>) => ({
    mode: "shadow",
    action: "pass",
    wouldAction: "pass",
    route: "llm",
    recipe: "",
    elapsedMs: 100,
    repliedAt: new Date(now - daysAgo * DAY).toISOString(),
    ...over,
  });
  return [
    reply(0.1, { elapsedMs: 900 }),
    reply(1, { route: "deterministic", wouldAction: "block", elapsedMs: 250 }),
    reply(2, { route: "decision", wouldAction: "hint", elapsedMs: null }),
    reply(3, {
      mode: "live",
      route: "deterministic",
      action: "block",
      wouldAction: "block",
      recipe: "git-status",
      elapsedMs: 4000,
    }),
    reply(4, { mode: "live", elapsedMs: 1500 }),
    reply(6.9, { route: "capture", wouldAction: "block", elapsedMs: 700 }),
    // Outside the window.
    reply(7.1, { route: "decision", elapsedMs: 90_000 }),
    reply(13, { wouldAction: "block", elapsedMs: 80_000 }),
  ];
}

const counted = (replies: Record<string, unknown>[], now: number) =>
  summariseReplies(
    replies.map((attributes) => ({ attributes })),
    7,
    new Date(now),
  );

/** A split such as "llm 2, capture 1", as counts. */
const counts = (split: string) =>
  Object.fromEntries(
    split.split(", ").map((s) => {
      const [name, n] = s.split(" ");
      return [name, Number(n)];
    }),
  );

Deno.test("stats counts what the README's totals query counts", async () => {
  const query = /# Totals for the last seven days[\s\S]*?\| jq -c '([^']+)'/
    .exec(
      await text("README.md"),
    );
  assert(query, "the README has no totals query");
  const now = Date.now();
  const replies = madeUpReplies(now);
  const child = new Deno.Command("jq", {
    args: ["-c", query[1]],
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const stdin = child.stdin.getWriter();
  await stdin.write(new TextEncoder().encode(
    JSON.stringify({ results: replies.map((content) => ({ content })) }),
  ));
  await stdin.close();
  const out = await child.output();
  assert(out.success, new TextDecoder().decode(out.stderr));
  const totals = JSON.parse(new TextDecoder().decode(out.stdout));
  const stats = counted(replies, now);
  assertEquals(stats.turns, 6);
  assertEquals(
    {
      turns: stats.turns,
      routes: counts(stats.routeSplit),
      would: counts(stats.actionSplit),
      ms: { median: stats.medianMs, p95: stats.p95Ms },
    },
    totals,
  );
});

Deno.test("routes lists what routeSplit says, and is empty with no turns", () => {
  const now = Date.now();
  const all = madeUpReplies(now);
  const stats = counted(all, now);
  assertEquals(stats.routes, [
    { route: "deterministic", turns: 2 },
    { route: "llm", turns: 2 },
    { route: "capture", turns: 1 },
    { route: "decision", turns: 1 },
  ]);
  assertEquals(
    stats.routes.map((r) => `${r.route} ${r.turns}`).join(", "),
    stats.routeSplit,
  );
  assertEquals(counted([], now).routes, []);
  assertEquals(counted(all.slice(-2), now).routes, []);
  assertEquals(counted(all.slice(0, 1), now).routes.length, 1);
});

Deno.test("stats stores the routes beside the fields it stored before", async () => {
  const written: Stats[] = [];
  await model.methods.stats.execute(
    { days: 7 },
    {
      logger: { info: () => {} },
      queryData: () =>
        Promise.resolve(
          madeUpReplies(Date.now()).map((attributes) => ({ attributes })),
        ),
      writeResource: (_spec: string, _name: string, data: Stats) => {
        written.push(data);
        return Promise.resolve({});
      },
    } as unknown as Parameters<typeof model.methods.stats.execute>[1],
  );
  assertEquals(StatsSchema.parse(written[0]), written[0]);
  assertEquals(Object.keys(written[0]).sort(), [
    "actionSplit",
    "countedAt",
    "days",
    "delay",
    "medianMs",
    "modeSplit",
    "p95Ms",
    "recipeTurns",
    "routeSplit",
    "routes",
    "since",
    "turns",
  ]);
});
