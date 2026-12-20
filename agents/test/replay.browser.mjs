// The player against a small local page in a real browser (#747): every check
// in both states, secrets, broken steps. Run: node test/replay.browser.mjs,
// BROWSER=webkit for the other engine.
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { playScenario, validateScenario } from '../lib/replay.mjs';

const html = `<!doctype html><html lang="ru"><meta name="viewport" content="width=device-width"><body style="margin:0;overflow-x:hidden">
<input id="email"><button id="inc" onclick="n.textContent=+n.textContent+1">Добавить</button> <b id="n">3</b>
<button style="position:fixed;left:360px;top:100px;width:200px">За краем</button>
<button id="under" style="position:fixed;left:10px;top:300px;width:100px;height:40px">Закрыта</button>
<div style="position:fixed;left:0;top:290px;width:200px;height:80px;background:#fff"></div>
<p>Сохранено</p><button onclick="setTimeout(()=>{late.hidden=false},700)">Поздно</button><p id="late" hidden>Ошибка сохранения</p>
<button onclick="fetch('/boom')">Сеть</button><button onclick="fetch('/api/cards/save',{method:'POST'})">Сохранить</button><button onclick="toast.hidden=false;setTimeout(()=>{toast.hidden=true},600)">Плашка</button><p id="toast" hidden>Мелькнула</p>
<button onclick="hint.hidden=false">Подсказать</button><div id="hint" hidden style="position:fixed;inset:0;background:#eee"><button onclick="hint.hidden=true">Понятно</button></div><iframe src="/game" width="200" height="60"></iframe></body></html>`;
// A small app with accounts: cards live here, "Сохранить" adds one unless it is already there.
const card = (id, word, translation, origin, created_at) => ({ id, target_word: word, source_word: translation, origin, created_at });
const since = '2026-12-19T20:57:27.843Z';
let cards = [];
const api = (q, r) => {
  const json = (code, v) => (r.writeHead(code, { 'content-type': 'application/json' }), r.end(JSON.stringify(v)));
  if (q.url === '/api/settings') return json(200, { SUPABASE_URL: baseUrl, SUPABASE_KEY: 'k' });
  if (q.url.startsWith('/auth/')) return json(200, { access_token: 'tok', user: {} });
  if (q.url === '/api/cards/save') {
    if (cards.some((c) => c.source_word === 'дом')) return json(400, {});
    cards.push(card(`n${Date.now()}`, 'տուն', 'дом', 'translator', new Date().toISOString()));
    return json(200, {});
  }
  if (q.method === 'DELETE') {
    assert.equal(q.headers.authorization, 'Bearer tok');
    cards = cards.filter((c) => !q.url.endsWith(`/${c.id}`));
    return json(200, { deleted: true });
  }
  return json(200, cards);
};
const server = http.createServer((q, r) => {
  if (/^\/(api|auth)\//.test(q.url)) return api(q, r);
  const type = { 'content-type': 'text/html; charset=utf-8' };
  r.writeHead({ '/boom': 500, '/limit': 429, '/down': 503 }[q.url] ?? 200, type);
  r.end(q.url === '/game' ? '<button onclick="this.textContent=\'Идёт\'">Старт</button>' : html);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
process.env.TEST_BASE_URL = baseUrl;
const persona = { id: 'p', device: 'Pixel 7', locale: 'ru-RU', browser: process.env.BROWSER ?? 'chromium' };
const outDir = mkdtempSync(path.join(tmpdir(), 'qa-play-'));
const is = async (want, check, steps = [], secrets = {}, dismiss) => {
  const scenario = { ...(dismiss ? { dismiss } : {}), steps: [{ do: 'goto', url: '/' }, ...steps], check: { expect: 'x', settle: 200, timeout: 1500, ...check } };
  assert.deepEqual(validateScenario(scenario, baseUrl), []);
  const r = await playScenario({ scenario, persona, baseUrl, secrets, outDir });
  assert.equal(r.outcome, want, `${JSON.stringify(check)}: ${JSON.stringify(r)}`);
  return r;
};
const button = (name, extra = {}) => ({ role: 'button', name, ...extra });
const click = (name, extra = {}) => ({ do: 'click', on: button(name), ...extra });
try {
  await is('passed', { text: { on: { css: '#n' }, contains: '4' } }, [click('Добавить')]);
  const f = await is('failed', { text: { on: { css: '#n' }, contains: '9' } }, [click('Добавить')]);
  assert.equal(f.actual, 'текст «4»');
  assert.ok(existsSync(path.join(outDir, 'trace.zip')) && existsSync(path.join(outDir, 'last.png')));
  assert.match(readFileSync(path.join(outDir, 'last.yml'), 'utf8'), /Добавить[\s\S]*Старт/);
  await is('passed', { visible: { text: 'Сохранено' } });
  assert.ok(!existsSync(path.join(outDir, 'trace.zip')), 'a clean run leaves no trace');
  await is('failed', { inViewport: button('За краем') });
  assert.match((await is('failed', { inViewport: { css: '#under' } })).actual, /закрыт другим/);
  await is('passed', { inViewport: button('Добавить') });
  await is('passed', { count: { on: button('/добав/i'), equals: 1 } });
  // The error comes 0.7 s after the click: a look that is too early must not pass.
  await is('failed', { hidden: { text: 'Ошибка сохранения' } }, [click('Поздно')]);
  // A toast gone before the check is still caught, and only by neverSeen.
  await is('passed', { hidden: { text: 'Мелькнула' } }, [click('Плашка')]);
  assert.match((await is('failed', { neverSeen: { text: 'Мелькнула' } }, [click('Плашка'), { do: 'wait', ms: 1200 }])).actual, /появился на шаге [23]: «Мелькнула»/);
  await is('passed', { neverSeen: { text: 'Мелькнула' } }, [click('Добавить')]);
  // A hint that covers the next button is closed on the way.
  await is('broken', { responds: true }, [click('Подсказать'), click('Добавить', { timeout: 1500 })]);
  await is('passed', { text: { on: { css: '#n' }, contains: '4' } }, [click('Подсказать'), click('Добавить')], {}, [button('Понятно')]);
  await is('failed', { noErrors: '/boom' }, [click('Сеть')]);
  await is('passed', { noErrors: 'другое' }, [click('Сеть')]);
  const n = 'Number(document.querySelector("#n").textContent)';
  await is('passed', { eval: `({ ok: ${n} === vars.before + 1, actual: vars })` }, [{ do: 'remember', as: 'before', eval: n }, click('Добавить')]);
  await is('broken', { eval: 'document.querySelector("#nope").textContent === "1"' });
  await is('passed', { visible: button('Идёт', { frame: 'iframe' }) }, [{ do: 'click', on: button('Старт', { frame: 'iframe' }) }]);
  await is('passed', { eval: 'document.querySelector("#email").value === "a@b.c"' }, [{ do: 'fill', on: { css: '#email' }, text: 'QA_FRESH_EMAIL' }], { QA_FRESH_EMAIL: 'a@b.c' });
  assert.equal((await is('broken', { responds: true }, [click('Нет такой', { timeout: 500 })])).step, 2);
  await is('passed', { responds: true }, [click('Нет такой', { timeout: 500, optional: true }), { do: 'reload' }, { do: 'offline' }, { do: 'online' }, { do: 'newTab', url: '/' }, { do: 'closeTab' }]);
  await is('blocked', { visible: { text: 'нет' } }, [{ do: 'goto', url: '/limit' }]);
  await is('blocked', { responds: true }, [{ do: 'goto', url: '/down' }]);

  // Saving twice (#949): the card left by an earlier run hides the bug until it is deleted.
  const secrets = { QA_VETERAN_EMAIL: 'a', QA_VETERAN_PASSWORD: 'b' };
  const account = 'QA_VETERAN';
  const count = "(await (await fetch('/api/cards')).json()).length";
  const save = (first, extra = {}) =>
    playScenario({
      scenario: {
        steps: [...first, { do: 'signIn', account }, { do: 'goto', url: '/' }, { do: 'remember', as: 'n', eval: count }, click('Сохранить'), { do: 'wait', ms: 300 }],
        check: { expect: 'карточка не добавилась', settle: 200, timeout: 600, eval: `${count} === vars.n` },
      },
      persona, baseUrl, secrets, outDir, since, ...extra,
    });
  const del = (word, translation) => ({ do: 'deleteCard', account, word, translation });
  const old = [card('deck', 'տուն', 'дом (здание)', 'catalog_deck', '2026-12-20T00:00:00Z'), card('past', 'հարևան', 'соседка', 'translator', '2026-11-08T16:29:32Z')];
  cards = [...old, card('left', 'տուն', 'дом', 'translator', '2026-12-19T20:59:24Z')];
  let r = await save([]);
  assert.equal(r.outcome, 'passed', JSON.stringify(r));
  assert.deepEqual(r.cards, { before: 3, after: 3, added: [], deleted: 0 });
  for (const _ of [1, 2]) {
    r = await save([del('տուն', 'дом')]);
    assert.equal(r.outcome, 'failed', JSON.stringify(r));
    assert.deepEqual(r.cards, { before: 2, after: 3, added: ['տուն → дом'], deleted: 1 });
  }
  // Nothing from a deck and nothing older than the run can go, nor anything when the run is unknown.
  for (const [d, extra] of [[del('տուն', 'дом (здание)')], [del('հարևան', 'соседка')], [del('տուն', 'дом'), { since: null }]]) {
    r = await save([d], extra);
    assert.deepEqual([r.outcome, r.step], ['broken', 1], JSON.stringify(r));
    assert.match(r.error, /удалять её нельзя/);
    assert.equal(cards.length, 3);
  }
  // The account itself says whether a card was added, and only for the word asked about.
  const added = (word, extra = {}) =>
    playScenario({ scenario: { steps: [del('տուն', 'дом'), { do: 'signIn', account }, { do: 'goto', url: '/' }, click('Сохранить')], check: { expect: 'карточек не больше', settle: 300, timeout: 600, newCards: { word, ...extra } } }, persona, baseUrl, secrets, outDir, since });
  r = await added('տուն');
  assert.deepEqual([r.outcome, r.actual], ['failed', 'появились карточки: «տուն → дом»']);
  assert.equal((await added('տուն', { max: 1 })).outcome, 'passed');
  assert.equal((await added('հարևան')).outcome, 'passed');
  // A card that is not there is no obstacle, an account that cannot be reached is not a bug.
  cards = [...old];
  assert.equal((await save([del('տուն', 'дом')])).outcome, 'failed');
  assert.equal((await save([del('տուն', 'дом')], { secrets: {} })).outcome, 'blocked');
} finally {
  server.close();
}
console.log(`replay ok, ${persona.browser}`);
