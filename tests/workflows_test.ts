/**
 * Checks across the repo's workflow files.
 *
 * Run with: make test
 */
import { assert, assertEquals } from "jsr:@std/assert@1";
import { parse } from "jsr:@std/yaml@1.3.0";

interface Step {
  name: string;
  allowFailure?: boolean;
  guard?: string;
  dependsOn?: Array<{ step: string; condition: { type: string } }>;
  task: {
    type?: string;
    modelIdOrName?: string;
    methodName?: string;
    workflowIdOrName?: string;
    inputs?: unknown;
  };
}
interface Workflow {
  jobs: Array<{ steps: Step[] }>;
}

async function routeQuestion(file: string) {
  const path = new URL(`../workflows/${file}`, import.meta.url);
  const wf = parse(await Deno.readTextFile(path)) as Workflow;
  const step = wf.jobs.flatMap((j) => j.steps).find((s) => s.name === "route");
  if (!step) throw new Error(`${file} has no route step`);
  assertEquals(step.task.modelIdOrName, "jev");
  assertEquals(step.task.methodName, "choice");
  const { instructions, criteria } = step.task.inputs as {
    instructions: string;
    criteria: Record<string, string>;
  };
  return { instructions, criteria };
}

Deno.test("the router asks Jev the question the route eval scored", async () => {
  assertEquals(
    await routeQuestion("workflow-puddlerouter.yaml"),
    await routeQuestion("workflow-puddlerouter-route-eval.yaml"),
  );
});

async function stepOf(file: string, name: string): Promise<Step> {
  const path = new URL(`../workflows/${file}`, import.meta.url);
  const wf = parse(await Deno.readTextFile(path)) as Workflow;
  const step = wf.jobs.flatMap((j) => j.steps).find((s) => s.name === name);
  if (!step) throw new Error(`${file} has no ${name} step`);
  return step;
}

async function decisionQuestion(file: string) {
  const step = await stepOf(file, "decide");
  assertEquals(step.task.modelIdOrName, "jev");
  assertEquals(step.task.methodName, "noul");
  const { instructions, yes, no } = step.task.inputs as Record<string, string>;
  return { instructions, yes, no };
}

Deno.test("the router asks Jev the decision question the decision eval scored", async () => {
  assertEquals(
    await decisionQuestion("workflow-puddlerouter.yaml"),
    await decisionQuestion("workflow-puddlerouter-decision-eval.yaml"),
  );
});

Deno.test("the route step is skipped for an empty or withheld turn", async () => {
  const step = await stepOf("workflow-puddlerouter.yaml", "route");
  const guard = step.guard ?? "";
  assert(guard.includes("steps.load.outputs.empty"));
  assert(guard.includes("steps.load.outputs.withheld"));
});

Deno.test("the decide step only runs for a confident decision on a complete turn", async () => {
  const step = await stepOf("workflow-puddlerouter.yaml", "decide");
  assertEquals(step.allowFailure, true);
  const guard = step.guard ?? "";
  for (
    const part of [
      "steps.load.outputs.complete",
      'steps.route.outputs.choice == "decision"',
      "steps.route.outputs.confidence >= inputs.cutoff",
    ]
  ) assert(guard.includes(part), `guard lacks ${part}`);
});

Deno.test("reply runs after decide whatever happened and gets its answer", async () => {
  const step = await stepOf("workflow-puddlerouter.yaml", "reply");
  assert(
    step.dependsOn?.some((d) =>
      d.step === "decide" && d.condition.type === "always"
    ),
  );
  const inputs = step.task.inputs as Record<string, string>;
  assert(inputs.yes.includes("steps.decide.outputs.noul"));
  assert(inputs.complete.includes("steps.load.outputs.complete"));
  assert(inputs.answerCutoff.includes("inputs.answerCutoff"));
});

Deno.test("search, pick and execute only run for the deterministic route and its match", async () => {
  const wf = "workflow-puddlerouter.yaml";
  const guards: Record<string, string[]> = {
    search: [
      'steps.route.outputs.choice == "deterministic"',
      "steps.match.outputs.matched",
    ],
    pick: ['steps.search.outputs.kind == "candidates"'],
    execute: ["steps.match.outputs.matched"],
  };
  for (const [name, parts] of Object.entries(guards)) {
    const step = await stepOf(wf, name);
    assertEquals(step.allowFailure, true, name);
    for (const part of parts) {
      assert((step.guard ?? "").includes(part), `${name} guard lacks ${part}`);
    }
  }
});

