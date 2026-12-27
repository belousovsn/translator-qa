# translator-qa

End-to-end and API test suite for **MemDecks / Translator** — a language-learning app
(translation, saved vocabulary cards, onboarding, and mini-games). The suite is written in
**TypeScript + Playwright**, uses the **Page Object Model**, and runs against the deployed
test environment at `https://test.memdecks.com`.

This repository is intentionally standalone and public: the application code stays private,
while the tests are open as a demonstration of how the product is verified — UI flows,
authenticated journeys, asynchronous/mocked backend behaviour, and API contract checks.

> No secrets live in this repo. Credentials and the base URL are supplied via environment
> variables (see [`.env.example`](.env.example)). The signing-in suites use a **dedicated,
> disposable test account** and clean up after themselves.

## What it covers

| Suite | Path | What it checks | Needs sign-in? |
| --- | --- | --- | --- |
| Translator UI (unauth) | `tests/unauth/translator.spec.ts` | Input, on-screen keyboard, initial section visibility; auto-translate blocked via route mocking for deterministic load | No |
| Post-sign-in content load | `tests/unauth/sign_in_content_load.spec.ts` | Decks, the Translator's Packs sheet and the collection render immediately after signing in; backend responses mocked | Yes |
| Translation | `tests/translation/translate_english_word.spec.ts` | English-word translation flow and panel behaviour (Armenian + Greek), including per-meaning synonyms, examples and form filters | Mixed |
| Translation direction | `tests/translation/language_selector.spec.ts` | Swap button reverses the From/To direction | No |
| Search at start-up | `tests/translation/search_during_profile_read.spec.ts` | A search pressed while the account's languages are still being read finishes in the account's pair; session, profile and translations mocked | No |
| Onboarding | `tests/onboarding/onboarding_*.spec.ts` | Activation milestone hooks and the first-run `lesson -> game -> lesson` path | Mixed |
| Phrase Builder lesson | `tests/onboarding/phrase_lesson.spec.ts` | The lesson game as a registered game: language gating, no card gate, and invite-flow precedence | No |
| First-run welcome | `tests/onboarding/welcome_language_picker.spec.ts` | The concept screen and study-language picker shown to brand-new guests, and that returning users skip both | No |
| Authenticated journeys | `tests/auth/*.spec.ts` | Positive flow, Words Pump queue flow, authenticated onboarding milestones | Yes |
| Anki import | `tests/auth/anki_import.spec.ts` | Real `.apkg` import: subset preview, commit, private media, duplicate re-import messaging, newer-format instructions | Yes |
| Card audio | `tests/auth/collection_audio.spec.ts` | Card-first audio resolver for imported vs generated sound | Yes |
| Public SEO surface | `tests/seo/public_pages.spec.ts` | Indexable metadata on canonical pages, mobile overflow, sitemap 200s, support/deck redirects | No |
| Multiplayer lobby | `tests/auth/lobby.spec.ts` | Live lobby (socket.io): matchmaking choices, solo match launch + Back navigation, quick-match queue + cancel, room create/join by code, and a real two-player match between players with *different* study languages (second player is an anonymous guest) | Yes |
| Focused learning | `tests/auth/focused_learning.spec.ts` | Game study set: card picker filters a mixed-language collection to the current study language, focused `cardIds` sent to the resolver, zero-match and partial-match (shortfall) handling, per-language persistence | Yes |
| Games resolver (smoke) | `tests/api/games_resolve.spec.ts` | `POST /api/games/resolve` contract: auth guard, validation, unknown game, and a live cross-language focus round-trip (cards saved for two study languages resolve per language) | Yes |
| Server API examples | `tests/api/server_api_examples.spec.ts` | `/api/translate` validation, `/api/settings` shape, admin card translations (admin tests auto-skip without `ADMIN_API_KEY`) | Partly |
| Account merge (smoke) | `tests/api/account_merge.spec.ts` | Guest→permanent account card merge: validation/security always; full round-trip auto-skips until enabled server-side | Yes |
| Cross-language translate (smoke) | `tests/api/cards_translate.spec.ts` | `POST /api/cards/translate` scoped-card-token contract (backs the games SDK's `ctx.translate`): bearer-token validation always; live lookup auto-skips without `ADMIN_API_KEY` or server-side game-token signing | Mixed |

## Layout

```
src/
  types.ts        # API/domain types (mirrors the app's public shapes; decoupled from the app repo)
  config.ts       # dotenv loader + validated env access (TEST_BASE_URL, credentials, ADMIN_API_KEY)
page_objects/     # Page Object Model: auth modal, translator, dictionary, onboarding
  first-run.ts    # helpers: seed a study language and mark the per-tab intro notes read
tests/
  unauth/         # no authentication required (or sign-in with all backend calls mocked)
  translation/    # translation flows
  onboarding/     # first-run picker, the lesson/game path, activation milestones
  auth/           # authenticated journeys (use the disposable account)
  api/            # API-level contract & smoke tests
  seo/            # public, indexable page contracts
  invariants/     # rules every screen must keep, for all languages and games
  mocks/          # shared response fixtures used to make UI tests deterministic
  fixtures/       # generated binary fixtures (e.g. a real .apkg for the Anki import tests)
  auth.setup.ts          # Playwright setup project: signs in once, saves storage state
  cardsCleanup.setup.ts  # teardown project: deletes the test account's cards, clears session
  supabase-client.ts     # lazy Supabase client built from the app's PUBLIC /api/settings
playwright.config.ts     # projects: auth-setup, cards-auth-cleanup, auth-tests, chromium
```

The Playwright **projects** map to how you'd select tests:

- `chromium` — everything except `auth/` (the unauthenticated UI, translation,
  onboarding, and API suites). This is what `npm run test:safe` runs.
- `auth-tests` — authenticated journeys; depends on `auth-setup` and runs the
  `cards-auth-cleanup` teardown afterwards.

- `invariants` — two rules checked on every screen: a word is never cut between two lines
  without a hyphen, and a word in a script the learner may not read has its reading next to it.
  See below.

> **First-run overlays.** Two modals stand between a fresh browser and the app, and both
> intercept pointer events. The first is the concept screen plus study-language picker
> (`#welcomeOverlay`) shown to brand-new guests. The second is the one-off note each tab
> shows the first time it is opened. The page objects seed both bits of localStorage before
> navigating so neither opens; `suppressTabIntros` is exported separately for the specs that
> drive the first run on purpose. `tests/onboarding/welcome_language_picker.spec.ts` is the
> one place that exercises the picker itself. See `page_objects/first-run.ts`.

## Getting started

Requires **Node 20+**.

```bash
npm install
npm run pw:install          # download the Chromium browser Playwright drives

cp .env.example .env        # then edit .env with a disposable test account
```

Fill in `.env`:

```
TEST_BASE_URL=https://test.memdecks.com
TEST_EMAIL=your-disposable-test-account@example.com
TEST_PASSWORD=...
ADMIN_API_KEY=              # optional; admin API tests skip without it
```

## Running

```bash
npm run test          # full suite
npm run test:safe     # everything except authenticated journeys (chromium project)
npm run test:guest    # only fully mocked, sign-in-free specs (no credentials needed)
npm run test:auth     # authenticated journeys (uses the disposable account)
npm run test:invariants  # words and readings, all languages and games (needs ADMIN_API_KEY)
npm run test:ui       # Playwright UI mode
npm run test:headed   # headed browser
npm run report        # open the last HTML report
npm run codegen       # record a new test against TEST_BASE_URL
npm run typecheck     # tsc --noEmit
```

`test:guest`'s specs are fully route-mocked and never sign in, so they need no credentials.
`test:safe` additionally includes specs that sign in (the API contract suites and the
post-sign-in content-load checks), so it expects `TEST_EMAIL` / `TEST_PASSWORD`. The
authenticated tests sign in with the `.env` account and the `cards-auth-cleanup` teardown
removes any cards they create.

### Words and readings on every screen

`tests/invariants` creates a disposable account for each language pair, gives it the longest
words of the public decks, reads the app's tabs on a phone screen, then opens every game of
the registry and plays it blindly for 14 steps. Games for two are played by two accounts.
A game added to the registry is checked without changes here. A language the site opens and
`PAIRS` does not list fails the run.

`tests/invariants/policy.ts` holds the exceptions. `BY_DESIGN` names the places that hide a
reading on purpose, with the reason. `FILED` names bugs that have an issue: they are in the
report but do not fail the run. Remove the line when the issue is closed.

Text drawn on a canvas (Skyword's clouds) is not seen by these checks.

## Continuous integration

[`.github/workflows/e2e.yml`](.github/workflows/e2e.yml) has three jobs:

- **typecheck** — runs `npm run typecheck` on every push and pull request. Fast, needs no
  secrets, and catches type regressions before they reach the nightly run.
- **e2e** — runs the suite (`test:safe`, then `test:auth` when account creds are present)
  against `TEST_BASE_URL` on a nightly schedule and on manual dispatch, and uploads the
  Playwright HTML report as an artifact.
- **invariants** — runs `test:invariants` after **e2e**, on the same schedule.

Configure these repository secrets: `TEST_BASE_URL`, `TEST_EMAIL`, `TEST_PASSWORD`, and
(optionally) `ADMIN_API_KEY`.

## Live QA Lab

The [`runner/`](runner) service powers a **"Live QA Lab"** on my portfolio — a
guarded runner that lets visitors trigger a curated subset of these tests against
the live test environment and watch the results stream in over Server-Sent Events,
with a link to the full Playwright report. Runs are picked from an allowlist of
categorised groups (Smoke first, then unauthenticated E2E, authenticated E2E, and
feature-driven specs); no visitor input reaches the command line. See
[`runner/README.md`](runner/README.md).
