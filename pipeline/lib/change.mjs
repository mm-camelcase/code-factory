// Reading a proposed change: which files it touches and which lines it adds.
// The input is git's own output, so nothing here runs or trusts the change.

// Parses `git diff --cached --raw -z --no-renames`.
// Each entry is ":<old mode> <new mode> <old id> <new id> <status>" then a NUL, the path, and a NUL.
export function parseRawDiff(output) {
  const fields = String(output ?? "").split("\0");
  const files = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const meta = fields[index];
    const path = fields[index + 1];
    if (!meta.startsWith(":") || path === "") continue;
    const [, newMode, , , status] = meta.slice(1).split(" ");
    files.push({ path, status: status?.[0] ?? "?", mode: newMode });
  }
  return files;
}

const NO_FILE = "000000";
const ORDINARY_FILE = /^100[0-7]{3}$/;

// What happened to each path since the commit the run started from. Takes two outputs of git:
//   `git diff --cached --raw -z --no-abbrev --find-renames <base>`   what happened, and the mode before and after
//   `git diff --cached --numstat -z --no-renames <base>`             which paths git treats as binary
// and `contents`, from blobsHoldingNul below: whether each new blob holds a NUL byte,
// and `copies`, from copySources below: which new files git finds to be copies, and of which file.
// Gives one entry per path: { path, status, old_mode, new_mode, binary, copy_of }. The status is git's
// own letter. A rename ("R") is followed by two paths in the raw output, the old one and then the new
// one, and gives two entries, both marked "R". A copy leaves the old path as it was, so it gives one
// entry, for the new path, and `copy_of` there names the old one. `copy_of` is left out for any other file.
// `binary` is true when git treats the path as binary, or when its new content holds a NUL byte
// anywhere. Git looks at the start of a file only, and a .gitattributes file in the change can tell
// it to call anything text, so its word alone is not enough. `binary` is false only when both say
// so, and it is left out when either is not known.
export function changesFromBase(raw, numstat, contents, copies) {
  const gitSays = binaryPaths(numstat);
  return rawEntries(raw).map(({ path, status, oldMode, newMode, id, copyOf }) => {
    const entry = { path, status, old_mode: oldMode, new_mode: newMode };
    const binary = ORDINARY_FILE.test(newMode) ? either(gitSays.get(path), contents?.get(id)) : gitSays.get(path);
    if (typeof binary === "boolean") entry.binary = binary;
    const source = copyOf ?? copies?.get(path);
    if (typeof source === "string" && source !== "") entry.copy_of = source;
    return entry;
  });
}

// Which new files git finds to be copies of a file that was there at the start. Takes
//   `git diff --cached --raw -z --no-abbrev --find-copies-harder <base>`
// and gives a map from each copy's path to the path it was copied from. It is read apart from the
// listing above, so that a copy stays an added file there. Git finds a copy by likeness, so this is
// its best guess and no more. Every empty file is like every other one, which says nothing:
// `emptyId` is the id git gives to empty content, and a file with that content is left out.
export function copySources(raw, emptyId) {
  const found = new Map();
  for (const { path, id, copyOf } of rawEntries(raw)) {
    if (typeof copyOf === "string" && copyOf !== "" && id !== emptyId) found.set(path, copyOf);
  }
  return found;
}

// The ids of the new content of every ordinary file in the raw output, for `git cat-file --batch`.
export function newBlobIds(raw) {
  const ids = rawEntries(raw).filter((entry) => ORDINARY_FILE.test(entry.newMode)).map((entry) => entry.id);
  return [...new Set(ids)];
}

// Reads what `git cat-file --batch` prints, as bytes. For each object that is "<id> <type> <size>",
// a line break, the content, and a line break. An object git does not hold is "<id> missing".
// Gives, for each blob, whether its content holds a NUL byte.
export function blobsHoldingNul(output) {
  const found = new Map();
  let at = 0;
  while (at < output.length) {
    const lineEnd = output.indexOf(10, at);
    if (lineEnd < 0) break;
    const [id, type, size] = output.toString("latin1", at, lineEnd).split(" ");
    at = lineEnd + 1;
    if (size === undefined) continue;
    const length = Number(size);
    if (!Number.isInteger(length) || at + length > output.length) break;
    if (type === "blob") found.set(id, output.subarray(at, at + length).includes(0));
    at += length + 1;
  }
  return found;
}

function either(gitSays, holdsNul) {
  if (gitSays === true || holdsNul === true) return true;
  if (gitSays === false && holdsNul === false) return false;
  return undefined;
}

// One entry per path, with the id of its new content. A copy's entry also says which path it was copied from.
function rawEntries(raw) {
  const entries = [];
  const add = (path, status, oldMode, newMode, id, copyOf) => {
    if (typeof path === "string" && path !== "") entries.push({ path, status, oldMode, newMode, id, copyOf });
  };
  const fields = String(raw ?? "").split("\0");
  let index = 0;
  while (index < fields.length) {
    const meta = fields[index];
    if (!meta.startsWith(":")) {
      index += 1;
      continue;
    }
    const [oldMode, newMode, , id, letters] = meta.slice(1).split(" ");
    const status = letters?.[0] ?? "?";
    if (status === "R" || status === "C") {
      // A copy ("C") leaves the old path as it was, so only the new path is listed, with the old one named on it.
      if (status === "R") add(fields[index + 1], status, oldMode, NO_FILE, undefined);
      add(fields[index + 2], status, NO_FILE, newMode, id, status === "C" ? fields[index + 1] : undefined);
      index += 3;
    } else {
      add(fields[index + 1], status, oldMode, newMode, id);
      index += 2;
    }
  }
  return entries;
}

// Each numstat entry is "<added>\t<removed>\t<path>" then a NUL. A binary file has "-" for both counts.
function binaryPaths(numstat) {
  const found = new Map();
  for (const entry of String(numstat ?? "").split("\0")) {
    const [plus, minus, ...rest] = entry.split("\t");
    const path = rest.join("\t");
    if (path === "") continue;
    if (plus === "-" && minus === "-") found.set(path, true);
    else if (/^[0-9]+$/.test(plus) && /^[0-9]+$/.test(minus)) found.set(path, false);
  }
  return found;
}

// Keeps only the lines a unified diff adds, without the leading "+".
// File headers ("+++ b/path") are not added lines.
export function addedLines(diff) {
  const lines = [];
  for (const line of String(diff ?? "").split("\n")) {
    if (line.startsWith("+++ ")) continue;
    if (line.startsWith("+")) lines.push(line.slice(1));
  }
  return lines.join("\n");
}

// Parses `git diff --cached --numstat`: "<added>\t<removed>\t<path>", with "-" for binary files.
export function countLines(numstat) {
  let added = 0;
  let removed = 0;
  for (const line of String(numstat ?? "").split("\n")) {
    const [plus, minus] = line.split("\t");
    if (/^[0-9]+$/.test(plus ?? "")) added += Number(plus);
    if (/^[0-9]+$/.test(minus ?? "")) removed += Number(minus);
  }
  return { added, removed };
}