Deno.test("recipes are matched and run by @puddleworks/recipes, search by the router", async () => {
  const wf = "workflow-puddlerouter.yaml";
  const match = await stepOf(wf, "match");
  assertEquals(match.task.modelIdOrName, "recipes");
  assertEquals(match.task.methodName, "match");
  const execute = await stepOf(wf, "execute");
  assertEquals(execute.task.modelIdOrName, "recipes");
  assertEquals(execute.task.methodName, "execute");
  const inputs = execute.task.inputs as Record<string, string>;
  assert(inputs.recipeId.includes("steps.match.outputs.recipeId"));
  assert(inputs.captures.includes("steps.match.outputs.captures"));
  assert(inputs.repoDir.includes("inputs.repoDir"));
  assert(inputs.sessionId.includes("inputs.sessionId"));
  assert(inputs.mode.includes("inputs.mode"));
  const search = await stepOf(wf, "search");
  assertEquals(search.task.modelIdOrName, "puddlerouter");
  assertEquals(search.task.methodName, "search");
  assert(
    search.dependsOn?.some((d) =>
      d.step === "match" && d.condition.type === "always"
    ),
  );
  const pick = await stepOf(wf, "pick");
  assert(pick.dependsOn?.some((d) => d.step === "search"));
  assert(
    (pick.task.inputs as Record<string, string>).criteria.includes(
      "steps.search.outputs.criteria",
    ),
  );
});

Deno.test("confirm runs after load, live with a session only, and never fails the run", async () => {
  const step = await stepOf("workflow-puddlerouter.yaml", "confirm");
  assertEquals(step.task.modelIdOrName, "recipes");
  assertEquals(step.task.methodName, "confirm");
  assertEquals(step.allowFailure, true);
  assert(step.dependsOn?.some((d) => d.step === "load"));
  const guard = step.guard ?? "";
  assert(guard.includes('inputs.mode != "live"'), "shadow has no side effects");
  assert(guard.includes('inputs.sessionId == ""'));
  const inputs = step.task.inputs as Record<string, string>;
  assert(inputs.sessionId.includes("inputs.sessionId"));
  assert(inputs.repoDir.includes("inputs.repoDir"));
  // "capture: yes" is a request to log, not a reply to a plan.
  assert(inputs.text.includes("steps.load.outputs.capture"));
  assert(inputs.text.includes("steps.load.outputs.text"));
});

Deno.test("the workflow takes the session id as an input, never in the turn", async () => {
  const wf = await readYaml("workflows/workflow-puddlerouter.yaml") as {
    inputs: { properties: Record<string, { default?: unknown }> };
  };
  assertEquals(wf.inputs.properties.sessionId?.default, "");
});

Deno.test("a yes that confirm handled skips every other step", async () => {
  const wf = "workflow-puddlerouter.yaml";
  for (const name of ["merged", "route", "decide", "match", "search"]) {
    const step = await stepOf(wf, name);
    const guard = step.guard ?? "";
    for (
      const part of [
        'steps.confirm.outputs.action == "ran"',
        'steps.confirm.outputs.action == "refused"',
      ]
    ) assert(guard.includes(part), `${name} guard lacks ${part}`);
    assert(
      step.dependsOn?.some((d) =>
        d.step === "confirm" && d.condition.type === "always"
      ),
      `${name} lacks an always dep on confirm`,
    );
  }
});

