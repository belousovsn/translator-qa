// History of runs, coverage tables, choice of the oldest goals, facts from a trace (#747).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { backfill, goalCoverage, historyEntry, lastGoals, pageCoverage, quality, readHistory, recordRun } from '../lib/coverage.mjs';
import { buildSteps, readActions, pageNames, readBuild, readTrace } from '../lib/evidence.mjs';
import { goalPool, pickGoals } from '../lib/goals.mjs';
import { issueFacts } from '../lib/triage.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'qa-c-'));
const persona = { id: 'p', name: 'П', device: 'Pixel 7', locale: 'ru-RU', account: 'guest', goals: '2', body: '**Цели на сегодня.**\n1. А (всегда)\n2. Б\n3. В\n4. Г' };
const entry = (at, goals) =>
  historyEntry({
    persona,
    meta: { startedAt: at, status: 'ok', goals },
    report: { goals: goals.map((g) => ({ goal: `${g}, своими словами`, reached: g !== 'Б' })), findings: [{ id: 'F1' }, { id: 'F2' }] },
    verify: { findings: [{ id: 'F1', verdict: 'rejected' }, { id: 'F2', verdict: 'confirmed' }] },
    pages: ['/?view=games'],
  });

recordRun(dir, entry('2026-12-01T00:00:00Z', ['А', 'Б']));
recordRun(dir, entry('2026-12-02T00:00:00Z', ['А', 'В']));
const h = readHistory(dir);
assert.equal(h.length, 2);
assert.deepEqual(h[0].goals, [{ text: 'А', reached: true }, { text: 'Б', reached: false }]);
assert.equal(h[0].shown, 1);

// Never visited goes first, then the oldest, whatever the seed.
for (let seed = 1; seed < 30; seed += 1) assert.deepEqual(pickGoals(persona, seed, lastGoals(h, 'p')).goals, ['А', 'Г']);
recordRun(dir, entry('2026-12-03T00:00:00Z', ['А', 'Г']));
for (let seed = 1; seed < 30; seed += 1) assert.deepEqual(pickGoals(persona, seed, lastGoals(readHistory(dir), 'p')).goals, ['А', 'Б']);

const rows = goalCoverage(readHistory(dir), [persona], goalPool);
assert.deepEqual(rows.map((r) => [r.goal, r.visits, r.reached]), [['Б', 1, false], ['В', 1, true], ['А', 3, true], ['Г', 1, true]]);
assert.deepEqual(pageCoverage(readHistory(dir)).map((r) => [r.page, r.visits, r.last]), [['/?view=games', 3, '2026-12-03T00:00:00Z']]);
const k = { items: [{ kind: 'not-bug', at: '2026-12-03T10:00:00Z', source: { persona: 'p' } }] };
assert.deepEqual(quality(readHistory(dir), k, { now: Date.parse('2026-12-10') }), [{ persona: 'p', runs: 3, shown: 3, dropped: 3, notBug: 1 }]);

// A failed run leaves a line and counts as no visit.
assert.equal(lastGoals([historyEntry({ persona, meta: { startedAt: 'x', status: 'limit', goals: ['Г'] }, report: null })], 'p').size, 0);

