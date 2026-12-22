// From a filed finding to a replay (#747). Once the triage files an issue, a
// model turns the persona's recorded steps into a short scenario, the runner
// plays it on the same build and the bug has to show up. When the issue
// reaches "On test" or is closed, the runner plays the same scenario without a
// model and says on the issue whether the bug is gone.
//
// Everything about one issue lives in data/repro/<number>/: scenario.json,
// state.json, environment.json (fonts and browser that showed the bug) and what
// the last replay left.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MODELS, runClaude } from './claude.mjs';
import { ACCOUNTS } from './personas.mjs';
import { environmentChange } from './environment.mjs';
import { buildLabel, buildSteps, readActions } from './evidence.mjs';
import { MAX_PAUSE, withPauses } from './pace.mjs';
import { describeStep, validateScenario } from './replay.mjs';
import { fetchColumns, scrub } from './triage.mjs';

export const STATUS = {
  reproduced: 'повторяется',
  flaky: 'повторяется через раз',
  'not-reproduced': 'не повторился',
  'account-changed': 'повторить нельзя, аккаунт уже изменён',
  'not-scriptable': 'сценарием не проверить',
  broken: 'сценарий не получился',
};
/** Scenarios that can tell whether a fix worked: the bug showed up in them. */
export const isUsable = (s) => s?.status === 'reproduced' || s?.status === 'flaky';

const START = '<<<SCENARIO';
const END = 'SCENARIO>>>';
const MARK = '<!-- qa-agents:repro -->';
/** Columns where the fix is already on the test site. */
const FIXED_COLUMNS = ['On test', 'Done'];
/** An issue may reach "On test" before its deploy ends, and games deploy on their own. */
export const GRACE_MS = 45 * 60_000;
const RETRY_MS = 24 * 3600_000;
/** Calls of the writer: the last one only judges. */
const MAX_ROUNDS = 7;