Deno.test("reply waits for confirm, pick and execute and gets their results", async () => {
  const step = await stepOf("workflow-puddlerouter.yaml", "reply");
  for (const name of ["confirm", "match", "search", "pick", "execute"]) {
    assert(
      step.dependsOn?.some((d) =>
        d.step === name && d.condition.type === "always"
      ),
      name,
    );
  }
  const inputs = step.task.inputs as Record<string, string>;
  assert(inputs.resultText.includes("steps.execute.outputs.text"));
  assert(inputs.resultAction.includes("steps.execute.outputs.action"));
  assert(inputs.pickChoice.includes("steps.pick.outputs.choice"));
  assert(inputs.matchKind.includes("steps.match.outputs.matched"));
  assert(inputs.matchKind.includes("steps.search.outputs.kind"));
  assert(inputs.recipeId.includes("steps.match.outputs.recipeId"));
  assert(inputs.candidates.includes("steps.search.outputs.candidates"));
  const fields: Record<string, string> = {
    confirmAction: "action",
    confirmOk: "ok",
    confirmText: "text",
    confirmError: "error",
    confirmRecipeId: "recipeId",
  };
  for (const [input, field] of Object.entries(fields)) {
    assert(
      inputs[input]?.includes(`steps.confirm.outputs.${field}`),
      `reply ${input} lacks confirm.${field}`,
    );
  }
});

Deno.test("raise logs a Capture request, only in live mode for a turn nothing can answer, keyed by sourceRef", async () => {
  const step = await stepOf("workflow-puddlerouter.yaml", "raise");
  assertEquals(step.allowFailure, true);
  assertEquals(step.task.type, "workflow");
  assertEquals(step.task.workflowIdOrName, "@puddleworks/capture-log-request");
  const guard = step.guard ?? "";
  for (
    const part of [
      'inputs.mode == "live"',
      'steps.search.outputs.kind != "failed"',
      'steps.search.outputs.kind == "candidates"',
      'steps.pick.outputs.choice != "none"',
      "steps.pick.outputs.confidence >= inputs.cutoff",
    ]
  ) assert(guard.includes(part), `guard lacks ${part}`);
  const inputs = step.task.inputs as Record<string, string>;
  assert(inputs.title.includes("steps.search.outputs.requestTitle"));
  assert(
    inputs.description.includes("steps.search.outputs.requestDescription"),
  );
  assert(inputs.sourceRef.includes("steps.search.outputs.requestKey"));
  assert(inputs.phrase.includes("steps.search.outputs.requestPhrase"));
  assert(
    inputs.candidateExtensions.includes(
      "steps.search.outputs.requestCandidates",
    ),
  );
  assert(inputs.requester.includes("steps.search.outputs.requestRequester"));
  const reply = await stepOf("workflow-puddlerouter.yaml", "reply");
  const url = (reply.task.inputs as Record<string, string>).requestUrl;
  for (
    const part of [
      "inputs.captureUrl",
      '"/requests/"',
      'steps.raise.outputs["create-request"].id',
    ]
  ) assert(url.includes(part), `requestUrl lacks ${part}`);
});

// capture-log-request calls this instance; Capture's requests live in this
// repo's swamp data, logged as Intake Bot so its earlier sourceRefs still match.
Deno.test("the capture instance keeps Capture here and logs as Intake Bot", async () => {
  const def = await readYaml(
    "models/@puddleworks/capture/requests/capture.yaml",
  ) as {
    type: string;
    name: string;
    globalArguments: Record<string, string>;
  };
  assertEquals(def.type, "@puddleworks/capture/requests");
  assertEquals(def.name, "capture");
  assertEquals(def.globalArguments.defaultAs, "intake-bot@example.com");
  assertEquals(def.globalArguments.appUrl, "http://127.0.0.1:3002");
  const viewer = await readYaml(
    "models/@puddleworks/capture/web/viewer.yaml",
  ) as { type: string; name: string };
  assertEquals(viewer.type, "@puddleworks/capture/web");
  assertEquals(viewer.name, "viewer");
  const wf = await readYaml("workflows/workflow-puddlerouter.yaml") as {
    inputs: { properties: Record<string, { default?: unknown }> };
  };
  assertEquals(
    wf.inputs.properties.captureUrl?.default,
    def.globalArguments.appUrl,
  );
  assertEquals(wf.inputs.properties.issueRepo, undefined);
  const manifest = await readYaml("manifest.yaml") as {
    dependencies: string[];
  };
  assert(manifest.dependencies.includes("@puddleworks/capture"));
  assert(!manifest.dependencies.includes("@puddleworks/capture-client"));
});

async function readYaml(path: string) {
  return parse(await Deno.readTextFile(new URL(`../${path}`, import.meta.url)));
}

