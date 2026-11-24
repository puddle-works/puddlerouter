import { embed, trainHead, casesFromSeed, routeOf } from "../../../extensions/models/_lib/owneval.ts";
const cases = casesFromSeed(await Deno.readTextFile("docs/route-eval/turns.yaml"));
const v = await embed({ baseUrl: "http://localhost:8092/v1", model: "x" }, cases.map((c) => c.text));
for (const [c, steps, lr] of [[64,300,2],[64,600,8],[16,600,8]]) {
  let ok = 0, bad = 0;
  for (let i = 0; i < cases.length; i++) {
    const rest = cases.map((_, j) => j).filter((j) => j !== i);
    const h = trainHead(rest.map((j) => v[j]), rest.map((j) => cases[j].label), c, steps, lr);
    const got = routeOf(h(v[i]), 0.7);
    if (got === cases[i].label) ok++; else if (cases[i].label === "llm") bad++;
  }
  console.log({ c, steps, lr, ok, bad });
}
