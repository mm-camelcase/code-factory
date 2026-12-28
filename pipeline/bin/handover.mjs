#!/usr/bin/env node
// Checks the agent step's hand-over against the contract, before the change in it is read.
// Usage: handover.mjs --result <agent.json> --base <commit> --places <places.json> --out <hand-over.json>
//          [--agent-job <result>] [--completion <completion.json>]
// It also reads what the early screen on the agent's machine answered, if the result file says:
// the output "early_screen" is "key_found", "unknown" or nothing.
// A hand-over that fits the contract can still come from a run that did not finish. So the check and
// the run's completion are two results. --agent-job is how GitHub says the agent's job ended.
// The output "complete" is "true" only when that job ended normally, the hand-over was accepted and
// it says the run finished. Without --agent-job it is never "true".
import { completionOf, stopReason } from "../lib/completion.mjs";
import { readEarlyScreen } from "../lib/early-screen.mjs";
import { checkHandOver } from "../lib/handover.mjs";
import { fail, options, readJson, setOutput, warn, writeJson } from "../lib/io.mjs";
import { plain } from "../lib/text.mjs";

const given = options(process.argv.slice(2));
const places = readJson(given.places)?.places;
if (!Array.isArray(places)) fail("The list of places (factory/places.json) could not be read.");

const result = readJson(given.result);
const checked = checkHandOver(result, { baseCommit: given.base, places });
const early = readEarlyScreen(result);
writeJson(given.out, early ? { ...checked, early_screen: early } : checked);
const completion = completionOf({ agentJob: given["agent-job"], checked, result });
if (given.completion) writeJson(given.completion, completion);
setOutput("accepted", checked.accepted ? "true" : "false");
setOutput("complete", completion.complete ? "true" : "false");
setOutput("early_screen", early ? early.result : "");
if (checked.accepted) {
  console.log(`The hand-over fits the contract (version ${checked.version}, place: ${checked.place}).`);
} else {
  warn(`The hand-over does not fit the contract, so its change will not be applied: ${checked.problems.join("; ")}.`);
}
if (checked.accepted && !completion.complete) {
  warn(`The hand-over fits the contract, but the agent's work is not complete (${plain(stopReason(completion))}). Its change will be scanned and will not be written.`);
}
if (early?.result === "key_found") {
  warn("The early screen on the agent's machine found a possible key, so no change was handed over. Nothing will be written.");
} else if (early) {
  warn("The early screen on the agent's machine could not give a result, so no change was handed over. Nothing will be written.");
}