// The @mesgme collective is on swamp's Free plan, which cannot publish
// privately; @puddleworks can. The hook calls the workflow by this name too.
Deno.test("the extension, model and workflow are all @puddleworks/puddlerouter", async () => {
  const name = "@puddleworks/puddlerouter";
  const manifest = await readYaml("manifest.yaml") as { name: string };
  const wf = await readYaml("workflows/workflow-puddlerouter.yaml") as {
    name: string;
  };
  const def = await readYaml(
    "models/@puddleworks/puddlerouter/puddlerouter.yaml",
  ) as { type: string };
  assertEquals(manifest.name, name);
  assertEquals(wf.name, name);
  assertEquals(def.type, name);
});

Deno.test("recall runs after load and every Jev step is skipped when it holds the answer", async () => {
  const wf = "workflow-puddlerouter.yaml";
  const recall = await stepOf(wf, "recall");
  assertEquals(recall.task.modelIdOrName, "puddlerouter");
  assertEquals(recall.task.methodName, "recall");
  assertEquals(recall.allowFailure, false);
  assert(recall.dependsOn?.some((d) => d.step === "load"));
  const flags: Record<string, string> = {
    route: "hasRoute",
    decide: "hasDecision",
    pick: "hasPick",
  };
  for (const [name, flag] of Object.entries(flags)) {
    const step = await stepOf(wf, name);
    assert(
      (step.guard ?? "").includes(`steps.recall.outputs.${flag}`),
      `${name} guard lacks recall.${flag}`,
    );
    assert(
      step.dependsOn?.some((d) => d.step === "recall"),
      `${name} lacks recall dep`,
    );
  }
  const reply = await stepOf(wf, "reply");
  const inputs = reply.task.inputs as Record<string, string>;
  assert(inputs.recalled.includes("steps.recall.outputs"));
  assert(reply.dependsOn?.some((d) => d.step === "recall"));
});

Deno.test("the route cache version is set", async () => {
  const src = await Deno.readTextFile(
    new URL("../extensions/models/puddlerouter.ts", import.meta.url),
  );
  assert(/export const ROUTE_CACHE_VERSION = "v\d+"/.test(src));
});

Deno.test("the router leans on @puddleworks/recipes and ships no sync of its own", async () => {
  const manifest = await readYaml("manifest.yaml") as {
    workflows: string[];
    dependencies: string[];
  };
  assert(manifest.dependencies.includes("@puddleworks/recipes"));
  assert(!manifest.workflows.includes("workflow-puddlerouter-recipes-sync.yaml"));
  const def = await readYaml("models/@puddleworks/recipes/recipes.yaml") as {
    type: string;
    name: string;
  };
  assertEquals([def.type, def.name], ["@puddleworks/recipes", "recipes"]);
});

Deno.test("the manifest names the hook's default mode", async () => {
  const hook = await Deno.readTextFile(
    new URL("../hooks/puddlerouter.sh", import.meta.url),
  );
  const mode = /^MODE="\$\{PUDDLEROUTER_MODE:-(\w+)\}"$/m.exec(hook)?.[1];
  assertEquals(mode, "live");
  const { description } = await readYaml("manifest.yaml") as {
    description: string;
  };
  assert(
    description.includes("In live mode, the hook's default,"),
    description,
  );
  assert(!/shadow mode \(the default\)/.test(description), description);
});

