import { parse } from "jsr:@std/yaml@1.3.0";
import { embed, headAnswers, score, casesFromSeed } from "../../../extensions/models/_lib/owneval.ts";
const cases = casesFromSeed(await Deno.readTextFile("docs/route-eval/turns.yaml"));
const v = await embed({ baseUrl: "http://localhost:8092/v1", model: "x" }, cases.map((c) => c.text));
const t0 = Date.now();
const s = score(cases, headAnswers(cases, v), 0.7, 0.8);
console.log(s.routeCorrect, s.llmSentElsewhere, Date.now() - t0, "ms");
