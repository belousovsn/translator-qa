import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { combineJobs, describeFocus, dropJobs, extractPlan, MAX_ATTEMPTS, noteFailure, readQueue, takeJobs } from '../lib/planner.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'qa-queue-'));
writeFileSync(path.join(dir, '20261104T100000Z-aaaaaaaaaaaa.txt'), 'first');
writeFileSync(path.join(dir, '20261104T100500Z-bbbbbbbbbbbb.txt'), 'second');
writeFileSync(path.join(dir, '20261104T101000Z-cccccccccccc.txt.part'), 'still arriving');
const jobs = readQueue(dir);
assert.deepEqual(jobs.map((j) => j.sha), ['aaaaaaaaaaaa', 'bbbbbbbbbbbb']);
const { shas, text } = combineJobs(jobs);
assert.equal(shas.length, 2);
assert.match(text, /# Деплой aaaaaaaaaaaa\n\nfirst\n\n# Деплой bbbbbbbbbbbb\n\nsecond/);
assert.match(combineJobs(jobs, 10).text, /дифф обрезан/);
dropJobs(dir, jobs);
assert.deepEqual(readdirSync(dir), ['20261104T101000Z-cccccccccccc.txt.part']);

const plan = extractPlan('думаю…\n<<<PLAN\n```json\n{"ui": true, "summary": "s", "focus": [{"area": "Коллекция", "how": "открыть", "why": "вёрстка"}], "personas": ["x"]}\n```\nPLAN>>>');
assert.equal(plan.ui, true);
assert.match(describeFocus(plan), /- Коллекция: открыть\. Что поменялось: вёрстка\./);
assert.equal(describeFocus({ focus: [] }), '');
assert.equal(extractPlan('нет плана'), null);

// A job that crashes the worker is set aside, and the one behind it still runs.
const q = path.join(mkdtempSync(path.join(tmpdir(), 'qa-attempts-')), 'queue');
mkdirSync(q);
const [bad, good] = ['20261106T100000Z-aaaaaaaaaaaa.txt', '20261108T100000Z-bbbbbbbbbbbb.txt'];
writeFileSync(path.join(q, bad), 'x');
for (let i = 0; i < MAX_ATTEMPTS; i++) {
  assert.deepEqual(takeJobs(q, readQueue(q)).run.map((j) => j.file), [bad]);
  noteFailure(q, [bad], 'spawn E2BIG');
}
writeFileSync(path.join(q, good), 'y');
const round = takeJobs(q, readQueue(q));
assert.deepEqual(round.run.map((j) => j.file), [good]);
assert.deepEqual(round.parked, [{ file: bad, error: 'spawn E2BIG' }]);
assert.deepEqual(readdirSync(q), [good]);
assert.ok(existsSync(path.join(`${q}-failed`, bad)));
// A finished job starts from zero if the same name comes back.
dropJobs(q, round.run);
takeJobs(q, readQueue(q));
writeFileSync(path.join(q, good), 'y');
for (let i = 0; i < MAX_ATTEMPTS; i++) assert.equal(takeJobs(q, readQueue(q)).run.length, 1);
assert.equal(takeJobs(q, readQueue(q)).run.length, 0);
console.log('planner ok');
