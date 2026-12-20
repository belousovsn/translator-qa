// Where the personas have been (#747). Runs are pruned after two, so every
// finished run leaves one line in history.jsonl: goals, pages, findings by
// verdict. From it come the coverage table, the choice of the next goals (the
// longest unvisited first) and the count of false findings.

import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pageNames, visitedUrls } from './evidence.mjs';
import { isShown, mergeFindings } from './verify.mjs';

const FILE = (dataDir) => path.join(dataDir, 'history.jsonl');

/** One line about one run. `goals` pairs the drawn goals with the persona's own verdict on them. */
export function historyEntry({ persona, meta, report, verify, pages = [] }) {
  const said = report?.goals ?? [];
  const goals = (meta.goals ?? []).map((text, i) => ({
    text,
    // The persona retells goals in its own words; only the order ties them to the pool.
    reached: said.length === meta.goals.length ? Boolean(said[i].reached) : null,
  }));
  const verdicts = {};
  for (const f of report ? mergeFindings(report, verify) : []) verdicts[f.verdict ?? 'unchecked'] = (verdicts[f.verdict ?? 'unchecked'] ?? 0) + 1;
  return {
    at: meta.startedAt,
    persona: persona.id,
    device: persona.device,
    locale: persona.locale,
    browser: meta.browser ?? 'chromium',
    build: meta.build?.sha ?? null,
    status: meta.status,
    goals,
    pages,
    verdicts,
    shown: report ? mergeFindings(report, verify).filter(isShown).length : 0,
  };
}

export function recordRun(dataDir, entry) {
  appendFileSync(FILE(dataDir), `${JSON.stringify(entry)}\n`);
}

const readJson = (f) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
};

/** The first start with this file: the kept runs become its first lines. */
export function backfill(dataDir, personas, baseUrl) {
  if (existsSync(FILE(dataDir))) return 0;
  const entries = [];
  for (const persona of personas) {
    const dir = path.join(dataDir, 'runs', persona.id);
    if (!existsSync(dir)) continue;
    for (const d of readdirSync(dir)) {
      const meta = readJson(path.join(dir, d, 'meta.json'));
      if (!meta) continue;
      entries.push(historyEntry({
        persona,
        meta,
        report: readJson(path.join(dir, d, 'report.json')),
        verify: readJson(path.join(dir, d, 'verify.json')),
        pages: pageNames(visitedUrls(path.join(dir, d, 'stream.jsonl')), baseUrl),
      }));
    }
  }
  entries.sort((a, b) => a.at.localeCompare(b.at));
  for (const e of entries) recordRun(dataDir, e);
  return entries.length;
}

export function readHistory(dataDir) {
  if (!existsSync(FILE(dataDir))) return [];
  return readFileSync(FILE(dataDir), 'utf8')
    .split('\n')
    .flatMap((l) => {
      try {
        return l.trim() ? [JSON.parse(l)] : [];
      } catch {
        return [];
      }
    });
}

/** Goal text → when this persona last had it, for pickGoals. A run without a report visited nothing. */
export function lastGoals(history, personaId) {
  const out = new Map();
  for (const e of history) {
    if (e.persona !== personaId || e.status !== 'ok') continue;
    for (const g of e.goals) if ((out.get(g.text) ?? '') < e.at) out.set(g.text, e.at);
  }
  return out;
}

/** Every goal of every persona with its last visit; never visited and oldest first. */
export function goalCoverage(history, personas, poolOf) {
  const rows = [];
  for (const p of personas) {
    const mine = history.filter((e) => e.persona === p.id && e.status === 'ok');
    for (const g of poolOf(p.body)?.items ?? []) {
      const visits = mine.filter((e) => e.goals.some((x) => x.text === g.text));
      const last = visits.at(-1) ?? null;
      rows.push({
        persona: p,
        goal: g.text,
        visits: visits.length,
        last: last?.at ?? null,
        reached: last?.goals.find((x) => x.text === g.text)?.reached ?? null,
      });
    }
  }
  return rows.sort((a, b) => (a.last ?? '').localeCompare(b.last ?? ''));
}

/** Pages and games with the last visit and the devices that were there. */
export function pageCoverage(history) {
  const rows = new Map();
  for (const e of history) {
    for (const page of e.pages ?? []) {
      const r = rows.get(page) ?? { page, visits: 0, last: '', who: new Set() };
      r.visits += 1;
      if (e.at > r.last) r.last = e.at;
      r.who.add(`${e.device}, ${e.locale}`);
      rows.set(page, r);
    }
  }
  return [...rows.values()].map((r) => ({ ...r, who: [...r.who].sort() })).sort((a, b) => a.last.localeCompare(b.last));
}

/** How often each persona was right, over the last `days`. */
export function quality(history, k, { days = 60, now = Date.now() } = {}) {
  const since = new Date(now - days * 86400_000).toISOString();
  const rows = new Map();
  for (const e of history) {
    if (e.at < since) continue;
    const r = rows.get(e.persona) ?? { persona: e.persona, runs: 0, shown: 0, dropped: 0, notBug: 0 };
    r.runs += 1;
    r.shown += e.shown ?? 0;
    r.dropped += (e.verdicts?.rejected ?? 0) + (e.verdicts?.unverifiable ?? 0);
    rows.set(e.persona, r);
  }
  for (const i of k.items) {
    const r = rows.get(i.source?.persona);
    if (r && i.kind === 'not-bug' && i.at >= since) r.notBug += 1;
  }
  return [...rows.values()];
}
