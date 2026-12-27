import type { Finding } from './scan.js'

/** Own and study languages the site offers. `text.spec.ts` fails when the site offers one that is not here. */
export const PAIRS = [
    'ru-hy', 'ru-el', 'ru-es', 'ru-de', 'ru-fr', 'ru-it', 'ru-ja', 'ru-zh',
    'en-ru', 'en-pt', 'en-hr', 'en-tr', 'en-uk', 'en-sr', 'en-ar', 'en-ko',
] as const

/**
 * Who plays the games for two with whom. A language with no public deck gets a partner that has
 * one: Mirror Decks starts only when the two have 20 words between them.
 */
export const DUELS = [
    ['ru-hy', 'ru-el'], ['ru-es', 'ru-de'], ['ru-fr', 'ru-it'], ['ru-ja', 'ru-zh'],
    ['en-ru', 'en-pt'], ['en-hr', 'en-hy'], ['en-tr', 'en-el'], ['en-uk', 'en-ja'],
    ['en-sr', 'en-zh'], ['en-ar', 'en-es'], ['en-ko', 'en-de'],
] as const

/** Study languages whose words a beginner cannot read without Latin letters. */
export const SCRIPTS: Record<string, string> = {
    hy: '\\p{Script=Armenian}',
    el: '\\p{Script=Greek}',
    ja: '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}',
    zh: '\\p{Script=Han}',
    ko: '\\p{Script=Hangul}',
    ar: '\\p{Script=Arabic}',
    ru: '\\p{Script=Cyrillic}',
    uk: '\\p{Script=Cyrillic}',
    sr: '\\p{Script=Cyrillic}',
}

type Exception = {
    /** `app` or the game's name in the registry, without `-test`. */
    place: string
    rule: Finding['rule']
    /** Part of the finding's `where`. Absent: the whole place. */
    where?: string
    why: string
}

/** Places that hide the reading on purpose. */
export const BY_DESIGN: Exception[] = [
    { place: 'words-tetris', rule: 'reading', why: 'the reading opens when a card is pressed' },
    { place: 'mirror-decks', rule: 'reading', where: 'card-front-content', why: 'the reading opens on hover or a tap' },
    { place: 'words-and-dungeons', rule: 'reading', why: 'the reading opens on hover or a tap' },
    { place: 'alphabet-quest', rule: 'reading', why: 'the game teaches the letters themselves' },
    { place: 'kotoba', rule: 'reading', why: 'the game teaches kana' },
    { place: 'word-quiz', rule: 'reading', where: 'quiz-playing > div.foreign-word', why: 'the word is shown alone first, a tap opens its reading' },
    { place: 'word-type', rule: 'reading', why: 'the player spells the word, a reading would be the answer' },
    { place: 'ink-garden', rule: 'reading', where: 'map__mark', why: 'a map of characters, each opens its card with the reading' },
    { place: 'ink-garden', rule: 'reading', where: 'slip--', why: 'tiles of characters to find by sight' },
    { place: 'ink-garden', rule: 'reading', where: 'cjk', why: 'parts of a character, and words drawn in pieces' },
    { place: 'count-up', rule: 'reading', where: 'script-toggle', why: 'a switch between kanji and kana' },
]

/** Bugs filed in belousovsn/Translator-app. Remove a line when its bug is fixed: from then on the check guards the fix. */
export const FILED: Array<Exception & { issue: string }> = [
    { place: 'word-quiz', rule: 'reading', where: 'card-back', why: 'the back of a wrong card', issue: '#1033' },
    { place: 'deckjong', rule: 'reading', why: 'tiles', issue: '#1033' },
    { place: 'canon-potato', rule: 'reading', why: 'words of the field and of the missed list', issue: '#1033' },
    { place: 'word-pong', rule: 'reading', why: 'cards, hints and the review', issue: '#1033' },
    { place: 'words-tree-builder', rule: 'reading', why: 'cards of the tray', issue: '#1033' },
    { place: 'word-3d-print', rule: 'reading', why: 'tiles and the printer screen', issue: '#1033' },
    { place: 'count-up', rule: 'reading', why: 'number tiles', issue: '#1033' },
    { place: 'lexispy', rule: 'reading', why: 'the secret word', issue: '#1033' },
    { place: 'words-tree-builder', rule: 'break', where: 'card-main', why: 'cards of the tray', issue: '#1034' },
    { place: 'mirror-decks', rule: 'break', why: 'both sides of a card and the prompt', issue: '#1034' },
    { place: 'word-pong', rule: 'break', where: 'card-word', why: 'cards of the player', issue: '#1034' },
    { place: 'word-pong', rule: 'break', where: 'review-word', why: 'the review after a match', issue: '#1034' },
    { place: 'deckjong', rule: 'break', where: 'tile-label', why: 'tiles', issue: '#1034' },
    { place: 'words-and-dungeons', rule: 'break', where: 'card-word', why: 'cards, in a browser with no hyphenation for the language', issue: '#1034' },
]

const matches = (e: Exception, place: string, f: Finding) =>
    e.place === place && e.rule === f.rule && (!e.where || f.where.includes(e.where))

export function judge(place: string, finding: Finding): 'new' | 'design' | string {
    if (BY_DESIGN.some((e) => matches(e, place, finding))) return 'design'
    return FILED.find((e) => matches(e, place, finding))?.issue ?? 'new'
}
