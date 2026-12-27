import { expect, test, type Browser, type BrowserContext, type Frame, type Page } from '@playwright/test'
import { ADMIN_API_KEY, TEST_BASE_URL } from '../../src/config.js'
import { seedAccount, sweepAccounts, type SeedAccount } from './account.js'
import { DUELS, judge, PAIRS, SCRIPTS } from './policy.js'
import { scanFrame, type Finding, type ScanInput } from './scan.js'
import { fits, openGame, openMatch, prepare, seeded, step, tourApp, type Game } from './walk.js'

// Two rules for every screen, whatever the language and the game:
//   1. a word is never cut between two lines without a hyphen;
//   2. a word the learner may not be able to read has its reading next to it.
// QA agents filed 15 separate issues about them in two months, one screen at a time.
//
// Each pair gets a disposable account with the longest words of the public decks, on a phone
// screen. The app's tabs are read from top to bottom and every game is played blindly.

const PHONE = { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, baseURL: TEST_BASE_URL }
const STEPS = 14
const pageCount = 3

test.skip(!ADMIN_API_KEY, 'needs ADMIN_API_KEY to create disposable accounts')

type Report = { place: string; screens: number; texts: number; read: number; findings: Finding[]; problem?: string }

const placeOf = (game: Game) => game.name.replace(/-test$/, '')

function inputFor(account: SeedAccount): ScanInput {
    const words = account.cards.filter((c) => c.transliteration).map((c) => ({ word: c.target_word, reading: c.transliteration! }))
    return { words, latinIsReading: account.base === 'ru', script: SCRIPTS[account.study] ?? null }
}

async function look(target: Frame, input: ScanInput, report: Report): Promise<void> {
    let seen = await scanFrame(target, input).catch(() => null)
    if (!seen) return
    if (seen.findings.length) {
        // A card caught while it turns or a reading that is still loading is not a bug: it must stay so.
        await new Promise((resolve) => setTimeout(resolve, 900))
        const first = new Set(seen.findings.map((f) => `${f.rule}|${f.word}|${f.where}`))
        const again = await scanFrame(target, input).catch(() => null)
        if (!again) return
        seen = { ...again, findings: again.findings.filter((f) => first.has(`${f.rule}|${f.word}|${f.where}`)) }
    }
    report.screens++
    report.texts = Math.max(report.texts, seen.words)
    report.read += seen.read
    for (const f of seen.findings) {
        if (!report.findings.some((x) => x.rule === f.rule && x.word === f.word && x.where === f.where)) report.findings.push(f)
    }
}

async function play(frame: Frame, page: Page, account: SeedAccount, report: Report): Promise<void> {
    const random = seeded(`${report.place} ${account.study}`)
    const input = inputFor(account)
    await frame.waitForFunction(() => document.body?.innerText.trim(), undefined, { timeout: 20_000 }).catch(() => undefined)
    for (let i = 0; i < STEPS && !page.isClosed(); i++) {
        await page.waitForTimeout(700)
        await look(frame, input, report)
        await step(frame, random).catch(() => null)
    }
    if (!report.texts) report.problem = 'the game shows no text'
    else if (report.screens < STEPS / 2) report.problem = `the game went away after ${report.screens} screens`
}

async function phone(browser: Browser, account: SeedAccount): Promise<{ context: BrowserContext; page: Page }> {
    const context = await browser.newContext(PHONE)
    const page = await context.newPage()
    await prepare(page, account)
    return { context, page }
}

async function settle(reports: Report[], pair: string): Promise<void> {
    const fresh: string[] = []
    const lines: string[] = []
    for (const r of reports) {
        if (r.problem) fresh.push(`${r.place}: ${r.problem}`)
        // One line per element of the screen, with a few words as examples.
        const groups = new Map<string, Finding[]>()
        for (const f of r.findings) {
            const key = `${f.rule}|${judge(r.place, f)}|${f.where}`
            groups.set(key, [...groups.get(key) ?? [], f])
        }
        for (const list of groups.values()) {
            const verdict = judge(r.place, list[0]!)
            const examples = list.slice(0, 3).map((f) => `«${f.word}» (${f.detail})`).join(', ')
            const line = `${r.place}: ${list[0]!.rule === 'break' ? 'word cut' : 'no reading'}, ${list.length}: ${examples} at ${list[0]!.where}`
            if (verdict === 'new') fresh.push(line)
            lines.push(`[${verdict}] ${line}`)
        }
        if (r.problem) lines.push(`[new] ${r.place}: ${r.problem}`)
        lines.push(`${r.place}: ${r.screens} screens, up to ${r.texts} texts, ${r.read} readings`)
    }
    await test.info().attach(`${pair}.txt`, { body: lines.join('\n'), contentType: 'text/plain' })
    // The first line goes to Telegram, so it names the first problem.
    if (fresh.length) throw new Error(`${pair}, new problems: ${fresh.length}. ${fresh.join('\n')}`)
}

