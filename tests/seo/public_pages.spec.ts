import { expect, test, type Page } from '@playwright/test'

const publicRoutes = [
    '/',
    '/languages/',
    '/learn/english-armenian/',
    '/learn/english-greek/',
    '/learn/english-russian/',
    '/learn/english-japanese/',
    '/learn/english-chinese/',
    '/learn/english-spanish/',
    '/learn/english-german/',
    '/learn/english-french/',
    '/learn/english-italian/',
    '/learn/armenian-alphabet/',
    '/learn/armenian-words/',
    '/decks/',
    '/decks/starter-vocabulary/',
    '/decks/greetings-vocabulary/',
    '/decks/travel-vocabulary/',
    '/decks/food-vocabulary/',
    '/decks/family-vocabulary/',
    '/decks/body-vocabulary/',
    '/decks/city-vocabulary/',
    '/decks/clothing-vocabulary/',
    '/decks/colors-vocabulary/',
    '/decks/daily-actions-vocabulary/',
    '/decks/emotions-vocabulary/',
    '/decks/home-vocabulary/',
    '/decks/music-vocabulary/',
    '/decks/nature-vocabulary/',
    '/decks/numbers-vocabulary/',
    '/decks/school-vocabulary/',
    '/decks/sports-vocabulary/',
    '/decks/time-vocabulary/',
    '/decks/tools-vocabulary/',
    '/decks/weather-vocabulary/',
    '/decks/work-vocabulary/',
    '/games/',
    '/games/alphabet-quest/',
    '/games/phrase-builder/',
    '/collection/',
    '/help.html',
    '/contact.html',
    '/privacy.html',
    '/terms.html',
    '/third-party-games.html',
]

// The English content surface (docs, blog, trust pages). It ships complete in
// the initial HTML and is the half of the site a retrieval system actually
// quotes, so it gets the same metadata gate as the acquisition pages.
const contentRoutes = [
    '/en/docs/',
    '/en/docs/what-is-memdecks/',
    '/en/docs/supported-languages/',
    '/en/docs/add-your-first-words/',
    '/en/docs/start-learning/',
    '/en/docs/how-a-session-works/',
    '/en/docs/learning-modes/',
    '/en/docs/card-progress/',
    '/en/docs/word-cards/',
    '/en/docs/decks-and-packs/',
    '/en/docs/games/',
    '/en/docs/multiplayer/',
    '/en/docs/spaced-repetition/',
    '/en/docs/where-words-come-from/',
    '/en/docs/glossary/',
    '/en/docs/faq/',
    '/en/docs/practise-with-chatgpt/',
    '/en/blog/',
    '/en/blog/how-memdecks-decides-when-to-show-a-card-again/',
    '/en/blog/learning-a-non-latin-alphabet/',
    '/en/blog/vocabulary-inside-a-phrase/',
    '/en/blog/games-as-retrieval-practice/',
    '/en/blog/first-200-words/',
    '/en/blog/why-a-translation-app-is-not-a-weekend-project/',
    '/en/blog/why-language-apps-get-boring/',
    '/en/blog/vocabulary-before-grammar/',
    '/en/blog/learning-a-language-by-voice-with-chatgpt/',
    '/en/pricing/',
    '/en/about/',
    '/en/compare/anki/',
    '/en/compare/duolingo/',
    '/en/compare/quizlet/',
]

