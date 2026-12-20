// The life of a replay (#747): written, proved, played after the fix.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { validateScenario } from '../lib/replay.mjs';
import { buildRepro, buildWriterPrompt, checkFixes, describeChecks, extractScenario, GRACE_MS, isDue, loadRepro, loadScenario, passesNeeded, publishRepro, reproSection, runStart } from '../lib/repro.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'qa-r-'));
const baseUrl = 'https://test.memdecks.com';
const persona = { id: 'guest', name: 'Г', device: 'Pixel 7', locale: 'ru-RU', account: 'guest', browser: 'webkit' };
const rel = 'runs/guest/2026-12-01T00-00-00-000Z';
mkdirSync(path.join(dir, rel), { recursive: true });
writeFileSync(path.join(dir, rel, 'stream.jsonl'), '');
const scenario = {
  steps: [{ do: 'goto', url: '/?view=library', say: 'открыть Колоды' }, { do: 'click', on: { role: 'button', name: 'Играть' } }],
  check: { expect: 'кнопка видна', inViewport: { role: 'button', name: 'Готово' } },
};

assert.deepEqual(validateScenario(scenario, baseUrl), []);
assert.match(validateScenario({ steps: [{ do: 'run', code: 'x' }], check: {} }, baseUrl).join(), /неизвестное действие "run".*первый шаг.*ровно одна проверка.*expect/);
assert.match(validateScenario({ ...scenario, steps: [{ do: 'goto', url: 'https://evil.example' }] }, baseUrl).join(), /чужой адрес/);
assert.match(validateScenario({ ...scenario, steps: [{ do: 'goto', url: 'https://evilmemdecks.com' }] }, baseUrl).join(), /чужой адрес/);
assert.match(validateScenario({ ...scenario, check: { expect: 'x', visible: {}, url: 'y' } }, baseUrl).join(), /ровно одна/);
assert.match(validateScenario({ ...scenario, check: { expect: 'x', eval: 'const a = 1; return a' } }, baseUrl).join(), /не одно выражение/);
assert.match(validateScenario({ ...scenario, dismiss: [{}] }, baseUrl).join(), /dismiss/);

// deleteCard: only at the start, only the persona's own account, only a few.
const del = { do: 'deleteCard', account: 'QA_VETERAN', word: 'տուն', translation: 'дом' };
const withDelete = (...steps) => ({ ...scenario, steps });
const own = ['QA_VETERAN'];
assert.deepEqual(validateScenario(withDelete(del, ...scenario.steps), baseUrl, own), []);
assert.match(validateScenario(withDelete(del, ...scenario.steps), baseUrl).join(), /аккаунт QA_VETERAN не этого персонажа/);
assert.match(validateScenario(withDelete(...scenario.steps, del), baseUrl, own).join(), /только в самом начале/);
assert.match(validateScenario(withDelete(del), baseUrl, own).join(), /первый шаг/);
assert.match(validateScenario(withDelete(del, del, del, del, ...scenario.steps), baseUrl, own).join(), /не больше 3/);
assert.match(validateScenario(withDelete({ ...del, translation: ' ' }, ...scenario.steps), baseUrl, own).join(), /не хватает полей/);
const signed = [{ do: 'signIn', account: 'QA_VETERAN' }, ...scenario.steps];
assert.deepEqual(validateScenario({ steps: signed, check: { expect: 'x', newCards: { word: 'տուն' } } }, baseUrl, own), []);
assert.match(validateScenario({ steps: scenario.steps, check: { expect: 'x', newCards: {} } }, baseUrl, own).join(), /нужно изучаемое слово.*нужен аккаунт/);
assert.equal(runStart('runs/hy-veteran/2026-12-19T20-57-27-843Z'), '2026-12-19T20:57:27.843Z');
assert.equal(runStart('runs/x'), null);

// Replies and outcomes in order; every call takes the next one.
const queue = (list) => async () => list.shift() ?? assert.fail('one call too many');
const build = (n, asks, plays, extra = {}) =>
  buildRepro({ dataDir: dir, issue: n, title: 'QA-агент: т', finding: { id: 'F1', observed: 'кнопки нет' }, persona, report: { steps: [] }, rel, build: { sha: 'aaaaaaa1' }, baseUrl, ask: queue(asks), play: queue(plays), ...extra });
const failed = { outcome: 'failed', actual: 'y 900 при экране 800' };
const passed = { outcome: 'passed', actual: 'ok' };

