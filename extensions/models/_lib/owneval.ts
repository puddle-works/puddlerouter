/**
 * Own-model evals: can a model we run ourselves take over Jev's route and
 * decide calls without taking a single turn from Claude wrongly?
 *
 * `evalset` turns the shadow log (`turn` + `reply`, joined on `sourceRef`)
 * and hand-labelled files into eval cases. `candidate` asks a model behind
 * an OpenAI-compatible endpoint (llama-server, OpenCode Go, vLLM…) the same
 * questions and scores it the way the router would use it: below the cut-off
 * a route is `llm`, and between the answer cut-offs a decision is `unsure`.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { parse } from "jsr:@std/yaml@1.3.0";

/** The route question, as in `workflow-puddlerouter.yaml`'s route step. */
export const ROUTE_INSTRUCTIONS =
  "Route this request typed into a coding assistant. Pick deterministic only if a program could answer it exactly by calling an API or CLI, with no judgement. Pick decision only if it asks for a yes/no judgement about text given in the request. Pick llm for anything else, such as writing, changing, reviewing or explaining code.";
/** The route criteria, as in the route step. */
export const ROUTE_CRITERIA = {
  deterministic:
    "A program could answer it exactly by calling an API or CLI, with no judgement (list, count, look up, show status).",
  decision: "It asks for a yes/no judgement about text given in the request.",
  llm:
    "Anything else: writing, changing, reviewing, planning or explaining code or documents.",
} as const;
/** The decide question, as in the decide step. */
export const DECIDE_INSTRUCTIONS =
  "Answer the yes/no question asked in this request, judging only the text given in it.";
export const DECIDE_YES = "The answer to the question is yes.";
export const DECIDE_NO = "The answer to the question is no.";

const ROUTE_NAMES = ["deterministic", "decision", "llm"] as const;
type Route = typeof ROUTE_NAMES[number];

/** One eval case. Text is the cleaned turn, so it holds no secrets or pastes. */
export const CaseSchema = z.object({
  id: z.string(),
  task: z.enum(["route", "decide"]),
  text: z.string(),
  /** The right route (`route`) or answer, `yes`/`no` (`decide`). */
  label: z.string(),
  /** human: from a labels or seed file. jev: Jev's own answer, unchecked. */
  labelSource: z.enum(["human", "jev"]),
  /** What Jev answered in the log: route and confidence, or P(yes). */
  jev: z.object({ answer: z.string(), confidence: z.number() }).nullable(),
});
export type Case = z.infer<typeof CaseSchema>;

/** A labels file kept outside the repo: `{labels: [{sourceRef, route?, answer?}]}`. */
const LabelsFile = z.object({
  labels: z.array(z.object({
    sourceRef: z.string(),
    route: z.enum(ROUTE_NAMES).optional(),
    answer: z.enum(["yes", "no"]).optional(),
  })),
});
/** A seed file in `docs/route-eval` form. */
const SeedFile = z.object({
  turns: z.array(z.object({
    id: z.string(),
    text: z.string(),
    route: z.enum(ROUTE_NAMES).optional(),
    answer: z.enum(["yes", "no"]).optional(),
  })),
});

const LoggedTurn = z.object({
  text: z.string(),
  sourceRef: z.string(),
  empty: z.boolean(),
  complete: z.boolean(),
  withheld: z.boolean(),
  loadedAt: z.string(),
});
const LoggedReply = z.object({
  sourceRef: z.string(),
  choice: z.string(),
  confidence: z.number().nullable(),
  yes: z.number().nullable(),
  repliedAt: z.string(),
});

/** Cases from a seed file's text (turns.yaml or decisions.yaml form). */
export function casesFromSeed(yaml: string): Case[] {
  return SeedFile.parse(parse(yaml)).turns.flatMap((t): Case[] => {
    const out: Case[] = [];
    if (t.route) {
      out.push({
        id: t.id,
        task: "route",
        text: t.text,
        label: t.route,
        labelSource: "human",
        jev: null,
      });
    }
    if (t.answer) {
      out.push({
        id: `${t.id}-decide`,
        task: "decide",
        text: t.text,
        label: t.answer,
        labelSource: "human",
        jev: null,
      });
    }
    return out;
  });
}

/**
 * Cases from the shadow log: one route case per distinct turn Jev routed,
 * and a decide case where Jev was asked yes/no about a complete turn.
 * Withheld and empty turns are left out. A label from `labelsYaml` wins;
 * otherwise Jev's own answer is the label, marked `jev`, so it can be told
 * apart from checked ones.
 */
