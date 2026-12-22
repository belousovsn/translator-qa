// Hard facts about a run that nobody has to remember to write down: which
// build the site ran, what the console and the network said, which pages and
// games were open, and the exact browser code behind every step. The persona's
// report is one model's account; these come from the trace and the tool log.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Build on the test site, written by enqueue.sh after every green deploy. */
export function readBuild(dataDir) {
  try {
    const b = JSON.parse(readFileSync(path.join(dataDir, 'build.json'), 'utf8'));
    return b.sha ? { sha: b.sha, at: b.at ?? null } : null;
  } catch {
    return null;
  }
}

export const buildLabel = (b) => (b?.sha ? b.sha.slice(0, 7) : 'неизвестна');

const jsonLines = function* (file) {
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    if (!raw.trim()) continue;
    try {
      yield JSON.parse(raw);
    } catch {}
  }
};

/** Prefix of the console marks a planted error leaves when it was on screen (selfcheck.mjs). */
export const PLANT_MARK = '[vt] mark ';

// A request aborted by leaving the page, or made while the network was off, has no status.
const isFailure = (status) => status >= 400;

/** Reads the raw trace files: failed requests, console errors, open documents, planted errors that fired. */
export function readTrace(tracesDir) {
  const errors = [];
  const documents = new Set();
  const plants = new Set();
  if (!existsSync(tracesDir)) return { errors, documents: [], plants: [] };
  for (const f of readdirSync(tracesDir)) {
    const file = path.join(tracesDir, f);
    if (f.endsWith('.network')) {
      for (const m of jsonLines(file)) {
        const s = m.snapshot;
        if (!s?.request) continue;
        if (s._resourceType === 'document' && /^https?:/.test(s.request.url)) documents.add(s.request.url);
        const status = s.response?.status ?? 0;
        if (isFailure(status)) errors.push({ at: s.startedDateTime, kind: 'сеть', text: `${status} ${s.request.method} ${cleanUrl(s.request.url)}` });
      }
    } else if (f.endsWith('.trace')) {
      let base = null;
      for (const m of jsonLines(file)) {
        if (m.type === 'context-options') base = m.wallTime - (m.monotonicTime ?? 0);
        if (m.type === 'console' && m.text?.startsWith(PLANT_MARK)) plants.add(m.text.slice(PLANT_MARK.length).trim());
        const pageError = m.type === 'event' && m.method === 'pageError' ? m.params?.error : null;
        const text = m.type === 'console' && m.messageType === 'error' ? m.text : pageError ? pageError.error?.message ?? pageError.value ?? 'ошибка страницы' : null;
        // The browser repeats every failed request in the console; the network line says more.
        if (!text || /^Failed to load resource: the server responded/.test(text)) continue;
        errors.push({ at: base != null && m.time != null ? new Date(base + m.time).toISOString() : null, kind: pageError ? 'страница' : 'консоль', text: clip(String(text).replace(/\s+/g, ' '), 400) });
      }
    }
  }
  errors.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return { errors, documents: [...documents], plants: [...plants] };
}

/** Query values may hold tokens; the address without them is enough to find the request. */
export function cleanUrl(url) {
  try {
    const u = new URL(url);
    const keys = [...u.searchParams.keys()];
    return `${u.origin}${u.pathname}${keys.length ? `?${keys.map((k) => `${k}=…`).join('&')}` : ''}`;
  } catch {
    return clip(url, 200);
  }
}

export function formatErrors(errors) {
  if (!errors.length) return 'Ошибок в консоли и неудачных запросов за прогон не было.\n';
  return `${errors.map((e) => `- ${e.at ?? '?'} · ${e.kind} · ${e.text}`).join('\n')}\n`;
}

export function writeErrors(runDir, errors) {
  writeFileSync(path.join(runDir, 'errors.md'), formatErrors(errors));
}

