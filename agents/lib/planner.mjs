// Diff mode (#747): after a deploy to test, one Claude call reads the commits
// and the diff and decides whether a user can see the change, which personas
// fit it, and where they should go first. The personas keep their own goals;
// the focus only says which part of the app to visit on the way.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MODELS, runClaude } from './claude.mjs';
import { isAppPersona } from './personas.mjs';

const PLAN_START = '<<<PLAN';
const PLAN_END = 'PLAN>>>';

/**
 * Reads every job in the queue: several deploys in a row become one run over
 * all their commits. Jobs stay on disk until `dropJobs` after the run, so a
 * crash loses nothing and a deploy that arrives meanwhile waits for the next round.
 */
export function readQueue(queueDir) {
  if (!existsSync(queueDir)) return [];
  return readdirSync(queueDir)
    .filter((f) => f.endsWith('.txt') && !f.startsWith('release-'))
    .sort()
    .map((f) => ({ file: f, sha: f.match(/-([0-9a-f]+)\.txt$/)?.[1] ?? '?', text: readFileSync(path.join(queueDir, f), 'utf8') }));
}

/**
 * Release PRs (dev -> master), queued by enqueue.sh as release-<time>-pr<N>-<sha>.txt.
 * Only the newest job per PR matters: a later push to the PR replaces the earlier run.
 */
export function readReleases(queueDir) {
  if (!existsSync(queueDir)) return [];
  const jobs = readdirSync(queueDir)
    .filter((f) => /^release-.*-pr\d+-[0-9a-f]+\.txt$/.test(f))
    .sort()
    .map((f) => {
      const [, pr, sha] = f.match(/-pr(\d+)-([0-9a-f]+)\.txt$/);
      return { file: f, pr: Number(pr), sha, text: readFileSync(path.join(queueDir, f), 'utf8') };
    });
  const newest = new Map(jobs.map((j) => [j.pr, j]));
  return jobs.map((j) => ({ ...j, superseded: newest.get(j.pr) !== j }));
}

/**
 * Small jobs of the runner itself: task-<time>-<kind>[-<issue>].json. The name
 * says everything, so cron and the page's API can put one with a plain write.
 *   selfcheck  planted errors for one persona
 *   missed     why people's bugs were not found by the personas
 *   repro      write the replay of one issue
 */
export const TASKS = ['repro', 'missed', 'selfcheck'];

export function readTasks(queueDir) {
  if (!existsSync(queueDir)) return [];
  return readdirSync(queueDir)
    .sort()
    .flatMap((f) => {
      const m = f.match(/^task-[0-9A-Za-z]+-([a-z]+)(?:-(\d+))?\.json$/);
      return m && TASKS.includes(m[1]) ? [{ file: f, kind: m[1], issue: m[2] ? Number(m[2]) : null }] : [];
    });
}

export function enqueueTask(queueDir, kind, issue = null) {
  mkdirSync(queueDir, { recursive: true });
  const name = `task-${new Date().toISOString().replace(/[-:.]/g, '')}-${kind}${issue ? `-${issue}` : ''}.json`;
  writeFileSync(path.join(queueDir, name), '{}');
  return name;
}

export function dropJobs(queueDir, jobs) {
  for (const j of jobs) rmSync(path.join(queueDir, j.file), { force: true });
}

/** A job is taken this many times before it is set aside. */
export const MAX_ATTEMPTS = 3;
const attemptsFile = (queueDir) => `${queueDir}-attempts.json`;
const failedDir = (queueDir) => `${queueDir}-failed`;

function readAttempts(queueDir) {
  try {
    return JSON.parse(readFileSync(attemptsFile(queueDir), 'utf8')) ?? {};
  } catch {
    return {};
  }
}

/**
 * Counts one more attempt at these jobs and returns `{ run, parked }`. A job that was taken
 * MAX_ATTEMPTS times and is still in the queue moves to `<queue>-failed`, so it no longer stops
 * the jobs behind it: in November 2026 one long diff crashed the worker 1263 times in 13 days.
 * The count is written before the work, because a killed process cannot write it afterwards.
 */
export function takeJobs(queueDir, jobs) {
  const old = readAttempts(queueDir);
  const run = [];
  const parked = [];
  for (const j of jobs) {
    if ((old[j.file]?.n ?? 0) < MAX_ATTEMPTS) {
      run.push(j);
      continue;
    }
    mkdirSync(failedDir(queueDir), { recursive: true });
    renameSync(path.join(queueDir, j.file), path.join(failedDir(queueDir), j.file));
    parked.push({ file: j.file, error: old[j.file].error ?? null });
  }
  const taken = new Set(run.map((j) => j.file));
  // Jobs that left the queue leave the file too.
  const next = {};
  for (const f of new Set([...Object.keys(old), ...taken])) {
    if (!existsSync(path.join(queueDir, f))) continue;
    next[f] = { ...old[f], n: (old[f]?.n ?? 0) + (taken.has(f) ? 1 : 0) };
  }
  writeFileSync(attemptsFile(queueDir), JSON.stringify(next));
  return { run, parked };
}

/** Keeps the error that stopped the worker, for the message about a job set aside. */
export function noteFailure(queueDir, files, message) {
  const all = readAttempts(queueDir);
  for (const f of files) if (all[f]) all[f].error = String(message).slice(0, 200);
  writeFileSync(attemptsFile(queueDir), JSON.stringify(all));
}