/** When a run started, from its folder: runs/<persona>/2026-12-19T20-57-27-843Z. */
export function runStart(rel) {
  const m = String(rel ?? '').match(/(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z` : null;
}
const accountsOf = (persona) => (ACCOUNTS[persona.account] ?? []).map((k) => `QA_${k}`);
const deletesCard = (s) => Boolean(s?.steps?.some((x) => x.do === 'deleteCard'));

const dirOf = (dataDir, n) => path.join(dataDir, 'repro', String(n));
const readJson = (f) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};
const save = (dataDir, s) => {
  mkdirSync(dirOf(dataDir, s.issue), { recursive: true });
  writeFileSync(path.join(dirOf(dataDir, s.issue), 'state.json'), JSON.stringify(s, null, 2));
};

export const loadRepro = (dataDir, n) => readJson(path.join(dirOf(dataDir, n), 'state.json'));
export const loadScenario = (dataDir, n) => readJson(path.join(dirOf(dataDir, n), 'scenario.json'));
const loadEnvironment = (dataDir, n) => readJson(path.join(dirOf(dataDir, n), 'environment.json'));
/** Keeps the environment that has just shown the bug: only there a green replay means a fix. */
function saveEnvironment(dataDir, n, env) {
  if (env) writeFileSync(path.join(dirOf(dataDir, n), 'environment.json'), JSON.stringify(env, null, 2));
}
export function listRepros(dataDir) {
  const root = path.join(dataDir, 'repro');
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .map((n) => loadRepro(dataDir, n))
    .filter(Boolean)
    .sort((a, b) => b.issue - a.issue);
}

const FORMAT = `# Формат сценария

JSON: {"steps": [...], "check": {...}}. Кода писать нельзя, только эти поля.

Элемент ("on" и элементы в проверке) задаётся одним из способов: {"role": "button", "name": "Сохранить", "exact": true}, {"text": "…"}, {"label": "…"}, {"placeholder": "…"}, {"css": "#id"}. Дополнительно: "frame" (селектор iframe, если элемент внутри игры), "within" (элемент, внутри которого искать), "hasText", "nth" (с нуля). Вместо строки в name и text можно регулярное выражение: "/сохран/i".

Шаги, поле "do":
- signIn {account}: сразу оказаться вошедшим, без формы входа. Может стоять первым, после него нужен goto. Если проблема в самом входе, заполняй форму: текст "QA_…_EMAIL" и "QA_…_PASSWORD" программа заменит настоящими значениями
- deleteCard {account, word, translation}: удалить из аккаунта карточку, которую оставил прошлый прогон. word изучаемое слово, translation перевод, оба ровно как на карточке. Стоит самым первым, до signIn. Карточки нет, значит, шаг просто проходит. Карточки из колод и те, что были в аккаунте до прогона, удалить нельзя
- goto {url}; reload; back; newTab {url}; closeTab
- click, dblclick, hover, scrollTo {on}; fill {on, text}; type {on, text} печатает по букве; select {on, value}; press {key}
- waitFor {on, state: "visible"|"hidden", timeout}; wait {ms}, не больше 30000
- remember {as, eval, frame}: запомнить значение выражения из страницы, в проверке оно будет в vars. Шаг ждёт до 8 секунд, пока значение прочитается. Пусто, не число и ноль считаются непрочитанным, и шаг не получается; если ноль здесь верный, добавь "zeroOk": true
- offline, online, slow, fast; away (прошёл час)

Рядом со "steps" может быть "dismiss": [элементы, не больше 5]. Если такой элемент мешает нажать, программа сама его нажимает. В MemDecks при первом заходе на каждую вкладку всплывает подсказка с кнопкой «Понятно» («Got it»): впиши её сюда, а не отдельными шагами.

У любого шага может быть "optional": true (шаг не обязан получиться, например закрыть приветствие) и "say" (шаг словами для человека). Шаг ждёт свой элемент до 10 секунд, необязательный до 4, поэтому ждать появления элементов отдельно не нужно.

Время. Программа проходит шаги быстрее человека, а часть проблем видна, только если между действиями прошло время: ответ сервера хранится в приложении несколько секунд, запрос успевает или не успевает закончиться. В steps.md перед действием написано, сколько прошло после прошлого: [пауза 8.3 с]. Поля шага:
- "from": номер действия из steps.md (число после #), из которого получился шаг. Ставь у каждого шага, у которого такое действие есть: по номерам программа восстановит время тестировщика
- "pause": сколько миллисекунд подождать перед шагом, до ${MAX_PAUSE}. Ставь там, где от времени может зависеть, появится ли проблема: потеря и возврат сети, повторный заход на экран, действие сразу после сохранения

Проверка "check" описывает, как ДОЛЖНО быть, а не баг: пока баг есть, проверка не выполняется, после исправления выполняется. Поле "expect" словами и ровно одно из:
- visible, hidden: элемент
- neverSeen: элемент, который не должен появиться ни разу за весь сценарий. Для плашек, которые видны секунду-другую: hidden их не застанет
- inViewport: элемент целиком на экране и ничем не закрыт
- count: {on, equals | min | max}
- text: {on, contains | notContains}
- url: часть адреса или регулярное выражение
- noErrors: true или текст ошибки консоли либо запроса, которого быть не должно
- responds: true, страница отвечает
- newCards: {word, max}: сколько карточек с изучаемым словом word может появиться в аккаунте за этот проход, по умолчанию 0. Для проблем с лишними карточками бери её, а не подсчёт строк в Коллекции: она спрашивает аккаунт, поэтому remember и заход в Коллекцию не нужны
- eval: выражение JavaScript внутри страницы; верни {"ok": true или false, "actual": …}, чтобы в отчёте было видно, что увидели. Доступны vars. "frame": часть адреса фрейма, если проверять внутри игры: со страницы документ игры не прочитать. Если выражение не нашло, на что смотреть, или не прочитало число, верни {"error": "что не прочиталось"}, а не ok: false: ok: false значит, что виден баг. try и catch нельзя
Дополнительно: "settle" (мс, сколько подождать перед первой проверкой, по умолчанию 1500) и "timeout" (сколько ждать, что проверка выполнится, по умолчанию 8000).`;

function describeReplay(r) {
  if (!r) return '';
  const what = {
    failed: 'все шаги прошли, проверка НЕ выполнилась (так и должно быть, пока баг есть)',
    passed: 'все шаги прошли, проверка выполнилась: либо она проверяет не то, либо баг не повторился',
    broken: r.checkError ? 'все шаги прошли, но сама проверка не сработала и о проблеме ничего не сказала. Исправь проверку' : `шаг ${r.step ?? '?'} не получился`,
    invalid: 'сценарий не принят, он не запускался',
    leftover: 'первый проход показал проблему, а следующий нет, потому что первый оставил в аккаунте свою карточку. Удаляй её шагом deleteCard в начале сценария',
  }[r.outcome] ?? r.outcome;
  const cards = r.cards
    ? `Карточек в аккаунте: до шагов ${r.cards.before}, после ${r.cards.after}. За этот проход ${r.cards.added.length ? `появились: ${r.cards.added.slice(0, 10).map((c) => `«${c}»`).join(', ')}` : 'новых карточек не появилось'}.`
    : null;
  const paced = r.paced ? 'Это проход с паузами между действиями, как у тестировщика (поле "pause"). Без пауз проблемы не было: если на экране видна она, паузы в сценарии оставь.' : null;
  return [`Итог: ${what}.`, paced, r.actual ? `Увидели: ${r.actual}` : null, cards, r.error ? `Ошибка: ${r.error}` : null, r.url ? `Страница в конце: ${r.url}` : null, r.errors?.length ? `Ошибки в консоли и сети: ${r.errors.join(' | ')}` : null]
    .filter(Boolean)
    .join('\n');
}

export function buildWriterPrompt({ issue, title, finding, persona, report, rel, dir, scenario = null, last = null, repair = false, tries = [], final = false, leftovers = [] }) {
  const steps = (report?.steps ?? []).map((s) => `${s.n}. ${s.action} → ${s.result}`).join('\n');
  const account =
    persona.account === 'guest'
      ? 'Аккаунта нет, браузер чистый, приложение встречает как нового гостя.'
      : persona.account === 'fresh'
        ? 'Перед каждым запуском заводится новый пустой аккаунт. Вход: шаг signIn с account "QA_FRESH".'
        : `Аккаунт живой, в нём карточки от прошлых прогонов. Вход: шаг signIn с account ${accountsOf(persona).map((k) => `"${k}"`).join(' или ')}. Каждый запуск оставляет в аккаунте свои следы, например сохранённую карточку. Числа сравнивай со значением, запомненным через remember, а не с числом из отчёта.${leftovers.length ? ` После того прогона в аккаунте остались карточки: ${leftovers.slice(0, 20).map((c) => `${c.account} «${c.word}» → «${c.translation}»`).join(', ')}. Если проблема в том, что такая карточка появляется, она уже лежит в аккаунте и второй раз не появится: удали её шагом deleteCard.` : ''}`;
  // What an earlier run left on the screen looks just like the bug.
  const living = accountsOf(persona).length && persona.account !== 'fresh';
  const fresh = living ? ' Проблема должна появиться за этот проход. Если её след остался от прошлого прогона, например лишняя карточка уже была в аккаунте до шагов, это не повтор: сверь числа до и после.' : '';
  const changed = living ? ' Если повторить мешает след прошлого прогона и deleteCard его не уберёт, ответь {"accountChanged": true, "why": "что мешает"}.' : '';
  return `Тестировщик нашёл проблему в приложении MemDecks. Напиши короткий сценарий, который приводит к этой же проблеме в чистом браузере без участия человека. Программа проиграет его сейчас, чтобы убедиться, что проблема повторяется, и ещё раз после исправления.

# Проблема (задача #${issue}${title ? `: ${title}` : ''})

Где: ${[finding.where?.screen, finding.where?.element].filter(Boolean).join(' · ') || 'не указано'}${finding.where?.url ? `, ${finding.where.url}` : ''}
Увидели: ${finding.observed}
${finding.expected ? `Ожидали: ${finding.expected}\n` : ''}Шаг в отчёте: ${finding.step ?? 'не указан'}

# Кто шёл

${persona.device}, движок ${persona.browser ?? 'chromium'}, язык ${persona.locale}, тема ${persona.colorScheme ?? 'light'}. ${account}

# Что есть в файлах

- ${dir}/steps.md: все действия браузера кодом Playwright с адресами, снимками страниц и паузами между действиями. Отсюда бери элементы и номера для "from".
- ${rel}/out/page-*.yml: снимки страниц (дерево доступности), имена названы в steps.md. ${finding.screenshot ? `Снимок проблемы: ${rel}/${finding.screenshot} или ${rel}/out/${path.basename(finding.screenshot)}.` : ''}

Ход по отчёту:
${steps || 'нет'}

${FORMAT}

# Как писать

1. Оставь только шаги, без которых проблемы не будет. Тестировщик сделал десятки действий, к проблеме обычно ведут от трёх до пятнадцати.
2. Слово в Переводчике ищи кнопкой «Найти»: Enter может закрыть подсказку вместо поиска. Чистый браузер проходит приветствие заново: найди в steps.md, как его проходили, и повтори. Можно начать сразу с нужного адреса, если приложение его открывает.
3. Бери устойчивые элементы: роль и имя или id. Адреса вида e127 из журнала не работают.
4. Проверка смотрит ровно на эту проблему. Если проверять текст, проверяй смысл, а не всю строку целиком. Проверка не должна становиться красной по другой причине: элемент не нашёлся, число не прочиталось, фрейм недоступен. Число, которое меняется от самих шагов или от времени («Добавить 10 карточек» станет «9» после сохранения одной), точным не вписывай: бери регулярное выражение или remember.
5. Если проблему нельзя проверить такими шагами (надо доиграть игру, оценить картинку или смысл текста, проблема случается редко), ответь {"scriptable": false, "why": "…"}.
${scenario ? `
# ${repair ? 'Сценарий устарел' : 'Прошлая попытка'}

${JSON.stringify(scenario, null, 2)}

${describeReplay(last)}

Экран в конце: ${dir}/last.png, дерево страницы: ${dir}/last.yml. Посмотри на них.

${tries.length > 1 ? `Прошлые попытки по порядку:\n${tries.map((t, i) => `${i + 1}. ${t}`).join('\n')}\n\n` : ''}${final
    ? `Попытки кончились, новый сценарий уже не запустится. Реши по последнему экрану: {"accept": true}, если проверка не выполнилась из-за этой самой проблемы; {"notReproduced": true}, если приложение на этом месте ведёт себя правильно; {"scriptable": false}, если до места не добраться.${changed}${fresh} У любого ответа поле "why".`
    : repair
    ? 'Раньше этот сценарий работал, потом интерфейс поменялся. Исправь только шаги и адреса элементов. Смысл "check" менять нельзя: он проверяет ту же проблему. Если нужного места в приложении больше нет, ответь {"scriptable": false, "why": "…"}.'
    : last?.outcome === 'failed'
      ? 'Сверь экран с описанием проблемы. Сверь и строку «Увидели»: проверка должна была прочитать настоящие значения с экрана. Если видна та же проблема и проверка смотрела на неё, ответь только {"accept": true, "why": "что видно на экране"}, без шагов. Если проверка не выполнилась по другой причине, дай исправленный сценарий.' + fresh + changed
      : last?.outcome === 'passed'
        ? 'Если проверка смотрела не туда или не хватило шагов, дай исправленный сценарий. Если всё сделано как у тестировщика, а проблемы на экране нет, ответь {"notReproduced": true, "why": "…"}.' + changed
        : 'Дай исправленный сценарий. Если по экрану видно, что приложение на этом месте уже ведёт себя правильно и прийти к проблеме больше нельзя, ответь {"notReproduced": true, "why": "…"}.' + changed}
` : ''}
# Ответ

Коротко по-русски, что ты решил, и в конце ровно один JSON между строками ${START} и ${END}:

${START}
{
  "steps": [
    { "do": "goto", "url": "/?view=library", "say": "открыть Колоды" },
    { "do": "click", "on": { "role": "button", "name": "Добавить", "nth": 0 }, "say": "добавить первую колоду" }
  ],
  "check": { "expect": "кнопка «Играть» видна целиком", "inViewport": { "role": "button", "name": "/играть/i" } }
}
${END}`;
}

const ANSWERS = ['steps', 'accept', 'notReproduced', 'accountChanged', 'scriptable'];

/**
 * The JSON between the marker lines. The model sometimes forgets the markers
 * around a short answer (#949), so an answer object that ends the reply counts too.
 */
export function extractScenario(text) {
  const parse = (s) => {
    try {
      return JSON.parse(s.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
    } catch {
      return null;
    }
  };
  const start = text.lastIndexOf(START);
  const end = text.lastIndexOf(END);
  if (start >= 0 && end > start) return parse(text.slice(start + START.length, end));
  for (const m of text.matchAll(/^[ \t]*\{/gm)) {
    const v = parse(text.slice(m.index));
    if (v && ANSWERS.some((k) => k in v)) return v;
  }
  return null;
}

/** One slow answer of the site is not a changed screen: a step that did not work gets a second try. */
async function playTwice(play, scenario, dir) {
  const r = await play(scenario, dir);
  return r.outcome === 'broken' ? play(scenario, dir) : r;
}

async function askWriter(ctx, { dataDir, round }) {
  const dir = dirOf(dataDir, ctx.issue);
  const prompt = buildWriterPrompt(ctx);
  writeFileSync(path.join(dir, `prompt-${round}.md`), prompt);
  const r = await runClaude({
    prompt,
    model: MODELS.repro,
    cwd: dataDir,
    logFile: path.join(dir, `stream-${round}.jsonl`),
    timeoutMs: 15 * 60_000,
    args: ['--strict-mcp-config', '--tools', 'Read,Glob,Grep', '--allowedTools', 'Read,Glob,Grep', '--max-turns', '40'],
  });
  return extractScenario(r.text) ?? { error: (r.text || r.stderr || 'пустой ответ').slice(0, 300) };
}

/**
 * Writes and proves the scenario of one issue. `play(scenario, outDir)` runs it
 * once and returns the outcome of playScenario.
 */
export async function buildRepro({ dataDir, issue, title, finding, persona, report, rel, build, baseUrl, play, leftovers = [], ask = askWriter, log = () => {} }) {
  const dir = dirOf(dataDir, issue);
  mkdirSync(dir, { recursive: true });
  const actions = readActions(path.join(dataDir, rel, 'stream.jsonl'));
  writeFileSync(path.join(dir, 'steps.md'), buildSteps(actions));
  const state = {
    issue,
    title: title ?? null,
    persona: persona.id,
    run: rel,
    finding: finding.id,
    observed: finding.observed,
    build: build?.sha ?? null,
    at: new Date().toISOString(),
    checks: [],
  };
  const base = { issue, title, finding, persona, report, rel, dir: `repro/${issue}`, leftovers };
  const done = (status, extra = {}) => {
    Object.assign(state, { status }, extra);
    save(dataDir, state);
    log(`repro #${issue}: ${status}${extra.why ? `, ${extra.why.slice(0, 120)}` : ''}`);
    return state;
  };
  let scenario = null;
  let last = null;
  const tries = [];
  const note = (r) => tries.push(`${r.outcome}${r.step ? `, шаг ${r.step}` : ''}: ${(r.error ?? r.actual ?? '').slice(0, 160)}`);
  // The last scenario that was let into the browser, and its slow version once played.
  let played = null;
  let slow = null;
  const asJson = (s) => JSON.stringify([s.steps, s.check]);
  /**
   * The player is faster than the persona, so "the bug is not there" may only
   * mean "not that fast" (#971). Before saying it, the scenario is played once
   * at the persona's pace. Returns the final state, or null when the slow play
   * showed something and the writer has to look at it.
   */
  const conclude = async (why) => {
    if (!played) return done('broken', { why: `ни один сценарий не удалось запустить: ${last.error ?? ''}`.trim() });
    if (slow && asJson(slow) === asJson(played.scenario)) return done('not-reproduced', { why, paced: true });
    slow = withPauses(played.scenario, actions);
    writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify(slow, null, 2));
    const r = await playTwice(play, slow, dir);
    log(`repro #${issue}: at the persona's pace, ${r.outcome}${r.error ? `, ${r.error.slice(0, 120)}` : ''}`);
    if (r.outcome === 'passed') return done('not-reproduced', { why, paced: true });
    if (r.outcome === 'failed') {
      scenario = slow;
      last = { ...r, paced: true };
      played = { scenario, last };
      note({ ...r, outcome: 'failed с паузами тестировщика' });
      return null;
    }
    // A way that did not work at full speed either was already judged by the writer.
    if (r.outcome === 'broken' && played.last.outcome === 'broken') return done('not-reproduced', { why });
    return done('broken', { why: `без пауз баг не повторился, а проход с паузами тестировщика не дошёл до проверки: ${r.error ?? r.outcome}` });
  };
  let rounds = MAX_ROUNDS;
  for (let round = 1; round <= rounds; round += 1) {
    const final = round === rounds;
    const a = await ask({ ...base, scenario, last, tries, final }, { dataDir, round });
    if (a.error) return done('broken', { why: `модель не ответила: ${a.error}` });
    if (a.scriptable === false) return done('not-scriptable', { why: a.why ?? '' });
    if (a.notReproduced && last) {
      const end = await conclude(a.why ?? '');
      if (end) return end;
      // What the slow play showed needs one more look, even after the last round.
      if (final) rounds += 1;
      continue;
    }
    if (a.accountChanged && last) return done('account-changed', { why: a.why ?? '' });
    // The same scenario sent back after it showed the bug is a yes in other words.
    const same = last?.outcome === 'failed' && a.steps && asJson(a) === asJson(scenario);
    if (a.accept || same) {
      // Only a replay whose check did not hold may stand for the bug.
      if (last?.outcome !== 'failed') return done('broken', { why: 'модель приняла сценарий, который не показал проблему' });
      let failed = 1;
      let total = 1;
      for (; total < 3; total += 1) {
        const r = await playTwice(play, scenario, dir);
        if (r.outcome === 'failed') failed += 1;
        else if (r.outcome !== 'passed') return done('broken', { why: `при повторе: ${r.error ?? r.outcome}` });
      }
      // The first play left a card and the next ones had nothing to add. Calling that
      // a flaky bug would later pass for a fix.
      if (failed < total && last.cards?.added.length && !deletesCard(scenario)) {
        last = { ...last, outcome: 'leftover' };
        tries.push(`leftover: после первого прохода остались ${last.cards.added.slice(0, 5).join(', ')}`);
        continue;
      }
      saveEnvironment(dataDir, issue, last.env);
      return done(failed === total ? 'reproduced' : 'flaky', { why: a.why ?? '', repro: { failed, total }, expect: scenario.check.expect, actual: last.actual });
    }
    if (final && last?.outcome === 'passed') {
      const end = await conclude(last.actual ?? '');
      if (end) return end;
      rounds += 1;
      continue;
    }
    if (final) break;
    scenario = { ...(a.dismiss ? { dismiss: a.dismiss } : {}), steps: a.steps, check: a.check };
    const bad = validateScenario(scenario, baseUrl, accountsOf(persona));
    if (bad.length) last = { outcome: 'invalid', error: bad.join('; ') };
    else {
      writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify(scenario, null, 2));
      last = await play(scenario, dir);
      played = { scenario, last };
      log(`repro #${issue}: round ${round}, ${last.outcome}${last.error ? `, ${last.error.slice(0, 120)}` : ''}`);
      if (last.outcome === 'blocked') return done('broken', { why: last.error });
    }
    note(last);
  }
  if (last?.outcome === 'leftover') return done('account-changed', { why: `Первый проход показал проблему, но оставил в аккаунте карточки: ${last.cards.added.slice(0, 5).join(', ')}.` });
  return done('broken', { why: last?.error ?? last?.actual ?? 'не получилось за отведённые попытки' });
}

