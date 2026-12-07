// Release jobs in the queue (#747): read apart from deploys, newest per PR wins.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readQueue, readReleases } from '../lib/planner.mjs';
import { describeSnapshot } from '../lib/accounts.mjs';
import { ACCOUNTS } from '../lib/personas.mjs';
import { buildPrompt } from '../lib/prompt.mjs';
import { planEvents } from '../lib/events.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'qa-release-'));
try {
  writeFileSync(path.join(dir, '20261207T100000Z-abc1234.txt'), 'deploy');
  writeFileSync(path.join(dir, 'release-20261207T100000Z-pr910-aaaaaaa.txt'), 'old');
  writeFileSync(path.join(dir, 'release-20261207T110000Z-pr910-bbbbbbb.txt'), 'new');
  writeFileSync(path.join(dir, 'release-20261207T105000Z-pr911-ccccccc.txt'), 'other');

  assert.deepEqual(readQueue(dir).map((j) => j.sha), ['abc1234'], 'deploy queue skips release jobs');
  const r = readReleases(dir);
  assert.equal(r.length, 3);
  assert.deepEqual(r.filter((j) => !j.superseded).map((j) => [j.pr, j.sha]), [[911, 'ccccccc'], [910, 'bbbbbbb']]);
  assert.equal(r.find((j) => j.sha === 'aaaaaaa').superseded, true);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// Snapshot lines and the prompt section built from them.
const lines = describeSnapshot({
  VETERAN: { baseLanguage: 'ru', studyLanguage: 'hy', uiLocale: 'ru', cards: 133, cardsByLanguage: { hy: 133 }, withProgress: 81, learned: 9, decks: ['home'], packs: [], lastCardChange: '2026-12-06T10:00:00Z' },
  PAIR_B: { error: 'вход не удался: 400' },
});
assert.match(lines[0], /^VETERAN: свой ru, изучает hy, интерфейс ru; карточек 133 \(hy 133\), с прогрессом 81, выучено 9; колоды: home; последняя правка карточки 2026-12-06$/);
assert.equal(lines[1], 'PAIR_B: снимок не снят, вход не удался: 400');

const persona = { id: 'x', name: 'X', device: 'Pixel 7', locale: 'ru-RU', account: 'veteran', body: 'тело' };
const prompt = buildPrompt({ persona, baseUrl: 'https://t', rules: '', accepted: '', plan: planEvents(1), maxActions: 10, accountState: lines });
assert.match(prompt, /# Состояние аккаунта на старте[\s\S]*- VETERAN: свой ru[\s\S]*\n- PAIR_B/);

const fresh = buildPrompt({ persona: { ...persona, account: 'fresh' }, baseUrl: 'https://t', rules: '', accepted: '', plan: planEvents(1), maxActions: 10 });
assert.deepEqual(ACCOUNTS.fresh, ['FRESH']);
assert.match(fresh, /QA_FRESH_EMAIL/);
assert.match(fresh, /Аккаунт новый/);
assert.doesNotMatch(fresh, /Состояние аккаунта на старте/);

console.log('release ok');
