// Small text helpers. Text from an issue, a model or a test log is never trusted:
// it is clipped to a size and fenced before it is shown or passed on.

export function clip(text, max) {
  const value = String(text ?? "");
  if (value.length <= max) return value;
  return `${value.slice(0, max)}\n[cut: ${value.length - max} more characters]`;
}

export function tail(text, max) {
  const value = String(text ?? "");
  if (value.length <= max) return value;
  return `[cut: ${value.length - max} earlier characters]\n${value.slice(-max)}`;
}

export function oneLine(text, max) {
  const value = String(text ?? "").replace(/\s+/g, " ").trim();
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

// A fence longer than any run of tildes inside the text, so the text cannot close it.
export function fence(text) {
  const value = String(text ?? "");
  const longest = Math.max(0, ...(value.match(/~+/g) ?? []).map((run) => run.length));
  const marks = "~".repeat(Math.max(4, longest + 1));
  return `${marks}\n${value}\n${marks}`;
}

// "low_risk_all_clear" -> "low risk all clear"
export function plain(code) {
  return String(code ?? "").replace(/_/g, " ");
}

export function shortCommit(commit) {
  return String(commit ?? "").slice(0, 7);
}
