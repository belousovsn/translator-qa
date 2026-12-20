// Test accounts of the personas (#747): a snapshot of each account before the
// run, so a finding on a living account can be reproduced, and a disposable
// account for the novice, created through the admin API before the run and
// deleted after it.

import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const BASE = () => (process.env.TEST_BASE_URL ?? 'https://test.memdecks.com').replace(/\/$/, '');
const ADMIN_KEY = () => process.env.QA_AGENTS_ADMIN_API_KEY;

/** Label prefix of the disposable accounts; leftovers of a crashed run are found by it. */
export const FRESH_LABEL = 'qa-agents fresh';

export function readSecrets(file) {
  try {
    return Object.fromEntries(
      readFileSync(file, 'utf8')
        .split('\n')
        .filter((l) => l.includes('='))
        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
    );
  } catch {
    return {};
  }
}

let settings;
async function signIn(email, password) {
  settings ??= await (await fetch(`${BASE()}/api/settings`)).json();
  const res = await fetch(`${settings.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: settings.SUPABASE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const body = await res.json().catch(() => ({}));
  if (!body.access_token) throw new Error(`вход не удался: ${res.status} ${body.error_description ?? body.msg ?? ''}`.trim());
  return body;
}

/** What the app's Supabase client keeps in localStorage for a signed-in user. */
export async function browserSession(email, password) {
  const session = await signIn(email, password);
  return { key: `sb-${new URL(settings.SUPABASE_URL).host.split('.')[0]}-auth-token`, value: JSON.stringify(session) };
}

async function getJson(path, token) {
  const res = await fetch(`${BASE()}${path}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

/** Cards a person saves one by one. What came with a deck, a lesson or an import is never deleted here. */
const SAVED_BY_HAND = ['translator', 'pump'];
/** One card as "learned word → translation", the way the replay names it. */
export const cardName = (c) => `${c.target_word} → ${c.source_word}`;

/**
 * The cards of one test account, for a replay. Only a card saved by hand after
 * `since`, the start of the run that found the bug, can be deleted: it is that
 * run's own trace, and the account's older history stays.
 */
export async function openCards(email, password, since) {
  const token = (await signIn(email, password)).access_token;
  const from = Date.parse(since ?? '');
  const ours = (c) => SAVED_BY_HAND.includes(c.origin) && Date.parse(c.created_at) >= from;
  const list = async () => {
    const raw = await getJson('/api/cards', token);
    return Array.isArray(raw) ? raw : raw.cards ?? [];
  };
  return {
    list,
    leftovers: async () => (await list()).filter(ours),
    /** Deletes exact matches and returns how many; throws with `refused` when one of them is not ours. */
    async remove(word, translation) {
      const hits = (await list()).filter((c) => c.target_word === word && c.source_word === translation);
      const foreign = hits.find((c) => !ours(c));
      if (foreign) throw Object.assign(new Error(`карточка «${cardName(foreign)}» была в аккаунте до прогона или пришла из колоды, удалять её нельзя`), { refused: true });
      for (const c of hits) {
        const res = await fetch(`${BASE()}/api/cards/${c.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
        if (!res.ok && res.status !== 404) throw new Error(`карточка не удалена: ${res.status}`);
      }
      return hits.length;
    },
  };
}

/** Cards the persona and earlier replays left since the run, by account key. A failure gives an empty list. */
export async function leftoverCards(keys, secrets, since) {
  const out = [];
  for (const key of keys) {
    const cards = await openCards(secrets[`QA_${key}_EMAIL`], secrets[`QA_${key}_PASSWORD`], since)
      .then((a) => a.leftovers())
      .catch(() => []);
    out.push(...cards.map((c) => ({ account: `QA_${key}`, word: c.target_word, translation: c.source_word })));
  }
  return out;
}

/**
 * What one account holds before the run: languages, cards, progress, decks and
 * the last change to a card. The sign-in itself moves last_sign_in_at, so the
 * last activity is taken from the cards instead.
 */
export async function snapshotAccount(email, password) {
  const session = await signIn(email, password);
  const token = session.access_token;
  const meta = session.user?.user_metadata ?? {};
  const raw = await getJson('/api/cards', token);
  const cards = Array.isArray(raw) ? raw : raw.cards ?? [];
  const byLang = {};
  for (const c of cards) byLang[c.target_lang] = (byLang[c.target_lang] ?? 0) + 1;
  const decks = [...new Set(cards.filter((c) => /deck/.test(c.origin ?? '') && c.origin_ref).map((c) => c.origin_ref))];
  const packs = meta.main_language
    ? await getJson(`/api/library/subscriptions?targetLang=${encodeURIComponent(meta.main_language)}`, token)
        .then((p) => (Array.isArray(p) ? p.map((x) => x.slug ?? x.pack_slug ?? x.title).filter(Boolean) : []))
        .catch(() => null)
    : null;
  const last = cards.map((c) => c.updated_at ?? c.created_at).filter(Boolean).sort().pop() ?? null;
  return {
    baseLanguage: meta.base_language ?? null,
    studyLanguage: meta.main_language ?? null,
    uiLocale: meta.ui_locale ?? null,
    cards: cards.length,
    cardsByLanguage: byLang,
    withProgress: cards.filter((c) => (c.score ?? 0) > 0).length,
    learned: cards.filter((c) => c.hp && (c.score ?? 0) >= c.hp).length,
    decks,
    packs,
    lastCardChange: last,
    createdAt: session.user?.created_at ?? null,
  };
}

/** Snapshots every account a persona uses. A failure is recorded, never thrown. */
export async function snapshotAccounts(keys, secrets) {
  const out = {};
  for (const key of keys) {
    const email = secrets[`QA_${key}_EMAIL`];
    const password = secrets[`QA_${key}_PASSWORD`];
    try {
      if (!email || !password) throw new Error('нет почты или пароля');
      out[key] = await snapshotAccount(email, password);
    } catch (e) {
      out[key] = { error: e.message };
    }
  }
  return out;
}

const LANGS = (s) => [s.baseLanguage && `свой ${s.baseLanguage}`, s.studyLanguage && `изучает ${s.studyLanguage}`, s.uiLocale && `интерфейс ${s.uiLocale}`].filter(Boolean).join(', ');

/** One line per account, for the prompt, the page and the report. */
export function describeSnapshot(snapshot) {
  return Object.entries(snapshot ?? {}).map(([key, s]) => {
    if (s.error) return `${key}: снимок не снят, ${s.error}`;
    const langs = Object.entries(s.cardsByLanguage).map(([l, n]) => `${l} ${n}`).join(', ');
    const decks = s.decks.length ? `колоды: ${s.decks.join(', ')}` : 'колод нет';
    const packs = s.packs?.length ? `; наборы: ${s.packs.join(', ')}` : '';
    const last = s.lastCardChange ? `; последняя правка карточки ${s.lastCardChange.slice(0, 10)}` : '';
    return `${key}: ${LANGS(s) || 'языки не выбраны'}; карточек ${s.cards}${langs ? ` (${langs})` : ''}, с прогрессом ${s.withProgress}, выучено ${s.learned}; ${decks}${packs}${last}`;
  });
}

function admin() {
  const key = ADMIN_KEY();
  if (!key) throw new Error('нет QA_AGENTS_ADMIN_API_KEY');
  return async (method, path, body) => {
    const res = await fetch(`${BASE()}/api/admin${path}${path.includes('?') ? '&' : '?'}target=local`, {
      method,
      headers: { 'x-api-key': key, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`admin ${method} ${path}: ${res.status} ${data.error ?? ''}`.trim());
    return data;
  };
}

export const freshAvailable = () => Boolean(ADMIN_KEY());

/**
 * Creates the novice's account for one run and writes its secrets file, which
 * Playwright MCP reads by name. The file lives outside the served run folder.
 */
export async function createFreshAccount(personaId, secretsFile) {
  const call = admin();
  const { user } = await call('POST', '/test-users', { kind: 'confirmed', label: `${FRESH_LABEL} ${personaId} ${new Date().toISOString()}` });
  if (!user?.id || !user.email || !user.password) throw new Error('admin API не вернул почту и пароль');
  writeFileSync(secretsFile, `QA_FRESH_EMAIL=${user.email}\nQA_FRESH_PASSWORD=${user.password}\n`, { mode: 0o600 });
  chmodSync(secretsFile, 0o600);
  return { id: user.id, email: user.email };
}

export async function deleteFreshAccount(id, secretsFile) {
  rmSync(secretsFile, { force: true });
  await admin()('DELETE', `/test-users/${encodeURIComponent(id)}?confirm=${encodeURIComponent(id)}`);
}

/** Deletes disposable accounts a crashed run left behind. Returns how many. */
export async function sweepFreshAccounts() {
  const call = admin();
  const { users = [] } = await call('GET', '/test-users');
  const stale = users.filter((u) => (u.label ?? '').startsWith(FRESH_LABEL));
  for (const u of stale) await call('DELETE', `/test-users/${encodeURIComponent(u.id)}?confirm=${encodeURIComponent(u.id)}`);
  return stale.length;
}
