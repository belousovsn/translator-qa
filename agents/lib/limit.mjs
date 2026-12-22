// Waiting for the subscription's usage window (#747). The wait may take hours
// and holds the run lock, so the work that needs no model goes on inside it.

import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { decide } from './claude.mjs';

/** Longest wait inside one run; a later reset is a skip. */
export const MAX_WAIT_MS = 6 * 3600_000;
/** How often the wait looks for work without a model; the same as cron. */
export const POLL_MS = 15 * 60_000;

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Waits until the window has room. `idle` runs at the start of the wait and
 * every POLL_MS of it. Returns the last decision: run, or skip when the reset
 * is too far away.
 */
export async function waitForLimit({ probe, idle = async () => {}, onWait = () => {}, log = () => {}, sleep = realSleep, now = Date.now }) {
  const started = now();
  for (;;) {
    const d = decide(await probe(), { now: now() / 1000 });
    log('limit:', d.action, d.reason);
    if (d.action !== 'wait') return { ...d, waitedMin: Math.round((now() - started) / 60_000) };
    const until = Math.max(d.until * 1000, now() + 60_000);
    if (until - started > MAX_WAIT_MS) return { action: 'skip', reason: 'ждём дольше 6 часов', until: d.until };
    log(`waiting ${Math.round((until - now()) / 60_000)} min for the window to reset`);
    while (now() < until) {
      await idle().catch((e) => log(`while waiting: ${e.message}`));
      const left = until - now();
      if (left <= 0) break;
      // After `idle`, which shows its own status on the page.
      onWait(d);
      await sleep(Math.min(left, POLL_MS));
    }
  }
}

const holdFile = (dataDir) => path.join(dataDir, 'limit.json');

/**
 * Queued tasks that met a spent limit stay in the queue. Until the reset the
 * worker, started by cron every 15 minutes, must not pay for a probe each
 * time. The hold is never longer than MAX_WAIT_MS: a limit may be lifted early.
 */
export function holdTasks(dataDir, d, now = Date.now()) {
  if (!d.until) return;
  writeFileSync(holdFile(dataDir), JSON.stringify({ until: Math.min(d.until * 1000, now + MAX_WAIT_MS), reason: d.reason }));
}

/** The hold that is still in force, or null. */
export function tasksHeld(dataDir, now = Date.now()) {
  try {
    const h = JSON.parse(readFileSync(holdFile(dataDir), 'utf8'));
    return h.until > now ? h : null;
  } catch {
    return null;
  }
}

export const releaseTasks = (dataDir) => rmSync(holdFile(dataDir), { force: true });
