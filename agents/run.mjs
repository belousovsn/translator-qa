#!/usr/bin/env node
// QA personas (#747): each persona walks the test site as a user, performs the
// random environment events of its run, judges what it sees by rules.md and
// writes a report. The runner keeps the last two runs per persona with their
// traces and rebuilds the page that shows them.
//
//   node agents/run.mjs                    every runnable persona
//   node agents/run.mjs novice-ru-phone     one persona
//   options: --seed=N  --max-actions=N  --no-probe  --no-notify  --no-verify
//   node agents/run.mjs --reverify novice-ru-phone   verify the latest run again
//   node agents/run.mjs --retriage hy-veteran       triage the latest runs by the board
//   options: --no-triage   verify, but file nothing
//   node agents/run.mjs --from-queue    deploys and release PRs queued by enqueue.sh
//   node agents/run.mjs --repro 949 951      write the replay of these issues (their runs must still be here)
//   node agents/run.mjs --replay 949         play the replay of these issues now; option --quiet: no comment on the issue
//   node agents/run.mjs --selfcheck [persona]  walk with planted errors and count the found ones
//   node agents/run.mjs --missed             why people's bugs were not found by the personas
//
// Env: TEST_BASE_URL, QA_AGENTS_HOME (data folder), QA_AGENTS_PAGE_URL,
// CLAUDE_BIN, CLAUDE_CODE_OAUTH_TOKEN, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID.

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeMcpConfig } from './lib/browser.mjs';
import { decide, MODELS, probeLimit, runClaude } from './lib/claude.mjs';
import { holdTasks, releaseTasks, tasksHeld, waitForLimit as waitForWindow } from './lib/limit.mjs';
import { planEvents } from './lib/events.mjs';
import { goalPool, pickGoals } from './lib/goals.mjs';
import { backfill, historyEntry, lastGoals, readHistory, recordRun } from './lib/coverage.mjs';
import { pageNames, readBuild, readTrace, visitedUrls, writeErrors } from './lib/evidence.mjs';
import { describeMissed, reviewMissed } from './lib/missed.mjs';
import { playScenario } from './lib/replay.mjs';
import { buildRepro, checkFixes, describeChecks, loadScenario, publishRepro, runStart } from './lib/repro.mjs';
import { describeSelfcheck, gradeSelfcheck, pickPlants, plantScript, SELF_GOALS } from './lib/selfcheck.mjs';
import { sendTelegram, summarize } from './lib/notify.mjs';
import { ACCOUNTS, isAppPersona, isRunnable, loadPersonas, SECRETS_FILE, startUrl } from './lib/personas.mjs';
import { createFreshAccount, deleteFreshAccount, describeSnapshot, leftoverCards, readSecrets, snapshotAccounts, sweepFreshAccounts } from './lib/accounts.mjs';
import { REPORT_START, buildPrompt, extractReport } from './lib/prompt.mjs';
import { listRuns, pendingFindings, prunableRuns, renderSite } from './lib/site.mjs';
import { mergeFindings, verifyRun } from './lib/verify.mjs';
import { writeGameFiles } from './lib/games.mjs';
import { describeKnowledge, github, loadKnowledge, refreshIssues } from './lib/knowledge.mjs';
import { readSecretValues, scrub, triageBatch } from './lib/triage.mjs';
import { combineJobs, describeFocus, dropJobs, enqueueTask, MAX_ATTEMPTS, noteFailure, planDeploy, readManual, readQueue, readReleases, readTasks, takeJobs } from './lib/planner.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}`));
const flagValue = (name) => flag(name)?.split('=')[1];
const ids = args.filter((a) => !a.startsWith('--'));

const BASE_URL = (process.env.TEST_BASE_URL ?? 'https://test.memdecks.com').replace(/\/$/, '');
const DATA = path.resolve(process.env.QA_AGENTS_HOME ?? path.join(here, '.data'));
const MAX_ACTIONS = Number(flagValue('max-actions') ?? 60);
const RUN_TIMEOUT_MS = 50 * 60 * 1000;
const MCP_TOOL_TIMEOUT_MS = 3 * 60 * 1000;

const log = (...m) => console.log(new Date().toISOString().slice(11, 19), ...m);