// A bad scenario is sent back, a broken one is fixed, the failing one is proved twice more.
const ok = await build(1, [{ steps: [], check: {} }, scenario, scenario, { accept: true, why: 'видно' }], [{ outcome: 'broken', step: 2, error: 'нет кнопки' }, failed, failed, failed]);
assert.equal(ok.status, 'reproduced');
assert.deepEqual(ok.repro, { failed: 3, total: 3 });
assert.deepEqual(loadScenario(dir, 1), scenario);
assert.equal((await build(2, [scenario, { accept: true }], [failed, passed, failed])).status, 'flaky');
assert.equal((await build(11, [scenario, { accept: true }], [failed, { outcome: 'broken', error: 'медленно' }, failed, failed])).status, 'reproduced', 'one slow step is tried again');
assert.equal((await build(12, [scenario, { accept: true }], [failed, { outcome: 'broken', error: 'x' }, { outcome: 'broken', error: 'x' }])).status, 'broken');
assert.equal((await build(3, [scenario, { notReproduced: true, why: 'нет' }], [passed])).status, 'not-reproduced');
assert.equal((await build(4, [{ scriptable: false, why: 'картинка' }], [])).status, 'not-scriptable');
assert.equal((await build(5, [scenario, { accept: true }], [passed])).status, 'broken', 'a passing replay cannot stand for the bug');
assert.equal((await build(6, [scenario], [{ outcome: 'blocked', error: '429' }])).status, 'broken');
assert.equal((await build(7, [scenario, scenario], [failed, failed, failed])).status, 'reproduced', 'the same scenario sent back is a yes');
const other = (i) => ({ ...scenario, steps: [...scenario.steps, { do: 'wait', ms: i }] });
assert.equal((await build(8, [1, 2, 3, 4, 5, 6, 7].map(other), Array(6).fill(failed))).status, 'broken', 'never accepted');

// The first play leaves a card and the next ones pass: not a flaky bug, the card has to go first.
const veteran = { persona: { ...persona, id: 'veteran', account: 'veteran' } };
const added = { ...failed, cards: { before: 2, after: 3, added: ['տուն → дом'], deleted: 0 } };
const cleaned = withDelete(del, ...scenario.steps);
const asked = [];
const answers = [scenario, { accept: true }, cleaned, { accept: true }];
const left = await build(9, [], [added, passed, passed, added, added, added], { ...veteran, ask: async (ctx) => (asked.push(buildWriterPrompt(ctx)), answers.shift()), leftovers: [{ account: 'QA_VETERAN', word: 'տուն', translation: 'дом' }] });
assert.equal(left.status, 'reproduced');
assert.deepEqual(loadScenario(dir, 9), cleaned);
assert.match(asked[0], /остались карточки: QA_VETERAN «տուն» → «дом»/);
assert.match(asked[1], /до шагов 2, после 3\. За этот проход появились: «տուն → дом»[\s\S]*Проблема должна появиться за этот проход/);
assert.match(asked[2], /Удаляй её шагом deleteCard/);
const stuck = await build(10, [scenario, { accountChanged: true, why: 'лишняя колода' }], [passed], veteran);
assert.equal(stuck.status, 'account-changed');
assert.match(reproSection(stuck), /повторить нельзя[\s\S]*проверять надо руками\. лишняя колода$/);
assert.equal(isDue({ ...stuck, fixedSince: '2026-01-01' }, {}), false);

assert.equal(passesNeeded({ repro: { failed: 3, total: 3 } }), 2);
assert.equal(passesNeeded({ repro: { failed: 2, total: 3 } }), 3);
assert.equal(passesNeeded({ repro: { failed: 1, total: 3 } }), 8);

// The issue body gets the section once.
let body = 'Описание\n\n<!-- qa-agents:repro -->\nстарое';
const gh = {
  configured: true,
  repo: 'o/r',
  issues: new Map(),
  columns: new Map(),
  comments: [],
  getIssue: async (n) => ({ number: n, title: `QA-агент: т${n}`, body, state: 'open', ...gh.issues.get(n) }),
  updateIssue: async (n, p) => (body = p.body),
  comment: async (n, t) => gh.comments.push([n, t]),
  graphql: async () => ({ user: { projectV2: { items: { pageInfo: {}, nodes: [...gh.columns].map(([number, name]) => ({ status: { name }, content: { number, repository: { nameWithOwner: 'o/r' } } })) } } } }),
};
assert.ok(await publishRepro({ gh, state: ok, scenario }));
assert.match(body, /^Описание\n\n<!-- qa-agents:repro -->\n\*\*Повтор без ИИ:\*\* баг повторился 3 из 3 раз\.[\s\S]*1\. открыть Колоды\n2\. нажать button «Играть»[\s\S]*Проверка: кнопка видна\. Сейчас: y 900/);
assert.doesNotMatch(body, /старое/);
assert.equal(reproSection({ status: 'not-scriptable' }), null);

