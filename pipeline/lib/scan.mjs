// Turning the secret scanner's report into the one fact the gate needs.
// The report lists findings. The values themselves are never copied on.

// Takes the text of a gitleaks JSON report. Returns { key_found, findings } or null
// when the report cannot be read: no result is not the same as a clean result.
export function scanResult(reportText) {
  let report;
  try {
    report = JSON.parse(reportText);
  } catch {
    return null;
  }
  if (!Array.isArray(report)) return null;
  const rules = [...new Set(report.map((finding) => String(finding?.RuleID ?? "unknown")))].sort();
  return { key_found: report.length > 0, findings: report.length, rules };
}