// What the runner is doing now, for the page. The API checks `pid` is alive,
// so a crash cannot leave the page saying "running" forever.
const STATUS_FILE = () => path.join(DATA, 'status.json');
// Queue files being worked on now; the page lists only the rest as waiting.
let currentJobs = [];
function setStatus(state, extra = {}) {
  try {
    writeFileSync(STATUS_FILE(), JSON.stringify({ state, pid: process.pid, since: new Date().toISOString(), jobs: currentJobs, ...extra }));
  } catch {}
}
// The repo's accepted list plus what was decided on the page.
const known = (opts) => [readFileSync(path.join(here, 'accepted.md'), 'utf8'), describeKnowledge(loadKnowledge(DATA), opts)].filter(Boolean).join('\n\n');
const PAGE_URL = process.env.QA_AGENTS_PAGE_URL;

/** The triage agent files what the batch found. Never fails the batch. */
async function triage(runs) {
  if (flag('no-triage') || flag('no-verify')) return null;
  setStatus('triaging');
  try {
    const t = await triageBatch({ runs, gh: github(), dataDir: DATA, pageUrl: PAGE_URL, secrets: readSecretValues(SECRETS_FILE), log });
    if (t.skipped) log(`triage: skipped, ${t.skipped}`);
    else if (t.error) log(`triage: failed, ${t.error.slice(0, 160)}`);
    else log(`triage: ${t.applied.map((a) => `${a.action}${a.issue ? ` #${a.issue.number}` : ''} ${a.findings.join('+')}`).join(', ') || 'nothing to decide'}`);
    return t;
  } catch (e) {
    log(`triage: ${e.message}`);
    return { error: e.message, applied: [], left: [] };
  }
}

const QUEUE = process.env.QA_AGENTS_QUEUE ?? path.join(DATA, '..', 'queue');
const secretValues = () => readSecretValues(SECRETS_FILE);

/** May a small job ask a model now? Softer than the limit for a whole run: a few calls fit in what is left. */
async function mayAsk() {
  if (flag('no-probe')) return true;
  return decide(await probeLimit(), { threshold: 0.85 }).action === 'run';
}

/** Plays one scenario as the persona, with a new account each time when the persona has one. */
async function play(scenario, outDir, persona, { since = null } = {}) {
  let accounts;
  try {
    accounts = await prepareAccounts(persona, { snapshot: false });
  } catch (e) {
    return { outcome: 'blocked', error: `аккаунт не подготовлен: ${e.message}` };
  }
  try {
    return await playScenario({ scenario, persona, baseUrl: BASE_URL, secrets: accounts.secretsFile ? readSecrets(accounts.secretsFile) : {}, outDir, since });
  } catch (e) {
    return { outcome: 'blocked', error: `браузер не запустился: ${e.message.slice(0, 300)}` };
  } finally {
    await accounts.cleanup();
  }
}

/** Writes and proves the replay of one filed issue, then adds it to the issue. Never fails the batch. */
async function makeRepro({ issue, title, rel, finding: findingId }, personas) {
  try {
    const dir = path.join(DATA, rel);
    const read = (f) => (existsSync(path.join(dir, f)) ? JSON.parse(readFileSync(path.join(dir, f), 'utf8')) : null);
    const report = read('report.json');
    const meta = read('meta.json');
    const persona = personas.find((p) => p.id === meta?.persona);
    const finding = report && mergeFindings(report, read('verify.json')).find((f) => f.id === findingId);
    if (!finding || !persona) {
      log(`repro #${issue}: the run is gone or its persona is`);
      return null;
    }
    setStatus('replaying', { issue });
    const gh = github();
    const name = title ?? (gh.configured ? (await gh.getIssue(issue).catch(() => null))?.title : null);
    const since = runStart(rel);
    // A disposable account starts empty, so only the living ones can hold an old trace.
    const leftovers = persona.account === 'fresh' ? [] : await leftoverCards(ACCOUNTS[persona.account] ?? [], readSecrets(SECRETS_FILE), since);
    const state = await buildRepro({ dataDir: DATA, issue, title: name, finding, persona, report, rel, build: readBuild(DATA), baseUrl: BASE_URL, play: (s, d) => play(s, d, persona, { since }), leftovers, log });
    if (gh.configured && !flag('quiet')) await publishRepro({ gh, state, scenario: loadScenario(DATA, issue), secrets: secretValues() }).catch((e) => log(`repro #${issue}: issue not updated, ${e.message}`));
    return state;
  } catch (e) {
    log(`repro #${issue}: ${e.message}`);
    return null;
  }
}

/** Replays for the issues the triage just filed. When the window is nearly spent they wait in the queue. */
async function reproNew(t, personas) {
  const created = (t?.applied ?? []).filter((a) => a.action === 'create' && a.source);
  const out = [];
  for (const a of created) {
    if (!(await mayAsk())) {
      enqueueTask(QUEUE, 'repro', a.issue.number);
      log(`repro #${a.issue.number}: left in the queue, the window is nearly spent`);
      continue;
    }
    const s = await makeRepro({ issue: a.issue.number, title: a.title, ...a.source }, personas);
    if (s) out.push(s);
  }
  return out;
}

