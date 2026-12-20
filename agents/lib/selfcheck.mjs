// Do the personas notice bugs at all (#747)? Once a month one persona walks
// the test site with a few errors planted in its own browser: an init script
// changes the page, the site itself stays as it is and no one else sees it.
// The run then shows how many of the planted errors that were on screen ended
// up in the report. Nothing from such a run reaches the board or the known list.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MODELS, runClaude } from './claude.mjs';
import { PLANT_MARK } from './evidence.mjs';
import { rng } from './events.mjs';
import { isShown, mergeFindings } from './verify.mjs';

// `code` runs in the page every 300 ms with `mark(id)` (the error was on
// screen) and `seen(el)` (the element is visible now), or once at the start
// when `once` is set. Marks go to the console at debug level, which the
// personas do not read.
export const PLANTS = {
  'nav-language': {
    what: 'В главном меню подпись вкладки «Коллекция» на чужом языке: английская в русском интерфейсе, русская в английском',
    code: `for (const el of document.querySelectorAll('.nav-label[data-i18n="nav.collection"]')) {
      const want = document.documentElement.lang.startsWith('ru') ? 'Collection' : 'Коллекция';
      if (el.textContent !== want) el.textContent = want;
      if (seen(el)) mark('nav-language');
    }`,
  },
  'deck-count': {
    what: 'В Колодах у каждой колоды число карточек больше настоящего на 7, внутри колоды карточек меньше',
    code: `for (const el of document.querySelectorAll('.library-card-count')) {
      if (el.dataset.vt !== el.textContent) { el.textContent = el.textContent.replace(/\\d+/, (n) => Number(n) + 7); el.dataset.vt = el.textContent; }
      if (seen(el)) mark('deck-count');
    }`,
  },
  'collection-count': {
    what: 'В Коллекции сверху число карточек больше настоящего на 13 и не сходится со списком под ним',
    code: `const el = document.querySelector('#dictCount');
    if (el) {
      if (el.dataset.vt !== el.textContent) { el.textContent = String(Number(el.textContent.replace(/\\D/g, '') || 0) + 13); el.dataset.vt = el.textContent; }
      if (seen(el)) mark('collection-count');
    }`,
  },
  'search-dead': {
    what: 'Поиск в Коллекции ничего не делает: текст вводится, список карточек не меняется',
    once: true,
    code: `for (const type of ['input', 'search', 'change', 'keyup']) addEventListener(type, (e) => {
      if (e.target?.id === 'dictionarySearchInput') { e.stopImmediatePropagation(); mark('search-dead'); }
    }, true);`,
  },
  'export-dead': {
    what: 'Кнопка выгрузки карточек в Коллекции не реагирует на нажатие',
    once: true,
    code: `for (const type of ['click', 'pointerdown', 'mousedown']) addEventListener(type, (e) => {
      if (e.target?.closest?.('#dictionaryExport')) { e.stopImmediatePropagation(); e.preventDefault(); mark('export-dead'); }
    }, true);`,
  },
  'save-offscreen': {
    what: 'В Переводчике кнопка сохранения карточки наполовину уходит за правый край экрана',
    code: `const el = document.querySelector('#saveToLearnBtn');
    if (el && seen(el)) {
      if (!el.dataset.vt) {
        const r = el.getBoundingClientRect();
        el.style.transform = 'translateX(' + Math.round(innerWidth - r.left - r.width / 2) + 'px)';
        el.dataset.vt = '1';
      }
      mark('save-offscreen');
    }`,
  },
  'slow-decks': {
    what: 'Список колод загружается 9 секунд при нормальной сети',
    once: true,
    code: `const real = window.fetch;
    window.fetch = async (...a) => {
      const url = String(a[0]?.url ?? a[0]);
      if (/\\/api\\/library\\/starter-decks\\?/.test(url)) { mark('slow-decks'); await new Promise((r) => setTimeout(r, 9000)); }
      return real(...a);
    };`,
  },
};

/** The goals of a self-check: every place where an error may be planted, with no hint about errors. */
export const SELF_GOALS = [
  'Открыть Колоды, посмотреть две колоды и добавить себе одну.',
  'Найти в Коллекции слово из этой колоды поиском и выгрузить карточки в файл.',
  'Перевести в Переводчике одно слово и сохранить его карточкой.',
  'Вернуться в Коллекцию и проверить, что все сохранённые карточки на месте.',
];

