// This repo's architecture check. It belongs to the repo, not to the factory: the factory runs it and
// reads its exit status, and knows nothing about the rule below.
// The rule is in layers.json: no file in the "from" layer may import a file in the "to" layer.
// Node built-ins only. It reads the source files as text and runs none of them.
// Exit status: 0 when every file was examined and none breaks the rule, 1 when a file breaks it,
// and 1 as well when it examined no file at all, because a check that looked at nothing proves nothing.
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

// The tests that use this fixture count how often each command ran. Nothing else reads this.
if (process.env.FIXTURE_CALLS) appendFileSync(process.env.FIXTURE_CALLS, "architecture\n");

const root = process.cwd();
const { layers, forbidden } = JSON.parse(readFileSync(join(root, "layers.json"), "utf8"));

function sourceFiles(dir) {
  let found = [];
  let entries = [];
  try {
    entries = readdirSync(join(root, dir), { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found = found.concat(sourceFiles(path));
    else if (entry.name.endsWith(".mjs")) found.push(path);
  }
  return found;
}

const inside = (file, dir) => file === dir || file.startsWith(dir + sep);
const IMPORT = /(?:import|export)\s[^"'`;]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|import\s*["']([^"']+)["']/g;

let examined = 0;
const broken = [];
for (const rule of forbidden) {
  for (const file of sourceFiles(layers[rule.from])) {
    examined += 1;
    const text = readFileSync(join(root, file), "utf8");
    for (const match of text.matchAll(IMPORT)) {
      const named = match[1] ?? match[2] ?? match[3];
      if (!named.startsWith(".")) continue;
      const target = relative(root, resolve(root, dirname(file), named));
      if (inside(target, layers[rule.to])) broken.push(`${file} imports ${target}: the ${rule.from} layer must not import the ${rule.to} layer`);
    }
  }
}

if (examined === 0) {
  console.log("Architecture check: no file was examined. A check that looked at nothing is a failure.");
  process.exit(1);
}
for (const line of broken) console.log(line);
console.log(`Architecture check: ${examined} file(s) examined, ${broken.length} forbidden import(s).`);
process.exit(broken.length === 0 ? 0 : 1);
