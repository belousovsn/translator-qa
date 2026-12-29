import type { Frame, Page } from '@playwright/test'
import type { SeedAccount } from './account.js'

/** Opens the app as this account, without the first-run screens and tab notes. */
export async function prepare(page: Page, account: SeedAccount): Promise<void> {
    await page.addInitScript(({ storage, base, study }) => {
        if (window.top !== window || !/memdecks|localhost/.test(location.host)) return
        const set = (k: string, v: string) => { if (localStorage.getItem(k) === null) localStorage.setItem(k, v) }
        set(storage.key, storage.value)
        set('mainLang', study)
        set('baseLang', base)
        set('translator.tabIntro.v1', JSON.stringify({ games: true, dictionary: true, library: true, translator: true, profile: true }))
    }, { storage: account.storage, base: account.base, study: account.study })
}

export type Game = { name: string; title: string; multiplayer?: boolean; minPlayers?: number; languages?: string[]; baseLanguages?: string[] }

/** The games page shows a game only to learners whose languages it knows. */
export const fits = (game: Game, base: string, study: string) =>
    (!game.languages?.length || game.languages.includes(study)) && (!game.baseLanguages?.length || game.baseLanguages.includes(base))

const OVERLAY = '#gameOverlay:not(.hidden) #gameFrame'

async function frameOf(page: Page): Promise<Frame | string> {
    // The app replaces the frame when a game is opened again, so take the one that stays.
    for (let i = 0; i < 5; i++) {
        const frame = await (await page.locator(OVERLAY).elementHandle({ timeout: 5000 }).catch(() => null))?.contentFrame()
        await frame?.waitForLoadState('domcontentloaded').catch(() => undefined)
        await page.waitForTimeout(700)
        if (frame && !frame.isDetached()) return frame
    }
    return 'no frame'
}

/**
 * Presses whichever of these buttons is on screen until the condition holds. The same button
 * again only after 4 s: a second press while the game loads makes the app load it twice.
 */
async function pressUntil(page: Page, selectors: string[], done: () => Promise<boolean>, ms = 25_000): Promise<boolean> {
    const pressed = new Map<string, number>()
    for (const until = Date.now() + ms; Date.now() < until;) {
        if (await done().catch(() => false)) return true
        for (const selector of selectors) {
            if (Date.now() - (pressed.get(selector) ?? 0) < 4000) continue
            const button = page.locator(selector)
            if (await button.isVisible().catch(() => false) && await button.isEnabled().catch(() => false)) {
                await button.click({ timeout: 2000 }).then(() => pressed.set(selector, Date.now()), () => undefined)
            }
        }
        await page.waitForTimeout(300)
    }
    return false
}

async function complaint(page: Page): Promise<string> {
    const texts = await page.locator('[role=dialog]:visible, .toast:visible, .lobby-modal-overlay:visible').allInnerTexts().catch(() => [])
    return texts.join(' | ').replace(/\s+/g, ' ').slice(0, 160)
}

const gameLink = (game: Game) => `/?game=${encodeURIComponent(game.name)}`

/** Opens a game by its link and returns its frame, or the reason it did not open. */
export async function openGame(page: Page, game: Game): Promise<Frame | string> {
    await page.goto(gameLink(game), { waitUntil: 'domcontentloaded' })
    const opened = await pressUntil(page, ['#gameInfoPlay', '[data-lobby-solo]'], () => page.locator(OVERLAY).isVisible())
    return opened ? frameOf(page) : `did not open: ${await complaint(page)}`
}

/** The first page creates a room, the second joins it by code, both say they are ready. */
export async function openMatch(pages: Page[], game: Game): Promise<Frame[] | string> {
    const [host, guest] = pages as [Page, Page]
    await Promise.all(pages.map((p) => p.goto(gameLink(game), { waitUntil: 'domcontentloaded' })))
    const lobbyOpen = (p: Page) => pressUntil(p, ['#gameInfoPlay', '[data-lobby-resume-leave]', '[data-lobby-leave]'],
        () => p.locator('[data-lobby-choices]').isVisible())
    if (!(await Promise.all(pages.map(lobbyOpen))).every(Boolean)) return `no lobby: ${await complaint(host)} | ${await complaint(guest)}`
    await host.locator('[data-lobby-create]').click()
    const code = host.locator('[data-lobby-room-code]')
    if (!await pressUntil(host, [], async () => Boolean((await code.innerText()).trim()))) return `no room: ${await complaint(host)}`
    await guest.locator('[data-lobby-code]').fill((await code.innerText()).replace(/[^A-Za-z0-9]/g, ''))
    await guest.locator('[data-lobby-join]').click()
    if (!await pressUntil(guest, [], () => guest.locator('[data-lobby-ready]').isVisible())) return `did not join: ${await complaint(guest)}`
    await Promise.all(pages.map((p) => p.locator('[data-lobby-ready]').click({ timeout: 5000 }).catch(() => undefined)))
    const started = await Promise.all(pages.map((p) => pressUntil(p, [], () => p.locator(OVERLAY).isVisible())))
    if (!started.every(Boolean)) return `match did not start: ${await complaint(host)} | ${await complaint(guest)}`
    const frames = await Promise.all(pages.map(frameOf))
    return frames.find((f): f is string => typeof f === 'string') ?? (frames as Frame[])
}