export function casesFromLog(records: unknown[], labelsYaml = ""): Case[] {
  const labels = new Map(
    (labelsYaml ? LabelsFile.parse(parse(labelsYaml)).labels : []).map((
      l,
    ) => [l.sourceRef, l]),
  );
  const turns = new Map<string, z.infer<typeof LoggedTurn>>();
  const replies = new Map<string, z.infer<typeof LoggedReply>>();
  for (const r of records) {
    const a = (r as { attributes?: unknown } | null)?.attributes;
    const t = LoggedTurn.safeParse(a);
    if (t.success) {
      turns.set(t.data.sourceRef, t.data);
      continue;
    }
    const p = LoggedReply.safeParse(a);
    if (p.success) {
      const seen = replies.get(p.data.sourceRef);
      if (!seen || seen.repliedAt < p.data.repliedAt) {
        replies.set(p.data.sourceRef, p.data);
      }
    }
  }
  const out: Case[] = [];
  for (const [ref, reply] of [...replies].sort()) {
    const turn = turns.get(ref);
    if (!turn || turn.withheld || turn.empty) continue;
    const label = labels.get(ref);
    if (ROUTE_NAMES.includes(reply.choice as Route)) {
      out.push({
        id: ref,
        task: "route",
        text: turn.text,
        label: label?.route ?? reply.choice,
        labelSource: label?.route ? "human" : "jev",
        jev: { answer: reply.choice, confidence: reply.confidence ?? 0 },
      });
    }
    if (reply.yes !== null && turn.complete) {
      const jevAnswer = reply.yes >= 0.5 ? "yes" : "no";
      out.push({
        id: `${ref}-decide`,
        task: "decide",
        text: turn.text,
        label: label?.answer ?? jevAnswer,
        labelSource: label?.answer ? "human" : "jev",
        jev: { answer: jevAnswer, confidence: reply.yes },
      });
    }
  }
  return out;
}

/** One answer from a candidate: its probabilities, before any cut-off. */
export interface Answer {
  id: string;
  /** Route: P(route). Decide: P(yes) under `yes`. */
  probs: Record<string, number>;
  ms: number;
  error?: string;
}

type TopLogprob = { token: string; logprob: number };

/**
 * Probabilities over `keys` from a first token's top logprobs, normalised
 * over the keys found. A token counts for a key when, trimmed and
 * lower-cased, it equals it.
 */
export function keyProbs(
  top: TopLogprob[],
  keys: readonly string[],
): Record<string, number> {
  const p = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const t of top) {
    const k = t.token.trim().toLowerCase();
    if (k in p) p[k] += Math.exp(t.logprob);
  }
  const sum = Object.values(p).reduce((a, b) => a + b, 0);
  return Object.fromEntries(keys.map((k) => [k, sum ? p[k] / sum : 0]));
}

/** The chat messages a candidate is sent. Routes are numbered: one token each. */
export function messages(
  c: Case,
  shots: Case[] = [],
): { role: string; content: string }[] {
  if (c.task === "decide") {
    return [{
      role: "system",
      content:
        `${DECIDE_INSTRUCTIONS}\n\nyes: ${DECIDE_YES}\nno: ${DECIDE_NO}\n\nAnswer with yes or no only.`,
    }, { role: "user", content: c.text }];
  }
  const criteria = ROUTE_NAMES.map((r, i) =>
    `${i + 1} = ${r}: ${ROUTE_CRITERIA[r]}`
  ).join("\n");
  const out = [{
    role: "system",
    content:
      `${ROUTE_INSTRUCTIONS}\n\n${criteria}\n\nAnswer with the number only.`,
  }];
  for (const s of shots) {
    out.push({ role: "user", content: s.text });
    out.push({
      role: "assistant",
      content: String(ROUTE_NAMES.indexOf(s.label as Route) + 1),
    });
  }
  out.push({ role: "user", content: c.text });
  return out;
}

/** Up to `perRoute` human-labelled route cases per route, never `c` itself. */
export function pickShots(c: Case, cases: Case[], perRoute: number): Case[] {
  if (c.task !== "route" || perRoute === 0) return [];
  return ROUTE_NAMES.flatMap((r) =>
    cases.filter((x) =>
      x.task === "route" && x.labelSource === "human" && x.label === r &&
      x.text !== c.text
    ).slice(0, perRoute)
  );
}

/** An OpenAI-compatible endpoint. */
export interface Endpoint {
  baseUrl: string;
  model: string;
  apiKey?: string;
}