/** The part of the issue body about the replay. */
export function reproSection(state, scenario) {
  const head = {
    reproduced: `**Повтор без ИИ:** баг повторился ${state.repro?.failed} из ${state.repro?.total} раз.`,
    flaky: `**Повтор без ИИ:** баг повторился ${state.repro?.failed} из ${state.repro?.total} раз, он плавающий.`,
    'not-reproduced': `**Повтор без ИИ:** баг не повторился${state.paced ? ', в том числе с паузами между действиями, как в прогоне' : ''}. ${state.why ?? ''}`.trim(),
    'account-changed': `**Повтор без ИИ:** повторить нельзя, тестовый аккаунт уже изменён прошлым прогоном. Исправлен ли баг, отсюда не видно, проверять надо руками. ${state.why ?? ''}`.trim(),
  }[state.status];
  // What could not be scripted is the runner's business, not the reader's.
  if (!head) return null;
  const lines = [MARK, head];
  if (scenario && isUsable(state)) {
    lines.push('', 'Короткие шаги:', ...scenario.steps.map((s, i) => `${i + 1}. ${describeStep(s)}`), '', `Проверка: ${state.expect}. Сейчас: ${state.actual}`);
    lines.push('', 'Когда задача перейдёт в «On test» или закроется, раннер проиграет эти шаги на новой сборке и напишет сюда итог.');
  }
  return lines.join('\n');
}