/** Plays the replays of issues whose fix reached the test site. Costs no model calls unless the interface moved. */
async function replayFixed(personas, opts = {}) {
  try {
    setStatus('replaying');
    return await checkFixes({ dataDir: DATA, gh: github(), build: readBuild(DATA), personas, play, baseUrl: BASE_URL, secrets: secretValues(), mayAsk, log, quiet: Boolean(flag('quiet')), ...opts });
  } catch (e) {
    log(`replay: ${e.message}`);
    return [];
  }
}

async function replayAndTell(personas, opts) {
  const checks = await replayFixed(personas, opts);
  const lines = describeChecks(checks);
  if (checks.length) renderSite(DATA, personas);
  if (lines.length && !flag('no-notify')) await sendTelegram(`QA-агенты${lines.join('\n')}`);
  return checks;
}

function installTraceViewer() {
  const target = path.join(DATA, 'trace-viewer');
  if (existsSync(path.join(target, 'index.html'))) return;
  const src = path.join(path.dirname(require.resolve('playwright-core/package.json')), 'lib', 'vite', 'traceViewer');
  cpSync(src, target, { recursive: true });
}

function zipDir(srcDir, zipFile) {
  // Windows' own bsdtar writes zip; a GNU tar earlier on PATH (Git Bash) cannot.
  if (process.platform === 'win32') execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-c', '-f', zipFile, '-C', srcDir, '.']);
  else execFileSync('zip', ['-q', '-r', zipFile, '.'], { cwd: srcDir });
}

// How many findings across all kept runs still wait for Sergey's decision.
const pendingCount = () => pendingFindings(DATA, loadPersonas(path.join(here, 'personas')).filter(isRunnable)).length;

function prune(personaId) {
  for (const old of prunableRuns(DATA, personaId)) rmSync(old.dir, { recursive: true, force: true });
}

/**
 * Waits for the window. The run lock is held all this time, so fixes that reach
 * the test site meanwhile are checked from here: a replay needs no model. One
 * that does (a moved button) is kept for after the wait.
 */
async function waitForLimit(personas) {
  if (flag('no-probe')) return { action: 'run', reason: 'проба отключена' };
  const defer = new Set();
  const decision = await waitForWindow({
    probe: probeLimit,
    log,
    onWait: (d) => setStatus('waiting', { reason: d.reason, until: new Date(d.until * 1000).toISOString() }),
    idle: () => replayAndTell(personas, { mayAsk: async () => false, defer }),
  });
  if (decision.action === 'run') releaseTasks(DATA);
  return decision;
}

/**
 * Accounts for one run. A living account gets a snapshot; the novice gets a
 * new account, whose secrets file sits next to the data folder, not in the
 * served run folder. Returns what the run needs and a cleanup to call after it.
 */
async function prepareAccounts(persona, { snapshot: wanted = true } = {}) {
  if (persona.account === 'guest') return { secretsFile: null, snapshot: null, cleanup: async () => {} };
  if (persona.account === 'fresh') {
    const swept = await sweepFreshAccounts().catch((e) => (log(`fresh: sweep failed, ${e.message}`), 0));
    if (swept) log(`fresh: deleted ${swept} account(s) left by an earlier run`);
    const secretsFile = path.join(DATA, '..', `fresh-${persona.id}.env`);
    const account = await createFreshAccount(persona.id, secretsFile);
    log(`${persona.id}: fresh account ${account.id}`);
    return {
      secretsFile,
      snapshot: { FRESH: { fresh: true, createdAt: new Date().toISOString() } },
      cleanup: async () => {
        await deleteFreshAccount(account.id, secretsFile).then(
          () => log(`${persona.id}: fresh account deleted`),
          (e) => log(`${persona.id}: fresh account not deleted, ${e.message}`),
        );
      },
    };
  }
  if (!wanted) return { secretsFile: SECRETS_FILE, snapshot: null, cleanup: async () => {} };
  const snapshot = await snapshotAccounts(ACCOUNTS[persona.account] ?? [], readSecrets(SECRETS_FILE));
  return { secretsFile: SECRETS_FILE, snapshot, cleanup: async () => {} };
}

