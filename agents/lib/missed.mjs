// Bugs the personas did not find (#747). Once a week the runner takes the bugs
// filed by people, compares them with what the personas do and where they have
// been, and says why each one was missed and what to change: a goal, a rule, a
// persona. It changes nothing itself; the proposals wait on the page.

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MODELS, runClaude } from './claude.mjs';
import { loadKnowledge } from './knowledge.mjs';
import { goalCoverage, pageCoverage } from './coverage.mjs';
import { goalPool } from './goals.mjs';

const FILE = (dataDir) => path.join(dataDir, 'missed.json');
const KEEP = 60;
const FIRST_DAYS = 30;

export const CAUSES = {
  'no-goal': 'никто туда не ходит',
  'no-setup': 'нет такого устройства, языка или аккаунта',
  'not-noticed': 'были там и не заметили',
  'out-of-reach': 'агенты такого увидеть не могут',
};

export function loadMissed(dataDir) {
  try {
    return JSON.parse(readFileSync(FILE(dataDir), 'utf8'));
  } catch {
    return { lastAt: null, items: [] };
  }
}

/** Bugs people filed since the last look. `own` are the numbers the personas filed: a title may have been edited since. */
export function pickMissed(issues, done, since, own = []) {
  const known = new Set([...done.map((i) => i.issue), ...own]);
  return issues.filter(
    (i) =>
      !i.pull_request &&
      !known.has(i.number) &&
      !/^QA-агент/i.test(i.title) &&
      i.created_at >= since &&
      (i.labels ?? []).some((l) => (typeof l === 'string' ? l : l.name) === 'bug') &&
      !['not_planned', 'duplicate'].includes(i.state_reason),
  );
}

const START = '<<<MISSED';
const END = 'MISSED>>>';

export function buildMissedPrompt({ issues, personas, rules, history }) {
  const people = personas.map((p) => `## ${p.id}: ${p.name}\n${p.device}, ${p.browser ?? 'chromium'}, ${p.locale}, аккаунт ${p.account}\n\n${p.body}`).join('\n\n');
  const goals = goalCoverage(history, personas, goalPool).map((r) => `- ${r.last?.slice(0, 10) ?? 'никогда'} · ${r.persona.id} · ${r.goal}`).join('\n');
  const pages = pageCoverage(history).map((r) => `- ${r.last.slice(0, 10)} · ${r.page} · ${r.who.join('; ')}`).join('\n');
  return `QA-агенты ходят по приложению MemDecks как пользователи. Ниже ошибки, которые нашли не они, а люди. Для каждой реши, почему агенты её не нашли и что поменять, чтобы такую ошибку они нашли сами.

# Ошибки

${issues.map((i) => `## #${i.number} ${i.title}\n${String(i.body ?? '').slice(0, 1500)}`).join('\n\n')}

# Персонажи и их цели

${people}

# Правила, по которым они судят

${rules}

# Когда были на целях

${goals || 'истории нет'}

# Когда были на страницах и в играх

${pages || 'истории нет'}

# Как отвечать

"cause": "no-goal" никто туда не ходит; "no-setup" нет нужного устройства, языка или аккаунта; "not-noticed" были там и не заметили; "out-of-reach" браузер такого не покажет (серверная ошибка без следа на экране, рассылка, админка).
"change": что именно поменять, одним предложением с готовым текстом: цель для персонажа, дополнение правила, новый персонаж. Для "out-of-reach" напиши, где такую ошибку ловить: тест API, тест сборки, мониторинг. Не предлагай цель, которая уже есть в списке.

В конце выведи ровно один JSON между строками ${START} и ${END}:

${START}
{ "items": [{ "issue": 950, "cause": "no-goal", "why": "одно предложение", "change": "guest-en-laptop, цель: «…»" }] }
${END}`;
}

export function extractMissed(text) {
  const start = text.lastIndexOf(START);
  const end = text.lastIndexOf(END);
  if (start < 0 || end < start) return null;
  try {
    const out = JSON.parse(text.slice(start + START.length, end));
    return Array.isArray(out.items) ? out.items : null;
  } catch {
    return null;
  }
}

/** The weekly look. Returns the new entries, or null when there was nothing to look at. */
export async function reviewMissed({ dataDir, gh, personas, rules, history, now = Date.now(), ask = runClaude }) {
  if (!gh.configured) return null;
  const state = loadMissed(dataDir);
  const own = loadKnowledge(dataDir).items.filter((i) => i.issue?.number).map((i) => i.issue.number);
  const since = state.lastAt ?? new Date(now - FIRST_DAYS * 86400_000).toISOString();
  const issues = pickMissed(await gh.listIssues(`state=all&labels=bug&since=${since}`), state.items, since, own).slice(0, 20);
  const next = { ...state, lastAt: new Date(now).toISOString() };
  if (!issues.length) {
    writeFileSync(FILE(dataDir), JSON.stringify(next, null, 2));
    return null;
  }
  const r = await ask({ prompt: buildMissedPrompt({ issues, personas, rules, history }), model: MODELS.missed, cwd: dataDir, logFile: path.join(dataDir, 'last-missed.jsonl'), timeoutMs: 15 * 60_000, args: ['--tools', '', '--strict-mcp-config', '--max-turns', '3'] });
  const answer = extractMissed(r.text ?? '');
  // Without an answer lastAt stays, so next week looks at the same bugs again.
  if (!answer) throw new Error(`разбор пропущенных не ответил: ${(r.text || r.stderr || '').slice(0, 200)}`);
  const items = answer
    .filter((a) => CAUSES[a.cause] && issues.some((i) => i.number === Number(a.issue)))
    .map((a) => {
      const i = issues.find((x) => x.number === Number(a.issue));
      return { issue: i.number, title: i.title, url: i.html_url, cause: a.cause, why: a.why ?? '', change: a.change ?? '', at: next.lastAt };
    });
  next.items = [...items, ...state.items].slice(0, KEEP);
  writeFileSync(FILE(dataDir), JSON.stringify(next, null, 2));
  return items;
}

export function describeMissed(items, pageUrl) {
  return [
    `QA-агенты: люди нашли ошибок, которые агенты пропустили: ${items.length}`,
    ...items.slice(0, 10).map((i) => `• #${i.issue} ${i.title}\n  ${CAUSES[i.cause]}. ${i.change}`),
    ...(pageUrl ? ['', `${pageUrl.replace(/\/?$/, '/')}#missed`] : []),
  ].join('\n');
}