// Russian counterparts published by #743. They are indexable and listed in the sitemap.
const russianRoutes = [
    '/ru/languages/',
    '/ru/decks/',
    '/ru/games/',
    '/ru/collection/',
    '/ru/decks/starter-vocabulary/',
    '/ru/decks/greetings-vocabulary/',
    '/ru/decks/travel-vocabulary/',
    '/ru/decks/food-vocabulary/',
    '/ru/decks/family-vocabulary/',
    '/ru/decks/body-vocabulary/',
    '/ru/decks/city-vocabulary/',
    '/ru/decks/clothing-vocabulary/',
    '/ru/decks/colors-vocabulary/',
    '/ru/decks/daily-actions-vocabulary/',
    '/ru/decks/emotions-vocabulary/',
    '/ru/decks/home-vocabulary/',
    '/ru/decks/music-vocabulary/',
    '/ru/decks/nature-vocabulary/',
    '/ru/decks/numbers-vocabulary/',
    '/ru/decks/school-vocabulary/',
    '/ru/decks/sports-vocabulary/',
    '/ru/decks/time-vocabulary/',
    '/ru/decks/tools-vocabulary/',
    '/ru/decks/weather-vocabulary/',
    '/ru/decks/work-vocabulary/',
    '/ru/learn/english-armenian/',
    '/ru/learn/english-greek/',
    '/ru/learn/english-japanese/',
    '/ru/learn/english-chinese/',
    '/ru/learn/english-spanish/',
    '/ru/learn/english-german/',
    '/ru/learn/english-french/',
    '/ru/learn/english-italian/',
    '/ru/learn/armenian-alphabet/',
    '/ru/learn/armenian-words/',
    '/ru/games/phrase-builder/',
    '/ru/games/alphabet-quest/',
    '/ru/docs/',
    '/ru/docs/what-is-memdecks/',
    '/ru/docs/supported-languages/',
    '/ru/docs/add-your-first-words/',
    '/ru/docs/start-learning/',
    '/ru/docs/how-a-session-works/',
    '/ru/docs/learning-modes/',
    '/ru/docs/card-progress/',
    '/ru/docs/word-cards/',
    '/ru/docs/decks-and-packs/',
    '/ru/docs/games/',
    '/ru/docs/multiplayer/',
    '/ru/docs/practise-with-chatgpt/',
    '/ru/docs/spaced-repetition/',
    '/ru/docs/where-words-come-from/',
    '/ru/docs/glossary/',
    '/ru/docs/faq/',
    '/ru/pricing/',
    '/ru/about/',
    '/ru/compare/anki/',
    '/ru/compare/duolingo/',
    '/ru/compare/quizlet/',
]

const allIndexableRoutes = [...publicRoutes, ...contentRoutes, ...russianRoutes]

