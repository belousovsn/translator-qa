// The life of a replay (#747): written, proved, played after the fix.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
// #968: the check read a game of another site, caught the error and called it the bug.
const frameCheck = "(() => { try { return { ok: document.querySelector('#gameFrame').contentDocument.links.length > 0 }; } catch (e) { return { ok: false, actual: 'нет доступа к фрейму' }; } })()";
assert.match(validateScenario({ ...scenario, check: { expect: 'x', eval: frameCheck } }, baseUrl).join(), /документ фрейма.*укажи "frame"/);
assert.match(validateScenario({ ...scenario, check: { expect: 'x', eval: '(() => { try { return f(); } catch { return false; } })()' } }, baseUrl).join(), /не лови ошибки/);
assert.match(validateScenario({ ...scenario, steps: [...scenario.steps, { do: 'remember', as: 'n', eval: frameCheck }] }, baseUrl).join(), /шаг 3: документ фрейма/);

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
// "Not there" is said only after one more play at the persona's pace.
const gone = { notReproduced: true, why: 'нет' };
const sees = (list, log) => async (s) => (log.push(s), list.shift() ?? assert.fail('one play too many'));
let plays = [];
const calm = await build(3, [scenario, gone], [], { play: sees([passed, passed], plays) });
assert.deepEqual([calm.status, calm.paced], ['not-reproduced', true]);
assert.deepEqual(plays.map((s) => s.steps.map((x) => x.pause ?? 0)), [[0, 0], [0, 4000]]);
assert.match(reproSection(calm), /не повторился, в том числе с паузами между действиями, как в прогоне\. нет$/);
// #971: at that pace the bug is there. The writer looks once more and the pauses stay for the check of the fix.
plays = [];
const prompts = [];
const replies = [scenario, gone, { accept: true, why: 'подписи пропали' }];
const slowBug = await build(971, [], [], { play: sees([passed, failed, failed, failed], plays), ask: async (ctx) => (prompts.push(buildWriterPrompt(ctx)), replies.shift()) });
assert.deepEqual([slowBug.status, slowBug.repro], ['reproduced', { failed: 3, total: 3 }]);
assert.deepEqual(plays.map((s) => s.steps[1].pause ?? 0), [0, 4000, 4000, 4000]);
assert.equal(loadScenario(dir, 971).steps[1].pause, 4000);
assert.match(prompts[2], /Это проход с паузами/);
assert.match(reproSection(slowBug, loadScenario(dir, 971)), /2\. через 4 с нажать button «Играть»/);
// The same doubt when the rounds ran out, and one more round to look at what the slow play showed.
const six = [1, 2, 3, 4, 5, 6].map((i) => ({ ...scenario, steps: [...scenario.steps, { do: 'wait', ms: i }] }));
assert.equal((await build(13, [...six, gone], Array(7).fill(passed))).status, 'not-reproduced');
assert.equal((await build(14, [...six, gone, { accept: true }], [...Array(6).fill(passed), failed, failed, failed])).status, 'reproduced');
assert.equal((await build(15, [...six, gone, gone], [...Array(6).fill(passed), failed])).status, 'not-reproduced', 'red at the slow pace for another reason');
const lost = { outcome: 'broken', step: 2, error: 'нет кнопки' };
assert.match((await build(16, [scenario, gone], [passed, lost, lost])).why, /с паузами тестировщика не дошёл до проверки: нет кнопки/);
assert.equal((await build(17, [{ steps: [], check: {} }, gone], [])).status, 'broken', 'nothing was ever played');
assert.equal((await build(4, [{ scriptable: false, why: 'картинка' }], [])).status, 'not-scriptable');
assert.equal((await build(5, [scenario, { accept: true }], [passed])).status, 'broken', 'a passing replay cannot stand for the bug');
assert.equal((await build(6, [scenario], [{ outcome: 'blocked', error: '429' }])).status, 'broken');
assert.equal((await build(7, [scenario, scenario], [failed, failed, failed])).status, 'reproduced', 'the same scenario sent back is a yes');
const other = (i) => ({ ...scenario, steps: [...scenario.steps, { do: 'wait', ms: i }] });
assert.equal((await build(8, [1, 2, 3, 4, 5, 6, 7].map(other), Array(6).fill(failed))).status, 'broken', 'never accepted');

