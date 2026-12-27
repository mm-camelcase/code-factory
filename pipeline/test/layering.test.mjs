// Checks one layering rule from AGENTS.md: pipeline/lib/ never imports from pipeline/bin/.
// Run with: node --test pipeline/test/layering.test.mjs
//
// The reader is two regular expressions, not a JavaScript parser. First it takes out the
// comments and puts a number in place of each string, so a mention of ../bin/ inside
// either is not read as code. Then it looks in what is left for a string that comes
// straight after `from`, `import` or `import(`, which covers:
//   import ... from "x"     import "x"     export ... from "x"     import("x")
// A string is '...', "..." or a template literal with no ${}. A relative path is
// resolved from the folder of the file that holds it before it is judged.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const LIB = "pipeline/lib";
const BIN = "pipeline/bin";
const DIRECTION = ".github/workflows/ -> pipeline/bin/ -> pipeline/lib/";

// What the check does not cover. Every failure prints this too.
const NOT_COVERED = `This check does not cover:
- an import() where anything but a string comes straight after the bracket, such as import(name)
- require(), createRequire() and import.meta.resolve()
- a target that is not a relative path, or one written with escape characters
- a route into pipeline/bin/ through a file outside pipeline/lib/
- files under pipeline/lib/ that do not end in .mjs
- code inside the \${} of a template literal, and code after a regex literal that holds
  a quote mark, a backtick or a comment marker`;

