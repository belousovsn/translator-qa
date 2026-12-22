// Plays one scenario in a real browser without a model (#747). A scenario is
// data, not code: a list of steps and one check of how the app should behave.
// A model writes it from pages it read, so it must not be able to run anything
// on this box; the steps below are all it can do, and `eval` runs inside the
// page, where the personas could run code already.
//
// Outcomes:
//   passed   the check holds: the bug is not there
//   failed   every step worked and the check does not hold: the bug is there
//   broken   a step before the check did not work: the scenario is out of date;
//            or the check itself could not look (`checkError`), which says
//            nothing about the bug either
//   blocked  the site did not let the scenario through (down, sign-up limit)

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { browserSession, cardName, openCards } from './accounts.mjs';
import { contextOptions } from './browser.mjs';
import { readFonts } from './environment.mjs';
import { MAX_PAUSE, MAX_PAUSES, totalPause } from './pace.mjs';

const require = createRequire(import.meta.url);

export const MAX_STEPS = 60;
const MAX_DELETES = 3;
const STEP_TIMEOUT = 10_000;
// A step that may have nothing to do must not hold the scenario for long.
const OPTIONAL_TIMEOUT = 4000;
const REPLAY_TIMEOUT = 4 * 60_000;
const SECRET_NAME = /^QA_[A-Z_]+_(EMAIL|PASSWORD)$/;