async function runPersona(base, deploy = null, release = null, { selfcheck = false } = {}) {
  const startedAt = new Date().toISOString();
  const stamp = startedAt.replace(/[:.]/g, '-');
  // A self-check lives apart: its findings are about errors that are not in the app.
  const runDir = selfcheck ? path.join(DATA, 'selfcheck', stamp) : path.join(DATA, 'runs', base.id, stamp);
  mkdirSync(runDir, { recursive: true });
  const seed = Number(flagValue('seed') ?? (Date.now() & 0x7fffffff));
  // The persona of this run: from its pool it gets the goals it has not had for
  // the longest time. A seed given by hand repeats the draw of the seed alone.
  const last = flagValue('seed') ? undefined : lastGoals(readHistory(DATA), base.id);
  const { body, goals } = selfcheck ? selfcheckGoals(base) : pickGoals(base, seed, last);
  const planted = selfcheck ? pickPlants(seed) : null;
  const build = readBuild(DATA);
  const persona = { ...base, body };
  const plan = planEvents(seed, { browser: persona.browser ?? 'chromium' });
  let accounts;
  try {
    accounts = await prepareAccounts(persona);
  } catch (e) {
    log(`${persona.id}: accounts failed, ${e.message}`);
    const meta = { persona: persona.id, startedAt, durationMs: 0, model: MODELS.persona, plan, goals, browser: persona.browser ?? 'chromium', status: 'error', error: `аккаунт не подготовлен: ${e.message}`, deploy: null, release, build };
    writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify(meta, null, 2));
    if (!selfcheck) recordRun(DATA, historyEntry({ persona, meta, report: null, verify: null }));
    return { persona, meta, report: null, verify: null, rel: path.relative(DATA, runDir).split(path.sep).join('/') };
  }
  const accountState = accounts.snapshot && !accounts.snapshot.FRESH ? describeSnapshot(accounts.snapshot) : [];
  if (accountState.length) log(`${persona.id}: ${accountState.join(' | ')}`);
  const prompt = buildPrompt({
    persona,
    baseUrl: startUrl(persona, BASE_URL),
    target: isAppPersona(persona) ? readFileSync(path.join(here, 'app.md'), 'utf8') : '',
    rules: readFileSync(path.join(here, 'rules.md'), 'utf8'),
    accepted: known(),
    plan,
    maxActions: MAX_ACTIONS,
    focus: deploy ? describeFocus(deploy) : '',
    accountState,
  });
  writeFileSync(path.join(runDir, 'prompt.md'), prompt);
  writeGameFiles(runDir);
  let initScript = null;
  if (planted) {
    // Outside the run folder: the persona reads files there.
    initScript = path.join(DATA, '..', 'selfcheck-init.js');
    writeFileSync(initScript, plantScript(planted, new URL(BASE_URL).host));
  }
  const mcpConfig = writeMcpConfig(runDir, persona, { secretsFile: accounts.secretsFile, initScript });
  log(`${persona.id}: start, seed ${seed}, ${persona.browser ?? 'chromium'}, goals ${goals.length}, events ${plan.events.map((e) => e.kind).join(', ') || 'none'}, games ${plan.games.exits.join('/')}`);
  setStatus('running', { persona: persona.id, name: persona.name, mode: selfcheck ? 'selfcheck' : release ? 'release' : deploy ? 'deploy' : 'manual' });

  const r = await runClaude({
    prompt,
    model: MODELS.persona,
    cwd: runDir,
    logFile: path.join(runDir, 'stream.jsonl'),
    timeoutMs: RUN_TIMEOUT_MS,
    // A frozen page used to hold one browser call for the CLI's default 30 minutes.
    // Three minutes lets the persona notice, record it and finish the report.
    env: { MCP_TOOL_TIMEOUT: String(MCP_TOOL_TIMEOUT_MS) },
    args: [
      '--mcp-config', mcpConfig,
      '--strict-mcp-config',
      '--tools', '',
      '--allowedTools', 'mcp__browser',
      '--max-turns', String(MAX_ACTIONS * 2),
    ],
  }).finally(() => accounts.cleanup());

  const report = extractReport(r.text);
  const limited = r.rateLimits.some((x) => x.status === 'rejected');
  const status = report ? 'ok' : limited ? 'limit' : r.isError ? 'error' : 'no-report';
  if (!report && r.text.includes(REPORT_START)) log(`${persona.id}: the report is there but is not valid JSON, see stream.jsonl`);

  // The trace lives in out/traces; the session log is the full list of tool calls.
  const tracesDir = path.join(runDir, 'out', 'traces');
  // Read before the raw trace is packed: errors with their time, pages, planted errors that fired.
  let facts = { errors: [], documents: [], plants: [] };
  try {
    facts = readTrace(tracesDir);
    writeErrors(runDir, facts.errors);
  } catch (e) {
    log(`${persona.id}: trace not read: ${e.message}`);
  }
  const pages = pageNames([...facts.documents, ...visitedUrls(path.join(runDir, 'stream.jsonl'))], BASE_URL);
  if (existsSync(tracesDir)) {
    try {
      zipDir(tracesDir, path.join(runDir, 'trace.zip'));
      rmSync(tracesDir, { recursive: true, force: true });
    } catch (e) {
      log(`${persona.id}: trace zip failed: ${e.message}`);
    }
  }
  const sessionDir = existsSync(path.join(runDir, 'out'))
    ? readdirSync(path.join(runDir, 'out')).find((d) => d.startsWith('session-'))
    : null;

  const meta = {
    persona: persona.id,
    startedAt,
    durationMs: Date.now() - Date.parse(startedAt),
    model: MODELS.persona,
    plan,
    goals,
    browser: persona.browser ?? 'chromium',
    numTurns: r.numTurns,
    status,
    error: report ? null : (r.text || r.stderr).slice(0, 400),
    rateLimits: r.rateLimits,
    sessionLog: sessionDir ? `out/${sessionDir}/session.md` : null,
    deploy: deploy ? { shas: deploy.shas, summary: deploy.summary, focus: deploy.focus } : null,
    release,
    account: accounts.snapshot,
    build,
  };
  writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify(meta, null, 2));
  if (report) writeFileSync(path.join(runDir, 'report.json'), JSON.stringify(report, null, 2));
  log(`${persona.id}: ${status}, ${report?.findings?.length ?? 0} findings, ${Math.round(meta.durationMs / 60000)} min`);

  let verify = null;
  if (report && !flag('no-verify')) {
    setStatus('verifying', { persona: persona.id, name: persona.name });
    verify = await verifyRun({ runDir, report, persona, rules: readFileSync(path.join(here, 'rules.md'), 'utf8'), accepted: known({ forVerifier: true }) });
    log(`${persona.id}: verified, ${verify.error ? `error: ${verify.error.slice(0, 120)}` : (verify.findings ?? []).map((v) => `${v.id} ${v.verdict}`).join(', ')}`);
  }
  const rel = path.relative(DATA, runDir).split(path.sep).join('/');
  if (selfcheck) return { persona, meta, report, verify, rel, runDir, planted, shown: facts.plants.filter((p) => planted.includes(p)) };
  recordRun(DATA, historyEntry({ persona, meta, report, verify, pages }));
  return { persona, meta, report, verify, rel };
}

