// Planted errors, tasks in the queue and the weekly look at missed bugs (#747).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { describeMissed, loadMissed, pickMissed, reviewMissed } from '../lib/missed.mjs';
import { dropJobs, enqueueTask, readQueue, readTasks } from '../lib/planner.mjs';
import { describeSelfcheck, gradeSelfcheck, pickPlants, PLANTS, plantScript } from '../lib/selfcheck.mjs';

for (const id of Object.keys(PLANTS)) new vm.Script(plantScript([id], 'test.memdecks.com'));
assert.equal(pickPlants(7).length, 4);
assert.deepEqual(pickPlants(7), pickPlants(7));

const dir = mkdtempSync(path.join(tmpdir(), 'qa-s-'));
const base = { runDir: dir, planted: ['nav-language', 'deck-count'], meta: { startedAt: '2026-12-01T00:00:00Z', plan: { seed: 1 } }, persona: { id: 'p', name: 'П, гость' } };
// Nothing was on screen, or nothing was reported: no model is asked.
const none = await gradeSelfcheck({ ...base, shown: ['deck-count'], report: { findings: [] }, verify: null });
assert.deepEqual([none.found, none.missed], [[], ['deck-count']]);
assert.match(describeSelfcheck(none), /на экране 1, найдено 0\n• не заметил: В Колодах/);
assert.match(describeSelfcheck({ ...none, shown: [] }), /не дошёл ни до одной/);

const q = path.join(dir, 'queue');
enqueueTask(q, 'repro', 949);
writeFileSync(path.join(q, 'task-1797714219-selfcheck.json'), '');
writeFileSync(path.join(q, 'task-1-rm.json'), '');
const tasks = readTasks(q);
assert.deepEqual(tasks.map((t) => [t.kind, t.issue]), [['selfcheck', null], ['repro', 949]]);
assert.deepEqual(readQueue(q), []);
dropJobs(q, tasks);
assert.deepEqual(readTasks(q), []);

const issue = (number, title, extra = {}) => ({ number, title, created_at: '2026-12-05T00:00:00Z', labels: [{ name: 'bug' }], html_url: `u${number}`, body: '', ...extra });
const issues = [issue(1, 'Пропал звук'), issue(2, 'QA-агент: x'), issue(3, 'старый', { created_at: '2026-11-01T00:00:00Z' }), issue(4, 'идея', { labels: [{ name: 'UI' }] }), issue(5, 'дубль', { state_reason: 'duplicate' })];
assert.deepEqual(pickMissed(issues, [], '2026-12-01').map((i) => i.number), [1]);
assert.deepEqual(pickMissed(issues, [], '2026-12-01', [1]), [], 'filed by a persona, title edited');
const gh = { configured: true, listIssues: async () => issues };
const data = path.join(dir, 'data');
mkdirSync(data);
const opts = { dataDir: data, gh, personas: [], rules: '', history: [], now: Date.parse('2026-12-10T00:00:00Z') };
await assert.rejects(reviewMissed({ ...opts, ask: async () => ({ text: 'нет' }) }), /не ответил/);
assert.equal(loadMissed(data).lastAt, null, 'the same bugs are looked at next time');
const items = await reviewMissed({ ...opts, ask: async () => ({ text: '<<<MISSED\n{"items":[{"issue":1,"cause":"no-goal","why":"w","change":"цель"},{"issue":9,"cause":"no-goal"}]}\nMISSED>>>' }) });
assert.deepEqual(items.map((i) => i.issue), [1]);
assert.match(describeMissed(items, 'https://x/agents'), /#1 Пропал звук\n {2}никто туда не ходит\. цель[\s\S]*https:\/\/x\/agents\/#missed/);
assert.equal(await reviewMissed({ ...opts, ask: async () => assert.fail('nothing new') }), null);
console.log('selfcheck ok');