// A line comment, a block comment, or a string in any of the three kinds of quote.
const COMMENT_OR_STRING = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'|`(?:[^`\\]|\\[\s\S])*`/g;
// `from`, `import` or `import(`, then the number that stands for a string.
const IMPORT = /(?<![\w$.])(?:from|import(?:\s*\()?)\s*"(\d+)"/g;

// The imports in one library file that land in pipeline/bin/. `file` is the file's path
// from the repo root, with forward slashes. It reads text only, so a test can pass
// made-up source.
function binImports(file, source) {
  const strings = [];
  // Each line break is kept, so a line number in `code` is the line number in the file.
  const code = source.replace(COMMENT_OR_STRING, (piece) => {
    const breaks = piece.replace(/[^\n]/g, "");
    return piece.startsWith("/") ? ` ${breaks}` : `"${strings.push(piece) - 1}"${breaks}`;
  });
  const found = [];
  for (const match of code.matchAll(IMPORT)) {
    const quoted = strings[match[1]];
    // A template literal with ${} in it is worked out when the code runs.
    if (!quoted || (quoted.startsWith("`") && quoted.includes("${"))) continue;
    const target = quoted.slice(1, -1);
    // Not a relative path: a Node built-in or a package name.
    if (!/^\.\.?\//.test(target)) continue;
    const resolved = posix.join(posix.dirname(file), target);
    if (resolved === BIN || resolved.startsWith(`${BIN}/`)) {
      found.push({ file, line: code.slice(0, match.index).split("\n").length, target, resolved });
    }
  }
  return found;
}

// Fails when any of the files, given as { path: source }, imports from pipeline/bin/.
function checkLibrary(files) {
  const found = Object.entries(files).flatMap(([file, source]) => binImports(file, source));
  if (found.length === 0) return;
  assert.fail(
    [
      "pipeline/lib/ must not import from pipeline/bin/.",
      ...found.map((f) => `  ${f.file}:${f.line} imports or re-exports "${f.target}", which is ${f.resolved}`),
      `Allowed direction: ${DIRECTION}`,
      "If library code needs something from a command-line file, move that part into pipeline/lib/.",
      NOT_COVERED,
    ].join("\n"),
  );
}

const madeUp = "pipeline/lib/made-up.mjs";

test("a library file that imports or re-exports a command-line file is reported", () => {
  const cases = [
    ['import { run } from "../bin/gate.mjs";', "../bin/gate.mjs"],
    ["import gate, * as all from '../bin/gate.mjs';", "../bin/gate.mjs"],
    ['import {\n  run,\n  stop,\n} from "../bin/gate.mjs";', "../bin/gate.mjs"],
    ['import "../bin/gate.mjs";', "../bin/gate.mjs"],
    ['import /* for its effect */ "../bin/gate.mjs";', "../bin/gate.mjs"],
    ['export { run } from "../bin/gate.mjs";', "../bin/gate.mjs"],
    ['export * from "./../bin/gate.mjs";', "./../bin/gate.mjs"],
    ['export * as gate from "../lib/../bin/gate.mjs";', "../lib/../bin/gate.mjs"],
    ['const gate = await import("../bin/gate.mjs");', "../bin/gate.mjs"],
    ["const gate = await import(`../bin/gate.mjs`);", "../bin/gate.mjs"],
  ];
  for (const [source, target] of cases) {
    const found = binImports(madeUp, source).map((f) => [f.target, f.resolved]);
    assert.deepEqual(found, [[target, "pipeline/bin/gate.mjs"]], `wrong answer for: ${source}`);
  }
});

test("a path is resolved from the folder of the file that holds it", () => {
  const deep = "pipeline/lib/deep/made-up.mjs";
  assert.deepEqual(binImports(deep, 'import "../../bin/gate.mjs";'), [
    { file: deep, line: 1, target: "../../bin/gate.mjs", resolved: "pipeline/bin/gate.mjs" },
  ]);
  // From the deeper folder, ../bin/ is pipeline/lib/bin/, which is still the library.
  assert.deepEqual(binImports(deep, 'import "../bin/gate.mjs";'), []);
});

test("the failure names the file, the target and the allowed direction", () => {
  const source = '// A made-up library file.\nimport { clip } from "./text.mjs";\nimport { run } from "../bin/gate.mjs";\n';
  assert.throws(
    () => checkLibrary({ [madeUp]: source }),
    (error) => {
      assert.match(error.message, /pipeline\/lib\/made-up\.mjs:3 imports or re-exports "\.\.\/bin\/gate\.mjs", which is pipeline\/bin\/gate\.mjs/);
      assert.match(error.message, /Allowed direction: \.github\/workflows\/ -> pipeline\/bin\/ -> pipeline\/lib\//);
      assert.match(error.message, /does not cover:\n- an import\(\) where anything but a string comes straight after the bracket/);
      return true;
    },
  );
});

test("valid imports pass: inside the library, Node built-ins, and the allowed direction", () => {
  const source = [
    'import { readFileSync } from "node:fs";',
    'import { clip } from "./text.mjs";',
    'import { plain } from "../lib/text.mjs";',
    'export { fence } from "./deep/../text.mjs";',
    'const late = await import("./render.mjs");',
    // Names that only look like the command-line folder.
    'import "./bin/gate.mjs";',
    'import "../binary/gate.mjs";',
    // Words that are not imports.
    "const here = import.meta.url;",
    'const letters = Array.from("../bin/gate.mjs");',
  ].join("\n");
  assert.deepEqual(binImports(madeUp, source), []);
  assert.doesNotThrow(() => checkLibrary({ [madeUp]: source }));
  // The allowed direction: a command-line file imports the library.
  assert.deepEqual(binImports("pipeline/bin/made-up.mjs", 'import { clip } from "../lib/text.mjs";'), []);
});

test("a mention in a comment or a string is not an import", () => {
  const source = [
    '// import { run } from "../bin/gate.mjs";',
    "/*",
    ' * import "../bin/gate.mjs";',
    ' * export * from "../bin/gate.mjs";',
    " */",
    'const path = "../bin/gate.mjs";',
    `const rule = 'Never write: import { run } from "../bin/gate.mjs"';`,
    `const other = "Never write: import('../bin/gate.mjs') or \\"import '../bin/gate.mjs'\\"";`,
    'const page = `import { run } from "../bin/gate.mjs";`;',
    "export const short = clip(path, 10); // see ../bin/gate.mjs",
  ].join("\n");
  assert.deepEqual(binImports(madeUp, source), []);
  // The reader is not lost after them: a real import on the next line is still found.
  const found = binImports(madeUp, `${source}\nimport "../bin/gate.mjs";`);
  assert.deepEqual(found.map((f) => f.line), [11]);
});

test("known gaps: what the check says it does not cover is not reported", () => {
  const source = [
    "const a = await import(name);",
    'const b = await import(["..", "bin", "gate.mjs"].join("/"));',
    "const c = await import(`../${folder}/gate.mjs`);",
    'const d = createRequire(import.meta.url)("../bin/gate.mjs");',
    'const e = import.meta.resolve("../bin/gate.mjs");',
    'import "..\\/bin\\/gate.mjs";',
    "const f = `${await import(\"../bin/gate.mjs\")}`;",
  ].join("\n");
  assert.deepEqual(binImports(madeUp, source), []);
});

test("no file in pipeline/lib/ imports from pipeline/bin/", () => {
  const lib = join(dirname(fileURLToPath(import.meta.url)), "..", "lib");
  const names = readdirSync(lib, { recursive: true }).filter((name) => name.endsWith(".mjs"));
  assert.ok(names.length > 0, "found no .mjs files under pipeline/lib/");
  const files = names.map((name) => [posix.join(LIB, name.split(sep).join("/")), readFileSync(join(lib, name), "utf8")]);
  checkLibrary(Object.fromEntries(files));
});