test.describe('public SEO surface', () => {
    for (const route of allIndexableRoutes) {
        test(`${route} has complete indexable metadata`, async ({ page }) => {
            await page.goto(route, { waitUntil: 'domcontentloaded' })

            await expect(page.locator('h1')).toHaveCount(1)
            expect(await page.title()).not.toBe('')
            await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /.{40,}/)
            await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /^https:\/\/memdecks\.com\//)
            await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /memdecks-social\.png$/)
            await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image')
        })
    }

    test('acquisition pages do not overflow a mobile viewport', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        for (const route of ['/languages/', '/learn/english-armenian/', '/learn/english-japanese/', '/learn/armenian-alphabet/', '/decks/', '/decks/travel-vocabulary/', '/decks/daily-actions-vocabulary/', '/games/', '/collection/']) {
            await page.goto(route, { waitUntil: 'domcontentloaded' })
            const dimensions = await page.evaluate(() => ({
                viewport: document.documentElement.clientWidth,
                content: document.documentElement.scrollWidth,
            }))
            expect(dimensions.content, `${route} has horizontal overflow`).toBeLessThanOrEqual(dimensions.viewport + 1)
        }
    })

    // One language on every public page: the last one the visitor showed interest in.
    test('a language page sets the language of the pages after it', async ({ page }) => {
        await page.goto('/learn/english-russian/', { waitUntil: 'domcontentloaded' })
        await page.getByRole('link', { name: 'Explore topic word packs' }).click()
        await expect(page).toHaveURL(/\/decks\/$/)
        await expect(page.getByRole('combobox', { name: 'Language', exact: true })).toHaveValue('ru')

        await page.locator('main a[href="/decks/travel-vocabulary/"]').click()
        await expect(page.getByRole('combobox', { name: 'Language', exact: true })).toHaveValue('ru')
        await expect(page.locator('[data-pack-lang="ru"]').first()).toBeVisible()
        await expect(page.locator('[data-pack-lang="hy"]').first()).toBeHidden()

        // The label names the language, so following the link chooses it in the app.
        await expect(page.getByRole('link', { name: 'Learn Russian in MemDecks' })).toHaveAttribute('href', /view=translator.*study=ru.*switch=1/)
        // A newcomer has no language in the app yet, so the shared link passes this one on.
        await expect(page.getByRole('link', { name: 'Play now' })).toHaveAttribute('href', /study=ru/)
        expect(await page.evaluate(() => localStorage.getItem('mainLang'))).toBeNull()
        await expect(page).toHaveURL(/\/decks\/travel-vocabulary\/$/)
    })

    test('a language picked on a deck page stays on the next one and leaves the app alone', async ({ page }) => {
        await page.goto('/decks/travel-vocabulary/', { waitUntil: 'domcontentloaded' })
        await page.evaluate(() => localStorage.setItem('mainLang', 'el'))
        await page.reload({ waitUntil: 'domcontentloaded' })
        await expect(page.getByRole('combobox', { name: 'Language', exact: true })).toHaveValue('el')

        await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('es')
        await expect(page.getByRole('combobox', { name: 'Translation', exact: true })).toHaveValue('es')
        await page.locator('main a[href="/decks/food-vocabulary/"]').click()
        await expect(page.locator('[data-pack-lang="es"]').first()).toBeVisible()
        await expect(page.getByRole('link', { name: 'Play now' })).not.toHaveAttribute('href', /study=/)
        expect(await page.evaluate(() => localStorage.getItem('mainLang'))).toBe('el')

        // A language chosen in the app later is the newer choice.
        await page.evaluate(() => localStorage.setItem('mainLang', 'fr'))
        await page.reload({ waitUntil: 'domcontentloaded' })
        await expect(page.getByRole('combobox', { name: 'Language', exact: true })).toHaveValue('fr')
    })

    test('a visitor from search sees the language of a deck and is not taken to have chosen it', async ({ page }) => {
        await page.goto('/ru/decks/travel-vocabulary/', { waitUntil: 'domcontentloaded' })
        await expect(page.getByRole('combobox', { name: 'Язык', exact: true })).toHaveValue('hy')
        await expect(page.getByRole('link', { name: 'Начать учить в MemDecks' })).not.toHaveAttribute('href', /study=/)

        await page.getByRole('combobox', { name: 'Язык', exact: true }).selectOption('es')
        await expect(page.getByRole('link', { name: 'Учить испанский в MemDecks' })).toHaveAttribute('href', /study=es.*base=ru.*switch=1/)
    })

    test('the shared language follows other tabs and browser history', async ({ page, context }) => {
        await page.goto('/decks/', { waitUntil: 'domcontentloaded' })
        const other = await context.newPage()
        await other.goto('/tools/greek-keyboard/', { waitUntil: 'domcontentloaded' })
        await expect(page.getByRole('combobox', { name: 'Language', exact: true })).toHaveValue('el')
        await other.close()

        await page.goto('/games/', { waitUntil: 'domcontentloaded' })
        await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('ja')
        await page.goBack({ waitUntil: 'domcontentloaded' })
        await expect(page.getByRole('combobox', { name: 'Language', exact: true })).toHaveValue('ja')
    })

    // The site grows with every SEO release, so the sitemap is not compared with a
    // fixed count: the routes above must be in it, and every page it lists must be
    // a live canonical page with the same metadata the per-route test asks for.
    test('sitemap contains only canonical pages that return 200', async ({ request }) => {
        test.setTimeout(120_000)
        const sitemap = await request.get('/sitemap.xml')
        expect(sitemap.status()).toBe(200)
        const body = await sitemap.text()
        const urls = [...body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])
        expect(body).not.toMatch(/\/admin|\/api\/|reset-password|[?#].*<\/loc>/)

        const listed = new Set(urls.map((url) => new URL(url).pathname))
        expect(allIndexableRoutes.filter((route) => !listed.has(route)), 'routes missing from the sitemap').toEqual([])

        const problems: string[] = []
        const check = async (url: string) => {
            const response = await request.get(new URL(url).pathname)
            if (response.status() !== 200) {
                problems.push(`${url}: status ${response.status()}`)
                return
            }
            const html = await response.text()
            const attr = (pattern: RegExp) => html.match(pattern)?.[1] ?? ''
            if (attr(/<link rel="canonical" href="([^"]*)"/) !== url) problems.push(`${url}: canonical is not the sitemap URL`)
            if ((html.match(/<h1[\s>]/g) ?? []).length !== 1) problems.push(`${url}: not exactly one h1`)
            if (!/<title[^>]*>[^<]+<\/title>/.test(html)) problems.push(`${url}: empty title`)
            if (attr(/<meta name="description" content="([^"]*)"/).length < 40) problems.push(`${url}: description shorter than 40 characters`)
            if (!/memdecks-social\.png$/.test(attr(/<meta property="og:image" content="([^"]*)"/))) problems.push(`${url}: wrong og:image`)
            if (attr(/<meta name="twitter:card" content="([^"]*)"/) !== 'summary_large_image') problems.push(`${url}: wrong twitter:card`)
        }
        for (let i = 0; i < urls.length; i += 8) {
            await Promise.all(urls.slice(i, i + 8).map(check))
        }
        expect(problems).toEqual([])
    })

    test('clean support aliases redirect once to their canonical URL', async ({ request }) => {
        for (const route of ['/help', '/contact', '/privacy', '/terms', '/third-party-games']) {
            const response = await request.get(route, { maxRedirects: 0 })
            expect(response.status(), route).toBe(308)
            expect(response.headers().location).toBe(`${route}.html`)
        }
    })

    test('former language-coupled deck URLs redirect to neutral canonicals', async ({ request }) => {
        const aliases: Record<string, string> = {
            '/decks/starter-armenian/': '/decks/starter-vocabulary/',
            '/decks/greetings-armenian/': '/decks/greetings-vocabulary/',
            '/decks/travel-armenian/': '/decks/travel-vocabulary/',
            '/decks/food-armenian/': '/decks/food-vocabulary/',
            '/decks/family-armenian/': '/decks/family-vocabulary/',
        }
        for (const [route, canonical] of Object.entries(aliases)) {
            const response = await request.get(route, { maxRedirects: 0 })
            expect(response.status(), route).toBe(308)
            expect(response.headers().location).toBe(canonical)
        }
    })
})