const asMatcher = (v) => {
  const m = typeof v === 'string' && v.match(/^\/(.+)\/([a-z]*)$/s);
  return m ? new RegExp(m[1], m[2]) : v;
};
const short = (s, n = 300) => {
  const t = String(s ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** A target as data: {role,name,exact} | {text} | {label} | {placeholder} | {css}, plus frame, within, hasText, nth. */
export function locate(page, t) {
  const root = t.within ? locate(page, { ...t.within, frame: t.within.frame ?? t.frame }) : t.frame ? page.frameLocator(t.frame) : page;
  const exact = t.exact ?? undefined;
  let l;
  if (t.role) l = root.getByRole(t.role, t.name != null ? { name: asMatcher(t.name), exact } : {});
  else if (t.text != null) l = root.getByText(asMatcher(t.text), { exact });
  else if (t.label != null) l = root.getByLabel(asMatcher(t.label), { exact });
  else if (t.placeholder != null) l = root.getByPlaceholder(asMatcher(t.placeholder), { exact });
  else l = root.locator(t.css);
  if (t.hasText != null) l = l.filter({ hasText: asMatcher(t.hasText) });
  if (t.nth != null) l = l.nth(t.nth);
  return l;
}

const isTarget = (t) => t && typeof t === 'object' && ['role', 'text', 'label', 'placeholder', 'css'].some((k) => typeof t[k] === 'string') && (t.within == null || isTarget(t.within));

const ACCOUNT = /^QA_[A-Z_]+$/;
const STEPS = {
  deleteCard: (s) => ACCOUNT.test(s.account ?? '') && [s.word, s.translation].every((v) => typeof v === 'string' && v.trim()),
  signIn: (s) => ACCOUNT.test(s.account ?? ''),
  goto: (s) => typeof s.url === 'string',
  click: (s) => isTarget(s.on),
  dblclick: (s) => isTarget(s.on),
  hover: (s) => isTarget(s.on),
  fill: (s) => isTarget(s.on) && typeof s.text === 'string',
  type: (s) => isTarget(s.on) && typeof s.text === 'string',
  select: (s) => isTarget(s.on) && typeof s.value === 'string',
  press: (s) => typeof s.key === 'string',
  scrollTo: (s) => isTarget(s.on),
  waitFor: (s) => isTarget(s.on),
  wait: (s) => s.ms > 0 && s.ms <= 30_000,
  remember: (s) => typeof s.as === 'string' && typeof s.eval === 'string',
  reload: () => true,
  back: () => true,
  offline: () => true,
  online: () => true,
  slow: () => true,
  fast: () => true,
  away: () => true,
  newTab: () => true,
  closeTab: () => true,
};
export const CHECKS = ['visible', 'hidden', 'neverSeen', 'inViewport', 'count', 'text', 'eval', 'url', 'noErrors', 'responds', 'newCards'];

const hostAllowed = (url, baseUrl) => {
  try {
    const h = new URL(url, baseUrl).host;
    return h === new URL(baseUrl).host || h === 'memdecks.com' || h.endsWith('.memdecks.com') || h === 'example.com';
  } catch {
    return false;
  }
};

/** Compiles an expression without running it: a typo is found before a browser starts. */
function badExpression(expr) {
  // #968: a caught error became "the bug is there" in every state of the app.
  if (/\bcontent(Document|Window)\b/.test(expr)) return 'документ фрейма со страницы не прочитать, игры открыты с другого адреса; укажи "frame" рядом с eval, и выражение выполнится внутри фрейма';
  if (/\bcatch\b/.test(expr)) return 'не лови ошибки в выражении: пойманная ошибка выглядит как баг';
  try {
    new vm.Script(`(async (vars) => (${expr}))`);
    return null;
  } catch (e) {
    return `это не одно выражение JavaScript (${e.message}); несколько действий заверни в (() => { … return …; })()`;
  }
}

/**
 * What is wrong with a scenario before it runs, as lines the writer can act on.
 * `accounts` are the persona's own, such as ["QA_VETERAN"]; no other may be touched.
 */
export function validateScenario(s, baseUrl, accounts = []) {
  const bad = [];
  if (!Array.isArray(s?.steps) || !s.steps.length) return ['нет шагов в "steps"'];
  if (s.steps.length > MAX_STEPS) bad.push(`шагов ${s.steps.length}, можно не больше ${MAX_STEPS}`);
  s.steps.forEach((x, i) => {
    if (!STEPS[x?.do]) bad.push(`шаг ${i + 1}: неизвестное действие "${x?.do}"`);
    else if (!STEPS[x.do](x)) bad.push(`шаг ${i + 1} (${x.do}): не хватает полей или они неверного вида`);
    else if (x.account && !accounts.includes(x.account)) bad.push(`шаг ${i + 1}: аккаунт ${x.account} не этого персонажа, можно: ${accounts.join(', ') || 'никакой'}`);
    else if (x.url && !hostAllowed(x.url, baseUrl)) bad.push(`шаг ${i + 1}: чужой адрес ${x.url}`);
    else if (x.pause != null && !(x.pause >= 0 && x.pause <= MAX_PAUSE)) bad.push(`шаг ${i + 1}: "pause" от 0 до ${MAX_PAUSE} мс`);
    else if (x.do === 'remember' && badExpression(x.eval)) bad.push(`шаг ${i + 1}: ${badExpression(x.eval)}`);
  });
  if (totalPause({ steps: s.steps.filter(Boolean) }) > MAX_PAUSES) bad.push(`все "pause" вместе больше ${MAX_PAUSES / 60_000} мин`);
  if (s.dismiss != null && !(Array.isArray(s.dismiss) && s.dismiss.length <= 5 && s.dismiss.every(isTarget))) bad.push('"dismiss" должен быть списком не больше чем из 5 элементов');
  // The app must not have read the cards yet when one of them goes.
  const deletes = s.steps.filter((x) => x?.do === 'deleteCard').length;
  const first = s.steps.findIndex((x) => x?.do !== 'deleteCard');
  if (deletes > MAX_DELETES) bad.push(`deleteCard ${deletes}, можно не больше ${MAX_DELETES}`);
  if (first >= 0 && first < deletes) bad.push('deleteCard может стоять только в самом начале, до signIn и goto');
  if (!['goto', 'signIn'].includes(s.steps[first]?.do)) bad.push('первый шаг должен быть goto или signIn, перед ним может стоять только deleteCard');
  const kinds = CHECKS.filter((k) => s.check?.[k] != null);
  if (kinds.length !== 1) bad.push(`в "check" должна быть ровно одна проверка из: ${CHECKS.join(', ')}`);
  else {
    const k = kinds[0];
    if (['visible', 'hidden', 'neverSeen', 'inViewport'].includes(k) && !isTarget(s.check[k])) bad.push(`check.${k}: нужен элемент`);
    if (['count', 'text'].includes(k) && !isTarget(s.check[k].on)) bad.push(`check.${k}: нужен элемент в "on"`);
    if (k === 'newCards' && !(typeof s.check.newCards.word === 'string' && s.check.newCards.word.trim())) bad.push('check.newCards: нужно изучаемое слово в "word"');
    if (k === 'newCards' && !s.steps.some((x) => x?.account)) bad.push('check.newCards: нужен аккаунт, то есть шаг signIn');
    if (k === 'eval' && typeof s.check.eval !== 'string') bad.push('check.eval: нужна строка с выражением');
    else if (k === 'eval' && badExpression(s.check.eval)) bad.push(`check.eval: ${badExpression(s.check.eval)}`);
  }
  if (!s.check?.expect) bad.push('в "check" нет "expect": словами, как должно быть');
  return bad;
}

const target = (t) => {
  if (!t) return '';
  const own = t.role ? `${t.role}${t.name != null ? ` «${t.name}»` : ''}` : t.text ?? t.label ?? t.placeholder ?? t.css;
  const extra = [t.hasText != null && `с текстом «${t.hasText}»`, t.nth != null && `№${t.nth + 1}`, t.within && `внутри ${target(t.within)}`, t.frame && 'в игре'].filter(Boolean);
  return [own, ...extra].join(' ');
};

const seconds = (ms) => `${Math.round((ms ?? 0) / 100) / 10} с`;

/** One step as a person reads it in the issue. */
export function describeStep(s) {
  const on = target(s.on);
  return `${s.pause ? `через ${seconds(s.pause)} ` : ''}${s.say ?? whatStep(s, on)}`;
}

function whatStep(s, on) {
  return {
    deleteCard: `удалить из тестового аккаунта карточку «${s.word} → ${s.translation}», если она осталась от прошлого раза`,
    signIn: 'войти в тестовый аккаунт',
    goto: `открыть ${s.url}`,
    click: `нажать ${on}`,
    dblclick: `дважды нажать ${on}`,
    hover: `навести на ${on}`,
    fill: `ввести «${s.text}» в ${on}`,
    type: `напечатать «${s.text}» в ${on}`,
    select: `выбрать «${s.value}» в ${on}`,
    press: `нажать клавишу ${s.key}`,
    scrollTo: `прокрутить до ${on}`,
    waitFor: `дождаться ${on}`,
    wait: `подождать ${seconds(s.ms)}`,
    remember: `запомнить значение «${s.as}»`,
    reload: 'обновить страницу',
    back: 'вернуться назад',
    offline: 'выключить интернет',
    online: 'включить интернет',
    slow: 'замедлить интернет',
    fast: 'вернуть скорость интернета',
    away: 'отойти на час',
    newTab: `открыть новую вкладку${s.url ? ` ${s.url}` : ''}`,
    closeTab: 'закрыть вкладку',
  }[s.do];
}

const EMPTY_SECRETS = {};
function secret(text, secrets) {
  if (!SECRET_NAME.test(text)) return text;
  if (!secrets[text]) throw new Error(`нет значения для ${text}`);
  return secrets[text];
}

// Runs inside the page around an expression. A frame of another site has no
// readable document: contentDocument is null and contentWindow.document throws.
// An expression that swallows it answers the same whatever the app does (#968),
// so touching such a frame is noted here.
const watchFrames = async (run, vars) => {
  const proto = HTMLIFrameElement.prototype;
  const own = ['contentDocument', 'contentWindow'].map((k) => [k, Object.getOwnPropertyDescriptor(proto, k)]);
  let blind = false;
  for (const [k, d] of own) {
    Object.defineProperty(proto, k, {
      ...d,
      get() {
        const v = d.get.call(this);
        let readable = !this.isConnected;
        try {
          readable ||= Boolean(k === 'contentDocument' ? v : v.document);
        } catch {}
        if (!readable) blind = true;
        return v;
      },
    });
  }
  try {
    const value = await run(vars);
    return { value, blind };
  } catch (e) {
    if (blind) return { blind };
    throw e;
  } finally {
    for (const [k, d] of own) Object.defineProperty(proto, k, d);
  }
};

/** Evaluates an expression inside the page, or inside the frame whose address contains `frame`. */
async function evalIn(page, expr, vars, frame) {
  const where = frame ? page.frames().find((f) => f.url().includes(frame)) : page;
  if (!where) throw new Error(`нет фрейма с адресом «${frame}»`);
  const { value, blind } = await where.evaluate(`(${watchFrames})(async (vars) => (${expr}), ${JSON.stringify(vars)})`);
  if (blind) throw new Error('выражение читало документ фрейма с другого адреса, а он со страницы недоступен');
  return value;
}

/** Nothing was read: the element was not there yet, or the text was not a number. */
const isNothing = (v) => v == null || Number.isNaN(v) || (typeof v === 'string' && !v.trim());
const isZero = (v) => v === 0 || (typeof v === 'string' && /^\s*0\s*$/.test(v));

/**
 * Reads a value for the check. A screen shows nothing or a zero until its data
 * comes, and a wrong expression gives them forever (#970: "0 cards" of 49).
 * Compared with such a value the app is always wrong, so the step fails instead.
 */
async function readValue(page, s, vars) {
  const until = Date.now() + Math.min(s.timeout ?? 8000, 30_000);
  for (;;) {
    let value;
    let error = null;
    try {
      value = await evalIn(page, s.eval, vars, s.frame);
    } catch (e) {
      error = e;
    }
    if (!error && !isNothing(value) && (s.zeroOk || !isZero(value))) return value;
    if (Date.now() >= until) throw error ?? new Error(`значение «${s.as}» не прочиталось: получилось ${JSON.stringify(value) ?? value}${isZero(value) ? '. Если ноль здесь верный, поставь шагу "zeroOk": true' : ''}`);
    await page.waitForTimeout(400);
  }
}

/** The cards of one account, signed in once per play. */
function cardsOf(state, account, { secrets, since }) {
  state.accounts[account] ??= openCards(secret(`${account}_EMAIL`, secrets), secret(`${account}_PASSWORD`, secrets), since);
  return state.accounts[account];
}

/** Every account of the scenario as a list of cards; null when it could not be read. */
async function readCards(state, scenario, opts) {
  const names = [...new Set(scenario.steps.map((s) => s.account).filter(Boolean))];
  if (!names.length) return null;
  try {
    const lists = [];
    for (const n of names) lists.push(...(await (await cardsOf(state, n, opts)).list()));
    return new Map(lists.map((c) => [c.id, { word: c.target_word, name: cardName(c) }]));
  } catch {
    return null;
  }
}

/**
 * A person starts acting when the page stops loading; a program is half a second
 * faster than that and meets errors nobody sees. A page that never goes quiet
 * is not waited for longer than this.
 */
async function quiet(page, response) {
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  return response;
}

async function runStep(state, s, { baseUrl, secrets, since }) {
  const { page } = state;
  const timeout = Math.min(s.timeout ?? (s.optional ? OPTIONAL_TIMEOUT : STEP_TIMEOUT), 30_000);
  // One name often stands on a visible button and on a hidden copy of it.
  const at = () => (s.on.nth != null ? locate(page, s.on) : locate(page, s.on).filter({ visible: true }).first());
  switch (s.do) {
    case 'deleteCard':
      try {
        state.deleted += await (await cardsOf(state, s.account, { secrets, since })).remove(s.word, s.translation);
      } catch (e) {
        // An account that did not answer says nothing about the app.
        throw e.refused ? e : Object.assign(e, { down: true });
      }
      return null;
    case 'signIn': {
      // Straight into the state after a sign-in: the form is not what is being checked.
      const { key, value } = await browserSession(secret(`${s.account}_EMAIL`, secrets), secret(`${s.account}_PASSWORD`, secrets));
      await page.goto(new URL('/api/settings', baseUrl).href, { timeout: 30_000 });
      await page.evaluate(([k, v]) => localStorage.setItem(k, v), [key, value]);
      return null;
    }
    case 'goto':
      return quiet(page, await page.goto(new URL(s.url, baseUrl).href, { waitUntil: 'load', timeout: 30_000 }));
    case 'click':
      return at().click({ timeout });
    case 'dblclick':
      return at().dblclick({ timeout });
    case 'hover':
      return at().hover({ timeout });
    case 'fill':
      return at().fill(secret(s.text, secrets), { timeout });
    case 'type':
      return at().pressSequentially(secret(s.text, secrets), { timeout, delay: 40 });
    case 'select':
      return at().selectOption(s.value, { timeout });
    case 'press':
      return page.keyboard.press(s.key);
    case 'scrollTo':
      return at().scrollIntoViewIfNeeded({ timeout });
    case 'waitFor':
      return at().first().waitFor({ state: s.state === 'hidden' ? 'hidden' : 'visible', timeout: Math.min(s.timeout ?? 20_000, 60_000) });
    case 'wait':
      return page.waitForTimeout(s.ms);
    case 'remember':
      state.vars[s.as] = await readValue(page, s, state.vars);
      return null;
    case 'reload':
      return quiet(page, await page.reload({ waitUntil: 'load', timeout: 30_000 }));
    case 'back':
      return page.goBack({ timeout });
    case 'offline':
      return state.context.setOffline(true);
    case 'online':
      return state.context.setOffline(false);
    case 'slow':
      return state.context.route('**/*', async (r) => {
        await new Promise((done) => setTimeout(done, 2500));
        await r.continue().catch(() => {});
      });
    case 'fast':
      return state.context.unroute('**/*');
    case 'away':
      await page.clock.install();
      await page.clock.fastForward('01:00:00');
      return page.clock.setSystemTime(Date.now());
    case 'newTab':
      state.page = await state.context.newPage();
      await state.watch(state.page);
      if (s.url) await quiet(state.page, await state.page.goto(new URL(s.url, baseUrl).href, { waitUntil: 'load', timeout: 30_000 }));
      return null;
    case 'closeTab':
      await page.close();
      state.page = state.context.pages().at(-1);
      return state.page.bringToFront();
    default:
      throw new Error(`неизвестное действие ${s.do}`);
  }
}

const addedCards = (before, after) => [...after].filter(([id]) => !before.has(id)).map(([, c]) => c);

/** The check has nothing to look at: the way led elsewhere, or the screen changed. */
async function mustExist(l) {
  if (!(await l.count())) throw new Error('элемента, который смотрит проверка, нет на странице');
}

/**
 * One look at the check: does it hold, and what was there instead. Throws when
 * the check could not look; that is an error of the check, not the bug.
 */
async function look(state, c, { baseUrl, readNow }) {
  const { page } = state;
  if (c.visible) {
    const n = await locate(page, c.visible).filter({ visible: true }).count();
    return { ok: n > 0, actual: n ? 'виден' : 'не виден' };
  }
  if (c.hidden) {
    const n = await locate(page, c.hidden).filter({ visible: true }).count();
    return { ok: n === 0, actual: n ? `виден, таких элементов ${n}` : 'не виден' };
  }
  if (c.neverSeen) return { ok: !state.seen, actual: state.seen ?? 'не появлялся' };
  if (c.inViewport) {
    const l = locate(page, c.inViewport).first();
    await mustExist(l);
    if (!(await l.isVisible())) return { ok: false, actual: 'элемента не видно' };
    const box = await l.boundingBox();
    const view = page.viewportSize();
    const inside = box && box.x >= -1 && box.y >= -1 && box.x + box.width <= view.width + 1 && box.y + box.height <= view.height + 1;
    const open = await l.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return Boolean(top && (el.contains(top) || top.contains(el)));
    });
    const where = box ? `x ${Math.round(box.x)}…${Math.round(box.x + box.width)}, y ${Math.round(box.y)}…${Math.round(box.y + box.height)} при экране ${view.width}×${view.height}` : 'нет размеров';
    return { ok: Boolean(inside && open), actual: `${where}${inside && !open ? ', закрыт другим элементом' : ''}` };
  }
  if (c.count) {
    const n = await locate(page, c.count.on).filter({ visible: true }).count();
    const ok = (c.count.equals == null || n === c.count.equals) && (c.count.min == null || n >= c.count.min) && (c.count.max == null || n <= c.count.max);
    return { ok, actual: `элементов ${n}` };
  }
  if (c.text) {
    const on = locate(page, c.text.on).first();
    await mustExist(on);
    const text = short(await on.innerText({ timeout: 2000 }), 500);
    const has = (v) => (v instanceof RegExp ? v.test(text) : text.includes(v));
    const ok = (c.text.contains == null || has(asMatcher(c.text.contains))) && (c.text.notContains == null || !has(asMatcher(c.text.notContains)));
    return { ok, actual: `текст «${text}»` };
  }
  if (c.eval) {
    const v = await evalIn(page, c.eval, state.vars, c.frame);
    // {ok, actual} lets the expression say what it saw, {error} that it could not look.
    if (v?.error) throw new Error(short(typeof v.error === 'string' ? v.error : JSON.stringify(v.error)));
    const ok = v && typeof v === 'object' ? v.ok : v;
    if (typeof ok !== 'boolean') throw new Error(`выражение должно вернуть true или false, а вернуло ${short(JSON.stringify(v) ?? String(v), 120)}`);
    return { ok, actual: short(JSON.stringify(v.actual ?? v)) };
  }
  if (c.url) {
    const m = asMatcher(c.url);
    const url = page.url();
    return { ok: m instanceof RegExp ? m.test(url) : url.includes(m), actual: url.replace(baseUrl, '') };
  }
  if (c.noErrors) {
    const m = typeof c.noErrors === 'string' ? asMatcher(c.noErrors) : null;
    const hits = state.errors.filter((e) => !m || (m instanceof RegExp ? m.test(e) : e.includes(m)));
    return { ok: !hits.length, actual: hits.length ? short(hits.slice(0, 3).join(' | ')) : 'ошибок нет' };
  }
  if (c.responds) {
    // A crashed page throws here, and that is the bug itself.
    const alive = await Promise.race([page.evaluate('1').then(() => true, () => false), new Promise((r) => setTimeout(() => r(false), 10_000))]);
    return { ok: alive, actual: alive ? 'страница отвечает' : 'страница не ответила' };
  }
  if (c.newCards) {
    // Asked from the account: a list on the screen may be filtered, cut or still loading.
    const now = state.before && (await readNow());
    if (!now) throw new Error('карточки аккаунта не прочитаны');
    const hits = addedCards(state.before, now).filter((x) => x.word === c.newCards.word);
    return { ok: hits.length <= (c.newCards.max ?? 0), actual: hits.length ? `появились карточки: ${hits.map((x) => `«${x.name}»`).join(', ')}` : 'новых карточек нет' };
  }
  throw new Error('проверка не задана');
}