// A check that could not look is sent back as its own error, not as the bug.
const blind = { outcome: 'broken', checkError: true, error: 'проверка не сработала: фрейм' };
prompts.length = 0;
const fixes = [scenario, scenario, { accept: true }];
assert.equal((await build(968, [], [blind, failed, failed, failed], { ask: async (ctx) => (prompts.push(buildWriterPrompt(ctx)), fixes.shift()) })).status, 'reproduced');
assert.match(prompts[1], /сама проверка не сработала и о проблеме ничего не сказала/);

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

// #947: green only because the runner got other fonts. That is said instead of "fixed", once.
const env1 = { browser: 'webkit 26.0', fonts: ['DejaVu Sans|Book|1'] };
const env2 = { browser: 'webkit 26.0', fonts: ['DejaVu Sans|Book|1', 'Noto Sans|Regular|1'] };
const on = (e, x) => ({ ...x, env: e });
const envFile = (n) => path.join(dir, 'repro', String(n), 'environment.json');
const envOf = (n) => JSON.parse(readFileSync(envFile(n), 'utf8'));
for (const n of [947, 948, 949, 950]) await build(n, [scenario, { accept: true }], Array(3).fill(on(env1, failed)));
assert.deepEqual(envOf(947), env1);
gh.issues.clear();
gh.columns.set(947, 'On test');
const later = GRACE_MS * 300;
await check(at(later), 'e1', []);
r = await check(at(later + GRACE_MS), 'e1', [on(env2, passed), on(env2, passed)]);
assert.deepEqual([r[0].issue, r[0].outcome], [947, 'env-changed']);
assert.match(gh.comments.at(-1)[1], /баг не виден, но исправлен ли он, отсюда не видно\.[\s\S]*добавлены шрифты Noto Sans/);
let told = describeChecks(r, { repo: 'o/r' }).join('\n');
assert.match(told, /поменялось окружение \(добавлены шрифты Noto Sans\), нужен человек: #947/);
assert.doesNotMatch(told, /исправлено/);
assert.ok(!loadRepro(dir, 947).verified);
assert.deepEqual(await check(at(later * 2), 'e2', []), [], 'no later build can prove it');
gh.columns.clear();
await check(at(later * 2 + 1), 'e2', []);
assert.equal(loadRepro(dir, 947).unproven, null, 'a reopened issue starts over');

// The bug seen on the new fonts makes them the ones to compare with.
gh.columns.set(948, 'On test');
await check(at(later * 3), 'f1', []);
await check(at(later * 3 + GRACE_MS), 'f1', [on(env2, failed)]);
assert.deepEqual(envOf(948), env2);
r = await check(at(later * 3 + GRACE_MS + 1), 'f2', [on(env2, passed), on(env2, passed)]);
assert.equal(r[0].outcome, 'passed');
assert.doesNotMatch(gh.comments.at(-1)[1], /не сохранено/);
// A release after another change of fonts: not clean, not a returned bug, still fixed.
r = await check(at(later * 4), 'g1', [on(env1, passed), on(env1, passed)], { mode: 'release', only: [948] });
assert.equal(r[0].outcome, 'env-changed');
assert.match(describeChecks(r, { release: true }).join('\n'), /0 из 1 чисто, ещё 1 не видно, но у раннера поменялись/);
assert.ok(loadRepro(dir, 948).verified);

// A bug proved fixed and then reopened starts over: the next fix is checked and told again.
gh.columns.set(948, 'Backlog');
assert.deepEqual(await check(at(later * 4 + 1), 'g2', []), []);
assert.deepEqual([loadRepro(dir, 948).verified, loadRepro(dir, 948).fixedSince], [null, null]);
gh.columns.set(948, 'On test');
assert.deepEqual(await check(at(later * 4 + 2), 'g2', []), [], 'just moved: the deploy may still be running');
let count = gh.comments.length;
r = await check(at(later * 4 + 2 + GRACE_MS), 'g3', [on(env2, passed), on(env2, passed)]);
assert.deepEqual([r[0].issue, r[0].outcome, r[0].news], [948, 'passed', true]);
assert.equal(gh.comments.length, count + 1);
assert.ok(loadRepro(dir, 948).verified);
// The same for a closed issue, and a second fix that did not work is said again.
gh.columns.clear();
gh.issues.set(948, { state: 'closed', state_reason: 'completed' });
assert.deepEqual(await check(at(later * 4 + GRACE_MS * 2), 'g4', []), [], 'closed after the check: still fixed');
assert.ok(loadRepro(dir, 948).verified);
gh.issues.clear();
await check(at(later * 4 + GRACE_MS * 3), 'g5', []);
assert.equal(loadRepro(dir, 948).verified, null);
gh.columns.set(948, 'On test');
await check(at(later * 4 + GRACE_MS * 4), 'g5', []);
r = await check(at(later * 4 + GRACE_MS * 5), 'g5', [on(env2, failed)]);
assert.deepEqual([r[0].outcome, r[0].news], ['failed', true]);
gh.columns.clear();

// Scenarios written before the environment was kept say so.
rmSync(envFile(949));
gh.columns.set(949, 'On test');
await check(at(later * 5), 'h1', []);
r = await check(at(later * 5 + GRACE_MS), 'h1', [on(env2, passed), on(env2, passed)]);
assert.equal(r[0].outcome, 'passed');
assert.match(gh.comments.at(-1)[1], /Окружение раннера при записи сценария не сохранено/);
assert.ok(!existsSync(envFile(949)));

// While the limit is spent a moved button waits for the model, untold and played once; the check itself failing is told as such.
gh.columns.set(950, 'On test');
await check(at(later * 6), 'i1', []);
const comments = gh.comments.length;
const defer = new Set();
assert.deepEqual(await check(at(later * 6 + GRACE_MS), 'i1', [lost, lost], { defer }), []);
assert.deepEqual([...defer], [950]);
assert.deepEqual(await check(at(later * 6 + GRACE_MS + 1), 'i1', [], { defer }), []);
assert.equal(gh.comments.length, comments);
assert.equal(loadRepro(dir, 950).checks.length, 0);
r = await check(at(later * 6 + GRACE_MS + 2), 'i1', [blind, blind]);
assert.equal(r[0].outcome, 'broken');
assert.match(gh.comments.at(-1)[1], /сама проверка не сработала/);
assert.doesNotMatch(gh.comments.at(-1)[1], /баг всё ещё виден/);
told = describeChecks(r, { repo: 'o/r' }).join('\n');
assert.match(told, /проверка не сработала, нужен человек: #950/);

const prompt = buildWriterPrompt({ issue: 1, finding: { observed: 'x' }, persona, report: null, rel, dir: 'repro/1', scenario, last: failed });
assert.match(prompt, /"accept": true/);
assert.deepEqual(extractScenario('a\n<<<SCENARIO\n{"accept":true}\nSCENARIO>>>'), { accept: true });
assert.equal(extractScenario('нет'), null);
assert.deepEqual(extractScenario('Я принял повтор.\n\n{"accept": true, "why": "видно"}\n'), { accept: true, why: 'видно' });
assert.deepEqual(extractScenario('Так:\n```json\n{\n  "steps": [\n    {"do": "back"}\n  ]\n}\n```'), { steps: [{ do: 'back' }] });
assert.equal(extractScenario('Было {"accept": true} в прошлый раз, теперь не знаю'), null);
assert.equal(extractScenario('{"actual": 3}'), null);
console.log('repro ok');