/** Adds the replay to the issue body, replacing an earlier one. */
export async function publishRepro({ gh, state, scenario, secrets = [] }) {
  const section = reproSection(state, scenario);
  if (!section) return false;
  const fresh = await gh.getIssue(state.issue);
  const body = (fresh.body ?? '').split(MARK)[0].trimEnd();
  await gh.updateIssue(state.issue, { body: `${body}\n\n${scrub(section, secrets)}` });
  return true;
}

/** How many clean passes say "fixed" with 95% confidence for a bug seen failed/total times. */
export function passesNeeded(state) {
  const { failed = 1, total = 1 } = state.repro ?? {};
  if (failed >= total) return 2;
  return Math.min(8, Math.max(2, Math.ceil(Math.log(0.05) / Math.log(1 - failed / total))));
}

/**
 * Is it time to check the fix? `fixedSince` is when the runner first saw the
 * issue as fixed. A failed check is repeated on a new build or a day later.
 */
export function isDue(state, { build, now = Date.now() }) {
  if (!isUsable(state) || !state.fixedSince || state.verified || state.unproven) return false;
  const last = state.checks.filter((c) => c.at >= state.fixedSince).at(-1);
  if (!last) return now - Date.parse(state.fixedSince) >= GRACE_MS || Boolean(build?.at && build.at > state.fixedSince);
  if (build?.sha && last.build !== build.sha) return true;
  return now - Date.parse(last.at) >= RETRY_MS;
}

