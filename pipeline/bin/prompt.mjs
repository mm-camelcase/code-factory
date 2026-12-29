#!/usr/bin/env node
// Prints the prompt for the agent. Usage: prompt.mjs --task <task.json> --try <1|2> [--feedback <feedback.json>] [--settings <settings.json>]
// --settings is the settings file the task job wrote from the default branch. Only when it lets the author ask
// for a test does the prompt say how to ask.
import { authorTestsOn } from "../lib/author-test.mjs";
import { agentPrompt } from "../lib/prompt.mjs";
import { fail, options, readJson } from "../lib/io.mjs";

const given = options(process.argv.slice(2));
const task = readJson(given.task);
if (!task) fail("The task file is missing.");
const tryNumber = Number(given.try);
process.stdout.write(agentPrompt({ task, tryNumber, feedback: readJson(given.feedback), authorTests: authorTestsOn(readJson(given.settings)) }));