// The first start takes the kept runs.
const fresh = mkdtempSync(path.join(tmpdir(), 'qa-c2-'));
const runDir = path.join(fresh, 'runs', 'p', '2026-12-01T00-00-00-000Z');
mkdirSync(runDir, { recursive: true });
writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify({ startedAt: '2026-12-01T00:00:00Z', status: 'ok', goals: ['А'] }));
writeFileSync(path.join(runDir, 'report.json'), JSON.stringify({ goals: [], findings: [] }));
const tool = (id, name, input) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: `mcp__browser__browser_${name}`, input }] } });
const answer = (id, text) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } });
const stream = path.join(runDir, 'stream.jsonl');
writeFileSync(stream, [
  tool('1', 'click', { target: 'e5' }),
  answer('1', "### Ran Playwright code\n```js\nawait page.getByRole('button', { name: 'Играть' }).click();\n```\n### Page\n- Page URL: https://test.memdecks.com/?view=library&x=1\n### Snapshot\n- [Snapshot](out/page-1.yml)"),
  tool('2', 'click', { target: 'e6' }),
  answer('2', '### Error\nError: Ref e6 not found'),
  tool('3', 'snapshot', {}),
  answer('3', '### Page\n- Page URL: https://test.memdecks.com/'),
].join('\n'));
assert.equal(backfill(fresh, [persona], 'https://test.memdecks.com'), 1);
assert.equal(backfill(fresh, [persona], 'https://test.memdecks.com'), 0, 'only once');
assert.deepEqual(readHistory(fresh)[0].pages, ['/', '/?view=library']);
const steps = buildSteps(readActions(stream));
assert.match(steps, /#1 await page\.getByRole\('button', \{ name: 'Играть' \}\)\.click\(\);\n {3}страница: https:\/\/test\.memdecks\.com\/\?view=library&x=1, снимок out\/page-1\.yml/);
assert.match(steps, /#2 click \{"target":"e6"\}\n {3}не вышло: Error: Ref e6 not found/);
assert.doesNotMatch(steps, /#3/);

// Errors, games and planted marks out of the raw trace.
const traces = path.join(fresh, 'traces');
mkdirSync(traces);
const net = (status, type, url) => JSON.stringify({ type: 'resource-snapshot', snapshot: { _resourceType: type, startedDateTime: '2026-12-01T00:00:05Z', request: { method: 'GET', url }, response: { status } } });
writeFileSync(path.join(traces, 't.network'), [net(200, 'document', 'https://test.wordquiz.memdecks.com/?t=1'), net(500, 'fetch', 'https://test.memdecks.com/api/cards?token=abc'), net(-1, 'fetch', 'https://x/')].join('\n'));
writeFileSync(path.join(traces, 't.trace'), [
  { type: 'context-options', wallTime: Date.parse('2026-12-01T00:00:00Z'), monotonicTime: 1000 },
  { type: 'console', messageType: 'error', text: 'Failed to load resource: the server responded with a status of 500', time: 1100 },
  { type: 'console', messageType: 'error', text: 'TypeError: x is null', time: 3000 },
  { type: 'console', messageType: 'debug', text: '[vt] mark deck-count', time: 3000 },
].map((x) => JSON.stringify(x)).join('\n'));
const t = readTrace(traces);
assert.deepEqual(t.errors.map((e) => `${e.kind} ${e.text}`), ['консоль TypeError: x is null', 'сеть 500 GET https://test.memdecks.com/api/cards?token=…']);
assert.deepEqual(t.plants, ['deck-count']);
assert.deepEqual(pageNames(t.documents, 'https://test.memdecks.com'), ['игра wordquiz']);

assert.equal(readBuild(fresh), null);
writeFileSync(path.join(fresh, 'build.json'), '{"sha":"6d455ff4c337aa","at":"2026-12-19T23:13:22.000Z"}\n');
assert.equal(readBuild(fresh).sha, '6d455ff4c337aa');

const facts = issueFacts({
  meta: { build: { sha: '6d455ff4c337aa' }, browser: 'webkit', plan: { events: [{ kind: 'offline' }] } },
  report: { steps: [{ n: 1, action: 'открыл', result: 'видит' }, { n: 2, action: 'нажал', result: 'пусто' }, { n: 3, action: 'ушёл', result: 'x' }] },
  persona,
  finding: { step: 2, errors: ['500 GET /api/cards'] },
}).join('\n');
assert.equal(facts, '**Прогон:** сборка 6d455ff, webkit, события: offline\n**Аккаунт на старте:** гость, чистый браузер\n**Ошибки рядом:** `500 GET /api/cards`\n\nКак пришёл:\n1. открыл → видит\n2. нажал → пусто');
console.log('coverage ok');
