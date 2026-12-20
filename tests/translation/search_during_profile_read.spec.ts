import { test, expect, type Page, type Route } from '@playwright/test'
import { suppressTabIntros } from '../../page_objects/first-run.js'
import { TranslatorPage } from '../../page_objects/translator-page.js'

// A signed-in learner on a browser with no saved languages: the app starts on English and
// Armenian and reads the account's real pair from the profile a moment later. A search
// pressed in that moment used to hang: the session token waits for the profile read, so the
// reply always came after the pair had changed, was dropped, and nothing searched again.
// The session, the profile and the translations are all mocked, so the order of the replies
// is chosen by the test and no account is needed.

const SUPABASE_URL = 'https://mock-project.supabase.co'

function gate(): { open: () => void; opened: Promise<void> } {
    let open = (): void => {}
    const opened = new Promise<void>((resolve) => { open = resolve })
    return { open, opened }
}

const json = (route: Route, body: unknown) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

type Search = { word: string; selectedSourceLang: string; selectedTargetLang: string }

const ANSWERS: Record<string, { ru: string; en: string }> = {
    'տուն': { ru: 'дом', en: 'house' },
    'ջուր': { ru: 'вода', en: 'water' },
}

/** The Armenian word's translation into whichever language the search asked for. */
function answer({ word, selectedTargetLang }: Search) {
    const { ru, en } = ANSWERS[word]!
    const armenian = { id: `hy-${word}`, value: word, language: 'hy' }
    return {
        id: `mock-${word}-${selectedTargetLang}`,
        englishWord: { id: `en-${en}`, value: en, language: 'en' },
        foreignWord: armenian,
        ...(selectedTargetLang === 'ru'
            ? { sourceWord: armenian, targetWord: { id: `ru-${ru}`, value: ru, language: 'ru' } }
            : {}),
        ttsFile: '',
    }
}

async function openSignedIn(page: Page, options: { profile: Promise<void>; onSearch: (route: Route, search: Search) => Promise<void> }) {
    const user = {
        id: '00000000-0000-4000-8000-000000000001',
        aud: 'authenticated',
        role: 'authenticated',
        email: 'learner@example.com',
        is_anonymous: false,
        app_metadata: { provider: 'email' },
        user_metadata: { main_language: 'hy', base_language: 'ru' },
        created_at: '2026-01-01T00:00:00Z',
    }
    await suppressTabIntros(page)
    await page.addInitScript((session) => {
        window.localStorage.setItem('sb-mock-project-auth-token', JSON.stringify(session))
    }, {
        access_token: 'mock-access-token',
        refresh_token: 'mock-refresh-token',
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { ...user, user_metadata: {} },
    })
    // The last matching route wins, so the catch-all goes first.
    await page.route('**/api/**', (route) => json(route, {}))
    await page.route('**/api/images**', (route) => json(route, []))
    await page.route('**/api/cards**', (route) => json(route, []))
    await page.route('**/api/pump/status**', (route) => json(route, {
        subscribedPackCount: 1, savedLemmaCount: 0, totalLemmaCount: 10, queueDepth: 10, queueDirty: false, buildStatus: 'ready',
    }))
    await page.route('**/api/pump/next**', (route) => json(route, {
        done: false,
        lemmaId: 1,
        englishLemma: 'water',
        totalRemaining: 10,
        translation: {
            id: 'mock-next-word',
            englishWord: { id: 'en-water', value: 'water', language: 'en' },
            foreignWord: { id: 'hy-water', value: 'ջուր', language: 'hy' },
            sourceWord: { id: 'ru-water', value: 'вода', language: 'ru' },
            targetWord: { id: 'hy-water', value: 'ջուր', language: 'hy' },
            ttsFile: '',
        },
    }))
    await page.route('**/api/settings', (route) => json(route, {
        SUPABASE_URL,
        SUPABASE_KEY: 'mock-key',
        enabledLanguages: ['en', 'ru', 'hy', 'el'],
        baseLanguages: ['en', 'ru'],
        games: [],
    }))
    await page.route(`${SUPABASE_URL}/**`, (route) => json(route, {}))
    await page.route(`${SUPABASE_URL}/auth/v1/user`, async (route) => {
        if (route.request().method() === 'GET') await options.profile
        await json(route, user)
    })
    await page.route('**/api/translate', (route) =>
        options.onSearch(route, route.request().postDataJSON() as Search))
    await page.goto('/?view=translator&study=hy')
}