/** Marks which issues are fixed, by board column and issue state. A reopened issue starts over. */
export async function refreshFixed({ dataDir, gh, states, now = Date.now(), log = () => {} }) {
  const columns = await fetchColumns(gh).catch((e) => void log(`replay: board not read, ${e.message}`));
  for (const s of states) {
    const i = await gh.getIssue(s.issue).catch(() => null);
    if (!i) continue;
    // Without the board an open issue stays what it was: a failed request is not a reopened bug.
    if (!columns && i.state !== 'closed') continue;
    const dropped = i.state === 'closed' && ['not_planned', 'duplicate'].includes(i.state_reason);
    const fixed = !dropped && (i.state === 'closed' || FIXED_COLUMNS.includes(columns.get(s.issue)));
    const before = JSON.stringify([s.fixedSince, s.verified, s.unproven, s.title]);
    if (fixed && !s.fixedSince) s.fixedSince = new Date(now).toISOString();
    if (!fixed && s.fixedSince) {
      s.fixedSince = null;
      s.verified = null;
      s.unproven = null;
    }
    s.title = i.title;
    if (JSON.stringify([s.fixedSince, s.verified, s.unproven, s.title]) !== before) save(dataDir, s);
  }
}

/** Plays a scenario until it fails once or passes often enough. */
async function checkOnce({ state, scenario, play, dir }) {
  const need = passesNeeded(state);
  let passed = 0;
  let r = null;
  while (passed < need) {
    r = await playTwice(play, scenario, dir);
    if (r.outcome !== 'passed') return { ...r, passed, need };
    passed += 1;
  }
  return { ...r, passed, need };
}

