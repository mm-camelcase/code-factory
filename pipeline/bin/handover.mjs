#!/usr/bin/env node
// Checks the agent step's hand-over against the contract, before the change in it is read.
// Usage: handover.mjs --result <agent.json> --base <commit> --places <places.json> --out <hand-over.json>
import { checkHandOver } from "../lib/handover.mjs";
import { fail, options, readJson, setOutput, warn, writeJson } from "../lib/io.mjs";

const given = options(process.argv.slice(2));
const places = readJson(given.places)?.places;
if (!Array.isArray(places)) fail("The list of places (factory/places.json) could not be read.");

const checked = checkHandOver(readJson(given.result), { baseCommit: given.base, places });
writeJson(given.out, checked);
setOutput("accepted", checked.accepted ? "true" : "false");
if (checked.accepted) {
  console.log(`The hand-over fits the contract (version ${checked.version}, place: ${checked.place}).`);
} else {
  warn(`The hand-over does not fit the contract, so its change will not be applied: ${checked.problems.join("; ")}.`);
}
