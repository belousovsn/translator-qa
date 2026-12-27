import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import WebSocket from 'ws'
import { ADMIN_API_KEY, TEST_BASE_URL } from '../../src/config.js'
import { WORDS } from './words.js'

// Node < 22 has no global WebSocket (needed by @supabase/realtime-js).
const realtimeTransport = WebSocket as unknown as typeof globalThis.WebSocket
const PICTURE = `${TEST_BASE_URL.replace(/\/$/, '')}/assets/games/word-quiz.svg`
const LABEL = 'qa invariants'
const BASE = TEST_BASE_URL.replace(/\/$/, '')

/** A card as `/api/cards` returns it, the fields the checks read. */
export type SeedCard = { id: string; target_word: string; source_word: string; transliteration?: string | null }

export type SeedAccount = {
    base: string
    study: string
    cards: SeedCard[]
    /** The words come from public decks, so the site knows them. */
    fromDecks: boolean
    storage: { key: string; value: string }
    remove: () => Promise<void>
}

async function admin(method: string, path: string, body?: unknown): Promise<any> {
    const res = await fetch(`${BASE}/api/admin${path}${path.includes('?') ? '&' : '?'}target=local`, {
        method,
        headers: { 'x-api-key': ADMIN_API_KEY, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (!res.ok) throw new Error(`admin ${method} ${path.split('?')[0]}: ${res.status}`)
    return res.json().catch(() => ({}))
}

const longestWord = (card: SeedCard) => Math.max(...card.target_word.split(/\s+/).map((w) => [...w].length))

/**
 * A disposable account with the longest words the public decks hold for one language pair:
 * they are the ones that do not fit a card. The words and readings are the ones learners get.
 */
export async function seedAccount(base: string, study: string, keep = 16): Promise<SeedAccount> {
    const settings = await (await fetch(`${BASE}/api/settings`)).json() as { SUPABASE_URL: string; SUPABASE_KEY: string }
    const { user } = await admin('POST', '/test-users', { kind: 'confirmed', label: `${LABEL} ${base}-${study}` })
    const remove = async () => {
        const id = encodeURIComponent(user.id)
        // A failed cleanup must not hide what the check found; sweepAccounts deletes what is left.
        await admin('DELETE', `/test-users/${id}?confirm=${id}`).catch((error: Error) => console.warn(error.message))
    }
    try {
        const client: SupabaseClient = createClient(settings.SUPABASE_URL, settings.SUPABASE_KEY, {
            auth: { persistSession: false, autoRefreshToken: false },
            realtime: { transport: realtimeTransport },
        })
        const { data: signedIn, error } = await client.auth.signInWithPassword({ email: user.email, password: user.password })
        if (error) throw new Error(`sign-in: ${error.message}`)
        // The default name is the mail address, a long word no learner has. It is in the session, so it is set before the refresh.
        await fetch(`${BASE}/api/user`, {
            method: 'PATCH',
            headers: { authorization: `Bearer ${signedIn.session!.access_token}`, 'content-type': 'application/json' },
            body: JSON.stringify({ name: `Anna ${study}` }),
        })
        // The app reads the languages from the account, so they are written before the first page load.
        await client.auth.updateUser({ data: { base_language: base, main_language: study, ui_locale: base } })
        const { data } = await client.auth.refreshSession()
        const session = data.session!
        const call = async (path: string, body?: unknown): Promise<any> => {
            const res = await fetch(`${BASE}${path}`, {
                method: body ? 'POST' : 'GET',
                headers: { authorization: `Bearer ${session.access_token}`, 'content-type': 'application/json' },
                body: body ? JSON.stringify(body) : undefined,
            })
            if (!res.ok) throw new Error(`${path.split('?')[0]}: ${res.status} ${(await res.text()).slice(0, 200)}`)
            return res.json()
        }
        const listed = await call(`/api/library/starter-decks?sourceLang=${base}&targetLang=${study}`)
        const decks = (Array.isArray(listed) ? listed : listed.decks ?? []) as Array<{ slug: string; cardCount: number }>
        for (const deck of decks.slice(0, 6)) {
            await call('/api/library/starter-decks/import', { deckSlug: deck.slug, sourceLang: base, targetLang: study })
        }
        if (!decks.length) {
            const word = (value: string, language: string) => ({ id: crypto.randomUUID(), value, language })
            await Promise.all((WORDS[study] ?? []).map(([english, foreign, reading]) => {
                const now = Date.now()
                return call('/api/cards/save', {
                    id: crypto.randomUUID(), createdAt: now, updatedAt: now, languagePair: [base, study],
                    translation: {
                        id: crypto.randomUUID(), englishWord: word(english, base), foreignWord: word(foreign, study),
                        transliteration: reading ?? '', partOfSpeech: 'noun',
                    },
                    // Some games leave out a card without a picture.
                    imageUrlSmall: PICTURE, imageUrlLarge: PICTURE, ttsFile: '',
                })
            }))
        }
        const all = (await call('/api/cards')) as SeedCard[]
        const byLength = [...all].sort((a, b) => longestWord(b) - longestWord(a))
        const cards = byLength.slice(0, keep)
        const extra = byLength.slice(keep).map((c) => c.id)
        for (let i = 0; i < extra.length; i += 50) {
            const { error: failed } = await client.from('Cards').delete().in('id', extra.slice(i, i + 50))
            if (failed) throw new Error(`trim cards: ${failed.message}`)
        }
        const host = new URL(settings.SUPABASE_URL).host.split('.')[0]
        return { base, study, cards, fromDecks: decks.length > 0, storage: { key: `sb-${host}-auth-token`, value: JSON.stringify(session) }, remove }
    } catch (error) {
        await remove().catch(() => undefined)
        throw error
    }
}

/** Deletes accounts a crashed run left behind, once they are older than any run. */
export async function sweepAccounts(): Promise<number> {
    const { users = [] } = await admin('GET', '/test-users')
    const stale = users.filter((u: any) => (u.label ?? '').startsWith(LABEL)
        && Date.now() - Date.parse(u.createdAt ?? u.created_at ?? '') > 2 * 3600_000)
    for (const u of stale) await admin('DELETE', `/test-users/${encodeURIComponent(u.id)}?confirm=${encodeURIComponent(u.id)}`)
    return stale.length
}