/** Page names for the coverage table: path plus the app's tab, or the host of a game. */
export function pageNames(documents, baseUrl) {
  const base = new URL(baseUrl).host;
  const out = new Set();
  for (const url of documents) {
    let u;
    try {
      u = new URL(url);
    } catch {
      continue;
    }
    if (u.host === base) out.add(u.searchParams.get('view') ? `${u.pathname}?view=${u.searchParams.get('view')}` : u.pathname);
    else if (u.host.endsWith('memdecks.com')) out.add(`игра ${u.host.replace(/^test\./, '').replace(/\.memdecks\.com$/, '')}`);
  }
  return [...out].sort();
}

/** Page addresses the app had without loading a document: its tabs change the URL in place. */
export function visitedUrls(streamFile) {
  const out = new Set();
  if (!existsSync(streamFile)) return [];
  for (const m of readFileSync(streamFile, 'utf8').matchAll(/Page URL: (https?:[^\s"\\]+)/g)) out.add(m[1]);
  return [...out];
}

/**
 * What the browser did, step by step, as Playwright code: the raw material of
 * a replay. Errors stay in, so the writer can tell a step that did not happen.
 * `start` and `end` are in ms; `pause` is the time since the action before,
 * the persona's thinking and looking included. All three are null in a log
 * without times.
 */
export function readActions(streamFile) {
  const actions = [];
  const calls = new Map();
  let n = 0;
  // The browser takes calls one by one: a call sent together with others starts when the one before it ends.
  let free = 0;
  const time = (m) => Date.parse(m.timestamp ?? '') || null;
  for (const m of jsonLines(streamFile)) {
    for (const c of m.message?.content ?? []) {
      if (m.type === 'assistant' && c.type === 'tool_use') {
        n += 1;
        calls.set(c.id, { n, name: c.name.replace(/^mcp__browser__browser_/, ''), input: c.input, sent: time(m) });
      }
      if (m.type !== 'user' || c?.type !== 'tool_result') continue;
      const call = calls.get(c.tool_use_id);
      const end = time(m);
      const start = call?.sent && end ? Math.min(end, Math.max(call.sent, free)) : null;
      if (end) free = end;
      if (!call || ['snapshot', 'take_screenshot', 'start_tracing', 'stop_tracing', 'console_messages', 'network_requests', 'network_request'].includes(call.name)) continue;
      const text = Array.isArray(c.content) ? c.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n') : String(c.content ?? '');
      const code = text.match(/### Ran Playwright code\s*\n```js\n([\s\S]*?)\n```/)?.[1];
      const error = text.match(/### Error\s*\n([\s\S]*?)(?:\n###|$)/)?.[1];
      const url = text.match(/Page URL: (\S+)/)?.[1];
      const snap = text.match(/\[Snapshot\]\(([^)]+)\)/)?.[1];
      const result = text.match(/### Result\s*\n([\s\S]*?)(?:\n###|$)/)?.[1]?.trim();
      const before = actions.at(-1)?.end;
      const pause = start != null && before != null ? start - before : null;
      const lines = [];
      lines.push(`#${call.n} ${pause != null ? `[пауза ${(pause / 1000).toFixed(1)} с] ` : ''}${code ? clip(code, 1500) : `${call.name} ${clip(JSON.stringify(call.input), 600)}`}`);
      if (error) lines.push(`   не вышло: ${clip(error.trim().replace(/\s+/g, ' '), 300)}`);
      if (result && call.name !== 'navigate') lines.push(`   ответ: ${clip(result.replace(/\s+/g, ' '), 300)}`);
      if (url) lines.push(`   страница: ${url}${snap ? `, снимок ${snap}` : ''}`);
      actions.push({ n: call.n, start, end: start != null ? end : null, pause, text: lines.join('\n') });
    }
  }
  return actions;
}

/** The same as the text of steps.md, which the writer of a scenario reads. */
export const buildSteps = (actions) => actions.map((a) => a.text).join('\n');