const COMMENT = {
  passed: (c, s) => `Повтор бага на сборке ${buildLabel({ sha: c.build })}: баг не виден, проверка прошла ${c.passed} из ${c.need} раз${c.rewritten ? '. Шаги пришлось обновить под новый интерфейс, проверка осталась прежней' : ''}.\n\nПроверка: ${s.expect}. Соседние экраны этот повтор не смотрит.${c.envUnknown ? ' Окружение раннера при записи сценария не сохранено, поэтому шрифты и браузер сравнить не с чем.' : ''}`,
  'env-changed': (c, s) => `Повтор бага на сборке ${buildLabel({ sha: c.build })}: баг не виден, но исправлен ли он, отсюда не видно. С тех пор как раннер видел этот баг, на раннере поменялось окружение: ${c.environment}. Баг мог пропасть из-за этого, проверить надо руками.\n\nПроверка: ${s.expect}.`,
  failed: (c, s) => `Повтор бага на сборке ${buildLabel({ sha: c.build })}: баг всё ещё виден.\n\nДолжно быть: ${s.expect}. Увидели: ${c.actual ?? 'проверка не выполнилась'}.`,
  broken: (c) => c.checkError ? `Повтор бага на сборке ${buildLabel({ sha: c.build })}: шаги прошли, но сама проверка не сработала (${c.error}). Виден ли баг, отсюда не понять, исправление надо проверить руками.` : `Повтор бага на сборке ${buildLabel({ sha: c.build })} не дошёл до проверки: ${c.error ?? 'шаг не получился'}. Интерфейс на этом пути поменялся, исправление надо проверить руками.`,
};