function selfcheckGoals(base) {
  const pool = goalPool(base.body);
  const list = ['**Цели на сегодня.**', ...SELF_GOALS.map((g, i) => `${i + 1}. ${g}`)];
  const body = pool ? [...pool.lines.slice(0, pool.start), ...list, ...pool.lines.slice(pool.end)].join('\n').trim() : `${base.body}\n\n${list.join('\n')}`;
  return { body, goals: SELF_GOALS };
}

/** Keeps the numbers of every self-check and the whole run of the last one. */
function pruneSelfchecks() {
  const root = path.join(DATA, 'selfcheck');
  for (const d of readdirSync(root).sort().reverse().slice(1)) {
    for (const f of readdirSync(path.join(root, d))) if (f !== 'result.json') rmSync(path.join(root, d, f), { recursive: true, force: true });
  }
}

async function runSelfcheck(personas, id = null) {
  // Guests only: planted errors on a living account would leave real traces in it.
  const guests = personas.filter((p) => p.account === 'guest' && !isAppPersona(p));
  const seed = Number(flagValue('seed') ?? Math.floor(Date.now() / 1000));
  const base = id ? guests.find((p) => p.id === id) : guests[seed % guests.length];
  if (!base) throw new Error(`self-check needs a guest persona: ${guests.map((p) => p.id).join(', ')}`);
  const run = await runPersona(base, null, null, { selfcheck: true });
  if (!run.report) {
    log(`selfcheck: no report, ${run.meta.status}`);
    if (!flag('no-notify')) await sendTelegram(`QA-агенты, проверка самих агентов: отчёта нет (${run.meta.status})`);
    return;
  }
  const result = await gradeSelfcheck(run);
  log(`selfcheck: ${base.id}, planted ${result.planted.join(' ')}, shown ${result.shown.join(' ') || 'none'}, found ${result.found.join(' ') || 'none'}`);
  pruneSelfchecks();
  renderSite(DATA, personas);
  if (!flag('no-notify')) await sendTelegram(describeSelfcheck(result));
}