/** Keeps the combined diff within what one prompt should carry. */
export function combineJobs(jobs, maxChars = 120_000) {
  const parts = jobs.map((j) => `# Деплой ${j.sha}\n\n${j.text.trim()}`);
  let text = parts.join('\n\n');
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}\n\n[дифф обрезан, всего ${text.length} символов]`;
  return { shas: jobs.map((j) => j.sha), text };
}

export function buildPlannerPrompt({ diff, personas, maxPersonas }) {
  const list = personas
    .map((p) => `- ${p.id}${isAppPersona(p) ? ' [приложение iPhone]' : ''}: ${p.name}. ${p.device}, ${p.locale}, тема ${p.colorScheme ?? 'light'}. ${p.body.split('\n').find((l) => l.trim()) ?? ''}`)
    .join('\n');
  return `Ты планируешь проверку приложения MemDecks после деплоя на тестовый стенд. Приложение учит словам через колоды карточек и игры. Вкладки: Игры, Коллекция, Колоды, Переводчик, Профиль. Игры открываются во фрейме с отдельных адресов. Есть онбординг для гостя и вход по почте.

Ниже коммиты и дифф этого деплоя. Реши три вещи.

1. Видно ли изменение пользователю сайта или приложения для iPhone (\`translator/native/\`). Если поменялись только тесты, документация, скрипты, CI, серверная логика без влияния на ответы или данные контента, которых нет в интерфейсе, ставь "ui": false.
2. Куда пользователю идти, чтобы встретить изменение. Пиши словами интерфейса: вкладка, экран, действие. Не пиши имена файлов и функций. Если изменение задевает соседние экраны (общий компонент, стили, перевод интерфейса, данные), назови и их: ошибки чаще всего живут на стыках.
3. Каких персонажей пустить, не больше ${maxPersonas}. Выбирай тех, чьё устройство, язык и тема лучше всего показывают изменение. Персонаж с пометкой [приложение iPhone] видит не сайт, а приложение: бери его, если поменялись \`translator/native/\`, \`translator/core/\` или \`word-quiz-game/core/\`. Если поменялось только \`translator/native/\`, сайт остался прежним и остальные персонажи не нужны. Можно только из списка:

${list}

Ответь коротко по-русски и в конце выведи ровно один JSON между строками ${PLAN_START} и ${PLAN_END}:

${PLAN_START}
{
  "ui": true,
  "summary": "одно предложение: что поменялось для пользователя",
  "focus": [
    { "area": "Коллекция → карточка слова", "how": "открыть любую карточку и перевернуть", "why": "поменялась вёрстка обратной стороны" }
  ],
  "personas": ["novice-ru-phone"],
  "reason": "почему эти персонажи"
}
${PLAN_END}

Коммиты и дифф:

${diff}`;
}

export function extractPlan(text) {
  const start = text.lastIndexOf(PLAN_START);
  const end = text.lastIndexOf(PLAN_END);
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(text.slice(start + PLAN_START.length, end).trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch {
    return null;
  }
}

/** Runs the planner. Returns the plan with only known, runnable persona ids kept. */
export async function planDeploy({ diff, personas, maxPersonas = 2, logFile }) {
  const r = await runClaude({
    prompt: buildPlannerPrompt({ diff, personas, maxPersonas }),
    model: MODELS.planner,
    cwd: process.cwd(),
    logFile,
    timeoutMs: 10 * 60 * 1000,
    args: ['--tools', '', '--strict-mcp-config', '--max-turns', '3'],
  });
  const plan = extractPlan(r.text);
  if (!plan) return { error: (r.text || r.stderr).slice(0, 400) };
  const ids = new Set(personas.map((p) => p.id));
  plan.personas = (plan.personas ?? []).filter((id) => ids.has(id)).slice(0, maxPersonas);
  if (plan.ui && !plan.personas.length) plan.personas = [personas[0].id];
  return plan;
}

/** The section the persona prompt gets in diff mode. */
export function describeFocus(plan) {
  if (!plan?.focus?.length) return '';
  const items = plan.focus.map((f) => `- ${f.area}: ${f.how}. ${f.why ? `Что поменялось: ${f.why}.` : ''}`).join('\n');
  return `# Что поменялось в этом деплое

${plan.summary ?? ''}

Сходи в эти места по ходу своих целей, лучше в первой половине прогона. Смотри и на соседние экраны: стыки ломаются чаще всего. Свою роль не бросай: заходи туда так, как зашёл бы этот человек.

${items}`;
}

/**
 * Manual runs from the page: queue/manual-<time>.json with the persona ids.
 * They share the queue with deploys so one worker and one lock serve both.
 */
export function enqueueManual(queueDir, personaIds) {
  mkdirSync(queueDir, { recursive: true });
  const name = `manual-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  writeFileSync(path.join(queueDir, `${name}.part`), JSON.stringify({ personas: personaIds, at: new Date().toISOString() }));
  renameSync(path.join(queueDir, `${name}.part`), path.join(queueDir, name));
  return name;
}

export function readManual(queueDir) {
  if (!existsSync(queueDir)) return [];
  return readdirSync(queueDir)
    .filter((f) => /^manual-.*\.json$/.test(f))
    .sort()
    .flatMap((f) => {
      try {
        return [{ file: f, ...JSON.parse(readFileSync(path.join(queueDir, f), 'utf8')) }];
      } catch {
        rmSync(path.join(queueDir, f), { force: true });
        return [];
      }
    });
}