Deno.test("the key check asks Jev a small question daily and raises one issue per outage", async () => {
  const file = "workflow-puddlerouter-key-check.yaml";
  const check = await stepOf(file, "check");
  assertEquals(check.task.modelIdOrName, "jev");
  // Not models: OpenCode Zen lists models in a shape @swamp/typesafe-ai
  // rejects, so that check never passed. choice is the call routing makes.
  assertEquals(check.task.methodName, "choice");
  assertEquals((check.task.inputs as Record<string, string>).name, "key-check");
  assertEquals(check.allowFailure, true);
  const raise = await stepOf(file, "raise");
  assertEquals(raise.task.modelIdOrName, "github");
  assertEquals(raise.task.methodName, "create_issue");
  assert(
    raise.dependsOn?.some((d) =>
      d.step === "check" && d.condition.type === "failed"
    ),
  );
  const inputs = raise.task.inputs as Record<string, string>;
  assert(inputs.repo.includes("inputs.repo"));
  // A successful check stores a new version of jev's choice-key-check data,
  // so the key changes after each recovery and stays the same during an
  // outage.
  assert(
    inputs.idempotencyKey.includes(
      'data.listVersions("jev", "choice-key-check")',
    ),
  );
  const wf = await readYaml(`workflows/${file}`) as {
    name: string;
    trigger: { schedule: string };
    inputs: { properties: { repo: { default: string } } };
  };
  assertEquals(wf.name, "@puddleworks/puddlerouter-key-check");
  assertEquals(wf.trigger.schedule, "0 8 * * *");
  // No default repo: an adopter's failed check must never raise an issue in
  // puddle-works/puddlerouter. Without a repo the raise step is skipped.
  assertEquals(wf.inputs.properties.repo.default, "");
  assertEquals(raise.guard, '${{ inputs.repo == "" }}');
  const manifest = await readYaml("manifest.yaml") as { workflows: string[] };
  assert(manifest.workflows.includes(file));
});

Deno.test("jev uses the paid jev-1.13 model, not the free tier", async () => {
  const jev = await readYaml("models/@swamp/typesafe-ai/jev.yaml") as {
    globalArguments: { model: string };
  };
  assertEquals(jev.globalArguments.model, "jev-1.13");
});

const MERGED = "steps.merged.outputs.matched";

Deno.test("merged runs after load, never for an empty or withheld turn, and never blocks", async () => {
  const wf = "workflow-puddlerouter.yaml";
  const step = await stepOf(wf, "merged");
  assertEquals(step.task.modelIdOrName, "puddlerouter");
  assertEquals(step.task.methodName, "merged");
  assertEquals(step.allowFailure, true);
  assert(step.dependsOn?.some((d) => d.step === "load"));
  const guard = step.guard ?? "";
  assert(guard.includes("steps.load.outputs.empty"));
  assert(guard.includes("steps.load.outputs.withheld"));
  const inputs = step.task.inputs as Record<string, string>;
  assert(inputs.text.includes("steps.load.outputs.text"));
});

Deno.test("a merged turn skips Jev and the recipe search", async () => {
  const wf = "workflow-puddlerouter.yaml";
  for (const name of ["route", "decide", "match", "search"]) {
    const step = await stepOf(wf, name);
    assert((step.guard ?? "").includes(MERGED), `${name} guard lacks merged`);
    assert(
      step.dependsOn?.some((d) =>
        d.step === "merged" && d.condition.type === "always"
      ),
      `${name} lacks an always dep on merged`,
    );
  }
});

Deno.test("reply waits for merged and gets its result", async () => {
  const step = await stepOf("workflow-puddlerouter.yaml", "reply");
  assert(
    step.dependsOn?.some((d) =>
      d.step === "merged" && d.condition.type === "always"
    ),
  );
  const inputs = step.task.inputs as Record<string, string>;
  const fields: Record<string, string> = {
    mergedMatched: "matched",
    mergedOk: "ok",
    mergedText: "text",
    mergedSummary: "summary",
    mergedError: "error",
  };
  for (const [input, field] of Object.entries(fields)) {
    assert(
      inputs[input]?.includes(`steps.merged.outputs.${field}`),
      `reply ${input} lacks merged.${field}`,
    );
  }
});

Deno.test("the manifest ships the worktree_list extension and its dependencies", async () => {
  const manifest = await readYaml("manifest.yaml") as {
    models: string[];
    dependencies?: string[];
  };
  assert(manifest.models.includes("git_worktrees.ts"));
  for (const dep of ["@swamp/git", "@webframp/github"]) {
    assert(manifest.dependencies?.includes(dep), `dependencies lack ${dep}`);
  }
  const git = await readYaml("models/@swamp/git/git.yaml") as {
    type: string;
    name: string;
  };
  assertEquals([git.type, git.name], ["@swamp/git", "git"]);
});