/** Scrolls the page and the open dialog from top to bottom, looking at each screenful. */
async function readDown(page: Page, look: () => Promise<void>, screens = 5): Promise<void> {
    for (let i = 0; i < screens; i++) {
        await page.waitForTimeout(400)
        await look()
        const moved = await page.evaluate(() => {
            const all = [document.scrollingElement!, ...document.querySelectorAll('main, [role=dialog], [role=dialog] *')]
            const box = all.filter((e) => e.scrollHeight > e.clientHeight + 40 && e.clientHeight > 200
                && (e === document.scrollingElement || /auto|scroll/.test(getComputedStyle(e).overflowY)) && (e as HTMLElement).checkVisibility()).pop()
            if (!box) return false
            const before = box.scrollTop
            box.scrollBy({ top: innerHeight * 0.75, behavior: 'instant' })
            return box.scrollTop > before
        })
        if (!moved) return
    }
}

/** The tabs of the app where a learner meets words. */
export async function tourApp(page: Page, account: SeedAccount, look: () => Promise<void>): Promise<void> {
    const open = async (view: string) => {
        await page.goto(`/?view=${view}`, { waitUntil: 'domcontentloaded' })
        await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined)
        await page.waitForTimeout(800)
    }
    const top = () => page.evaluate(() => window.scrollTo(0, 0))

    await open('dictionary')
    await readDown(page, look)
    await top()
    // The other side of the cards.
    for (const card of (await page.locator('#dictionaryGrid > .dict-card-wrap').all()).slice(0, 6)) {
        await card.click({ timeout: 2000 }).catch(() => undefined)
        await page.waitForTimeout(700)
        await look()
    }
    await open('library')
    await readDown(page, look)
    await top()
    const deck = page.locator('.library-deck-cover:visible').first()
    if (await deck.isVisible().catch(() => false)) {
        await deck.click({ timeout: 2000 }).catch(() => undefined)
        await readDown(page, look)
    }
    await open('games')
    await page.locator('#gameStudyEdit').first().click({ timeout: 1500 }).catch(() => undefined)
    await readDown(page, look, 3)
    // Without public decks the words are not in the catalog, and a search would buy their translations.
    if (!account.fromDecks) return
    await open('translator')
    const input = page.locator('#searchInput')
    for (const card of account.cards.slice(0, 4)) {
        await input.fill(card.source_word).catch(() => undefined)
        await input.press('Enter').catch(() => undefined)
        await page.waitForTimeout(1500)
        // The reading of a new word arrives after the word.
        await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined)
        await page.waitForTimeout(1500)
        await readDown(page, look, 3)
        await top()
    }
}

const FORWARD = /^(play|start|begin|continue|next|got it|ok|skip|let.?s|solo|easy|check|играть|начать|продолжить|далее|дальше|понятно|пропустить|проверить|поехали|старт|готово|один)/i
const LEAVE = /(exit|quit|close|leave|back|home|menu|settings|sound|mute|full.?screen|share|invite|выйти|выход|закрыть|назад|домой|к играм|to (the )?games|reading-toggle|меню|настройк|звук|экран|поделиться|пригласить|×|✕|←)/i

/**
 * One step of blind play: the way forward if the screen has one, any other control if not.
 * Returns the label of what it pressed, or null when nothing could be pressed.
 */
export async function step(frame: Frame, random: () => number): Promise<string | null> {
    const picked = await frame.evaluateHandle(({ forward, leave, r }) => {
        const F = new RegExp(forward, 'i'), L = new RegExp(leave, 'i')
        const all = [...document.querySelectorAll<HTMLElement>('button, [role=button], [role=option], a[href="#"], label, [data-card], [class*="card" i], [class*="tile" i], [class*="level" i]')]
        const usable = all.filter((e) => {
            const b = e.getBoundingClientRect()
            if (b.width < 8 || b.height < 8 || (e as HTMLButtonElement).disabled || e.getAttribute('aria-disabled') === 'true') return false
            const x = b.left + b.width / 2, y = b.top + b.height / 2
            if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false
            const top = document.elementFromPoint(x, y)
            return Boolean(top && (e.contains(top) || top.contains(e))) && !L.test(`${e.innerText} ${e.getAttribute('aria-label') ?? ''} ${e.className}`)
        })
        const go = usable.filter((e) => F.test((e.innerText || e.getAttribute('aria-label') || '').trim()))
        const from = go.length && r < 0.8 ? go : usable
        return from.length ? from[Math.floor(((r * 9973) % 1) * from.length)]! : null
    }, { forward: FORWARD.source, leave: LEAVE.source, r: random() })
    const el = picked.asElement()
    if (!el) return null
    const label = await el.evaluate((e) => ((e as HTMLElement).innerText || e.getAttribute('aria-label') || e.className).trim().replace(/\s+/g, ' ').slice(0, 40)).catch(() => '')
    await el.click({ timeout: 1500 }).catch(() => undefined)
    return label
}

/** The same walk every night, so a red run can be repeated. */
export function seeded(text: string): () => number {
    let h = 2166136261
    for (const c of text) h = Math.imul(h ^ c.codePointAt(0)!, 16777619)
    return () => {
        h = Math.imul(h ^ (h >>> 15), 2246822507) + 0x9e3779b9
        return ((h ^ (h >>> 13)) >>> 0) / 4294967296
    }
}