test.describe('English content surface', () => {
    for (const route of contentRoutes) {
        test(`${route} is locale-tagged and attributed to one brand entity`, async ({ page }) => {
            await page.goto(route, { waitUntil: 'domcontentloaded' })

            const canonical = await page.locator('link[rel="canonical"]').getAttribute('href')
            expect(canonical).toBe(`https://memdecks.com${route}`)

            // Self-referencing hreflang. Some pages also have a Russian alternate (#743);
            // the English pair has to be present on every page.
            await expect(page.locator('link[hreflang="en"]')).toHaveAttribute('href', canonical!)
            await expect(page.locator('link[hreflang="x-default"]')).toHaveAttribute('href', canonical!)

            // One Organization entity, spelled the same way on every page.
            const blocks = await page.locator('script[type="application/ld+json"]').allTextContents()
            const organization = blocks
                .map((block) => JSON.parse(block))
                .find((entry) => entry['@type'] === 'Organization')
            expect(organization, `${route} is missing Organization JSON-LD`).toBeTruthy()
            expect(organization.name).toBe('MemDecks')
            expect(organization['@id']).toBe('https://memdecks.com/#organization')

            // Every content page states when its facts were last checked.
            await expect(page.locator('.doc-meta time')).toHaveCount(1)
        })
    }

    test('content pages do not overflow a mobile viewport', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        for (const route of ['/en/docs/', '/en/docs/supported-languages/', '/en/pricing/', '/en/compare/anki/', '/en/blog/first-200-words/']) {
            await page.goto(route, { waitUntil: 'domcontentloaded' })
            const dimensions = await page.evaluate(() => ({
                viewport: document.documentElement.clientWidth,
                content: document.documentElement.scrollWidth,
            }))
            expect(dimensions.content, `${route} has horizontal overflow`).toBeLessThanOrEqual(dimensions.viewport + 1)
        }
    })

    test('every glossary link in the docs resolves to a defined term', async ({ page, request }) => {
        await page.goto('/en/docs/glossary/', { waitUntil: 'domcontentloaded' })
        const definedIds = await page.locator('.doc-glossary__entry').evaluateAll(
            (nodes) => nodes.map((node) => node.id),
        )
        expect(definedIds.length).toBeGreaterThan(0)

        for (const route of ['/en/docs/what-is-memdecks/', '/en/docs/card-progress/', '/en/docs/decks-and-packs/', '/en/pricing/']) {
            const body = await (await request.get(route)).text()
            const anchors = [...body.matchAll(/href="\/en\/docs\/glossary\/#([^"]+)"/g)].map((match) => match[1])
            for (const anchor of anchors) {
                expect(definedIds, `${route} links to an undefined glossary term: ${anchor}`).toContain(anchor)
            }
        }
    })

    test('the blog feed lists the published posts', async ({ request }) => {
        const feed = await request.get('/en/blog/feed.xml')
        expect(feed.status()).toBe(200)
        const body = await feed.text()
        const items = [...body.matchAll(/<link>([^<]+)<\/link>/g)].map((match) => match[1])
        for (const route of contentRoutes.filter((entry) => entry.startsWith('/en/blog/') && entry !== '/en/blog/' && !entry.includes('/authors/'))) {
            expect(items, `${route} is missing from the feed`).toContain(`https://memdecks.com${route}`)
        }
    })
})