Deno.test("every manifest dependency is pinned in upstream_extensions.json", async () => {
  const manifest = await readYaml("manifest.yaml") as {
    dependencies?: string[];
  };
  const path = new URL(
    "../extensions/models/upstream_extensions.json",
    import.meta.url,
  );
  const lock = JSON.parse(await Deno.readTextFile(path)) as Record<
    string,
    { version: string }
  >;
  for (const dep of manifest.dependencies ?? []) {
    assert(lock[dep]?.version, `upstream_extensions.json lacks ${dep}`);
  }
});

const CAPTURE = "steps.load.outputs.capture";

Deno.test("a capture: turn skips Jev and the merged check", async () => {
  const wf = "workflow-puddlerouter.yaml";
  for (const name of ["merged", "route", "decide"]) {
    const step = await stepOf(wf, name);
    assert((step.guard ?? "").includes(CAPTURE), `${name} guard lacks capture`);
  }
});

Deno.test("a capture: turn skips recipes and goes to search, unless empty or withheld", async () => {
  const wf = "workflow-puddlerouter.yaml";
  const match = await stepOf(wf, "match");
  assert((match.guard ?? "").includes(CAPTURE), "match guard lacks capture");
  const search = await stepOf(wf, "search");
  const guard = search.guard ?? "";
  for (
    const part of [
      CAPTURE,
      "steps.load.outputs.empty",
      "steps.load.outputs.withheld",
    ]
  ) assert(guard.includes(part), `search guard lacks ${part}`);
  const inputs = search.task.inputs as Record<string, string>;
  assert(inputs.capture?.includes(CAPTURE));
});

Deno.test("reply knows the turn had a capture: prefix", async () => {
  const step = await stepOf("workflow-puddlerouter.yaml", "reply");
  const inputs = step.task.inputs as Record<string, string>;
  assert(inputs.capture?.includes(CAPTURE));
});

const ALWAYS_LLM = "steps.alwaysLlm.outputs.matched";

function alwaysDep(step: Step, on: string): boolean {
  return step.dependsOn?.some((d) =>
    d.step === on && d.condition.type === "always"
  ) ?? false;
}

Deno.test("alwaysLlm runs right after load, never for an empty, withheld or capture: turn, and never blocks", async () => {
  const wf = "workflow-puddlerouter.yaml";
  const step = await stepOf(wf, "alwaysLlm");
  assertEquals(step.task.modelIdOrName, "puddlerouter");
  assertEquals(step.task.methodName, "alwaysLlm");
  assertEquals(step.allowFailure, true);
  assert(step.dependsOn?.some((d) => d.step === "load"));
  const guard = step.guard ?? "";
  for (const part of ["empty", "withheld", "capture"]) {
    assert(guard.includes(`steps.load.outputs.${part}`), part);
  }
  const inputs = step.task.inputs as Record<string, string>;
  assert(inputs.text.includes("steps.load.outputs.text"));
  assert(inputs.repoDir.includes("inputs.repoDir"));
});

Deno.test("an always-LLM phrase skips everything but confirm and reply", async () => {
  const wf = "workflow-puddlerouter.yaml";
  for (const name of ["merged", "match", "route", "decide", "search"]) {
    const step = await stepOf(wf, name);
    assert((step.guard ?? "").includes(ALWAYS_LLM), `${name} guard lacks it`);
    assert(alwaysDep(step, "alwaysLlm"), `${name} lacks an always dep`);
  }
  const confirm = await stepOf(wf, "confirm");
  assert(!(confirm.guard ?? "").includes(ALWAYS_LLM));
  assert(alwaysDep(confirm, "alwaysLlm"));
  // A listed phrase is never a yes, so it drops the plan and runs nothing.
  const inputs = confirm.task.inputs as Record<string, string>;
  assert(inputs.text.includes(ALWAYS_LLM));
});

Deno.test("reply waits for alwaysLlm and gets its result", async () => {
  const step = await stepOf("workflow-puddlerouter.yaml", "reply");
  assert(alwaysDep(step, "alwaysLlm"));
  const inputs = step.task.inputs as Record<string, string>;
  assert(inputs.alwaysLlm?.includes(ALWAYS_LLM));
});