/** Looks for something that must never appear, through the whole scenario: a toast is gone before any check. */
function watchFor(state, t, outDir) {
  let busy = false;
  state.watcher = setInterval(async () => {
    if (busy || state.seen) return;
    busy = true;
    try {
      const l = locate(state.page, t).filter({ visible: true }).first();
      if (await l.count()) {
        const text = short(await l.innerText({ timeout: 500 }).catch(() => ''), 200);
        await state.page.screenshot({ path: path.join(outDir, 'last.png'), timeout: 5000 }).catch(() => {});
        state.seen = `появился на шаге ${state.step}${text ? `: «${text}»` : ''}`;
      }
    } catch {}
    busy = false;
  }, 150);
}

/**
 * Waits for the check to hold. A look that comes too early must not pass for
 * the correct state (an error that has not appeared yet), so the page gets
 * `settle` ms first, and what holds must still hold a second later.
 */
async function runCheck(state, c, opts) {
  await state.page.waitForTimeout(Math.min(c.settle ?? 1500, 20_000)).catch(() => {});
  const until = Date.now() + Math.min(c.timeout ?? 8000, 60_000);
  let last;
  for (;;) {
    last = await look(state, c, opts).catch((e) => ({ ok: false, actual: short(e.message), threw: true }));
    if (last.ok) {
      await state.page.waitForTimeout(1000).catch(() => {});
      const again = await look(state, c, opts).catch((e) => ({ ok: false, actual: short(e.message), threw: true }));
      if (again.ok) return again;
      last = again;
    }
    if (Date.now() >= until) return last;
    await new Promise((r) => setTimeout(r, 400));
  }
}

