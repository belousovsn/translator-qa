// Goal pools, engine-aware events and the summary that folds known repeats (#747).
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { goalPool, pickGoals } from '../lib/goals.mjs';
import { planEvents } from '../lib/events.mjs';
import { loadPersonas } from '../lib/personas.mjs';
import { contextOptions } from '../lib/browser.mjs';
import { summarize } from '../lib/notify.mjs';
import { describeTriage } from '../lib/triage.mjs';

const body = `**Кто.** X.

**Цели на сегодня.**
1. Войти. (всегда)
2. Б
3. В
4. Г
5. Д

Хвост.`;
const pool = goalPool(body);
assert.equal(pool.items.length, 5);
assert.deepEqual(pool.items[0], { text: 'Войти.', always: true });

const persona = { id: 'p', goals: '3', body };
const seen = new Set();
for (let seed = 1; seed < 60; seed += 1) {
  const { goals, body: b } = pickGoals(persona, seed);
  assert.equal(goals.length, 3);
  assert.equal(goals[0], 'Войти.', 'the "always" goal stays first');
  assert.ok(!b.includes('(всегда)'));
  assert.match(b, /^\*\*Кто\.\*\* X\.\n\n\*\*Цели на сегодня\.\*\*\n1\. Войти\.\n2\. .\n3\. .\n\nХвост\.$/);
  seen.add(goals.join('|'));
}
assert.ok(seen.size >= 4, 'different seeds give different goals');
assert.deepEqual(pickGoals(persona, 7), pickGoals(persona, 7), 'same seed, same goals');
assert.deepEqual(pickGoals({ id: 'q', body: 'без целей' }, 1), { body: 'без целей', goals: [] });

// Every persona file parses into a pool and its pick fits the declared count.
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'personas');
for (const p of loadPersonas(dir)) {
  const { goals } = pickGoals(p, 42);
  assert.equal(goals.length, Number(p.goals ?? 3), p.id);
  if (p.browser) assert.equal(contextOptions(p).defaultBrowserType, undefined);
}

// webkit never draws the Chromium-only event; the chromium draw is unchanged.
for (let seed = 1; seed < 400; seed += 1) {
  assert.ok(!planEvents(seed, { browser: 'webkit' }).events.some((e) => e.kind === 'locked'));
}
assert.ok([...Array(400).keys()].some((s) => planEvents(s + 1).events.some((e) => e.kind === 'locked')));

// Repeats of issues on the board fold into one line; a fix that did not work keeps its own.
const run = (id, findings) => ({ persona: { id, name: id }, meta: {}, rel: `runs/${id}/x`, report: { goals: [], findings }, verify: { findings: findings.map((f) => ({ id: f.id, verdict: 'confirmed' })) } });
const f = (id, observed) => ({ id, severity: 'low', observed, where: { screen: 'Экран' } });
const triage = { applied: [
  { action: 'duplicate', findings: ['a/F1', 'b/F1'], issue: { number: 563 }, stillVisible: false },
  { action: 'duplicate', findings: ['a/F2'], issue: { number: 779, url: 'https://x/779' }, title: 'Разрыв слова', stillVisible: true },
], left: [] };
const text = summarize([run('a', [f('F1', 'английская строка'), f('F2', 'разрыв слова'), f('F3', 'новое')]), run('b', [f('F1', 'английская строка')])], { triage });
assert.doesNotMatch(text, /английская строка/);
assert.match(text, /разрыв слова/);
assert.match(text, /новое/);
assert.match(text, /a: цели 0\/0, находок 2, ещё 1 уже на доске/);
assert.match(text, /b: цели 0\/0, находок 0, ещё 1 уже на доске/);
const tl = describeTriage(triage).join('\n');
assert.match(tl, /• снова видели: #563 ×2/);
assert.match(tl, /• #779 в On test, но на стенде всё ещё видно: Разрыв слова\n {2}https:\/\/x\/779/);

console.log('goals ok');