/**
 * Checks fixes without a model. `mode`:
 *   fixes    issues that reached "On test" or were closed and were not checked yet
 *   release  bugs already proved fixed, to catch one that came back
 * Only when a step no longer works does a model rewrite the steps, and only if
 * `mayAsk` allows it. Returns one entry per scenario played. `defer`, a set of
 * issue numbers, is for a time when no model can be asked but soon will be:
 * a scenario that needs one goes into the set, untold, and is left out while it is there.
 */
export async function checkFixes({ dataDir, gh, build, personas, play, baseUrl, secrets = [], mode = 'fixes', limit = 10, only = null, mayAsk = async () => false, ask = askWriter, now = Date.now(), log = () => {}, quiet = false, defer = null }) {
  const usable = listRepros(dataDir).filter(isUsable);
  let todo;
  if (only) todo = usable.filter((s) => only.includes(s.issue));
  else if (mode === 'release') todo = usable.filter((s) => s.verified);
  else {
    if (!usable.length || !gh?.configured) return [];
    // The proved ones too: a reopened issue has to lose its proof.
    await refreshFixed({ dataDir, gh, states: usable, now, log });
    todo = usable.filter((s) => isDue(s, { build, now }));
  }
  if (defer) todo = todo.filter((s) => !defer.has(s.issue));
  const out = [];
  for (const state of todo.slice(0, limit)) {
    const persona = personas.find((p) => p.id === state.persona);
    let scenario = loadScenario(dataDir, state.issue);
    if (!persona || !scenario) continue;
    const dir = dirOf(dataDir, state.issue);
    const run = (s, d) => play(s, d, persona, { since: runStart(state.run) });
    let r = await checkOnce({ state, scenario, play: run, dir });
    let rewritten = false;
    if (r.outcome === 'broken' && defer) {
      defer.add(state.issue);
      log(`replay #${state.issue}: broken, waits for a model, ${(r.error ?? '').slice(0, 120)}`);
      continue;
    }
    if (r.outcome === 'broken' && (await mayAsk())) {
      const a = await ask(
        { issue: state.issue, title: state.title, finding: { id: state.finding, observed: state.observed, expected: state.expect }, persona, report: null, rel: state.run, dir: `repro/${state.issue}`, scenario, last: r, repair: true },
        { dataDir, round: 'repair' },
      );
      // The check stays what it was when it caught the bug; only the way to it may change.
      const next = a.steps ? { ...(a.dismiss ?? scenario.dismiss ? { dismiss: a.dismiss ?? scenario.dismiss } : {}), steps: a.steps, check: { ...scenario.check } } : null;
      if (next && !validateScenario(next, baseUrl, accountsOf(persona)).length) {
        const again = await checkOnce({ state, scenario: next, play: run, dir });
        if (again.outcome === 'passed' || again.outcome === 'failed') {
          r = again;
          scenario = next;
          rewritten = true;
          writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify(next, null, 2));
        }
      }
    }
    // Green on other fonts or another browser is not a fix (#947).
    const env = loadEnvironment(dataDir, state.issue);
    const environment = r.outcome === 'passed' ? environmentChange(env, r.env) : null;
    const outcome = environment ? 'env-changed' : r.outcome;
    const check = {
      at: new Date(now).toISOString(),
      build: build?.sha ?? null,
      mode,
      outcome,
      passed: r.passed,
      need: r.need,
      actual: r.actual ?? null,
      error: r.error ?? null,
      ...(rewritten ? { rewritten } : {}),
      ...(r.checkError ? { checkError: true } : {}),
      ...(environment ? { environment } : {}),
      ...(outcome === 'passed' && !env ? { envUnknown: true } : {}),
    };
    // A check from before the issue was reopened is about an earlier fix.
    const before = state.checks.filter((c) => !state.fixedSince || c.at >= state.fixedSince).at(-1);
    state.checks = [...state.checks, check].slice(-20);
    if (outcome === 'passed') state.verified = { at: check.at, build: check.build };
    // A later build cannot prove it either: here the bug may be invisible even without a fix.
    if (outcome === 'env-changed' && !state.verified) state.unproven = { at: check.at, build: check.build };
    if (outcome === 'failed') {
      if (state.verified) Object.assign(state, { verified: null, returned: check.at });
      state.unproven = null;
      saveEnvironment(dataDir, state.issue, r.env);
    }
    save(dataDir, state);
    log(`replay #${state.issue}: ${outcome}${outcome === 'passed' ? ` ${r.passed}/${r.need}` : `, ${(environment ?? r.error ?? r.actual ?? '').slice(0, 120)}`}`);
    // A site that did not answer says nothing about the fix, and the same news is told once.
    const news = outcome !== 'blocked' && !(mode === 'release' && outcome === 'passed') && (before?.outcome !== outcome || (mode === 'release' && outcome !== 'env-changed'));
    if (news && !quiet && gh?.configured) await gh.comment(state.issue, scrub(COMMENT[outcome](check, state), secrets)).catch((e) => log(`replay #${state.issue}: comment failed, ${e.message}`));
    out.push({ issue: state.issue, title: state.title, ...check, news });
  }
  return out;
}