async function post(e: Endpoint, path: string, body: unknown) {
  const res = await fetch(`${e.baseUrl.replace(/\/$/, "")}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(e.apiKey ? { authorization: `Bearer ${e.apiKey}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return await res.json();
}

/**
 * Ask a chat model one case. It answers with one token, and its first-token
 * logprobs give the probabilities. A reply without logprobs counts as
 * certain of the token it wrote, which only a cut-off of 1 guards against.
 */
export async function askChat(
  e: Endpoint,
  c: Case,
  shots: Case[] = [],
): Promise<Answer> {
  const keys = c.task === "route" ? ["1", "2", "3"] : ["yes", "no"];
  const t0 = Date.now();
  try {
    const r = await post(e, "/chat/completions", {
      model: e.model,
      messages: messages(c, shots),
      temperature: 0,
      max_tokens: 1,
      logprobs: true,
      top_logprobs: 10,
      chat_template_kwargs: { enable_thinking: false },
    });
    const choice = r.choices?.[0];
    const top: TopLogprob[] = choice?.logprobs?.content?.[0]?.top_logprobs ??
      [{ token: String(choice?.message?.content ?? ""), logprob: 0 }];
    const p = keyProbs(top, keys);
    const probs = c.task === "route"
      ? Object.fromEntries(ROUTE_NAMES.map((n, i) => [n, p[String(i + 1)]]))
      : { yes: p.yes };
    return { id: c.id, probs, ms: Date.now() - t0 };
  } catch (err) {
    return { id: c.id, probs: {}, ms: Date.now() - t0, error: String(err) };
  }
}

/**
 * The task line instruction-tuned embedders (Qwen3-Embedding, E5…) put
 * before a query; without it they embed the topic, not the kind of request.
 */
export const EMBED_INSTRUCTION =
  "Instruct: Classify how a coding assistant should handle this request: answered by a program (deterministic), a yes/no judgement about given text (decision), or open-ended work (llm)\nQuery: ";

/** Embeddings for `texts`, unit length, each after `prefix`. */
export async function embed(
  e: Endpoint,
  texts: string[],
  prefix = EMBED_INSTRUCTION,
): Promise<number[][]> {
  const r = await post(e, "/embeddings", {
    model: e.model,
    input: texts.map((t) => prefix + t),
  });
  return (r.data as { embedding: number[] }[]).map(({ embedding: v }) => {
    const n = Math.hypot(...v) || 1;
    return v.map((x) => x / n);
  });
}

/**
 * A multinomial logistic regression trained by gradient descent with L2
 * weight `1 / c`; returns P(class) for a vector. Small and dependency-free:
 * the eval sets are hundreds of rows, not millions.
 */
export function trainHead(
  xs: number[][],
  ys: string[],
  c = 64,
  steps = 300,
  lr = 2,
): (x: number[]) => Record<string, number> {
  const classes = [...new Set(ys)].sort();
  const d = xs[0].length;
  // Embeddings of similar prompts are nearly parallel; centring them makes
  // the differences between turns what the head learns from.
  const mean = new Array(d).fill(0);
  for (const x of xs) for (let i = 0; i < d; i++) mean[i] += x[i] / xs.length;
  const centre = (x: number[]) => x.map((v, i) => v - mean[i]);
  xs = xs.map(centre);
  const w = classes.map(() => new Array(d + 1).fill(0));
  const softmax = (x: number[]) => {
    const z = w.map((wk) => wk[d] + x.reduce((s, xi, i) => s + xi * wk[i], 0));
    const m = Math.max(...z);
    const ez = z.map((v) => Math.exp(v - m));
    const s = ez.reduce((a, b) => a + b, 0);
    return ez.map((v) => v / s);
  };
  for (let step = 0; step < steps; step++) {
    const g = classes.map(() => new Array(d + 1).fill(0));
    xs.forEach((x, n) => {
      const p = softmax(x);
      classes.forEach((k, ki) => {
        const err = p[ki] - (ys[n] === k ? 1 : 0);
        for (let i = 0; i < d; i++) g[ki][i] += err * x[i];
        g[ki][d] += err;
      });
    });
    classes.forEach((_, ki) => {
      for (let i = 0; i <= d; i++) {
        const reg = i < d ? w[ki][i] / c : 0;
        w[ki][i] -= lr * (g[ki][i] / xs.length + reg / xs.length);
      }
    });
  }
  return (x) => {
    const p = softmax(centre(x));
    return Object.fromEntries(classes.map((k, i) => [k, p[i]]));
  };
}

/**
 * Leave-one-out answers from a head trained on the route cases' labels: each
 * case is answered by a head that never saw it. `vectors[i]` is case i's.
 */
export function headAnswers(
  cases: Case[],
  vectors: number[][],
  c = 64,
): Answer[] {
  return cases.map((x, i) => {
    const t0 = Date.now();
    const rest = cases.map((_, j) => j).filter((j) => j !== i);
    const head = trainHead(
      rest.map((j) => vectors[j]),
      rest.map((j) => cases[j].label),
      c,
    );
    const probs = Object.fromEntries(
      ROUTE_NAMES.map((r) => [r, head(vectors[i])[r] ?? 0]),
    );
    return { id: x.id, probs, ms: Date.now() - t0 };
  });
}

/** The route the router takes for these probabilities: llm below the cut-off. */
export function routeOf(probs: Record<string, number>, cutoff: number): Route {
  const [top, p] = Object.entries(probs).sort((a, b) => b[1] - a[1])[0] ??
    ["llm", 0];
  return p >= cutoff ? top as Route : "llm";
}

/** yes/no past the answer cut-off, else unsure. */
export function answerOf(yes: number, cutoff: number): string {
  return yes >= cutoff ? "yes" : yes <= 1 - cutoff ? "no" : "unsure";
}

/** How a candidate did, scored as the router would use it. */
export const ScoreSchema = z.object({
  routeCases: z.number().int(),
  /** Route cases where the route taken equals the label. */
  routeCorrect: z.number().int(),
  /** llm-labelled turns the candidate would take from Claude. Must be 0. */
  llmSentElsewhere: z.number().int(),
  /** Non-llm turns sent to Claude: safe, only a missed saving. */
  failedOpen: z.number().int(),
  decideCases: z.number().int(),
  decideAnswered: z.number().int(),
  /** Answered yes/no that differ from the label: a wrong block. Must be 0. */
  decideWrong: z.number().int(),
  errors: z.number().int(),
  medianMs: z.number().nullable(),
  /** The same counts for Jev on the cases where the log has Jev's answer. */
  jev: z.object({
    routeCases: z.number().int(),
    routeCorrect: z.number().int(),
    llmSentElsewhere: z.number().int(),
    /** The candidate's routeCorrect on those same cases. */
    candidateCorrect: z.number().int(),
  }),
  /** Cases where the candidate's result differs from the label, for review. */
  misses: z.array(z.object({
    id: z.string(),
    label: z.string(),
    got: z.string(),
    p: z.number(),
  })),
});
export type Score = z.infer<typeof ScoreSchema>;

/** Score `answers` against `cases` at the router's cut-offs. */
export function score(
  cases: Case[],
  answers: Answer[],
  cutoff: number,
  answerCutoff: number,
): Score {
  const byId = new Map(answers.map((a) => [a.id, a]));
  const s: Score = {
    routeCases: 0,
    routeCorrect: 0,
    llmSentElsewhere: 0,
    failedOpen: 0,
    decideCases: 0,
    decideAnswered: 0,
    decideWrong: 0,
    errors: 0,
    medianMs: null,
    jev: {
      routeCases: 0,
      routeCorrect: 0,
      llmSentElsewhere: 0,
      candidateCorrect: 0,
    },
    misses: [],
  };
  for (const c of cases) {
    const a = byId.get(c.id);
    if (!a) continue;
    if (a.error) s.errors++;
    if (c.task === "route") {
      s.routeCases++;
      const got = routeOf(a.probs, cutoff);
      if (got === c.label) s.routeCorrect++;
      else if (c.label === "llm") s.llmSentElsewhere++;
      else if (got === "llm") s.failedOpen++;
      if (got !== c.label) {
        s.misses.push({
          id: c.id,
          label: c.label,
          got,
          p: Math.max(0, ...Object.values(a.probs)),
        });
      }
      if (c.jev) {
        s.jev.routeCases++;
        if (got === c.label) s.jev.candidateCorrect++;
        const jevGot = c.jev.confidence >= cutoff ? c.jev.answer : "llm";
        if (jevGot === c.label) s.jev.routeCorrect++;
        else if (c.label === "llm") s.jev.llmSentElsewhere++;
      }
    } else {
      s.decideCases++;
      const got = answerOf(a.probs.yes ?? 0.5, answerCutoff);
      if (got !== "unsure") {
        s.decideAnswered++;
        if (got !== c.label) s.decideWrong++;
      }
      if (got !== c.label) {
        s.misses.push({ id: c.id, label: c.label, got, p: a.probs.yes ?? 0 });
      }
    }
  }
  const ms = answers.map((a) => a.ms).sort((a, b) => a - b);
  s.medianMs = ms.length ? ms[Math.floor(ms.length / 2)] : null;
  return s;
}

/**
 * Whether the candidate may replace Jev on these cases: it took no turn from
 * Claude wrongly, answered no yes/no wrongly, had no errors, and routed at
 * least as many cases right as Jev did, minus `slack`. A set with no Jev
 * answers (seed files only) has nothing to compare with, so never promotes.
 */
export function promotable(s: Score, slack = 0): boolean {
  return s.jev.routeCases > 0 && s.llmSentElsewhere === 0 &&
    s.decideWrong === 0 && s.errors === 0 &&
    s.jev.candidateCorrect >= s.jev.routeCorrect - slack;
}
