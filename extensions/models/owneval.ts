/**
 * @puddleworks/owneval — can a model we run ourselves replace Jev?
 *
 * Prototype for "Own Your Intelligence": `evalset` builds eval cases from the
 * router's own swamp records (the `turn` and `reply` resources, joined on
 * `sourceRef`) plus hand-labelled seed files, and `candidate` scores a model
 * behind any OpenAI-compatible endpoint on them, the way the router would use
 * it. Not in `manifest.yaml`: it is not published with the router.
 *
 * @module
 */
import { z } from "npm:zod@4";
import {
  askChat,
  type Case,
  CaseSchema,
  casesFromLog,
  casesFromSeed,
  embed,
  headAnswers,
  pickShots,
  promotable,
  score,
  ScoreSchema,
} from "./_lib/owneval.ts";

const EvalsetArgs = z.object({
  seedFiles: z.array(z.string()).default([
    "docs/route-eval/turns.yaml",
    "docs/route-eval/decisions.yaml",
  ]).describe("Hand-labelled files in docs/route-eval form."),
  labelsFile: z.string().default("").describe(
    "Labels for logged turns, {labels: [{sourceRef, route?, answer?}]}; keep it outside the public repo.",
  ),
  fromLog: z.boolean().default(true).describe(
    "Add the turns in the shadow log.",
  ),
});
type EvalsetArgs = z.infer<typeof EvalsetArgs>;

const EvalsetSchema = z.object({
  cases: z.array(CaseSchema),
  /** "route human 36, route jev 120, decide human 10". */
  counts: z.string(),
  builtAt: z.iso.datetime(),
});

const CandidateArgs = z.object({
  name: z.string().describe("A name for this candidate's score."),
  baseUrl: z.string().describe(
    "OpenAI-compatible base URL, e.g. http://localhost:8091/v1.",
  ),
  model: z.string().default("local"),
  apiKey: z.string().default(""),
  kind: z.enum(["chat", "embedding-head"]).default("chat").describe(
    "chat: ask the model the router's question. embedding-head: embed the turns and fit a small head on the labels (leave-one-out).",
  ),
  shots: z.number().int().min(0).max(5).default(0).describe(
    "chat only: labelled examples per route in the prompt.",
  ),
  humanOnly: z.boolean().default(true).describe(
    "Score only human-labelled cases.",
  ),
  cutoff: z.number().default(0.7),
  answerCutoff: z.number().default(0.8),
});
type CandidateArgs = z.infer<typeof CandidateArgs>;

const CandidateScoreSchema = ScoreSchema.extend({
  candidate: z.string(),
  kind: z.string(),
  model: z.string(),
  cases: z.number().int(),
  promotable: z.boolean(),
  scoredAt: z.iso.datetime(),
});

interface Context {
  writeResource: (
    spec: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
  readResource: (name: string) => Promise<Record<string, unknown> | null>;
  logger: { info: (msg: string, props: Record<string, unknown>) => void };
  queryData?: (predicate: string) => Promise<unknown[]>;
}

function countCases(cases: Case[]): string {
  const n = new Map<string, number>();
  for (const c of cases) {
    const k = `${c.task} ${c.labelSource}`;
    n.set(k, (n.get(k) ?? 0) + 1);
  }
  return [...n].map(([k, v]) => `${k} ${v}`).join(", ") || "none";
}

export const model = {
  type: "@puddleworks/owneval",
  version: "2026.11.23.1",
  globalArguments: z.object({}),
  resources: {
    evalset: {
      description: "Eval cases from the shadow log and seed files.",
      schema: EvalsetSchema,
      // Holds turn text, so it expires with the turns it came from.
      lifetime: "14d" as const,
      garbageCollection: 20,
    },
    score: {
      description:
        "How a candidate did on the eval set, and whether it may replace Jev.",
      schema: CandidateScoreSchema,
      lifetime: "infinite" as const,
      garbageCollection: 200,
    },
  },
  methods: {
    evalset: {
      description:
        "Build eval cases from the stored turns and replies plus seed files; store `evalset`.",
      arguments: EvalsetArgs,
      execute: async (args: EvalsetArgs, context: Context) => {
        const cases: Case[] = [];
        for (const f of args.seedFiles) {
          cases.push(...casesFromSeed(await Deno.readTextFile(f)));
        }
        if (args.fromLog) {
          if (!context.queryData) throw new Error("queryData is not available");
          const records = await context.queryData(
            'modelType == "@puddleworks/puddlerouter" && (name == "turn" || name == "reply") && version >= 0',
          );
          const labels = args.labelsFile
            ? await Deno.readTextFile(args.labelsFile)
            : "";
          const seen = new Set(cases.map((c) => `${c.task}:${c.text}`));
          for (const c of casesFromLog(records, labels)) {
            if (!seen.has(`${c.task}:${c.text}`)) cases.push(c);
          }
        }
        const data = {
          cases,
          counts: countCases(cases),
          builtAt: new Date().toISOString(),
        };
        const handle = await context.writeResource("evalset", "evalset", data);
        context.logger.info("Eval set: {counts}", { counts: data.counts });
        return { dataHandles: [handle] };
      },
    },
    candidate: {
      description:
        "Score a model on the stored eval set at the router's cut-offs; store `score` under its name.",
      arguments: CandidateArgs,
      execute: async (args: CandidateArgs, context: Context) => {
        const set = EvalsetSchema.parse(await context.readResource("evalset"));
        const cases = set.cases.filter((c) =>
          !args.humanOnly || c.labelSource === "human"
        );
        const endpoint = {
          baseUrl: args.baseUrl,
          model: args.model,
          apiKey: args.apiKey || undefined,
        };
        let answers;
        if (args.kind === "chat") {
          answers = [];
          for (const c of cases) {
            answers.push(
              await askChat(endpoint, c, pickShots(c, cases, args.shots)),
            );
          }
        } else {
          const routes = cases.filter((c) => c.task === "route");
          answers = headAnswers(
            routes,
            await embed(endpoint, routes.map((c) => c.text)),
          );
        }
        const s = score(cases, answers, args.cutoff, args.answerCutoff);
        const data = {
          ...s,
          candidate: args.name,
          kind: args.kind,
          model: args.model,
          cases: cases.length,
          promotable: promotable(s),
          scoredAt: new Date().toISOString(),
        };
        const handle = await context.writeResource("score", args.name, data);
        context.logger.info(
          "{name}: route {ok}/{n}, llm sent elsewhere {bad}, promotable {p}",
          {
            name: args.name,
            ok: s.routeCorrect,
            n: s.routeCases,
            bad: s.llmSentElsewhere,
            p: data.promotable,
          },
        );
        return { dataHandles: [handle] };
      },
    },
  },
};