// After the fix. Time and build decide when to look.
const t0 = Date.parse('2026-12-02T00:00:00Z');
const at = (ms) => t0 + ms;
const check = (now, sha, plays, extra = {}) => checkFixes({ dataDir: dir, gh, build: { sha, at: '2026-12-01T00:00:00Z' }, personas: [persona], play: queue(plays), baseUrl, now, ...extra });
assert.deepEqual(await check(at(0), 'b1', []), [], 'nothing is fixed yet');
gh.columns.set(1, 'On test');
assert.deepEqual(await check(at(0), 'b1', []), [], 'just moved: the deploy may still be running');
assert.ok(loadRepro(dir, 1).fixedSince);
let r = await check(at(GRACE_MS), 'b1', [passed, failed]);
assert.deepEqual(r.map((x) => [x.issue, x.outcome, x.news]), [[1, 'failed', true]]);
assert.match(gh.comments.at(-1)[1], /на сборке b1: баг всё ещё виден\.[\s\S]*Увидели: y 900/);
assert.deepEqual(await check(at(GRACE_MS + 1), 'b1', []), [], 'same build, same day: no second look');
r = await check(at(GRACE_MS + 2), 'b2', [failed]);
assert.equal(r[0].news, false, 'still broken is said once');
assert.equal(gh.comments.length, 1);

// A moved button: the model may change the way, not the check.
const moved = { steps: [scenario.steps[0]], check: { expect: 'всё хорошо', url: '/' } };
r = await check(at(GRACE_MS + 3), 'b3', [{ outcome: 'broken', step: 2, error: 'нет кнопки' }, { outcome: 'broken', step: 2, error: 'нет кнопки' }, passed, passed], { mayAsk: async () => true, ask: async () => moved });
assert.deepEqual([r[0].outcome, r[0].rewritten], ['passed', true]);
assert.deepEqual(loadScenario(dir, 1), { steps: moved.steps, check: scenario.check });
assert.match(gh.comments.at(-1)[1], /баг не виден, проверка прошла 2 из 2 раз\. Шаги пришлось обновить/);
assert.ok(loadRepro(dir, 1).verified);
assert.deepEqual(await check(at(GRACE_MS * 99), 'b9', []), [], 'verified once');
assert.match(describeChecks(r, { repo: 'o/r' }).join('\n'), /исправлено: #1 т1/);

// A board that cannot be read once does not reopen a fixed bug.
const { graphql } = gh;
gh.graphql = async () => assert.fail('502');
const said = [];
assert.deepEqual(await check(at(GRACE_MS * 99 + 1), 'b9', [], { log: (m) => said.push(m) }), []);
assert.ok(loadRepro(dir, 1).verified && loadRepro(dir, 1).fixedSince);
assert.match(said.join(), /board not read/);
gh.graphql = graphql;

// A release plays the fixed ones again; a returned bug starts over.
r = await check(at(GRACE_MS * 100), 'c1', [passed, passed], { mode: 'release' });
assert.match(describeChecks(r, { release: true }).join('\n'), /Повтор исправленных багов: 1 из 1 чисто$/);
assert.equal(gh.comments.length, 2, 'a clean release pass is not news for the issue');
r = await check(at(GRACE_MS * 101), 'c2', [failed], { mode: 'release' });
assert.match(describeChecks(r, { release: true, repo: 'o/r' }).join('\n'), /0 из 1 чисто\n• вернулось: #1 т1\n {2}https:\/\/github\.com\/o\/r\/issues\/1/);
assert.equal(loadRepro(dir, 1).verified, null);

// "Not planned" is not a fix; a reopened issue waits again.
gh.columns.clear();
gh.issues.set(2, { state: 'closed', state_reason: 'not_planned' });
await check(at(GRACE_MS * 200), 'd1', []);
assert.equal(loadRepro(dir, 2).fixedSince ?? null, null);
assert.equal(loadRepro(dir, 1).fixedSince, null);
assert.equal(isDue({ status: 'not-reproduced', fixedSince: 'x' }, {}), false);

const prompt = buildWriterPrompt({ issue: 1, finding: { observed: 'x' }, persona, report: null, rel, dir: 'repro/1', scenario, last: failed });
assert.match(prompt, /"accept": true/);
assert.deepEqual(extractScenario('a\n<<<SCENARIO\n{"accept":true}\nSCENARIO>>>'), { accept: true });
assert.equal(extractScenario('нет'), null);
assert.deepEqual(extractScenario('Я принял повтор.\n\n{"accept": true, "why": "видно"}\n'), { accept: true, why: 'видно' });
assert.deepEqual(extractScenario('Так:\n```json\n{\n  "steps": [\n    {"do": "back"}\n  ]\n}\n```'), { steps: [{ do: 'back' }] });
assert.equal(extractScenario('Было {"accept": true} в прошлый раз, теперь не знаю'), null);
assert.equal(extractScenario('{"actual": 3}'), null);
console.log('repro ok');