Deno.test("match runs before the route and does not look at it", async () => {
  const wf = "workflow-puddlerouter.yaml";
  const match = await stepOf(wf, "match");
  const guard = match.guard ?? "";
  assert(!guard.includes("steps.route"), "guard looks at the route");
  assert(!guard.includes("steps.recall"), "guard looks at the cached route");
  assert(!match.dependsOn?.some((d) => d.step === "route"));
  for (
    const part of [
      "steps.load.outputs.empty",
      "steps.load.outputs.withheld",
      "steps.load.outputs.capture",
      "steps.merged.outputs.matched",
      'steps.confirm.outputs.action == "ran"',
      ALWAYS_LLM,
    ]
  ) assert(guard.includes(part), `match guard lacks ${part}`);
});

Deno.test("a matched recipe skips route, decide and search, and a failed match does not", async () => {
  const wf = "workflow-puddlerouter.yaml";
  for (const name of ["route", "decide", "search"]) {
    const step = await stepOf(wf, name);
    assert(
      (step.guard ?? "").includes(
        "has(steps.match) && has(steps.match.outputs) && steps.match.outputs.matched",
      ),
      `${name} guard lacks the match, with has() so a failed match carries on`,
    );
    assert(alwaysDep(step, "match"), `${name} lacks an always dep on match`);
  }
  assertEquals((await stepOf(wf, "match")).allowFailure, true);
});

// Issue #25: log what a turn's first piece would hit. Nothing acts on it, and
// the reply never waits for it: the hook starts it as it exits.
Deno.test("the router workflow has no split step, so the reply never waits for it", async () => {
  const path = new URL(
    "../workflows/workflow-puddlerouter.yaml",
    import.meta.url,
  );
  const wf = parse(await Deno.readTextFile(path)) as Workflow;
  for (const step of wf.jobs.flatMap((j) => j.steps)) {
    assert(step.task.methodName !== "split", step.name);
    assert(!JSON.stringify(step).includes("steps.split"), step.name);
  }
});

Deno.test("puddlerouter-split runs split alone, from the turn file", async () => {
  const path = new URL(
    "../workflows/workflow-puddlerouter-split.yaml",
    import.meta.url,
  );
  const wf = parse(await Deno.readTextFile(path)) as Workflow & {
    name: string;
    tags: Record<string, string>;
  };
  assertEquals(wf.name, "@puddleworks/puddlerouter-split");
  assert(wf.tags.maxReruns && wf.tags.maxWallClock);
  const steps = wf.jobs.flatMap((j) => j.steps);
  assertEquals(steps.map((s) => s.task.methodName), ["split"]);
  assertEquals(steps[0].task.modelIdOrName, "puddlerouter");
  // The turn text only travels as a file.
  assertEquals(steps[0].task.inputs, {
    turnFile: "${{ inputs.turnFile }}",
    repoDir: "${{ inputs.repoDir }}",
  });
  const manifest = parse(
    await Deno.readTextFile(new URL("../manifest.yaml", import.meta.url)),
  ) as { workflows: string[] };
  assert(manifest.workflows.includes("workflow-puddlerouter-split.yaml"));
});

// Issue #20: the decision question asked on commit subjects and pull request
// text, outside chat. The judge steps must ask exactly what the router's
// decide step asks, so the scoring at 0.8 carries over.
Deno.test("the commit and pull request checks ask Jev the decision question the decision eval scored", async () => {
  const decide = await decisionQuestion("workflow-puddlerouter.yaml");
  const judged: Array<[string, string[]]> = [
    ["workflow-puddlerouter-commit-check.yaml", ["judge"]],
    ["workflow-puddlerouter-pr-check.yaml", ["judgeTitle", "judgeDescription"]],
  ];
  for (const [file, names] of judged) {
    for (const name of names) {
      const step = await stepOf(file, name);
      assertEquals(step.task.modelIdOrName, "jev");
      assertEquals(step.task.methodName, "noul");
      const { instructions, yes, no } = step.task.inputs as Record<
        string,
        string
      >;
      assertEquals({ instructions, yes, no }, decide, `${file} ${name}`);
    }
  }
});