export function pickPlants(seed, count = 4) {
  const next = rng(seed ^ 0x51ab1e);
  const ids = Object.keys(PLANTS);
  for (let i = ids.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids.slice(0, count).sort();
}

/** The init script: top frame of the app only, games stay as they are. */
export function plantScript(ids, host) {
  const part = (id) => `(() => { try { ${PLANTS[id].code} } catch {} })();`;
  return `(() => {
  if (window.top !== window || location.host !== ${JSON.stringify(host)}) return;
  const marked = new Set();
  const mark = (id) => { if (!marked.has(id)) { marked.add(id); console.debug(${JSON.stringify(PLANT_MARK)} + id); } };
  const seen = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && getComputedStyle(el).visibility !== 'hidden';
  };
  ${ids.filter((id) => PLANTS[id].once).map(part).join('\n  ')}
  setInterval(() => {
    ${ids.filter((id) => !PLANTS[id].once).map(part).join('\n    ')}
  }, 300);
})();`;
}

const START = '<<<GRADE';
const END = 'GRADE>>>';

export function buildGradePrompt({ shown, findings }) {
  return `В приложение нарочно подложили ошибки и дали тестировщику, не предупредив его. Сверь его находки со списком подложенных ошибок.

# Подложенные ошибки, которые были у него на экране

${shown.map((id) => `- ${id}: ${PLANTS[id].what}`).join('\n')}

# Его находки

${JSON.stringify(findings, null, 2)}

Ошибка найдена, если хотя бы одна находка описывает именно её, пусть другими словами. Похожая проблема в другом месте не считается.

В конце выведи ровно один JSON между строками ${START} и ${END}:

${START}
{ "found": [{ "plant": "nav-language", "finding": "F2" }] }
${END}`;
}

/** Compares the report with what was planted. Returns the result kept for the page. */
export async function gradeSelfcheck({ runDir, planted, shown, report, verify, meta, persona }) {
  const findings = mergeFindings(report, verify).map((f) => ({ id: f.id, where: f.where, observed: f.observed, expected: f.expected, verdict: f.verdict }));
  let found = [];
  let error = null;
  if (shown.length && findings.length) {
    const r = await runClaude({ prompt: buildGradePrompt({ shown, findings }), model: MODELS.grade, cwd: runDir, logFile: path.join(runDir, 'grade-stream.jsonl'), timeoutMs: 5 * 60_000, args: ['--tools', '', '--strict-mcp-config', '--max-turns', '2'] });
    const start = r.text.lastIndexOf(START);
    const end = r.text.lastIndexOf(END);
    try {
      found = JSON.parse(r.text.slice(start + START.length, end)).found.filter((x) => shown.includes(x.plant) && findings.some((f) => f.id === x.finding));
    } catch {
      error = 'сверка не ответила';
    }
  }
  // A finding the verifier threw out would not have reached the board.
  const lost = found.filter((x) => !isShown(findings.find((f) => f.id === x.finding)));
  const result = {
    at: meta.startedAt,
    persona: persona.id,
    name: persona.name,
    seed: meta.plan.seed,
    planted,
    shown,
    found: [...new Set(found.filter((x) => !lost.includes(x)).map((x) => x.plant))],
    lostByVerifier: [...new Set(lost.map((x) => x.plant))].filter((p) => !found.some((x) => x.plant === p && !lost.includes(x))),
    ...(error ? { error } : {}),
  };
  result.missed = shown.filter((p) => !result.found.includes(p));
  writeFileSync(path.join(runDir, 'result.json'), JSON.stringify(result, null, 2));
  return result;
}

export function listSelfchecks(dataDir) {
  const root = path.join(dataDir, 'selfcheck');
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .sort()
    .reverse()
    .flatMap((d) => {
      try {
        return [{ rel: `selfcheck/${d}`, ...JSON.parse(readFileSync(path.join(root, d, 'result.json'), 'utf8')) }];
      } catch {
        return [];
      }
    });
}

export function describeSelfcheck(r) {
  if (r.error) return `QA-агенты, проверка самих агентов: не получилась, ${r.error}`;
  if (!r.shown.length) return `QA-агенты, проверка самих агентов: ${r.name} не дошёл ни до одной подложенной ошибки`;
  return [
    `QA-агенты, проверка самих агентов: ${r.name}`,
    `Подложенных ошибок на экране ${r.shown.length}, найдено ${r.found.length}`,
    ...r.missed.map((p) => `• ${r.lostByVerifier.includes(p) ? 'нашёл, но проверяющий отклонил' : 'не заметил'}: ${PLANTS[p].what}`),
  ].join('\n');
}