test.describe('one visual language', () => {
    // The seam #361 was about: a visitor crossing from a search result into the
    // app must not see the palette or the typeface change. Both halves read
    // tokens.css, so the check is that the tokens actually resolve the same.
    const TOKENS = [
        '--bg-base', '--bg-secondary', '--bg-panel', '--bg-panel-soft',
        '--text-strong', '--text-base', '--text-muted', '--text-soft',
        '--border', '--border-strong', '--ring',
        '--accent', '--accent-strong', '--accent-soft',
        '--action', '--action-line', '--action-shadow', '--mark',
        '--font-body', '--font-display', '--font-brand',
        '--shadow-sm', '--shadow-md', '--shadow-lg',
    ]

    async function readTokens(page: Page, route: string): Promise<Record<string, string>> {
        await page.goto(route, { waitUntil: 'domcontentloaded' })
        return page.evaluate((names: string[]) => {
            const style = getComputedStyle(document.documentElement)
            return Object.fromEntries(names.map((name: string) => [name, style.getPropertyValue(name).trim()]))
        }, TOKENS)
    }

    test('the app, the content pages and the legal pages resolve identical tokens', async ({ page }) => {
        const app = await readTokens(page, '/')
        for (const name of TOKENS) {
            expect(app[name], `the app does not define ${name}`).not.toBe('')
        }

        for (const route of ['/en/docs/', '/en/pricing/', '/decks/', '/languages/', '/contact.html', '/privacy.html']) {
            expect(await readTokens(page, route), `${route} does not share the app's tokens`).toEqual(app)
        }
    })

    test('every public surface stamps the same theme the app does', async ({ page }) => {
        for (const route of ['/', '/en/docs/', '/en/pricing/', '/decks/', '/contact.html']) {
            await page.goto(route, { waitUntil: 'domcontentloaded' })
            expect(await page.evaluate(() => document.documentElement.dataset.theme), route).toBe('light')
        }
    })

    test('content pages use the display serif for headings and the brand face for the wordmark', async ({ page }) => {
        await page.goto('/en/docs/card-progress/', { waitUntil: 'domcontentloaded' })
        const fonts = await page.evaluate(() => ({
            h1: getComputedStyle(document.querySelector('h1')!).fontFamily,
            h2: getComputedStyle(document.querySelector('.doc-section h2')!).fontFamily,
            body: getComputedStyle(document.body).fontFamily,
            brand: getComputedStyle(document.querySelector('.seo-brand')!).fontFamily,
            display: getComputedStyle(document.documentElement).getPropertyValue('--font-display').trim(),
            bodyToken: getComputedStyle(document.documentElement).getPropertyValue('--font-body').trim(),
            brandToken: getComputedStyle(document.documentElement).getPropertyValue('--font-brand').trim(),
        }))
        // Computed font-family drops the quotes around single-word families, so
        // compare the stacks rather than the strings.
        const families = (stack: string) => stack.split(',').map((name) => name.trim().replace(/^["']|["']$/g, ''))

        expect(families(fonts.h1)).toEqual(families(fonts.display))
        expect(families(fonts.h2)).toEqual(families(fonts.display))
        expect(families(fonts.body)).toEqual(families(fonts.bodyToken))
        expect(families(fonts.brand)).toEqual(families(fonts.brandToken))
    })

    test('small labels on public pages clear AA against the page ground', async ({ page }) => {
        // --text-soft measures 3.76:1 on the parchment ground; eyebrows and table
        // headers are ~12px, so they need 4.5:1 and must use --text-muted.
        for (const route of ['/en/docs/supported-languages/', '/en/pricing/', '/decks/travel-vocabulary/', '/languages/']) {
            await page.goto(route, { waitUntil: 'domcontentloaded' })
            const failures = await page.evaluate(() => {
                const luminance = (colour: string) => {
                    const [r, g, b] = (colour.match(/\d+/g) ?? []).slice(0, 3).map(Number).map((value: number) => {
                        const channel = value / 255
                        return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
                    })
                    return 0.2126 * r + 0.7152 * g + 0.0722 * b
                }
                const contrast = (foreground: string, background: string) => {
                    const a = luminance(foreground)
                    const b = luminance(background)
                    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
                }
                // The page paints its ground with gradients, so sample the token.
                const ground = getComputedStyle(document.documentElement).getPropertyValue('--bg-secondary').trim()
                const probe = document.createElement('span')
                probe.style.color = ground
                document.body.appendChild(probe)
                const groundRgb = getComputedStyle(probe).color
                probe.remove()

                const selectors = [
                    '.seo-eyebrow', '.seo-kicker', '.seo-card__meta', '.seo-facts dt',
                    '.doc-breadcrumbs ol', '.doc-meta', '.doc-toc__title',
                    '.doc-table caption', '.doc-table thead th', '.doc-note', '.doc-related__title',
                ]
                const bad = []
                for (const selector of selectors) {
                    const element = document.querySelector(selector)
                    if (!element) continue
                    const ratio = contrast(getComputedStyle(element).color, groundRgb)
                    if (ratio < 4.5) bad.push(`${selector} = ${ratio.toFixed(2)}`)
                }
                return bad
            })
            expect(failures, route).toEqual([])
        }
    })
})

test.describe('glossary hover preview', () => {
    const PAGE = '/en/docs/word-cards/'

    test('a glossary link previews its definition on hover, and it matches the glossary', async ({ page }) => {
        await page.goto('/en/docs/glossary/', { waitUntil: 'domcontentloaded' })
        const definition = (await page.locator('#card-hp dd').innerText()).replace(/\s+/g, ' ').trim()

        await page.goto(PAGE, { waitUntil: 'domcontentloaded' })
        const preview = page.locator('#doc-term-preview')
        await expect(preview).toBeHidden()

        await page.locator('[data-term="card-hp"]').first().hover()
        await expect(preview).toBeVisible()
        await expect(preview.locator('strong')).toHaveText('Card HP')

        // The preview is the glossary text, not a second definition someone
        // wrote for the tooltip. If these drift, the term has two meanings.
        const shown = (await preview.locator('span').innerText()).replace(/\s+/g, ' ').trim()
        expect(definition).toContain(shown.slice(0, 80))
    })

    test('the preview stays on screen and never covers the link', async ({ page }) => {
        await page.goto(PAGE, { waitUntil: 'domcontentloaded' })
        const preview = page.locator('#doc-term-preview')

        for (const term of ['transliteration', 'tts', 'score', 'collection']) {
            const link = page.locator(`[data-term="${term}"]`).first()
            await link.scrollIntoViewIfNeeded()
            await link.hover()
            // Wait for the preview to be about *this* link, not the previous one.
            await expect(link).toHaveAttribute('aria-describedby', 'doc-term-preview')
            await expect(preview).toBeVisible()

            const box = (await preview.boundingBox())!
            const anchor = (await link.boundingBox())!
            const viewport = page.viewportSize()!
            expect(box.x, `${term}: preview off the left edge`).toBeGreaterThanOrEqual(0)
            expect(box.y, `${term}: preview off the top edge`).toBeGreaterThanOrEqual(0)
            expect(box.x + box.width, `${term}: preview off the right edge`).toBeLessThanOrEqual(viewport.width + 1)
            expect(box.y + box.height, `${term}: preview off the bottom edge`).toBeLessThanOrEqual(viewport.height + 1)
            const overlaps = box.y < anchor.y + anchor.height && box.y + box.height > anchor.y
            expect(overlaps, `${term}: preview covers the link it describes`).toBe(false)
        }
    })

    test('keyboard focus previews too, and Escape dismisses it', async ({ page }) => {
        await page.goto(PAGE, { waitUntil: 'domcontentloaded' })
        const preview = page.locator('#doc-term-preview')
        const link = page.locator('[data-term]').first()

        await link.focus()
        await expect(preview).toBeVisible()
        await expect(link).toHaveAttribute('aria-describedby', 'doc-term-preview')

        await page.keyboard.press('Escape')
        await expect(preview).toBeHidden()
        expect(await link.getAttribute('aria-describedby')).toBeNull()
    })

    test('scrolling dismisses the preview rather than stranding it', async ({ page }) => {
        await page.goto(PAGE, { waitUntil: 'domcontentloaded' })
        const preview = page.locator('#doc-term-preview')
        const link = page.locator('[data-term]').first()
        await link.scrollIntoViewIfNeeded()
        await link.hover()
        await expect(preview).toBeVisible()

        await page.mouse.wheel(0, 200)
        await expect(preview).toBeHidden()
    })

    test('the preview never intercepts a click on the link', async ({ page }) => {
        await page.goto(PAGE, { waitUntil: 'domcontentloaded' })
        const link = page.locator('[data-term="card-hp"]').first()
        await link.scrollIntoViewIfNeeded()
        await link.hover()
        await expect(page.locator('#doc-term-preview')).toBeVisible()
        await link.click()
        await expect(page).toHaveURL(/\/en\/docs\/glossary\/#card-hp$/)
    })

    test('the payload carries only the terms the page links, and every one resolves', async ({ page }) => {
        for (const route of ['/en/docs/word-cards/', '/en/docs/where-words-come-from/', '/en/pricing/']) {
            await page.goto(route, { waitUntil: 'domcontentloaded' })
            const { linked, shipped } = await page.evaluate(() => ({
                linked: [...new Set([...document.querySelectorAll('[data-term]')].map((node) => (node as HTMLElement).dataset.term))],
                shipped: Object.keys(JSON.parse(document.getElementById('glossary-previews')!.textContent!)),
            }))
            expect(linked.length, `${route} has no glossary links`).toBeGreaterThan(0)
            expect(shipped.sort(), route).toEqual([...linked].sort())
        }
    })

    test('the definitions are not rendered into the page text', async ({ page, request }) => {
        // The glossary is the one canonical home for a definition. Shipping the
        // preview as JSON keeps twenty near-duplicate chunks out of the corpus.
        const body = await (await request.get(PAGE)).text()
        const visible = body.replace(/<script[\s\S]*?<\/script>/gi, '')
        expect(visible).not.toContain('The amount of practice a specific card needs')
        expect(body).toContain('The amount of practice a specific card needs')
        expect(await page.goto(PAGE).then(() => page.locator('body').innerText()))
            .not.toContain('The amount of practice a specific card needs')
    })

    test('a touch device gets the link, not a tooltip', async ({ browser }) => {
        const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 844 } })
        const page = await context.newPage()
        await page.goto(PAGE, { waitUntil: 'domcontentloaded' })
        // No hover on touch, so the script must not build the bubble at all.
        expect(await page.locator('#doc-term-preview').count()).toBe(0)
        await expect(page.locator('[data-term]').first()).toHaveAttribute('href', /\/en\/docs\/glossary\/#/)
        await context.close()
    })
})

test.describe('the docs tell the truth about the language set', () => {
    // The build can check the docs against the language *registry*, but not
    // against ENABLED_LANGUAGES — that is deployment config, and only a live
    // environment knows it. This is the check that catches "we turned a
    // language on (or off) and the documentation still says sixteen".
    test('the supported-languages page matches what this environment actually serves', async ({ page, request }) => {
        const settings = await (await request.get('/api/settings')).json()
        const served: string[] = (settings.enabledLanguages ?? []).filter((code: string) => code !== 'en')
        expect(served.length, 'the environment reports no study languages').toBeGreaterThan(0)

        await page.goto('/en/docs/supported-languages/', { waitUntil: 'domcontentloaded' })
        const documented = await page.locator('.doc-table tbody th').allInnerTexts()

        expect(documented.length, 'the page lists a different number of languages than the app serves')
            .toBe(served.length)

        // The page states the count in prose too, and prose is what gets quoted.
        const intro = await page.locator('.doc-hero__intro').innerText()
        expect(intro, 'the intro states a count that does not match the table')
            .toContain(String(served.length))

        // Same list, by English name, in both directions.
        const namesInApp = new Map<string, string>(
            (settings.languages ?? []).map((entry: { code: string, englishName: string }) => [entry.code, entry.englishName]),
        )
        for (const code of served) {
            const name = namesInApp.get(code)
            if (!name) continue // built-in languages are not streamed as descriptors
            expect(documented, `the app serves ${name} (${code}) but the docs do not list it`).toContain(name)
        }
    })

    // Prose spells small numbers out, so the assertion has to accept either form.
    const NUMBER_WORDS = [
        'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
        'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen',
        'nineteen', 'twenty',
    ]
    const spell = (value: number) => NUMBER_WORDS[value] ?? String(value)

    test('the roster is stated identically wherever the docs repeat it', async ({ page }) => {
        await page.goto('/en/docs/supported-languages/', { waitUntil: 'domcontentloaded' })
        const table = await page.locator('.doc-table tbody th').allInnerTexts()
        const count = table.length

        for (const [route, selector] of [
            ['/en/docs/', '#getting-started'],
            ['/en/docs/what-is-memdecks/', '.doc-hero__intro'],
            ['/en/docs/faq/', '#q4 p'],
            ['/en/about/', '.doc-table'],
        ] as const) {
            await page.goto(route, { waitUntil: 'domcontentloaded' })
            const text = (await page.locator(selector).first().innerText()).toLowerCase()
            const stated = text.includes(String(count)) || text.includes(spell(count))
            expect(stated, `${route} does not state the language count as ${count}`).toBe(true)
        }
    })
})