/**
 * Plays the scenario once. Leaves last.png, last.yml and, for a failed or
 * broken run, trace.zip in `outDir`. `since` is the start of the run that found
 * the bug: `deleteCard` takes only cards saved after it. With an account the
 * result also says which cards this very play added, so that a card left by an
 * earlier one is not mistaken for the bug.
 */
export async function playScenario({ scenario, persona, baseUrl, secrets = EMPTY_SECRETS, outDir, trace = true, since = null }) {
  const playwright = require('playwright');
  const started = Date.now();
  mkdirSync(outDir, { recursive: true });
  const browser = await playwright[persona.browser ?? 'chromium'].launch({ headless: true });
  const state = { page: null, context: null, vars: {}, errors: [], limited: false, accounts: {}, deleted: 0 };
  const result = { outcome: 'broken', step: null, error: null, actual: null, env: { browser: `${persona.browser ?? 'chromium'} ${browser.version()}`, fonts: readFonts() } };
  const timeLimit = REPLAY_TIMEOUT + totalPause(scenario);
  const play = async () => {
    state.context = await browser.newContext(contextOptions(persona));
    if (trace) await state.context.tracing.start({ screenshots: true, snapshots: true });
    state.watch = async (page) => {
      page.on('console', (m) => m.type() === 'error' && state.errors.push(m.text()));
      page.on('pageerror', (e) => state.errors.push(e.message));
      page.on('response', (r) => {
        if (r.status() < 400) return;
        state.errors.push(`${r.status()} ${r.request().method()} ${r.url().split('?')[0]}`);
        if (r.status() === 429) state.limited = true;
      });
      // Hints and greetings that would cover the next button are closed whenever they get in the way.
      for (const t of scenario.dismiss ?? []) {
        await page.addLocatorHandler(locate(page, t).filter({ visible: true }).first(), (l) => l.click({ timeout: 2000 }).catch(() => {}), { noWaitAfter: true });
      }
    };
    state.page = await state.context.newPage();
    await state.watch(state.page);
    if (scenario.check.neverSeen) watchFor(state, scenario.check.neverSeen, outDir);
    const opts = { secrets, since };
    for (const [i, s] of scenario.steps.entries()) {
      state.step = i + 1;
      if (state.before === undefined && s.do !== 'deleteCard') state.before = await readCards(state, scenario, opts);
      if (s.pause) await new Promise((done) => setTimeout(done, s.pause));
      try {
        const res = await runStep(state, s, { baseUrl, secrets, since });
        if (s.do === 'goto' && res && res.status() >= 500) throw Object.assign(new Error(`стенд ответил ${res.status()}`), { down: true });
      } catch (e) {
        if (s.optional && s.do !== 'deleteCard') continue;
        Object.assign(result, { step: i + 1, error: short(e.message, 600) });
        // The first page not opening says nothing about the app's screens.
        if (e.down || s.do === 'signIn' || (s.do === 'goto' && i === 0)) result.outcome = 'blocked';
        return;
      }
    }
    const c = await runCheck(state, scenario.check, { baseUrl, readNow: () => readCards(state, scenario, opts) });
    Object.assign(result, { outcome: c.ok ? 'passed' : 'failed', actual: c.actual });
    const after = state.before && (await readCards(state, scenario, opts));
    if (after) result.cards = { before: state.before.size, after: after.size, added: addedCards(state.before, after).map((x) => x.name), deleted: state.deleted };
    // A check that threw never looked at the app; for `newCards` it is the account that did not answer.
    if (c.threw && scenario.check.newCards) Object.assign(result, { outcome: 'blocked', error: c.actual });
    else if (c.threw) Object.assign(result, { outcome: 'broken', checkError: true, actual: null, error: `проверка не сработала: ${c.actual}` });
  };
  let timer;
  try {
    await Promise.race([
      play(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`сценарий не уложился в ${Math.round(timeLimit / 60_000)} мин`)), timeLimit);
      }),
    ]);
  } catch (e) {
    Object.assign(result, { outcome: 'broken', error: short(e.message, 600) });
  } finally {
    clearTimeout(timer);
    clearInterval(state.watcher);
    if (result.outcome !== 'passed' && state.limited) Object.assign(result, { outcome: 'blocked', error: `стенд ответил 429, лимит запросов; ${result.error ?? result.actual ?? ''}`.trim() });
    const { page, context } = state;
    if (page && !page.isClosed()) {
      result.url = page.url();
      // What was seen for a second has its own picture, taken at that moment.
      if (!state.seen) await page.screenshot({ path: path.join(outDir, 'last.png'), timeout: 10_000 }).catch(() => {});
      const tree = await page.locator('body').ariaSnapshot({ timeout: 10_000 }).catch(() => '');
      const frames = [];
      for (const f of page.frames().slice(1, 4)) {
        const t = await f.locator('body').ariaSnapshot({ timeout: 5000 }).catch(() => '');
        if (t) frames.push(`# фрейм ${f.url()}\n${t}`);
      }
      writeFileSync(path.join(outDir, 'last.yml'), [tree, ...frames].join('\n\n').slice(0, 60_000));
    }
    if (trace && context) {
      const keep = result.outcome === 'failed' || result.outcome === 'broken';
      const file = path.join(outDir, 'trace.zip');
      if (!keep) rmSync(file, { force: true });
      await context.tracing.stop(keep ? { path: file } : {}).catch(() => {});
    }
    await browser.close().catch(() => {});
  }
  result.errors = [...new Set(state.errors)].slice(0, 10).map((e) => short(e, 200));
  result.ms = Date.now() - started;
  return result;
}