async function runMissed(personas) {
  setStatus('reviewing');
  const items = await reviewMissed({ dataDir: DATA, gh: github(), personas, rules: readFileSync(path.join(here, 'rules.md'), 'utf8'), history: readHistory(DATA) });
  log(`missed: ${items ? `${items.length} bug(s)` : 'nothing new'}`);
  renderSite(DATA, personas);
  if (items?.length && !flag('no-notify')) await sendTelegram(describeMissed(items, PAGE_URL));
}

/** The run an issue was filed from, for a replay asked for by its number. */
function sourceOf(issue) {
  const item = loadKnowledge(DATA).items.find((i) => i.kind === 'issue' && i.issue?.number === issue && existsSync(path.join(DATA, i.source.run, 'stream.jsonl')));
  return item ? { issue, rel: item.source.run, finding: item.source.finding } : null;
}

/** Runs one task. False when the limit is spent: the task then stays in the queue. */
async function runTask(job, personas) {
  log(`task: ${job.kind}${job.issue ? ` #${job.issue}` : ''}`);
  const decision = await waitForLimit(personas);
  if (decision.action === 'skip') {
    holdTasks(DATA, decision);
    log(`task ${job.kind}: left in the queue, ${decision.reason}`);
    return false;
  }
  if (job.kind === 'selfcheck') await runSelfcheck(personas);
  else if (job.kind === 'missed') await runMissed(personas);
  else {
    const source = sourceOf(job.issue);
    if (source) await makeRepro(source, personas);
    renderSite(DATA, personas);
  }
  return true;
}

async function main() {
  mkdirSync(DATA, { recursive: true });
  installTraceViewer();
  const personas = loadPersonas(path.join(here, 'personas'));
  const filled = backfill(DATA, personas, BASE_URL);
  if (filled) log(`history: ${filled} kept runs written to history.jsonl`);
  if (flag('repro') || flag('replay')) {
    const issues = ids.map(Number);
    if (!issues.length || issues.some((n) => !Number.isInteger(n))) throw new Error('give issue numbers');
    if (flag('replay')) await replayAndTell(personas, { only: issues });
    else {
      for (const n of issues) {
        const source = sourceOf(n);
        if (source) await makeRepro(source, personas);
        else log(`repro #${n}: no kept run`);
      }
    }
    renderSite(DATA, personas);
    return setStatus('idle');
  }
  if (flag('selfcheck')) {
    await runSelfcheck(personas, ids[0] ?? null);
    return setStatus('idle');
  }
  if (flag('missed')) {
    await runMissed(personas);
    return setStatus('idle');
  }
  const chosen = ids.length ? personas.filter((p) => ids.includes(p.id)) : personas.filter(isRunnable);
  const unknown = ids.filter((id) => !personas.some((p) => p.id === id));
  if (unknown.length) throw new Error(`unknown persona: ${unknown.join(', ')}`);
  if (flag('retriage')) {
    const runs = chosen.map((persona) => ({ persona, ...listRuns(DATA, persona.id)[0] })).filter((r) => r.report);
    const t = await triage(runs);
    renderSite(DATA, personas);
    setStatus('idle');
    if (!flag('no-notify') && t && !t.skipped) await sendTelegram(summarize(runs, { pending: pendingCount(), pageUrl: PAGE_URL, triage: t, deploy: { head: 'разбор по доске' } }));
    return;
  }
  if (flag('reverify')) {
    // Re-check finished runs without walking the site again.
    const runs = [];
    for (const persona of chosen) {
      const last = listRuns(DATA, persona.id)[0];
      if (!last?.report) throw new Error(`${persona.id}: no finished run with a report`);
      const verify = await verifyRun({ runDir: last.dir, report: last.report, persona, rules: readFileSync(path.join(here, 'rules.md'), 'utf8'), accepted: known({ forVerifier: true }) });
      log(`${persona.id}: verified ${last.rel}`);
      runs.push({ persona, meta: last.meta, report: last.report, verify, rel: last.rel });
    }
    renderSite(DATA, personas);
    if (!flag('no-notify')) await sendTelegram(summarize(runs, { pending: pendingCount(), pageUrl: PAGE_URL }));
    return;
  }
  // Closed issues become places to look at again.
  const reopened = await refreshIssues(DATA).catch(() => 0);
  if (reopened) log(`issues: ${reopened} changed state`);
  if (flag('from-queue')) return runQueue(personas);
  const blocked = chosen.filter((p) => !isRunnable(p));
  if (blocked.length) throw new Error(`waiting for test accounts: ${blocked.map((p) => p.id).join(', ')}`);

  const decision = await waitForLimit(personas);
  if (decision.action === 'skip') {
    if (!flag('no-notify')) await sendTelegram(`QA-агенты: прогон пропущен, ${decision.reason}`);
    log('skipped:', decision.reason);
    return;
  }

  // One persona at a time: the box has one CPU, and each run is its own Claude
  // session, so a limit that stops one persona leaves the others' results.
  const runs = [];
  for (const persona of chosen) {
    runs.push(await runPersona(persona));
    prune(persona.id);
    renderSite(DATA, personas);
  }
  const t = await triage(runs);
  const repros = await reproNew(t, personas);
  renderSite(DATA, personas);
  setStatus('idle');
  if (!flag('no-notify')) await sendTelegram(summarize(runs, { pending: pendingCount(), pageUrl: PAGE_URL, decision, triage: t, repros }));
}

/**
 * Diff mode. Takes every queued deploy, asks the planner whether a user can
 * see the change and who should look, runs those personas with a focus, and
 * repeats while deploys keep arriving.
 */
async function runQueue(personas) {
  const queueDir = QUEUE;
  // Counts the attempt and tells about jobs that used up theirs.
  const take = async (list) => {
    const { run, parked } = takeJobs(queueDir, list);
    if (!parked.length) return run;
    const why = parked.find((p) => p.error)?.error ?? 'процесс прерывался';
    log(`set aside after ${MAX_ATTEMPTS} attempts: ${parked.map((p) => p.file).join(', ')}, ${why}`);
    const text = `QA-агенты: заданий отложено после ${MAX_ATTEMPTS} неудачных попыток: ${parked.length}. Они лежат в ${queueDir}-failed.\n${parked.map((p) => `• ${p.file}`).join('\n')}\nОшибка: ${why}`;
    if (!flag('no-notify')) await sendTelegram(text).catch((e) => log(`telegram: ${e.message}`));
    return run;
  };
  const runnable = personas.filter(isRunnable);
  // Every task needs a model, so the first one that meets a spent limit stops
  // them all: for this worker here, for the next ones by the hold on disk.
  let stopped = null;
  for (;;) {
    // Manual runs from the page go first: someone is waiting for them.
    const [manual] = readManual(queueDir);
    if (manual) {
      if (!(await take([manual])).length) continue;
      currentJobs = [manual.file];
      const chosen = (manual.personas ?? []).map((id) => runnable.find((p) => p.id === id)).filter(Boolean);
      log(`manual: ${chosen.map((p) => p.id).join(', ') || 'nothing runnable'}`);
      if (chosen.length) {
        setStatus('probing');
        const decision = await waitForLimit(personas);
        if (decision.action === 'skip') {
          if (!flag('no-notify')) await sendTelegram(`QA-агенты, ручной запуск: пропущен, ${decision.reason}`);
        } else {
          const runs = [];
          for (const persona of chosen) {
            runs.push(await runPersona(persona));
            prune(persona.id);
            renderSite(DATA, personas);
          }
          const t = await triage(runs);
          const repros = await reproNew(t, personas);
          renderSite(DATA, personas);
          if (!flag('no-notify')) await sendTelegram(summarize(runs, { pending: pendingCount(), pageUrl: PAGE_URL, decision, deploy: { head: 'ручной запуск со страницы' }, triage: t, repros }));
        }
      }
      dropJobs(queueDir, [manual]);
      currentJobs = [];
      setStatus('idle');
      continue;
    }
    // A release PR waits for its merge; it goes before deploys.
    const releases = readReleases(queueDir);
    if (releases.length) {
      dropJobs(queueDir, releases.filter((r) => r.superseded));
      const job = releases.find((r) => !r.superseded);
      if (!(await take([job])).length) continue;
      currentJobs = [job.file];
      // The app reaches people through the App Store, not with this PR.
      await runRelease(job, runnable.filter((p) => !isAppPersona(p)), personas);
      dropJobs(queueDir, [job]);
      currentJobs = [];
      setStatus('idle');
      continue;
    }
    const jobs = await take(readQueue(queueDir));
    currentJobs = jobs.map((j) => j.file);
    // Before any wait for the limit: the replays need no model, and a deploy is
    // when a fix arrives. Without a deploy this catches issues moved by hand.
    await replayAndTell(personas);
    if (!jobs.length) {
      const tasks = readTasks(queueDir);
      const held = stopped ?? tasksHeld(DATA);
      if (!tasks.length || held) {
        if (tasks.length) log(`${tasks.length} task(s) wait in the queue, ${held.reason}`);
        setStatus('idle');
        return;
      }
      const [task] = tasks;
      currentJobs = [task.file];
      const done = await runTask(task, personas).catch((e) => (log(`task ${task.kind}: ${e.message}`), true));
      if (done) dropJobs(queueDir, [task]);
      else stopped = tasksHeld(DATA) ?? { reason: 'проба не прошла' };
      currentJobs = [];
      continue;
    }
    setStatus('planning', { shas: jobs.map((j) => j.sha) });
    const { shas, text } = combineJobs(jobs);
    log(`queue: ${shas.join(', ')}`);
    const plan = await planDeploy({ diff: text, personas: runnable, logFile: path.join(DATA, 'last-plan.jsonl') });
    const head = `после деплоя ${shas.map((s) => s.slice(0, 7)).join(', ')}`;
    if (plan.error) {
      log('planner failed:', plan.error);
      if (!flag('no-notify')) await sendTelegram(`QA-агенты ${head}: планировщик не ответил, прогон пропущен.
${plan.error.slice(0, 200)}`);
      dropJobs(queueDir, jobs);
      currentJobs = [];
      continue;
    }
    if (!plan.ui) {
      log(`no visible change: ${plan.summary ?? ''}`);
      dropJobs(queueDir, jobs);
      currentJobs = [];
      continue;
    }
    const decision = await waitForLimit(personas);
    if (decision.action === 'skip') {
      if (!flag('no-notify')) await sendTelegram(`QA-агенты ${head}: прогон пропущен, ${decision.reason}`);
      dropJobs(queueDir, jobs);
      currentJobs = [];
      continue;
    }
    const deploy = { ...plan, shas };
    const runs = [];
    for (const id of plan.personas) {
      const persona = runnable.find((p) => p.id === id);
      runs.push(await runPersona(persona, deploy));
      prune(persona.id);
      renderSite(DATA, personas);
    }
    const t = await triage(runs);
    const repros = await reproNew(t, personas);
    renderSite(DATA, personas);
    dropJobs(queueDir, jobs);
    currentJobs = [];
    setStatus('idle');
    if (!flag('no-notify')) await sendTelegram(summarize(runs, { pending: pendingCount(), pageUrl: PAGE_URL, decision, deploy: { head, summary: plan.summary }, triage: t, repros }));
  }
}

/**
 * Release mode: a PR dev -> master is open, and the test site runs the code
 * that will reach production. Every persona walks it with no focus, the way
 * people use the app, and the summary goes to Telegram and to the PR.
 */
async function runRelease(job, runnable, personas) {
  const head = `релиз PR #${job.pr} (${job.sha.slice(0, 7)})`;
  const gh = github();
  const commentPr = async (text) => {
    if (flag('no-notify') || !gh.configured) return;
    const body = scrub(`QA-персонажи, ${head}\n\n${text}`, readSecretValues(SECRETS_FILE));
    await gh.comment(job.pr, body).catch((e) => log(`release: PR comment failed, ${e.message}`));
  };
  log(`release: PR #${job.pr} ${job.sha}, ${runnable.map((p) => p.id).join(', ')}`);
  setStatus('probing');
  const decision = await waitForLimit(personas);
  if (decision.action === 'skip') {
    if (!flag('no-notify')) await sendTelegram(`QA-агенты, ${head}: прогон пропущен, ${decision.reason}`);
    await commentPr(`Прогон пропущен: ${decision.reason}.`);
    return;
  }
  const release = { pr: job.pr, sha: job.sha };
  const runs = [];
  for (const persona of runnable) {
    runs.push(await runPersona(persona, null, release));
    prune(persona.id);
    renderSite(DATA, personas);
  }
  const t = await triage(runs);
  const repros = await reproNew(t, personas);
  // Bugs proved fixed must not come back with the release.
  const checks = await replayFixed(personas, { mode: 'release', limit: 30 });
  renderSite(DATA, personas);
  const text = summarize(runs, { pending: pendingCount(), pageUrl: PAGE_URL, decision, deploy: { head }, triage: t, repros, checks });
  if (!flag('no-notify')) await sendTelegram(text);
  // The first line repeats the head the comment already starts with.
  await commentPr(text.split('\n').slice(1).join('\n').trim());
}

main().catch((e) => {
  console.error(e);
  if (flag('from-queue')) noteFailure(QUEUE, currentJobs, e?.message ?? e);
  process.exitCode = 1;
});
