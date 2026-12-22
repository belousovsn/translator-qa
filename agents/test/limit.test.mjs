// The usage window (#747): what goes on while the runner waits for it, and
// that a queued task outlives a spent limit.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addItem, loadKnowledge, saveKnowledge } from '../lib/knowledge.mjs';
import { holdTasks, MAX_WAIT_MS, POLL_MS, tasksHeld, waitForLimit } from '../lib/limit.mjs';

const t0 = Date.parse('2026-12-22T00:27:00Z');
const min = 60_000;
const info = (five, week, resetIn) => ({ ok: true, text: 'ok', info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: five, resetsAt: (t0 + resetIn) / 1000 }, seven_day: { utilization: week, resetsAt: t0 / 1000 + 3 * 86400 } } } });

// A clock that moves only when the wait sleeps or the idle work takes time.
const wait = async (probes, idle = () => {}) => {
  let at = t0;
  const seen = { idle: [], shown: [], sleeps: [] };
  const d = await waitForLimit({
    probe: async () => probes.shift() ?? assert.fail('one probe too many'),
    now: () => at,
    sleep: async (ms) => (seen.sleeps.push(ms), (at += ms)),
    onWait: () => seen.shown.push(at - t0),
    idle: async () => (seen.idle.push(at - t0), idle((ms) => (at += ms))),
  });
  return { d, ...seen, took: at - t0 };
};

// 21.12.2026: 138 minutes with the lock held. Fixes are looked at right away and every 15 minutes.
let r = await wait([info(0.69, 0.07, 133 * min), info(0.02, 0.08, 300 * min)]);
assert.equal(r.d.action, 'run');
assert.equal(r.took, 138 * min);
assert.equal(r.d.waitedMin, 138);
assert.deepEqual(r.idle, Array.from({ length: 10 }, (_, i) => i * POLL_MS));
assert.deepEqual(r.shown, r.idle, 'the page says "waiting" again after every look');
// Work that outlasts the reset is not followed by a sleep, a broken one does not end the wait.
r = await wait([info(0.69, 0.07, 10 * min), info(0.02, 0.08, 300 * min)], (spend) => spend(20 * min));
assert.deepEqual(r.sleeps, []);
r = await wait([info(0.69, 0.07, 10 * min), info(0.02, 0.08, 300 * min)], () => assert.fail('стенд лежит'));
assert.equal(r.d.action, 'run');
r = await wait([info(0.1, 0.1, 60 * min)]);
assert.deepEqual(r.idle, [], 'no wait, no extra work');
r = await wait([info(0.1, 0.95, 60 * min)]);
assert.deepEqual([r.d.action, r.d.until], ['skip', t0 / 1000 + 3 * 86400]);

const tmp = mkdtempSync(path.join(tmpdir(), 'qa-limit-'));
try {
  assert.equal(tasksHeld(tmp, t0), null);
  holdTasks(tmp, { reason: 'проба не прошла' }, t0);
  assert.equal(tasksHeld(tmp, t0), null, 'no reset time: the next cron run asks again');
  holdTasks(tmp, { until: t0 / 1000 + 3 * 86400, reason: 'неделя' }, t0);
  assert.equal(tasksHeld(tmp, t0 + MAX_WAIT_MS - 1).reason, 'неделя');
  assert.equal(tasksHeld(tmp, t0 + MAX_WAIT_MS), null, 'a limit may be lifted before its reset');

  // The worker itself, with a stub in place of Claude: a spent week, then a free one.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const data = path.join(tmp, 'data');
  const queue = path.join(tmp, 'queue');
  const rel = 'runs/guest-en-laptop/2026-12-21T22-54-52-038Z';
  mkdirSync(path.join(data, rel), { recursive: true });
  mkdirSync(queue);
  const finding = { id: 'F1', severity: 'high', observed: 'не выйти из игры' };
  writeFileSync(path.join(data, rel, 'stream.jsonl'), '');
  writeFileSync(path.join(data, rel, 'meta.json'), JSON.stringify({ persona: 'guest-en-laptop', startedAt: '2026-12-21T22:54:52.038Z', status: 'ok' }));
  writeFileSync(path.join(data, rel, 'report.json'), JSON.stringify({ summary: 's', goals: [], steps: [], findings: [finding] }));
  const k = loadKnowledge(data);
  for (const number of [961, 962]) addItem(k, { kind: 'issue', finding, runRel: rel, persona: 'guest-en-laptop', by: 'triage', issue: { number, url: 'u', state: 'open' } });
  saveKnowledge(data, k);
  const tasks = ['task-20261221T230000000Z-repro-961.json', 'task-20261221T230001000Z-repro-962.json'];
  for (const f of tasks) writeFileSync(path.join(queue, f), '{}');

  const stub = path.join(tmp, 'claude-stub.mjs');
  const calls = path.join(tmp, 'calls.txt');
  const week = path.join(tmp, 'week.txt');
  writeFileSync(stub, `
import { appendFileSync, readFileSync } from 'node:fs';
let prompt = '';
for await (const c of process.stdin) prompt += c;
const probe = prompt.startsWith('Answer with one word');
appendFileSync(${JSON.stringify(calls)}, probe ? 'probe ' : 'writer ');
const now = Date.now() / 1000;
const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
say({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: now + 3600 }, seven_day: { utilization: Number(readFileSync(${JSON.stringify(week)}, 'utf8')), resetsAt: now + 3 * 86400 } } } });
say({ type: 'result', is_error: false, result: probe ? 'ok' : '{"scriptable": false, "why": "картинка"}' });
`);
  const work = (share) => {
    writeFileSync(week, String(share));
    writeFileSync(calls, '');
    // A loop that never ends would hit the timeout.
    execFileSync(process.execPath, [path.join(here, '..', 'run.mjs'), '--from-queue', '--no-notify'], {
      env: { ...process.env, CLAUDE_BIN: stub, QA_AGENTS_HOME: data, QA_AGENTS_QUEUE: queue, QA_AGENTS_GITHUB_TOKEN: '', TELEGRAM_BOT_TOKEN: '' },
      stdio: 'pipe',
      timeout: 60_000,
    });
    return readFileSync(calls, 'utf8').trim();
  };
  assert.equal(work(0.95), 'probe', 'one probe for all the tasks');
  assert.deepEqual(readdirSync(queue), tasks);
  assert.equal(JSON.parse(readFileSync(path.join(data, 'status.json'), 'utf8')).state, 'idle');
  assert.equal(work(0.95), '', 'cron comes every 15 minutes and does not pay for a probe until the reset');
  assert.deepEqual(readdirSync(queue), tasks);
  writeFileSync(path.join(data, 'limit.json'), JSON.stringify({ until: Date.now() - 1, reason: 'x' }));
  assert.equal(work(0.1), 'probe writer probe writer');
  assert.deepEqual(readdirSync(queue), []);
  assert.ok(!existsSync(path.join(data, 'limit.json')));
  for (const n of [961, 962]) assert.equal(JSON.parse(readFileSync(path.join(data, 'repro', String(n), 'state.json'), 'utf8')).status, 'not-scriptable');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log('limit ok');