Deno.test("the checks judge only what code cannot check, and a failed judge only loses the judgement", async () => {
  const commit = await stepOf("workflow-puddlerouter-commit-check.yaml", "judge");
  assertEquals(commit.allowFailure, true);
  assertEquals(commit.guard, "${{ !steps.load.outputs.judgeable }}");
  const pr = "workflow-puddlerouter-pr-check.yaml";
  const title = await stepOf(pr, "judgeTitle");
  assertEquals(title.allowFailure, true);
  assertEquals(title.guard, "${{ !steps.load.outputs.titleJudgeable }}");
  const description = await stepOf(pr, "judgeDescription");
  assertEquals(description.allowFailure, true);
  assertEquals(description.guard, "${{ !steps.load.outputs.descriptionJudgeable }}");
});

Deno.test("the checks' replies wait for their judges whatever happened and warn only", async () => {
  const commit = await stepOf(
    "workflow-puddlerouter-commit-check.yaml",
    "reply",
  );
  assertEquals(commit.task.modelIdOrName, "puddlerouter");
  assertEquals(commit.task.methodName, "commitReply");
  assertEquals(commit.allowFailure, false);
  assert(alwaysDep(commit, "judge"));
  let inputs = commit.task.inputs as Record<string, string>;
  assert(inputs.subject.includes("steps.load.outputs.subject"));
  assert(inputs.warnings.includes("steps.load.outputs.warnings"));
  assert(inputs.yes.includes("steps.judge.outputs.noul"));
  assert(inputs.yes.includes("has(steps.judge)"));
  assert(inputs.answerCutoff.includes("inputs.answerCutoff"));

  const pr = await stepOf("workflow-puddlerouter-pr-check.yaml", "reply");
  assertEquals(pr.task.modelIdOrName, "puddlerouter");
  assertEquals(pr.task.methodName, "prReply");
  assertEquals(pr.allowFailure, false);
  assert(alwaysDep(pr, "judgeTitle"));
  assert(alwaysDep(pr, "judgeDescription"));
  inputs = pr.task.inputs as Record<string, string>;
  assert(inputs.title.includes("steps.load.outputs.title"));
  assert(inputs.description.includes("steps.load.outputs.description"));
  assert(inputs.warnings.includes("steps.load.outputs.warnings"));
  assert(inputs.titleYes.includes("steps.judgeTitle.outputs.noul"));
  assert(inputs.titleYes.includes("has(steps.judgeTitle)"));
  assert(inputs.descriptionYes.includes("steps.judgeDescription.outputs.noul"));
  assert(inputs.descriptionYes.includes("has(steps.judgeDescription)"));
  assert(inputs.answerCutoff.includes("inputs.answerCutoff"));
});

Deno.test("the check workflows ship under the collective, with their limits and their model file", async () => {
  const shipped: Array<[string, string]> = [
    [
      "workflow-puddlerouter-commit-check.yaml",
      "@puddleworks/puddlerouter-commit-check",
    ],
    ["workflow-puddlerouter-pr-check.yaml", "@puddleworks/puddlerouter-pr-check"],
  ];
  for (const [file, name] of shipped) {
    const wf = await readYaml(`workflows/${file}`) as {
      name: string;
      tags: Record<string, string>;
    };
    assertEquals(wf.name, name);
    assert(wf.tags.maxReruns && wf.tags.maxWallClock);
  }
  const manifest = await readYaml("manifest.yaml") as {
    workflows: string[];
    models: string[];
  };
  for (const [file] of shipped) assert(manifest.workflows.includes(file));
  assert(manifest.models.includes("commit_check.ts"));
});

Deno.test("the checks take their text only as file paths, like the router's turn", async () => {
  const commit = await stepOf(
    "workflow-puddlerouter-commit-check.yaml",
    "load",
  );
  assertEquals(commit.task.modelIdOrName, "puddlerouter");
  assertEquals(commit.task.methodName, "commitLoad");
  assertEquals(commit.task.inputs, { messageFile: "${{ inputs.messageFile }}" });
  const pr = await stepOf("workflow-puddlerouter-pr-check.yaml", "load");
  assertEquals(pr.task.modelIdOrName, "puddlerouter");
  assertEquals(pr.task.methodName, "prLoad");
  assertEquals(pr.task.inputs, {
    titleFile: "${{ inputs.titleFile }}",
    descriptionFile: "${{ inputs.descriptionFile }}",
  });
});