async function expectSearchFinished(translator: TranslatorPage, translation: string) {
    await expect(translator.translatedWord).toHaveText(translation)
    await expect(translator.translatedWord).not.toHaveClass(/translated-word--loading/)
    await expect(translator.searchButton).toBeEnabled()
}

/** Presses search before the profile has answered. The app is then still on English and Armenian. */
async function searchEarly(translator: TranslatorPage, word: string) {
    await translator.inputField.fill(word)
    await translator.searchButton.click()
    await expect(translator.searchButton).toBeDisabled()
}

test.describe('Search while the account languages are still being read', () => {
    test('the search ends with a translation in the account pair', async ({ page }) => {
        const profile = gate()
        const searches: Search[] = []
        await openSignedIn(page, {
            profile: profile.opened,
            onSearch: async (route, search) => {
                searches.push(search)
                await json(route, answer(search))
            },
        })
        const translator = new TranslatorPage(page)
        await searchEarly(translator, 'տուն')
        profile.open()

        await expectSearchFinished(translator, 'дом')
        expect(searches.at(-1)).toMatchObject({ word: 'տուն', selectedSourceLang: 'hy', selectedTargetLang: 'ru' })
    })

    test('its late reply does not replace a newer search', async ({ page }) => {
        const profile = gate()
        const lateReply = gate()
        const searches: string[] = []
        await openSignedIn(page, {
            profile: profile.opened,
            onSearch: async (route, search) => {
                searches.push(search.word)
                if (search.word === 'տուն') await lateReply.opened
                await json(route, answer(search))
            },
        })
        const translator = new TranslatorPage(page)
        await searchEarly(translator, 'տուն')
        profile.open()
        await expect.poll(() => searches).toContain('տուն')

        await translator.inputField.fill('ջուր')
        await translator.inputField.press('Enter')
        await expectSearchFinished(translator, 'вода')

        const searchesBefore = searches.length
        lateReply.open()
        // Long enough for the dropped reply to be drawn, or to start a search of its own.
        await page.waitForTimeout(500)
        await expectSearchFinished(translator, 'вода')
        expect(searches).toHaveLength(searchesBefore)
    })

    test('a word erased meanwhile leaves no loading placeholder', async ({ page }) => {
        const profile = gate()
        await openSignedIn(page, {
            profile: profile.opened,
            onSearch: (route, search) => json(route, answer(search)),
        })
        const translator = new TranslatorPage(page)
        await searchEarly(translator, 'տուն')
        await translator.inputField.fill('')
        profile.open()

        await expect(translator.searchButton).toBeEnabled()
        await expect(translator.translatedWord).not.toHaveClass(/translated-word--loading/)
        await expect(translator.saveCardButton).toBeHidden()
    })

    test('Next word replaces a search that is still running', async ({ page }) => {
        const search = gate()
        let searches = 0
        await openSignedIn(page, {
            profile: Promise.resolve(),
            onSearch: async (route, request) => {
                searches += 1
                await search.opened
                await json(route, answer(request))
            },
        })
        const translator = new TranslatorPage(page)
        await expect(translator.nextWordButton).toBeEnabled()
        await translator.inputField.fill('տուն')
        await translator.searchButton.click()
        await expect.poll(() => searches).toBe(1)

        await translator.nextWordButton.click()
        await expectSearchFinished(translator, 'ջուր')

        search.open()
        await page.waitForTimeout(500)
        await expectSearchFinished(translator, 'ջուր')
    })
})