/** Telegram lines about replays. */
export function describeChecks(results, { repo = process.env.QA_AGENTS_GITHUB_REPO, release = false } = {}) {
  if (!results?.length) return [];
  const link = (n) => (repo ? `\n  https://github.com/${repo}/issues/${n}` : '');
  const name = (r) => `#${r.issue}${r.title ? ` ${r.title.replace(/^QA-агент:\s*/, '')}` : ''}`;
  const lines = [];
  const other = results.filter((r) => r.outcome === 'env-changed').length;
  if (release) lines.push('', `Повтор исправленных багов: ${results.filter((r) => r.outcome === 'passed').length} из ${results.length} чисто${other ? `, ещё ${other} не видно, но у раннера поменялись шрифты или браузер` : ''}`);
  const shown = results.filter((r) => r.news);
  if (!release && shown.length) lines.push('', 'Проверка исправлений без ИИ:');
  for (const r of shown) {
    if (r.outcome === 'passed') lines.push(`• исправлено: ${name(r)}${r.envUnknown ? ' (шрифты и браузер сравнить не с чем)' : ''}`);
    if (r.outcome === 'env-changed') lines.push(`• баг не виден, но у раннера поменялось окружение (${r.environment}), нужен человек: ${name(r)}${link(r.issue)}`);
    if (r.outcome === 'failed') lines.push(`• ${release ? 'вернулось' : 'всё ещё видно'}: ${name(r)}${link(r.issue)}`);
    if (r.outcome === 'broken') lines.push(`• ${r.checkError ? 'проверка не сработала' : 'повтор не дошёл до проверки'}, нужен человек: ${name(r)}${link(r.issue)}`);
  }
  return lines;
}

/** Telegram lines about the scenarios written for new issues. */
export function describeRepros(states) {
  if (!states?.length) return [];
  return ['', 'Повтор новых багов без ИИ:', ...states.map((s) => `• #${s.issue}: ${STATUS[s.status]}${s.repro ? ` (${s.repro.failed} из ${s.repro.total})` : ''}`)];
}