async function listGames(): Promise<Game[]> {
    const settings = await (await fetch(new URL('/api/settings', TEST_BASE_URL))).json() as { games: Game[] }
    return settings.games
}

test('every language pair of the site is checked', async ({ request }) => {
    await sweepAccounts()
    const s = await (await request.get('/api/settings')).json() as {
        enabledLanguages: string[]; baseLanguages: string[]; studyLanguagesByBase: Record<string, string[]>
    }
    expect(PAIRS.filter((p) => !DUELS.flat().includes(p)), 'pairs with no seat in DUELS').toEqual([])
    const checked = new Set(PAIRS.map((p) => p.split('-')[1]))
    expect(s.enabledLanguages.filter((l) => l !== 'en' && !checked.has(l)), 'study languages missing in PAIRS').toEqual([])
    for (const base of s.baseLanguages.filter((b) => b !== 'en')) {
        const open = s.studyLanguagesByBase[base] ?? []
        expect(open.filter((l) => !(PAIRS as readonly string[]).includes(`${base}-${l}`)), `languages open for ${base}, missing in PAIRS`).toEqual([])
    }
})

for (const pair of PAIRS) {
    test(`${pair}: app and games`, async ({ browser }) => {
        test.setTimeout(6 * 60_000)
        const [base, study] = pair.split('-') as [string, string]
        const account = await seedAccount(base, study)
        const reports: Report[] = []
        try {
            expect(account.cards.length, 'cards to play with').toBeGreaterThanOrEqual(10)
            const games = (await listGames()).filter((g) => fits(g, base, study) && !((g.minPlayers ?? 1) > 1))
            const jobs: Array<(page: Page) => Promise<void>> = [async (page) => {
                const report: Report = { place: 'app', screens: 0, texts: 0, read: 0, findings: [] }
                reports.push(report)
                await tourApp(page, account, () => look(page.mainFrame(), inputFor(account), report))
            }]
            for (const game of games) {
                jobs.push(async (page) => {
                    const report: Report = { place: placeOf(game), screens: 0, texts: 0, read: 0, findings: [] }
                    reports.push(report)
                    const frame = await openGame(page, game)
                    if (typeof frame === 'string') report.problem = frame
                    else await play(frame, page, account, report)
                })
            }
            await Promise.all(Array.from({ length: pageCount }, async () => {
                for (let job = jobs.shift(); job; job = jobs.shift()) {
                    const { context, page } = await phone(browser, account)
                    try {
                        await job(page)
                    } finally {
                        await context.close()
                    }
                }
            }))
        } finally {
            await account.remove()
        }
        await settle(reports, pair)
    })
}

for (const pairs of DUELS) {
    test(`${pairs.join(' and ')}: games for two`, async ({ browser }) => {
        test.setTimeout(6 * 60_000)
        const reports: Report[] = []
        const seat = pairs.map((p) => p.split('-') as [string, string])
        const games = (await listGames()).filter((g) => (g.minPlayers ?? 1) > 1 && seat.every(([base, study]) => fits(g, base, study)))
        for (const game of games) {
            // New players for each game: the lobby keeps the seats of the last match for a while.
            const accounts = await Promise.all(seat.map(([base, study]) => seedAccount(base, study)))
            const seats = await Promise.all(accounts.map((a) => phone(browser, a)))
            try {
                const frames = await openMatch(seats.map((s) => s.page), game)
                if (typeof frames === 'string') {
                    reports.push({ place: placeOf(game), screens: 0, texts: 0, read: 0, findings: [], problem: frames })
                    continue
                }
                await Promise.all(frames.map(async (frame, n) => {
                    const report: Report = { place: placeOf(game), screens: 0, texts: 0, read: 0, findings: [] }
                    reports.push(report)
                    await play(frame, seats[n]!.page, accounts[n]!, report)
                }))
            } finally {
                await Promise.all(seats.map((s) => s.context.close()))
                await Promise.all(accounts.map((a) => a.remove()))
            }
        }
        await settle(reports, pairs.join('+'))
    })
}
