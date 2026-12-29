#!/usr/bin/env node
// Reads and checks the target repo's settings file. Usage: settings.mjs <.code-factory.json> <out.json>
import { parseSettings } from "../lib/settings.mjs";
import { fail, readText, setOutput, writeJson } from "../lib/io.mjs";

const [source, out] = process.argv.slice(2);
const text = readText(source);
if (text === null) fail(`No ${source} on the default branch. The factory needs it to know the low-risk paths and the check command.`);
const { settings, problems } = parseSettings(text);
if (problems.length > 0) fail(`${source} is not usable: ${problems.join("; ")}.`);
writeJson(out, settings);
setOutput("checks_run", settings.checks.run);
setOutput("checks_java", settings.checks.java);
setOutput("checks_node", settings.checks.node);
// Empty when the settings declare no architecture check. The checks job runs the command only when this is set.
setOutput("architecture_run", settings.checks.architecture?.run ?? "");
console.log(`Settings read: ${settings.tiers.low.length} low-risk path pattern(s), ${settings.tiers.add_only?.length ?? 0} add-only, ${settings.tiers.protected?.length ?? 0} protected.`);
if (settings.author_tests) console.log("Tests the author asks for are switched on: the one request name is \"check\".");
if (settings.checks.architecture) console.log(`Architecture check declared: ${settings.checks.architecture.required ? "required" : "advisory"}, mode ${settings.checks.architecture.mode}.`);
