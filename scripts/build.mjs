#!/usr/bin/env node
// Builds everything the diagram shows from the files the pipeline will read:
//   factory/stages.json, factory/places.json, factory/runs.json, factory/cases.json and policy/*.rego
// It runs the real policy on every example case, and on the recorded facts of every
// real run, so the diagram cannot show an answer the policy does not give.
//
//   node scripts/build.mjs           write docs/data.js, docs/flow-*.svg and the two README tables
//   node scripts/build.mjs --check   write nothing; fail if any of those files is out of date
//
// Needs the `opa` program on the PATH, or its location in the OPA environment variable.

import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const checkOnly = process.argv.includes('--check');
const OPA = process.env.OPA || 'opa';
const at = p => join(root, p);
const read = p => readFileSync(at(p), 'utf8');
const problems = [];
const problem = msg => problems.push(msg);

function opa(args){
  return execFileSync(OPA, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/* ---------- read the source files ---------- */
const stages = JSON.parse(read('factory/stages.json'));
const placesFile = JSON.parse(read('factory/places.json'));
const casesFile = JSON.parse(read('factory/cases.json'));
const runsFile = JSON.parse(read('factory/runs.json'));
const gateText = read('policy/gate.rego');
const changelog = read('policy/CHANGELOG.md');

/* ---------- run the policy's own tests ---------- */
let tests = { passed: 0, total: 0 };
try {
  const out = JSON.parse(opa(['test', 'policy/', '--format=json']));
  tests = { passed: out.filter(t => !t.fail && !t.error && !t.skip).length, total: out.length };
} catch (e) {
  try {
    const out = JSON.parse(e.stdout || '[]');
    tests = { passed: out.filter(t => !t.fail && !t.error && !t.skip).length, total: out.length };
  } catch { /* fall through to the message below */ }
  problem('The policy tests do not all pass. Run: opa test policy/ -v');
}
if (tests.total === 0) problem('No policy tests were found.');

/* ---------- checks on the stage file: a status word has to be earned ---------- */
const stageIds = stages.stages.map(s => s.id);
const outcomeIds = stages.outcomes.map(o => o.id);
const everything = [...stages.stages, ...stages.outcomes, stages.record, ...placesFile.places];
for (const x of everything){
  if (!stages.status_words.includes(x.status)) problem(`${x.id}: "${x.status}" is not one of the agreed status words.`);
  const files = x.built_from || [];
  if (x.status !== 'not done' && files.length === 0) problem(`${x.id}: status is "${x.status}" but it lists no files that build it.`);
  for (const f of files) if (!existsSync(at(f))) problem(`${x.id}: lists ${f}, which does not exist.`);
  if (x.status === 'not done' && files.length > 0) problem(`${x.id}: lists files but its status is "not done".`);
}
for (const row of stages.powers.rows){
  if (row.cells.length !== stages.powers.cols.length || /[^yln]/.test(row.cells)) problem(`powers: the row "${row.name}" does not fit the columns.`);
  for (const id of row.at) if (!stageIds.includes(id) && !outcomeIds.includes(id)) problem(`powers: "${row.name}" points at an unknown step "${id}".`);
}

/* ---------- checks on the places file: every place answers for every promise ---------- */
const promiseIds = placesFile.promises.map(p => p.id);
if (placesFile.places.filter(p => p.status !== 'not done').length === 0) problem('places: no place is built.');
for (const place of placesFile.places){
  for (const id of promiseIds){
    if (!(place.promises[id] in placesFile.who_words)) problem(`places: "${place.id}" does not say who stands behind "${id}".`);
  }
  for (const id of Object.keys(place.promises)) if (!promiseIds.includes(id)) problem(`places: "${place.id}" names an unknown promise "${id}".`);
}

/* ---------- run the real policy on every example case and on every real run ---------- */
const RESULT_WORDS = { try_again: 'try again', would_merge: 'would merge', needs_person: 'needs a person', refused: 'refused' };
const RESULT_LEADS_TO = { try_again: 'agent', would_merge: 'merge', needs_person: 'person', refused: 'refused' };
const tmp = mkdtempSync(join(tmpdir(), 'code-factory-'));
function decide(facts){
  const file = join(tmp, 'input.json');
  writeFileSync(file, JSON.stringify(facts));
  const out = JSON.parse(opa(['eval', '--format=json', '-d', 'policy/', '-i', file, 'data.factory.gate.decision']));
  return out.result[0].expressions[0].value;
}
const words = d => ({ result: d.result, reason: d.reason, tier: d.tier, words: RESULT_WORDS[d.result] });
const sameAnswer = (a, b) => a.result === b.result && a.reason === b.reason && a.tier === b.tier;
let policyVersion = null;
let recordExample = null;

// One walk for both kinds. An example case says what it expects, and the policy has to agree.
// A real run says what its record holds, and the same facts have to give that answer again.
function walk(c, kind){
  const real = kind === 'run';
  const steps = [];
  c.steps.forEach((s, i) => {
    const where = `${kind} "${c.id}", step ${i + 1}`;
    if (!stageIds.includes(s.at) && !outcomeIds.includes(s.at)) problem(`${where}: unknown step "${s.at}".`);
    const step = { at: s.at, t: s.t };
    if (s.flash) step.flash = s.flash;
    if (s.skip) step.skip = s.skip;
    if (s.at !== 'gate'){
      if (s.facts || s.expect || s.recorded) problem(`${where}: only a gate step may carry facts and an answer.`);
      step.rec = s.rec;
      steps.push(step);
      return;
    }
    const answer = real ? s.recorded : s.expect;
    if (!s.facts || !answer){ problem(`${where}: a gate step needs "facts" and ${real ? '"recorded"' : '"expect"'}.`); steps.push(step); return; }
    if (real && !s.facts.settings) problem(`${where}: a real run's facts carry the settings the gate read. They are missing.`);
    const facts = real ? s.facts : { ...s.facts, settings: casesFile.settings };
    const d = decide(facts);
    policyVersion = d.policy_version;
    let shown = d;
    if (!real){
      if (d.result !== answer.result || d.reason !== answer.reason)
        problem(`${where}: the case expects ${answer.result} (${answer.reason}) but the policy answers ${d.result} (${d.reason}).`);
    } else {
      shown = answer;
      if (!RESULT_WORDS[answer.result] || !answer.policy_version) problem(`${where}: "recorded" needs result, reason, tier and policy_version.`);
      else if (answer.policy_version === d.policy_version){
        if (!sameAnswer(answer, d))
          problem(`${where}: the record says ${answer.result} (${answer.reason}, ${answer.tier}) under policy ${answer.policy_version}, but that policy answers ${d.result} (${d.reason}, ${d.tier}). Either the copy of the record is wrong or a rule changed without a new version.`);
      } else if (!sameAnswer(answer, d)){
        // The rules have moved on since the run. Show what the run recorded, and what the rules say today.
        step.today = Object.assign(words(d), { policy_version: d.policy_version });
      }
    }
    const next = c.steps[i + 1];
    if (!next || next.at !== RESULT_LEADS_TO[shown.result])
      problem(`${where}: the answer is ${shown.result}, so the next step must be "${RESULT_LEADS_TO[shown.result]}".`);
    step.decision = words(shown);
    if (real) step.decision.policy_version = shown.policy_version;
    step.rec = `gate: ${RESULT_WORDS[shown.result]} · ${String(shown.reason).replace(/_/g, ' ')} · policy ${shown.policy_version}`;
    if (real && !recordExample)
      recordExample = { run: c.links && c.links.run, task: `issue: ${c.task}`, started_by: c.started_by, facts, decision: answer };
    steps.push(step);
  });
  const last = c.steps[c.steps.length - 1];
  if (!last || last.at !== c.outcome) problem(`${kind} "${c.id}": it says the outcome is "${c.outcome}" but its last step is "${last && last.at}".`);
  return steps;
}

const cases = [];
const runs = [];
try {
  for (const c of casesFile.cases)
    cases.push({ id: c.id, name: c.name, outcome: c.outcome, weight: c.weight, steps: walk(c, 'case') });
  for (const r of runsFile.runs){
    for (const key of ['name', 'date', 'repo', 'task', 'started_by'])
      if (typeof r[key] !== 'string' || r[key] === '') problem(`run "${r.id}": "${key}" is missing.`);
    const links = r.links || {};
    for (const key of ['issue', 'pull_request', 'run'])
      if (!String(links[key] || '').startsWith(`https://github.com/${r.repo}/`)) problem(`run "${r.id}": the "${key}" link has to point into ${r.repo} on GitHub.`);
    if (!outcomeIds.includes(r.outcome)) problem(`run "${r.id}": unknown outcome "${r.outcome}".`);
    runs.push({ id: r.id, name: r.name, outcome: r.outcome, date: r.date, repo: r.repo, links, steps: walk(r, 'run') });
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
if (runs.length === 0) problem('factory/runs.json holds no run. The diagram replays real runs, so it needs at least one.');
const seen = new Set();
for (const x of [...runs, ...cases]){
  if (seen.has(x.id)) problem(`"${x.id}" is used twice as an id across factory/runs.json and factory/cases.json.`);
  seen.add(x.id);
}
const totals = Object.fromEntries(outcomeIds.map(id => [id, runs.filter(r => r.outcome === id).length]));
const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const howMany = n => NUMBER_WORDS[n] || String(n);
const runsPhrase = `${howMany(runs.length)} real run${runs.length === 1 ? '' : 's'}`;

/* ---------- the policy version has to be written down in the change log ---------- */
const logged = (changelog.match(/^## (\S+)/m) || [])[1];
if (policyVersion && logged !== policyVersion)
  problem(`policy/CHANGELOG.md starts at ${logged}, but the policy says it is version ${policyVersion}. Every rule change needs a line there.`);

/* ---------- the rule text the diagram shows is cut straight from the policy file ---------- */
function decisionRule(text){
  const lines = text.split('\n');
  const start = lines.findIndex(l => l.startsWith('decision := '));
  const end = lines.findIndex((l, i) => i > start && l.startsWith('} else := ') && !l.trimEnd().endsWith('{'));
  if (start < 0 || end < 0){ problem('Could not find the decision rule in policy/gate.rego.'); return ''; }
  return lines.slice(start, end + 1).join('\n');
}

/* ---------- docs/data.js ---------- */
const sheet = (x, title) => {
  const o = { id: x.id, title, who: x.who, rules: x.rules, status: x.status, status_note: x.status_note };
  if (x.record) o.rec = x.record;
  return o;
};
const gateSheetExtra = {
  code: decisionRule(gateText),
  codeCap: `From policy/gate.rego, version ${policyVersion}. ${tests.passed} of ${tests.total} policy tests pass.`
};
const data = {
  owner: stages.owner,
  policy: { version: policyVersion, tests },
  stages: stages.stages.map((s, i) => Object.assign(
    { name: s.name, who_short: s.who_short },
    sheet(s, `${i + 1} · ${s.name}`),
    s.id === 'gate' ? gateSheetExtra : {})),
  outcomes: stages.outcomes.map(o => Object.assign({ name: o.name, lines: o.lines }, sheet(o, o.name))),
  record: Object.assign(sheet(stages.record, stages.record.name), {
    code: JSON.stringify(recordExample, null, 2),
    codeCap: 'From the public record of a real run: the facts the gate read, and its answer. The full record is a comment on the run\u2019s issue.'
  }),
  powers: stages.powers,
  runs,
  totals,
  cases
};
const dataJs =
  '// Generated by scripts/build.mjs from factory/stages.json, factory/runs.json, factory/cases.json and policy/.\n' +
  '// Do not edit by hand. Run: node scripts/build.mjs\n' +
  'window.FACTORY = ' + JSON.stringify(data, null, 2) + ';\n';

/* ---------- docs/flow-light.svg and docs/flow-dark.svg: the animated image in the README ---------- */
const THEMES = {
  light: { bg: '#fffdf9', ink: '#16130f', muted: '#6b645c', line: '#d8d0c4', accent: '#c9471f', merge: '#2f7d4f', person: '#a8650c', refused: '#b3261e' },
  dark: { bg: '#201b16', ink: '#f3eee6', muted: '#a69c8f', line: '#3b332a', accent: '#ee7a4c', merge: '#63c38b', person: '#e3ad52', refused: '#f0736a' }
};
const W = 760, H = 334, Y = 128, REC_Y = 264;
const POS = {};
stageIds.forEach((id, i) => { POS[id] = [52 + i * 100, Y]; });
const GATE = POS.gate, AGENT = POS.agent;
const OUT_X = 692;
outcomeIds.forEach((id, i) => { POS[id] = [OUT_X, 48 + i * 80]; });
const r3 = n => Math.round(n * 1000) / 1000;
const curveOut = id => [[GATE[0] + 72, GATE[1]], [GATE[0] + 66, POS[id][1]], POS[id]];
const curveBack = [[GATE[0], 14], [AGENT[0], 14], AGENT];
function bezierLength(p0, [c1, c2, p3]){
  let len = 0, prev = p0;
  for (let i = 1; i <= 200; i++){
    const t = i / 200, u = 1 - t;
    const pt = [0, 1].map(k => u * u * u * p0[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t * t * t * p3[k]);
    len += Math.hypot(pt[0] - prev[0], pt[1] - prev[1]);
    prev = pt;
  }
  return len;
}
// The path one run travels: along the line, round the loop on "try again", then out to its outcome.
function route(c){
  const seq = [];
  c.steps.forEach(s => { (s.skip || []).forEach(id => seq.push({ id })); seq.push({ id: s.at, step: s }); });
  let d = `M${POS[seq[0].id].join(',')}`, len = 0, decideAt = 0, here = seq[0].id;
  for (let i = 1; i < seq.length; i++){
    const to = seq[i].id, a = POS[here], b = POS[to];
    if (here === 'gate' && to === 'agent'){
      d += ` C${curveBack.map(p => p.join(',')).join(' ')}`; len += bezierLength(a, curveBack);
    } else if (here === 'gate' && outcomeIds.includes(to)){
      const cv = curveOut(to);
      d += ` C${cv.map(p => p.join(',')).join(' ')}`; len += bezierLength(a, cv);
    } else {
      d += ` L${b.join(',')}`; len += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    const next = seq[i + 1];
    if (to === 'gate' && next && outcomeIds.includes(next.id)) decideAt = len;
    here = to;
  }
  return { d, len, decideAt };
}
function flowSvg(theme){
  const c = THEMES[theme];
  const CYCLE = 22, SPEED = 105, DOTS = 6;
  // The dots replay the real runs in turn, over and over. Paths no real run has taken get no dot.
  const order = Array.from({ length: DOTS }, (_, i) => runs[i % runs.length]);
  const routes = Object.fromEntries(runs.map(k => [k.id, route(k)]));
  const names = Object.fromEntries(stages.stages.map(s => [s.id, s.short]));
  const o = [];
  o.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif">`);
  o.push(`<title id="t">How a change gets through code-factory</title>`);
  o.push(`<desc id="d">Six steps in a line: ${stages.stages.map(s => s.name).join(', ')}. The policy gate sends each change to one of three outcomes: ${stages.outcomes.map(x => x.name.toLowerCase()).join(', ')}. The gate can send a run back to the agent once. The moving dots replay ${runsPhrase}. A path that no real run has taken has no dot.</desc>`);
  o.push(`<style>@media (prefers-reduced-motion: reduce){ .dots{ display:none } }</style>`);
  o.push(`<rect x="1" y="1" width="${W - 2}" height="${H - 2}" rx="14" fill="${c.bg}" stroke="${c.line}" stroke-width="2"/>`);
  // the record, under the line
  o.push(`<line x1="${POS.task[0]}" y1="${REC_Y}" x2="${OUT_X}" y2="${REC_Y}" stroke="${c.muted}" stroke-width="2" stroke-dasharray="2 7" stroke-linecap="round" opacity=".75"/>`);
  [...stageIds, 'person'].forEach(id => o.push(`<circle cx="${POS[id][0]}" cy="${REC_Y}" r="3.5" fill="${c.muted}"/>`));
  o.push(`<text x="${POS.task[0]}" y="${REC_Y + 28}" font-size="14" fill="${c.muted}">The record: one entry per run, with the policy version.</text>`);
  o.push(`<text x="${W - 22}" y="${REC_Y + 52}" font-size="14" font-weight="600" fill="${c.accent}" text-anchor="end">The dots replay ${runsPhrase}.</text>`);
  // rails
  o.push(`<path d="M${GATE.join(',')} C${curveBack.map(p => p.join(',')).join(' ')}" fill="none" stroke="${c.line}" stroke-width="4" stroke-linecap="round"/>`);
  outcomeIds.forEach(id => o.push(`<path d="M${GATE.join(',')} C${curveOut(id).map(p => p.join(',')).join(' ')}" fill="none" stroke="${c.line}" stroke-width="4" stroke-linecap="round"/>`));
  o.push(`<path d="M${POS.task.join(',')} L${GATE.join(',')}" fill="none" stroke="${c.line}" stroke-width="8" stroke-linecap="round"/>`);
  const mid = (GATE[0] + AGENT[0]) / 2;
  o.push(`<path d="M7,-6 L-7,0 L7,6 Z" fill="${c.muted}" transform="translate(${mid},41)"/>`);
  o.push(`<text x="${mid}" y="30" font-size="14" fill="${c.muted}" text-anchor="middle">try again</text>`);
  // dots, drawn under the step circles so the numbers stay readable
  o.push(`<g class="dots">`);
  order.forEach((k, i) => {
    const R = routes[k.id];
    const f = r3(R.len / SPEED / CYCLE), g = r3(f * R.decideAt / R.len);
    const begin = `-${r3(i * CYCLE / order.length)}s`;
    const common = `dur="${CYCLE}s" begin="${begin}" repeatCount="indefinite"`;
    o.push(`<circle r="6.5" fill="${c.ink}" stroke="${c.bg}" stroke-width="2" opacity="0">` +
      `<animateMotion ${common} calcMode="linear" keyPoints="0;1;1" keyTimes="0;${f};1" path="${R.d}"/>` +
      `<animate attributeName="opacity" ${common} values="0;1;1;0;0" keyTimes="0;${r3(f * 0.03)};${r3(f * 0.97)};${f};1"/>` +
      `<animate attributeName="fill" ${common} calcMode="discrete" values="${c.ink};${c[k.outcome]}" keyTimes="0;${g}"/>` +
      `</circle>`);
  });
  o.push(`</g>`);
  // steps
  stageIds.forEach((id, i) => {
    const [x, y] = POS[id];
    o.push(`<circle cx="${x}" cy="${y}" r="20" fill="${c.bg}" stroke="${c.ink}" stroke-width="2.5"/>`);
    o.push(`<text x="${x}" y="${y}" font-size="15" font-weight="700" fill="${c.ink}" text-anchor="middle" dominant-baseline="central">${i + 1}</text>`);
    o.push(`<text x="${x}" y="${y + 46}" font-size="16" font-weight="650" fill="${c.ink}" text-anchor="middle">${names[id]}</text>`);
  });
  // outcomes
  const glyph = { merge: 'M-6,0 L-2,4 L6,-5', refused: 'M-5,-5 L5,5 M5,-5 L-5,5', person: 'M-6,8 C-6,2 6,2 6,8' };
  stages.outcomes.forEach(x => {
    const [px, py] = POS[x.id], col = c[x.id];
    o.push(x.id === 'refused'
      ? `<rect x="${px - 15}" y="${py - 15}" width="30" height="30" rx="7" fill="${c.bg}" stroke="${col}" stroke-width="2.5"/>`
      : `<circle cx="${px}" cy="${py}" r="16" fill="${c.bg}" stroke="${col}" stroke-width="2.5"/>`);
    o.push(`<g transform="translate(${px},${py})" fill="none" stroke="${col}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="${glyph[x.id]}"/>${x.id === 'person' ? '<circle cx="0" cy="-4" r="3.2"/>' : ''}</g>`);
    o.push(`<text x="${px}" y="${py + 34}" font-size="14" font-weight="650" fill="${c.ink}" text-anchor="middle">${x.name}</text>`);
  });
  o.push(`</svg>`);
  return o.join('\n') + '\n';
}

/* ---------- the status table in the README ---------- */
function statusTable(){
  const rows = [...stages.stages.map((s, i) => [`${i + 1}. ${s.name}`, s]), [stages.record.name, stages.record]];
  return ['| Step | Status | What that means today |', '| --- | --- | --- |',
    ...rows.map(([name, s]) => `| ${name} | ${s.status} | ${s.status_note} |`)].join('\n');
}
/* ---------- the places table in the README ---------- */
function placesTable(){
  const places = placesFile.places;
  return [`| Promise about the agent's surroundings | ${places.map(p => `${p.name} (${p.status})`).join(' | ')} |`,
    `| --- | ${places.map(() => '---').join(' | ')} |`,
    ...placesFile.promises.map(pr => `| ${pr.name} | ${places.map(p => placesFile.who_words[p.promises[pr.id]]).join(' | ')} |`)].join('\n');
}
function readmeWithTable(){
  if (!existsSync(at('README.md'))) return null;
  let text = read('README.md');
  for (const [name, table] of [['status', statusTable()], ['places', placesTable()]]){
    const a = `<!-- ${name}:start -->`, b = `<!-- ${name}:end -->`;
    const i = text.indexOf(a), j = text.indexOf(b);
    if (i < 0 || j < i){ problem(`README.md has no ${name} table markers.`); return null; }
    text = text.slice(0, i + a.length) + '\n' + table + '\n' + text.slice(j);
  }
  return text;
}

/* ---------- write, or check ---------- */
const outputs = [
  ['docs/data.js', dataJs],
  ['docs/flow-light.svg', flowSvg('light')],
  ['docs/flow-dark.svg', flowSvg('dark')]
];
const readme = readmeWithTable();
if (readme !== null) outputs.push(['README.md', readme]);

if (problems.length){
  console.error('The build found ' + problems.length + ' problem(s):');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
let stale = 0;
for (const [file, text] of outputs){
  const current = existsSync(at(file)) ? read(file) : null;
  if (current === text) continue;
  if (checkOnly){ console.error(`Out of date: ${file}. Run: node scripts/build.mjs`); stale++; }
  else { writeFileSync(at(file), text); console.log('wrote ' + file); }
}
if (stale) process.exit(1);
const moved = runs.filter(r => r.steps.some(s => s.today)).length;
const replayed = moved === 0
  ? `${runs.length} real runs replay to their recorded answer`
  : `${runs.length} real runs replayed, and the rules have changed the answer for ${moved} of them since`;
console.log(`${checkOnly ? 'Up to date' : 'Built'}: policy ${policyVersion}, ${tests.passed} of ${tests.total} policy tests pass, ${replayed}, ${cases.length} example cases match the policy.`);
