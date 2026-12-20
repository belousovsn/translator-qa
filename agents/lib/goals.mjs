// Goals of a run (#747). A persona file lists a pool of goals; a run takes a
// few of them by the seed, so the same person walks different parts of the
// app from run to run instead of the same three screens. A goal marked
// "(всегда)" is in every run, in its place in the list: signing in, for one.

import { rng } from './events.mjs';

const HEADING = /^\*\*Цели[^*]*\*\*\s*$/;
const ITEM = /^\d+\.\s+(.*)$/;
const ALWAYS = /\s*\(всегда\)\s*$/;

/** The goal pool of a persona body: the numbered list under the "**Цели…**" heading. */
export function goalPool(body) {
  const lines = body.split('\n');
  const start = lines.findIndex((l) => HEADING.test(l.trim()));
  if (start < 0) return null;
  let end = start + 1;
  const items = [];
  for (; end < lines.length; end += 1) {
    const m = lines[end].trim().match(ITEM);
    if (!m) {
      if (lines[end].trim() === '' && !items.length) continue;
      break;
    }
    items.push({ text: m[1].replace(ALWAYS, ''), always: ALWAYS.test(m[1]) });
  }
  return { start, end, items, lines };
}

/**
 * Picks the goals of one run: every "(всегда)" goal plus others, up to
 * `persona.goals` (default 3), in the order of the pool. The others go by
 * `last` (goal text → last visit): never visited first, then the oldest; the
 * seed settles ties. Without `last` the seed alone decides. Returns the persona
 * body with the list replaced by the picked goals.
 */
export function pickGoals(persona, seed, last = new Map()) {
  const pool = goalPool(persona.body);
  if (!pool) return { body: persona.body, goals: [] };
  const want = Number(persona.goals ?? 3);
  let picked = pool.items.map((g, i) => ({ ...g, i }));
  if (picked.length > want) {
    const next = rng((seed ^ 0x5bd1e995) >>> 0);
    const optional = picked.filter((g) => !g.always);
    for (let i = optional.length - 1; i > 0; i -= 1) {
      const j = Math.floor(next() * (i + 1));
      [optional[i], optional[j]] = [optional[j], optional[i]];
    }
    optional.sort((a, b) => (last.get(a.text) ?? '').localeCompare(last.get(b.text) ?? ''));
    const always = picked.filter((g) => g.always);
    picked = [...always, ...optional.slice(0, Math.max(0, want - always.length))].sort((a, b) => a.i - b.i);
  }
  const goals = picked.map((g) => g.text);
  const list = ['**Цели на сегодня.**', ...goals.map((g, i) => `${i + 1}. ${g}`)];
  const body = [...pool.lines.slice(0, pool.start), ...list, ...pool.lines.slice(pool.end)].join('\n').trim();
  return { body, goals };
}
